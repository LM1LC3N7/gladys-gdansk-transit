// -----------------------------------------------------------------------------
// What the devices show when the sources go wrong: one that keeps failing
// leaves 999 and "no data" on screen, not the last values.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { BOARD, board, world } from './helpers/fixtures.js';
import { normalizeConfig } from '../src/config.js';
import { pollDevice } from '../src/devices/index.js';
import { clearPollSchedule } from '../src/devices/pollSchedule.js';
import { clearStateCache } from '../src/devices/stateCache.js';
import { clearReadings } from '../src/devices/readings.js';
import {
  clearOutages,
  LONG_FAILURE_MS,
  OUTAGE_AFTER_MS,
  outageOf,
  recordReadFailure,
  recordReadSuccess,
  setOutageListener,
} from '../src/devices/outage.js';
import { PublishError } from '../src/devices/publish.js';
import { createStopBlueprint, NO_DATA_SUMMARY, NO_DEPARTURE_MINUTES } from '../src/devices/stop.js';
import { clearSceneMemory } from '../src/scenes/triggers.js';
import { clearRealtimeCache } from '../src/api/realtime.js';

import { clearPauses } from '../src/api/http.js';
import { attribution, clearDates, lastDates } from '../src/api/openData.js';
import { describeStatus } from '../src/status.js';

const STOP_ID = 'transit-stop:2101';
const OTHER_ID = 'transit-stop:2102';

const config = normalizeConfig({
  stops: '2101, 2102',
  language: 'fr',
  max_departures: 2,
  watch_messages: false,
});

function createdGladys() {
  const gladys = createFakeGladys();
  gladys.devices = ['2101', '2102'].map((code) => ({
    external_id: `transit-stop:${code}`,
    name: code,
    params: [
      { name: 'stop_code', value: code },
      { name: 'routes', value: '' },
    ],
  }));
  return gladys;
}

const lastText = (gladys, feature) =>
  gladys.published.filter((entry) => entry.featureExternalId === feature).at(-1)?.text;
const lastState = (gladys, feature) =>
  gladys.published.filter((entry) => entry.featureExternalId === feature).at(-1)?.state;

const MINUTE = 60_000;
/** The failures, a minute apart, that make an outage: the last one is 3 minutes after the first. */
const OUTAGE_POLLS = 4;
/** The monotonic clock, which moves by a minute at each poll. */
let polls = 0;
const realNow = performance.now.bind(performance);

/** Poll a device a minute later, its interval elapsed. */
async function poll(gladys, externalId) {
  polls += 1;
  clearPollSchedule();
  return pollDevice(gladys, { external_id: externalId }, config).then(
    () => 'ok',
    (err) => err,
  );
}

beforeEach(() => {
  clearPollSchedule();
  clearStateCache();
  clearReadings();
  clearSceneMemory();
  clearRealtimeCache();
  clearDates();
  clearOutages();
  setOutageListener(null);
  mock.method(performance, 'now', () => realNow() + polls * MINUTE);
});
afterEach(() => {
  mock.restoreAll();
  restoreFetch();
  setOutageListener(null);
});

// --- I2: a source that keeps failing -------------------------------------------

