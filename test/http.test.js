// -----------------------------------------------------------------------------
// src/api/http.js: the pauses of a failing source (429, 5xx, no answer), their
// copy in /data, and the bounded body reads.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  clearPauses,
  loadPauses,
  MAX_BODY_BYTES,
  PAUSE_MAX_MS,
  PAUSE_MIN_MS,
  pausedFor,
  pauseFor,
  readBody,
  readBodyText,
  request,
  resetPauseStore,
  ResponseTooLargeError,
  retryAfterMs,
  setDataDir,
  setHttpClock,
  SourcePausedError,
  stopPauses,
} from '../src/api/http.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { clearRealtimeCache, fetchDepartures } from '../src/api/realtime.js';
import { RealtimeApiError } from '../src/api/openData.js';
import { normalizeConfig } from '../src/config.js';
import { NETWORK } from '../src/network.js';

const TRIPS = NETWORK.departures.urlOf('2101');
const LIST = NETWORK.messages.url;
const STOP = { id: '2101', routes: [] };

/** A clock that only moves when told: monotonic and wall apart. */
function manualClock({ mono = 1_000, wall = Date.UTC(2026, 11, 8, 12) } = {}) {
  const clock = {
    mono,
    wall,
    monotonic: () => clock.mono,
    now: () => clock.wall,
    advance(ms) {
      clock.mono += ms;
      clock.wall += ms;
    },
  };
  return clock;
}

let clock;
beforeEach(async () => {
  await resetPauseStore();
  clock = manualClock();
  setHttpClock(clock);
  clearRealtimeCache();
});
afterEach(async () => {
  restoreFetch();
  setHttpClock();
  setDataDir('/data');
  await resetPauseStore();
});

test('a 503 pauses its source for a minute, doubling, at most 6 hours', async () => {
  const calls = stubFetch({ '/departures': { status: 503, body: 'down' } });
  const response = await request(TRIPS);
  assert.equal(response.status, 503);
  assert.equal(pausedFor(TRIPS), PAUSE_MIN_MS);
  // Paused: nothing is sent.
  await assert.rejects(request(TRIPS), SourcePausedError);
  assert.equal(calls.length, 1);
  clock.advance(PAUSE_MIN_MS);
  await request(TRIPS);
  assert.equal(calls.length, 2);
  assert.equal(pausedFor(TRIPS), 2 * PAUSE_MIN_MS);
  assert.equal(pauseFor(1, null), PAUSE_MIN_MS);
  assert.equal(pauseFor(3, null), 4 * PAUSE_MIN_MS);
  assert.equal(pauseFor(30, null), PAUSE_MAX_MS);
  assert.equal(pauseFor(1, 10 * PAUSE_MAX_MS), PAUSE_MAX_MS);
});

test('an entry of a source pauses alone, a 429 pauses the source', async () => {
  const answers = { 2101: { status: 503, body: '' }, 2102: '{}' };
  stubFetch({ '/departures': (url) => answers[url.slice(-4)] });
  const other = NETWORK.departures.urlOf('2102');
  await request(TRIPS, { entry: '2101' });
  assert.equal(pausedFor(TRIPS, '2101'), PAUSE_MIN_MS);
  assert.equal(pausedFor(other, '2102'), 0);
  assert.equal((await request(other, { entry: '2102' })).status, 200);
  assert.equal(pausedFor(TRIPS, '2101'), PAUSE_MIN_MS, 'not lifted by its neighbour');

  answers[2102] = { status: 429, body: '', headers: { 'Retry-After': '30' } };
  await request(other, { entry: '2102' });
  assert.equal(pausedFor(other, '2102'), PAUSE_MIN_MS);
  assert.equal(pausedFor(other, '1016'), PAUSE_MIN_MS);
  // The longest of the two holds.
  clock.advance(PAUSE_MIN_MS);
  answers[2101] = { status: 503, body: '', headers: { 'Retry-After': '900' } };
  await request(TRIPS, { entry: '2101' });
  answers[2102] = { status: 429, body: '' };
  await request(other, { entry: '2102' });
  assert.equal(pausedFor(TRIPS, '2101'), 900_000);
  assert.equal(pausedFor(other, '2102'), 2 * PAUSE_MIN_MS);
  // A good answer lifts the count of the source too.
  clock.advance(2 * PAUSE_MIN_MS);
  answers[2102] = '{}';
  await request(other, { entry: '2102' });
  answers[2102] = { status: 429, body: '' };
  await request(other, { entry: '2102' });
  assert.equal(pausedFor(other, '2102'), PAUSE_MIN_MS);
});

