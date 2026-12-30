// -----------------------------------------------------------------------------
// src/api/realtime.js: the board of a stop, what it shows, what it refuses to
// believe, and how often it is read.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  BOARD_REBUILD_MS,
  boardMaxAgeMs,
  clearRealtimeCache,
  datesOf,
  DEAD_BOARD_SECONDS,
  DEAD_PREDICTION_SECONDS,
  fetchDepartures,
  MAX_DELAY_SECONDS,
  MIN_DELAY_SECONDS,
  parseBoard,
} from '../src/api/realtime.js';
import {
  attribution,
  clearDates,
  DATES_REFRESH_MS,
  dateTime,
  FUTURE_SECONDS,
  lastDates,
  noteDates,
  RealtimeApiError,
  setDatesListener,
  shortAttribution,
} from '../src/api/openData.js';
import { pausedFor } from '../src/api/http.js';
import { normalizeConfig } from '../src/config.js';
import { NETWORK } from '../src/network.js';
import { readFloorMs } from '../src/devices/pollSchedule.js';
import { BOARD, board, entry, iso } from './helpers/fixtures.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';

const NOW = Date.UTC(2026, 11, 30, 15, 0, 0);
const config = normalizeConfig({ stops: '2101' });
const STOP = { id: '2101', routes: [] };

beforeEach(() => {
  clearRealtimeCache();
  clearDates();
});
afterEach(() => {
  restoreFetch();
  setDatesListener(null);
});

const refusal = (pattern) => (err) => {
  assert.ok(err instanceof RealtimeApiError, `${err.name}: ${err.message}`);
  assert.match(err.userMessage.en, pattern);
  assert.ok(err.userMessage.fr.length > 0);
  return true;
};
const read = (stop = STOP, clocks = {}) =>
  fetchDepartures(config, stop, { now: NOW, mono: 0, ...clocks });
const runs = (departures, options) => parseBoard(board(NOW, departures, options), '2101', NOW).runs;