test('an outage takes three failures in a row, and three minutes since the first', () => {
  const failure = (key, now) => recordReadFailure(key, null, now);
  const no = { entered: false, inOutage: false, long: false };
  // Every 30 seconds: a hole of a minute and a half is not one.
  for (let now = 0; now < 180_000; now += 30_000) assert.deepEqual(failure('a', now), no);
  assert.deepEqual(failure('a', 180_000), { entered: true, inOutage: true, long: false });
  const later = { entered: false, inOutage: true };
  assert.deepEqual(failure('a', LONG_FAILURE_MS - 1), { ...later, long: false });
  assert.deepEqual(failure('a', LONG_FAILURE_MS), { ...later, long: true });

  // Two failures are not one, however far apart: the third is.
  failure('b', 0);
  assert.deepEqual(failure('b', LONG_FAILURE_MS), no);
  assert.equal(failure('b', LONG_FAILURE_MS + 1).entered, true);

  // A tick may be a little early, and a good read starts the count again.
  for (const now of [0, 1]) failure('c', now);
  assert.equal(failure('c', OUTAGE_AFTER_MS - 1).inOutage, false);
  assert.equal(recordReadSuccess('c'), false);
  for (const now of [0, 1]) failure('c', OUTAGE_AFTER_MS + now);
  assert.equal(failure('c', 2 * OUTAGE_AFTER_MS - 1).inOutage, false);
  assert.equal(failure('c', 2 * OUTAGE_AFTER_MS).entered, true);
  assert.equal(recordReadSuccess('c'), true);
});

const DOWN = { [BOARD]: { status: 503, body: 'down' } };

test('a stop whose board keeps failing shows 999, no route and "no data", then recovers', async () => {
  const gladys = createdGladys();
  let reports = 0;
  setOutageListener(() => {
    reports += 1;
  });
  const up = world(Date.now(), { 2101: [{ minutes: 2.5 }], 2102: [] });
  stubFetch(up);
  assert.equal(await poll(gladys, OTHER_ID), 'ok');
  assert.equal(await poll(gladys, STOP_ID), 'ok');
  assert.equal(lastState(gladys, `${STOP_ID}:departure_1`), 2);
  assert.equal(lastText(gladys, `${STOP_ID}:departure_1_route`), '8');

  restoreFetch();
  const calls = stubFetch(DOWN);
  clearRealtimeCache();
  // Two minutes: the last values stand (one timeout must not blank a board).
  for (let i = 1; i < OUTAGE_POLLS; i += 1) await poll(gladys, STOP_ID);
  assert.equal(lastState(gladys, `${STOP_ID}:departure_1`), 2);
  assert.equal(reports, 0);
  // Three: unknown everywhere, and the status line told.
  clearRealtimeCache();
  const err = await poll(gladys, STOP_ID);
  assert.ok(err instanceof Error);
  assert.equal(calls.length, 3, 'the paused stop is not asked each time');
  assert.equal(lastState(gladys, `${STOP_ID}:departure_1`), NO_DEPARTURE_MINUTES);
  assert.equal(lastState(gladys, `${STOP_ID}:departure_2`), NO_DEPARTURE_MINUTES);
  assert.equal(lastText(gladys, `${STOP_ID}:departure_1_route`), '');
  assert.match(
    lastText(gladys, `${STOP_ID}:departures`),
    /^Les données ouvertes .* ont répondu par une erreur \(HTTP 503\)/,
  );
  assert.equal(reports, 1);
  // Paused now: the text and the status line follow.
  await poll(gladys, STOP_ID);
  assert.match(
    lastText(gladys, `${STOP_ID}:departures`),
    /^Les données ouvertes .* ont mal répondu/,
  );
  assert.equal(reports, 2);
  const published = gladys.published.length;
  await poll(gladys, STOP_ID);
  assert.equal(gladys.published.length, published, 'the same unknown states are not sent again');
  assert.equal(reports, 2);

  // The status line names it, and still attributes what the other shows (M4).
  const status = describeStatus(gladys, config);
  assert.equal(status.connected, true, 'the other stop still shows its values');
  assert.match(status.message.fr, /L’intégration réessaie seule/);
  assert.match(status.message.fr, /1 appareil/);
  assert.match(status.message.en, /1 device\(s\) show/);
  assert.ok(status.message.en.endsWith(attribution(lastDates()).en), status.message.en);
  assert.ok(status.message.fr.endsWith(attribution(lastDates()).fr), status.message.fr);
  assert.match(status.message.fr, /données produites le .* relevées le /);

  // Back: real values again, and the status line told.
  restoreFetch();
  stubFetch(up);
  clearPauses();
  clearRealtimeCache();
  assert.equal(await poll(gladys, STOP_ID), 'ok');
  assert.equal(lastState(gladys, `${STOP_ID}:departure_1`), 2);
  assert.equal(reports, 3);
  assert.doesNotMatch(describeStatus(gladys, config).message.fr, /réessaie seule/);
});