test('a good answer of an entry lifts its own count of failures', async () => {
  const down = { status: 503, body: '' };
  let answer = down;
  stubFetch({ '/departures': () => answer });
  await request(TRIPS, { entry: '2101' });
  clock.advance(PAUSE_MIN_MS);
  answer = '{}';
  await request(TRIPS, { entry: '2101' });
  answer = down;
  await request(TRIPS, { entry: '2101' });
  assert.equal(pausedFor(TRIPS, '2101'), PAUSE_MIN_MS, 'one minute again, not two');
});

test('a 429 is only lifted by an answer to a request sent after it', async () => {
  // Two stops read side by side: the 200 of one was on its way when the other
  // got its 429.
  const answers = {};
  const real = globalThis.fetch;
  globalThis.fetch = (url) =>
    new Promise((resolve) => {
      answers[String(url).slice(-4)] = (status, headers = {}) =>
        resolve(new Response('{}', { status, headers }));
    });
  try {
    const other = NETWORK.departures.urlOf('2102');
    const late = request(other, { entry: '2102' });
    const third = request(NETWORK.departures.urlOf('1016'), { entry: '1016' });
    const refused = request(TRIPS, { entry: '2101' });
    answers[2101](429, { 'Retry-After': '3600' });
    await refused;
    answers[2102](200);
    await late;
    assert.equal(pausedFor(TRIPS, '2101'), 3_600_000);
    assert.equal(pausedFor(other, '2102'), 3_600_000);
    // A second 429 on its way, without a delay, does not shorten it either.
    answers[1016](429);
    await third;
    assert.equal(pausedFor(TRIPS, '2101'), 3_600_000);
    // Once over, a good answer lifts it and its count.
    clock.advance(3_600_000);
    const next = request(TRIPS, { entry: '2101' });
    answers[2101](200);
    await next;
    const again = request(TRIPS, { entry: '2101' });
    answers[2101](429);
    await again;
    assert.equal(pausedFor(TRIPS, '2101'), PAUSE_MIN_MS);
  } finally {
    globalThis.fetch = real;
  }
});

test('a pause stops only its own source: the messages still answer', async () => {
  const calls = stubFetch({
    '/departures': { status: 429, body: '' },
    '/bsk.json': '{}',
  });
  await request(TRIPS);
  await assert.rejects(request(TRIPS), SourcePausedError);
  const list = await request(LIST);
  assert.equal(list.status, 200);
  assert.equal(pausedFor(LIST), 0);
  assert.equal(calls.length, 2);
});

test('Retry-After is kept: seconds, or a date read against the server Date', async () => {
  stubFetch({
    '/departures': { status: 429, body: '', headers: { 'Retry-After': '900' } },
  });
  await request(TRIPS);
  assert.equal(pausedFor(TRIPS), 900_000);

  assert.equal(retryAfterMs('120', null, 0), 120_000);
  // Our clock is 10 minutes late on the server's: its Date decides.
  const serverNow = Date.UTC(2026, 11, 8, 12, 10);
  assert.equal(
    retryAfterMs(
      new Date(serverNow + 300_000).toUTCString(),
      new Date(serverNow).toUTCString(),
      Date.UTC(2026, 11, 8, 12),
    ),
    300_000,
  );
  // Without a readable Date, against ours.
  assert.equal(
    retryAfterMs(
      new Date(Date.UTC(2026, 11, 8, 12, 5)).toUTCString(),
      'nope',
      Date.UTC(2026, 11, 8, 12),
    ),
    300_000,
  );
  assert.equal(retryAfterMs('soon', null, 0), null);
  assert.equal(retryAfterMs('', null, 0), null);
  assert.equal(retryAfterMs('-5', null, 0), null);
});

test('a short Retry-After never shortens the growing pause', async () => {
  stubFetch({
    '/departures': { status: 503, body: '', headers: { 'Retry-After': '1' } },
  });
  await request(TRIPS);
  assert.equal(pausedFor(TRIPS), PAUSE_MIN_MS);
});