test('a board: soonest first, the delay counted, the timetable marked', async () => {
  const calls = stubFetch({
    [BOARD]: board(NOW, [
      { minutes: 9, delay: null, route: '9', headsign: ' Strzyża PKM' },
      { minutes: 5, delay: 90 },
    ]),
  });
  const departures = await read();
  assert.deepEqual(departures, [
    {
      route: '8',
      headsign: 'Jelitkowo',
      tripId: `2_${NOW / 1000 + 300}`,
      time: NOW / 1000 + 390,
      delaySeconds: 90,
      realtime: true,
      minutes: 6,
      gone: false,
    },
    {
      route: '9',
      headsign: 'Strzyża PKM',
      tripId: `1_${NOW / 1000 + 540}`,
      time: NOW / 1000 + 540,
      delaySeconds: undefined,
      realtime: false,
      minutes: 9,
      gone: false,
    },
  ]);
  assert.equal(calls[0].url, 'https://ckan2.multimediagdansk.pl/departures?stopId=2101');
  assert.match(calls[0].headers['User-Agent'], /^gladys-gdansk-transit\//);
});

test('the route filter; a line without its short name is named by the line table', async () => {
  const payload = board(NOW, [
    { minutes: 2, route: '8' },
    { minutes: 3, route: 'M32', routeId: 332 },
  ]);
  payload.departures[1].routeShortName = null;
  stubFetch({ [BOARD]: payload });
  assert.deepEqual(
    (await read({ id: '2101', routes: ['M32'] })).map(({ route }) => route),
    ['M32'],
  );
});

test('a vehicle just gone stays 30 s, at 0 min, then leaves the board', async () => {
  stubFetch({ [BOARD]: board(NOW, [{ minutes: 0.5 }]) });
  assert.equal((await read()).length, 1);
  const gone = async (mono) => (await read(STOP, { mono })).map((run) => [run.minutes, run.gone]);
  assert.deepEqual(await gone(30_000), [[0, false]]);
  assert.deepEqual(await gone(50_000), [[0, true]]);
  assert.equal((await read(STOP, { mono: 53_999 })).length, 1);
  clearRealtimeCache();
  stubFetch({ [BOARD]: board(NOW, [{ minutes: -31 / 60 }, { minutes: -30 / 60, trip: 7 }]) });
  assert.equal((await read()).length, 1);
});

test('an empty fresh board is an answer: no departure', async () => {
  stubFetch({ [BOARD]: board(NOW, []) });
  assert.deepEqual(await read(), []);
});

test('a delay nobody can believe shows the scheduled time, or nothing once it is past', () => {
  const at = (delay, minutes = 5) => {
    const [run] = runs([{ minutes, delay }]);
    return [run.realtime, Math.round((run.time - NOW / 1000) / 60)];
  };
  assert.deepEqual(at(MAX_DELAY_SECONDS), [true, 125]);
  assert.deepEqual(at(MAX_DELAY_SECONDS + 1), [false, 5]);
  assert.deepEqual(at(MIN_DELAY_SECONDS, 20), [true, 5]);
  assert.deepEqual(at(MIN_DELAY_SECONDS - 1, 20), [false, 20]);
  // Four hours late: seen on the real source. Its scheduled time is long past.
  assert.deepEqual(at(14_400, -200), [false, -200]);
});

test('a real bus over an hour late stays on the board', async () => {
  // 3 593 s seen on the real source on 2026-12-30, where one can board.
  stubFetch({ [BOARD]: board(NOW, [{ minutes: -55, delay: 3_900 }]) });
  const [bus] = await read();
  assert.deepEqual([bus.minutes, bus.realtime, bus.delaySeconds], [10, true, 3_900]);
});

test('a prediction nobody refreshes is not real time', () => {
  const live = (refreshed) => runs([{ minutes: 5, delay: 60, refreshed }])[0].realtime;
  assert.equal(live(DEAD_PREDICTION_SECONDS), true);
  assert.equal(live(DEAD_PREDICTION_SECONDS + 1), false);
  const undated = board(NOW, [{ minutes: 5, delay: 60 }]);
  delete undated.departures[0].timestamp;
  assert.equal(parseBoard(undated, '2101', NOW).runs[0].realtime, false);
  const unsaid = board(NOW, [{ minutes: 5, delay: 60 }]);
  unsaid.departures[0].status = 'SCHEDULED';
  assert.equal(parseBoard(unsaid, '2101', NOW).runs[0].realtime, false);
  const blind = board(NOW, [{ minutes: 5, delay: 60 }]);
  blind.departures[0].estimatedTime = null;
  assert.equal(parseBoard(blind, '2101', NOW).runs[0].realtime, false);
});

test('a vehicle that ends at the stop is left out, one that starts there is kept', () => {
  assert.deepEqual(runs([{ minutes: 5, headsign: 'Brama Wyżynna' }]), []);
  assert.equal(runs([{ minutes: 5, headsign: 'Brama Wyżynna', start: 5 }]).length, 1);
  assert.equal(runs([{ minutes: 5, headsign: 'Brama Oruńska' }]).length, 1);
});

test('the same run calling twice at a stop makes two departures', () => {
  const [first, second] = runs([
    { minutes: 5, trip: 9 },
    { minutes: 12, trip: 9 },
  ]);
  assert.notEqual(first.tripId, second.tripId);
});

test('a vehicle listed under two runs is one departure, two vehicles are two', () => {
  const twice = { minutes: 5, route: '111' };
  assert.equal(
    runs([
      { ...twice, duty: '111-3' },
      { ...twice, duty: '111-3' },
    ]).length,
    1,
  );
  // One identity whatever the order, and the tracked one shown: the scenes
  // follow a departure from one read to the next.
  const pair = [
    { ...twice, duty: '111-3', trip: 7, delay: null },
    { ...twice, duty: '111-3', trip: 9, delay: 60 },
  ];
  const [one] = runs(pair);
  assert.deepEqual([one.realtime, one.tripId], [true, `7_${NOW / 1000 + 300}`]);
  assert.deepEqual(runs(pair.toReversed()), [one]);
  assert.equal(runs([twice, twice]).length, 2);
  // Nothing says which vehicle: both are shown.
  assert.equal(
    runs([
      { ...twice, duty: null },
      { ...twice, duty: null },
    ]).length,
    2,
  );
});

test('a board that is not one is an error, never "no departure"', async () => {
  const bad = [
    '<html>maintenance</html>',
    '{"lastUpdate":"2026-',
    '[]',
    'null',
    { lastUpdate: iso(NOW) },
    { departures: [] },
    { lastUpdate: 'soon', departures: [] },
    { lastUpdate: 1_798_642_800, departures: [] },
    { lastUpdate: iso(NOW), departures: [{ route: 'x' }, null] },
    { lastUpdate: iso(NOW), departures: [{ ...entry(NOW, { minutes: 5 }), theoreticalTime: '' }] },
  ];
  for (const body of bad) {
    clearRealtimeCache();
    stubFetch({ [BOARD]: { status: 200, body } });
    await assert.rejects(read(), refusal(/unreadable/), JSON.stringify(body));
  }
});

test('one unreadable entry does not hide the others', () => {
  const payload = board(NOW, [{ minutes: 5 }]);
  payload.departures.unshift(null, { routeShortName: '8' });
  assert.equal(parseBoard(payload, '2101', NOW).runs.length, 1);
});

test('an empty body: the source does not know the stop', async () => {
  stubFetch({ [BOARD]: { status: 200, body: '' } });
  await assert.rejects(read(), refusal(/no departure board for stop 2101/));
});

test('a board nobody updates: unknown, with or without departures', () => {
  const at = (age, departures = []) => runs(departures, { age });
  assert.deepEqual(at(DEAD_BOARD_SECONDS), []);
  // Empty for hours: a stop without any run today, or a source stopped.
  assert.throws(
    () => at(DEAD_BOARD_SECONDS + 1),
    refusal(/Nothing announced .* since 30 Dec 2026, 15:49 \(Gdańsk time\)/),
  );
  assert.throws(
    () => at(13 * 3600),
    refusal(/since 30 Dec 2026, 03:00 .*: the stop is not served right now/),
  );
  assert.throws(
    () => at(DEAD_BOARD_SECONDS + 1, [{ minutes: 5 }]),
    refusal(/has not been updated since 30 Dec 2026, 15:49/),
  );
  assert.deepEqual(at(-FUTURE_SECONDS), []);
  assert.throws(() => at(-FUTURE_SECONDS - 1), refusal(/dated in the future/));
});

test('the clock of the server decides, not the one of the home', async () => {
  stubFetch({
    [BOARD]: {
      status: 200,
      body: board(NOW, [{ minutes: 5.5 }]),
      headers: { Date: new Date(NOW).toUTCString() },
    },
  });
  // A home two hours ahead: the board is neither dead nor empty.
  const [departure] = await read(STOP, { now: NOW + 2 * 3600_000 });
  assert.equal(departure.minutes, 5);
  // Without that header, ours.
  clearRealtimeCache();
  stubFetch({ [BOARD]: board(NOW, [{ minutes: 5.5 }]) });
  await assert.rejects(
    read(STOP, { now: NOW + 2 * 3600_000 }),
    refusal(/updated since 30 Dec 2026, 15:59/),
  );
});

test('two devices on one stop share a read, and its countdown keeps running', async () => {
  const calls = stubFetch({
    [BOARD]: board(NOW, [{ minutes: 5.5 }, { minutes: 7.5, route: '9' }]),
  });
  const [all, nine] = await Promise.all([read(), read({ id: '2101', routes: ['9'] })]);
  assert.equal(calls.length, 1);
  assert.equal(all.length, 2);
  assert.deepEqual(
    nine.map(({ route }) => route),
    ['9'],
  );
  const later = await read(STOP, { mono: 40_000 });
  assert.equal(calls.length, 1);
  assert.equal(later[0].minutes, 4);
  // Another stop is another board.
  await read({ id: '2102', routes: [] });
  assert.equal(calls.length, 2);
});

test('a tick may come a tenth of the interval early, five seconds at most', () => {
  assert.equal(readFloorMs(200), 180);
  assert.equal(readFloorMs(60_000), 55_000);
  assert.equal(readFloorMs(300_000), 295_000);
});

test('a board lasts a little less than the interval, and never over a minute', async () => {
  const every = (seconds) => boardMaxAgeMs(normalizeConfig({ departures_poll_frequency: seconds }));
  assert.equal(every(60), readFloorMs(60_000) - 1_000);
  assert.equal(every(30), readFloorMs(BOARD_REBUILD_MS) - 1_000);
  assert.equal(every(3600), every(60));
  const calls = stubFetch({ [BOARD]: board(NOW, []) });
  await read(STOP, { mono: 0 });
  await read(STOP, { mono: every(60) - 1 });
  assert.equal(calls.length, 1);
  await read(STOP, { mono: every(60) });
  assert.equal(calls.length, 2);
});

test('a refusal says what happened', async () => {
  const next = () => {
    clearRealtimeCache();
    return read();
  };
  stubFetch({ [BOARD]: { status: 403, body: 'x'.repeat(100_000) } });
  await assert.rejects(next(), refusal(/HTTP 403/));
  stubFetch({ [BOARD]: { status: 429, body: '' } });
  await assert.rejects(next(), refusal(/limit the requests/));
  stubFetch({ [BOARD]: { status: 404, body: '' } });
  await assert.rejects(next(), refusal(/no longer publish/));
  await assert.rejects(next(), refusal(/no longer publish.* tries again by itself\.$/));
  stubFetch({});
  await assert.rejects(next(), refusal(/do not answer right now/));
  await assert.rejects(next(), refusal(/did not answer well lately.* tries again by itself\.$/));
  stubFetch({ [BOARD]: board(NOW, [{ minutes: 5 }]) });
  assert.equal((await next()).length, 1);
});

test('a failure stands as long as a board would, for its stop only', async () => {
  const lasts = boardMaxAgeMs(config);
  for (const body of ['<html>maintenance</html>', board(NOW, [], { age: 13 * 3600 })]) {
    clearRealtimeCache();
    const calls = stubFetch({
      [`${BOARD}2101`]: { status: 200, body },
      [`${BOARD}2102`]: board(NOW, []),
    });
    await assert.rejects(read(STOP, { mono: 0 }), RealtimeApiError);
    await assert.rejects(read(STOP, { mono: lasts - 1 }), RealtimeApiError);
    assert.equal(calls.length, 1);
    assert.deepEqual(await read({ id: '2102', routes: [] }), []);
    await assert.rejects(read(STOP, { mono: lasts }), RealtimeApiError);
    assert.equal(calls.length, 3);
  }
  // A configuration change drops the failure of a read still on its way.
  clearRealtimeCache();
  const calls = stubFetch({ [BOARD]: 'x' });
  const pending = read();
  clearRealtimeCache();
  await assert.rejects(pending);
  await assert.rejects(read());
  assert.equal(calls.length, 2);
});

test('a stop that fails pauses alone; a 429 pauses them all', async () => {
  const other = { id: '2102', routes: [] };
  stubFetch({
    [`${BOARD}2101`]: { status: 500, body: '' },
    [`${BOARD}2102`]: board(NOW, []),
  });
  await assert.rejects(read());
  assert.deepEqual(await read(other), []);
  // The good answer of another stop does not lift the pause.
  assert.ok(pausedFor(NETWORK.departures.urlOf('2101'), '2101') > 0);
  clearRealtimeCache();
  const calls = stubFetch({ [BOARD]: { status: 429, body: '' } });
  await assert.rejects(read());
  await assert.rejects(read(other), refusal(/tries again by itself/));
  assert.equal(calls.length, 1);
});

test('a read finishing after a configuration change is not kept', async () => {
  const calls = stubFetch({ [BOARD]: board(NOW, []) });
  const pending = read();
  clearRealtimeCache();
  await pending;
  await read();
  assert.equal(calls.length, 2);
});

// --- The dates the terms ask for -------------------------------------------------

test('every reading carries the dates of its data', async () => {
  stubFetch({ [BOARD]: board(NOW, [], { age: 60 }) });
  const dates = { producedAt: NOW - 60_000, collectedAt: NOW };
  assert.deepEqual(datesOf(await read()), dates);
  assert.deepEqual(lastDates(), dates);
  // In the time of Gdańsk, whatever the one of the container.
  assert.equal(dateTime(NOW).fr, '30/12/2026 16:00');
  assert.match(dateTime(NOW).en, /^30 Dec 2026, 16:00$/);
  const { en, fr } = attribution(dates);
  assert.equal(
    en,
    'Source: Zarząd Transportu Miejskiego w Gdańsku (http://www.ztm.gda.pl/otwarty_ztm), data produced 30 Dec 2026, 15:59, collected 30 Dec 2026, 16:00.',
  );
  assert.match(fr, /données produites le 30\/12\/2026 15:59, relevées le 30\/12\/2026 16:00\.$/);
  assert.deepEqual(shortAttribution(dates), {
    en: 'Source: Zarząd Transportu Miejskiego w Gdańsku, 30/12 15:59, read 16:00',
    fr: 'Source : Zarząd Transportu Miejskiego w Gdańsku, 30/12 15:59, lu 16:00',
  });
  assert.match(attribution(null).fr, /^Source : Zarząd .*\)\.$/);
});

test('the status line follows the dates at the first read, then hourly', () => {
  let told = 0;
  setDatesListener(() => (told += 1));
  const dates = { producedAt: NOW, collectedAt: NOW };
  noteDates(dates, 1000);
  noteDates(dates, 1000 + DATES_REFRESH_MS - 1);
  assert.equal(told, 1);
  noteDates(dates, 1000 + DATES_REFRESH_MS);
  assert.equal(told, 2);
  clearDates();
  noteDates(dates, 1001 + DATES_REFRESH_MS);
  assert.equal(told, 3);
});