test('every created device in outage: the integration is not "connected"', async () => {
  const gladys = createdGladys();
  stubFetch(DOWN);
  for (let i = 0; i < OUTAGE_POLLS; i += 1) {
    await poll(gladys, STOP_ID);
    await poll(gladys, OTHER_ID);
  }
  const status = describeStatus(gladys, config);
  assert.equal(status.connected, false);
  assert.match(status.message.en, /Every device shows/);
});

test('a stop not served today says so, never "no departure"', async () => {
  const gladys = createdGladys();
  // The board of the night before, empty.
  const old = board(Date.now(), [], { age: 13 * 3600 });
  stubFetch({ [BOARD]: old });
  for (let i = 0; i < OUTAGE_POLLS; i += 1) {
    assert.ok((await poll(gladys, STOP_ID)) instanceof Error);
  }
  assert.match(lastText(gladys, `${STOP_ID}:departures`), /n’est pas desservi en ce moment/);
  assert.equal(lastState(gladys, `${STOP_ID}:departure_1`), NO_DEPARTURE_MINUTES);
  // The stop next to it answers: only this one is in outage.
  stubFetch(world(Date.now(), { 2102: [] }));
  assert.equal(await poll(gladys, OTHER_ID), 'ok');
  assert.equal(lastText(gladys, `${OTHER_ID}:departures`), 'Aucun passage dans les 30 min');
  assert.equal(describeStatus(gladys, config).connected, true);
});

test('the cause on screen is the present one, and says no duration that would freeze', async () => {
  const gladys = createdGladys();
  let reports = 0;
  setOutageListener(() => {
    reports += 1;
  });
  const summary = () => lastText(gladys, `${STOP_ID}:departures`);
  const fail = async (routes) => {
    stubFetch(routes);
    clearRealtimeCache();
    assert.ok((await poll(gladys, STOP_ID)) instanceof Error);
  };
  // The same board, never updated, read again as it gets older.
  const now = Date.now();
  const old = (age) => ({ [BOARD]: board(now, [], { age }) });
  for (let i = 0; i < OUTAGE_POLLS; i += 1) await fail(old(780));
  const first = summary();
  assert.match(first, /^Rien d’annoncé à l’arrêt 2101 depuis le \d\d\/\d\d\/\d{4} \d\d:\d\d /);
  assert.doesNotMatch(first, /\d (min|h)\b/);
  assert.equal(reports, 1);
  // The source moves on, then fails in another way: the text and the status
  // line follow.
  await fail(old(700));
  await fail({ [BOARD]: { status: 503, body: '' } });
  assert.match(summary(), /HTTP 503/);
  assert.match(describeStatus(gladys, config).message.fr, /HTTP 503/);
  assert.ok(reports >= 2, `${reports}`);
  assert.equal(lastState(gladys, `${STOP_ID}:departure_1`), NO_DEPARTURE_MINUTES);
});

test('an error without an explanation shows the plain "no data"', () => {
  const states = createStopBlueprint({ id: '2101', routes: [], name: null }).outageStates(
    createdGladys(),
    config,
    new Error('boom'),
  );
  assert.equal(states[0].text, NO_DATA_SUMMARY.fr);
});

// --- The scenes and the other devices, across a failure -------------------------

/** The source with one vehicle at the stop, this many minutes away. */
const START = Date.now();
const busIn = (minutes) =>
  world(START, { 2101: [{ minutes: 5, delay: Math.round((minutes - 5) * 60) }] });
const FAILING = DOWN;

/** Poll the stop a minute later, its source asked again. */
async function read(gladys, routes) {
  clearRealtimeCache();
  stubFetch(routes);
  return poll(gladys, STOP_ID);
}