test('no answer pauses too; an answer lifts the pause and its count', async () => {
  let fail = true;
  const real = globalThis.fetch;
  globalThis.fetch = async () => {
    if (fail) throw new TypeError('fetch failed');
    return new Response(new Uint8Array([1]), { status: 200 });
  };
  try {
    await assert.rejects(request(TRIPS), /fetch failed/);
    assert.equal(pausedFor(TRIPS), PAUSE_MIN_MS);
    clock.advance(PAUSE_MIN_MS);
    fail = false;
    await request(TRIPS);
    assert.equal(pausedFor(TRIPS), 0);
    // The count starts again from one minute.
    fail = true;
    await assert.rejects(request(TRIPS));
    assert.equal(pausedFor(TRIPS), PAUSE_MIN_MS);
  } finally {
    globalThis.fetch = real;
  }
});

test('a 404 does not pause: it is not the server struggling', async () => {
  stubFetch({ '/departures': { status: 404, body: '' } });
  await request(TRIPS);
  assert.equal(pausedFor(TRIPS), 0);
});

test('the wall clock jumping neither lifts nor stretches a pause', async () => {
  stubFetch({ '/departures': { status: 503, body: '' } });
  await request(TRIPS);
  clock.wall += 24 * 3600_000;
  assert.equal(pausedFor(TRIPS), PAUSE_MIN_MS);
  clock.wall -= 48 * 3600_000;
  assert.equal(pausedFor(TRIPS), PAUSE_MIN_MS);
});

test('a paused board says the integration tries again, without a time that would freeze', async () => {
  const calls = stubFetch({ '/departures': { status: 503, body: '<html>busy</html>' } });
  const config = normalizeConfig({ stops: '2101' });
  await assert.rejects(fetchDepartures(config, STOP), RealtimeApiError);
  clearRealtimeCache();
  await assert.rejects(fetchDepartures(config, STOP), (err) => {
    assert.ok(err instanceof RealtimeApiError);
    assert.match(err.userMessage.en, /did not answer well lately\. The integration tries again/);
    assert.match(err.userMessage.fr, /ces derniers temps\. L’intégration réessaie seule\.$/);
    assert.doesNotMatch(err.userMessage.en + err.userMessage.fr, /\d/);
    return true;
  });
  assert.equal(calls.length, 1);
});

test('a body bigger than the bound is refused, announced or streamed', async () => {
  const announced = new Response('x', {
    headers: { 'Content-Length': String(MAX_BODY_BYTES + 1) },
  });
  await assert.rejects(readBody(announced), ResponseTooLargeError);

  let pulled = 0;
  const stream = new ReadableStream({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(1024));
      if (pulled > 10_000) controller.close();
    },
  });
  await assert.rejects(readBody(new Response(stream), 4096), ResponseTooLargeError);
  // Cut early: far from the 10,000 chunks offered.
  assert.ok(pulled < 20, `read ${pulled} chunks`);

  assert.equal(await readBodyText(new Response('héllo')), 'héllo');
  assert.equal((await readBody(new Response(null))).length, 0);
});

test('an oversized board is refused, not read', async () => {
  stubFetch({ '/departures': new Uint8Array(MAX_BODY_BYTES + 10) });
  await assert.rejects(fetchDepartures(normalizeConfig(), STOP), /unreadable|larger than/);
});

// --- /data ---------------------------------------------------------------------

async function dataDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'gdansk-pauses-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  setDataDir(dir);
  return dir;
}

test('a pause survives a restart, dated on the wall clock', async (t) => {
  const dir = await dataDir(t);
  await loadPauses();
  stubFetch({
    '/departures': { status: 429, body: '', headers: { 'Retry-After': '600' } },
  });
  await request(TRIPS);
  await stopPauses();
  const saved = JSON.parse(await readFile(join(dir, 'pauses.json'), 'utf8'));
  const entry = Object.values(saved.pauses)[0];
  assert.equal(entry.until, clock.wall + 600_000);
  assert.equal(entry.failures, 1);

  // A restart 4 minutes later, on another monotonic origin.
  await resetPauseStore();
  clock.wall += 240_000;
  clock.mono = 5;
  await loadPauses();
  assert.equal(pausedFor(TRIPS), 360_000);
  // Not a secret, not a URL with a query: only the source path.
  assert.doesNotMatch(JSON.stringify(saved), /\?/);
});

test('a saved pause past its longest end, or malformed, is dropped', async (t) => {
  const dir = await dataDir(t);
  const key = new URL(TRIPS).origin + new URL(TRIPS).pathname;
  await writeFile(
    join(dir, 'pauses.json'),
    JSON.stringify({
      version: 1,
      pauses: {
        [key]: { until: clock.wall + PAUSE_MAX_MS + 60_000, failures: 2 },
        [`${key}x`]: { until: 'soon', failures: 1 },
        [`${key}y`]: { until: clock.wall + 60_000, failures: 0.5 },
        [`${key}z`]: { until: clock.wall - 1, failures: 1 },
      },
    }),
  );
  await loadPauses();
  assert.equal(pausedFor(TRIPS), 0);
  assert.equal(pausedFor(`${TRIPS}x`), 0);
});

test('/data unreadable, truncated, a folder or too big: no pause, no crash, read again later', async (t) => {
  const dir = await dataDir(t);
  // A truncated file is not ENOENT: a retry is scheduled, never a throw.
  await writeFile(join(dir, 'pauses.json'), '{"version":1,"pau');
  await loadPauses();
  assert.equal(pausedFor(TRIPS), 0);
  await stopPauses(10);
  await resetPauseStore();

  // A folder in its place (EISDIR).
  const other = await mkdtemp(join(tmpdir(), 'gdansk-pauses-dir-'));
  t.after(() => rm(other, { recursive: true, force: true }));
  await mkdir(join(other, 'pauses.json'));
  setDataDir(other);
  await loadPauses();
  assert.equal(pausedFor(TRIPS), 0);
  await stopPauses(10);
  await resetPauseStore();

  // More than 64 KB.
  await writeFile(join(dir, 'pauses.json'), `{"pauses":{},"pad":"${'x'.repeat(70_000)}"}`);
  setDataDir(dir);
  await loadPauses();
  assert.equal(pausedFor(TRIPS), 0);
  await stopPauses(10);
});

test('a save that cannot be written is only logged; stop never waits without end', async (t) => {
  const dir = await dataDir(t);
  // The file is a folder: the rename fails.
  await mkdir(join(dir, 'pauses.json'));
  await loadPauses();
  stubFetch({ '/departures': { status: 503, body: '' } });
  await request(TRIPS);
  const started = performance.now();
  await stopPauses(200);
  assert.ok(performance.now() - started < 2_000);
  // The pause still holds in memory.
  assert.equal(pausedFor(TRIPS), PAUSE_MIN_MS);
});

test('the pauses are cleared between stubs (tests only)', () => {
  clearPauses();
  assert.equal(pausedFor(TRIPS), 0);
});

test('a body that breaks off pauses its source, growing, although its headers came', async () => {
  const realFetch = globalThis.fetch;
  let sent = 0;
  globalThis.fetch = async () => {
    sent += 1;
    // The headers come, then the body is cut (a reset, or the timeout).
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.error(new DOMException('The operation was aborted', 'TimeoutError'));
      },
    });
    return new Response(body, { status: 200 });
  };
  try {
    await assert.rejects(readBody(await request(TRIPS)), /aborted/);
    assert.equal(pausedFor(TRIPS), PAUSE_MIN_MS);
    await assert.rejects(request(TRIPS), SourcePausedError);
    assert.equal(sent, 1);
    clock.advance(PAUSE_MIN_MS);
    await assert.rejects(readBody(await request(TRIPS)), /aborted/);
    assert.equal(pausedFor(TRIPS), 2 * PAUSE_MIN_MS, 'a second body cut in a row doubles');
    assert.equal(pausedFor(LIST), 0, 'the other path is not touched');
  } finally {
    globalThis.fetch = realFetch;
  }
  // A body read whole forgets the count.
  clock.advance(2 * PAUSE_MIN_MS);
  stubFetch({ '/departures': 'ok' });
  await readBody(await request(TRIPS));
  restoreFetch();
  globalThis.fetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new Error('reset'));
        },
      }),
    );
  try {
    await assert.rejects(readBody(await request(TRIPS)), /reset/);
    assert.equal(pausedFor(TRIPS), PAUSE_MIN_MS);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('an oversized body is not a failure of the source: no pause', async () => {
  stubFetch({ '/departures': new Uint8Array(32) });
  await assert.rejects(readBody(await request(TRIPS), 8), ResponseTooLargeError);
  assert.equal(pausedFor(TRIPS), 0);
});