const thresholdsOf = (gladys) =>
  gladys.sceneEvents
    .filter(({ data }) => data.tracking !== 'all')
    .map(({ data }) => data.threshold);

test('a hole of 5 minutes loses no approach, a longer one announces none late', async () => {
  for (const [failures, expected] of [
    [3, ['5', '10', '3']],
    [5, ['5', '10', '3']],
    [6, ['3']],
  ]) {
    clearSceneMemory();
    clearOutages();
    const gladys = createdGladys();
    // Due in 12 minutes, then 4 after the hole: 10 and 5 are crossed in it.
    assert.equal(await read(gladys, busIn(12.5)), 'ok');
    for (let i = 0; i < failures; i += 1) await read(gladys, FAILING);
    assert.equal(await read(gladys, busIn(4.5)), 'ok');
    await read(gladys, busIn(3.5));
    await read(gladys, busIn(3.5));
    assert.deepEqual(thresholdsOf(gladys), expected, `${failures} failures`);
  }
});

test('a vehicle gone during a failure is not announced when the source is back', async () => {
  const gladys = createdGladys();
  for (const failures of [1, 3]) {
    clearSceneMemory();
    clearOutages();
    await read(gladys, busIn(3.5));
    for (let i = 0; i < failures; i += 1) await read(gladys, FAILING);
    assert.equal(await read(gladys, busIn(-0.2)), 'ok');
    assert.deepEqual(thresholdsOf(gladys), [], `${failures} failures`);
  }

  // Seen again since the failure: its marks were crossed between two good reads.
  clearSceneMemory();
  await read(gladys, busIn(3.5));
  await read(gladys, FAILING);
  await read(gladys, busIn(3.5));
  await read(gladys, busIn(-0.2));
  assert.deepEqual(thresholdsOf(gladys), ['1', '2']);
});

test('Gladys refusing the states is no outage of the source', async () => {
  const gladys = createdGladys();
  const accept = gladys.publishStates;
  const refuse = async () => {
    throw new Error('Gladys is restarting');
  };
  gladys.publishStates = refuse;
  for (let i = 0; i < OUTAGE_POLLS + 1; i += 1) {
    const err = await read(gladys, busIn(12.5));
    assert.ok(err instanceof PublishError);
    assert.equal(err.message, 'Gladys is restarting');
  }
  const key = STOP_ID;
  assert.deepEqual(outageOf([key]).keys, []);
  // The source fails: its outage, whatever Gladys does, and over at the first good read.
  for (let i = 0; i < OUTAGE_POLLS; i += 1) {
    assert.ok(!((await read(gladys, FAILING)) instanceof PublishError));
  }
  assert.deepEqual(outageOf([key]).keys, [key]);
  assert.ok((await read(gladys, busIn(12.5))) instanceof PublishError);
  assert.deepEqual(outageOf([key]).keys, []);
  gladys.publishStates = accept;
  assert.equal(await read(gladys, busIn(12.5)), 'ok');
});

test('one stop in error: the other one reads, and starts its scenes', async () => {
  const other = 'NOWHERE1';
  const gladys = createdGladys();
  gladys.devices.push({
    external_id: `transit-stop:${other}`,
    name: 'Unknown stop',
    params: [
      { name: 'stop_code', value: other },
      { name: 'routes', value: '' },
    ],
  });
  for (const minutes of [12.5, 11.5, 10.5, 9.5, 8.5, 7.5]) {
    assert.equal(await read(gladys, busIn(minutes)), 'ok');
    assert.ok((await poll(gladys, `transit-stop:${other}`)) instanceof Error);
  }
  assert.deepEqual(thresholdsOf(gladys), ['10']);
  assert.deepEqual(outageOf([STOP_ID, `transit-stop:${other}`]).keys, [`transit-stop:${other}`]);
  assert.equal(describeStatus(gladys, config).connected, true);
});
