// -----------------------------------------------------------------------------
// What the devices show when the sources go wrong: one that keeps failing
// leaves 999 and "no data" on screen, not the last values.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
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
  OUTAGE_AFTER_FAILURES,
  OUTAGE_AFTER_MS,
  recordReadFailure,
  recordReadSuccess,
  setOutageListener,
} from '../src/devices/outage.js';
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

/** Poll a device as if its interval had elapsed. */
async function poll(gladys, externalId) {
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
});
afterEach(() => {
  restoreFetch();
  setOutageListener(null);
});

// --- I2: a source that keeps failing -------------------------------------------

test('an outage starts at the third failure in a row, or 5 minutes after the first', () => {
  assert.equal(OUTAGE_AFTER_FAILURES, 3);
  assert.deepEqual(recordReadFailure('a', null, 0), { entered: false, inOutage: false });
  assert.deepEqual(recordReadFailure('a', null, 1), { entered: false, inOutage: false });
  assert.deepEqual(recordReadFailure('a', null, 2), { entered: true, inOutage: true });
  assert.deepEqual(recordReadFailure('a', null, 3), { entered: false, inOutage: true });

  recordReadFailure('b', null, 0);
  assert.equal(recordReadFailure('b', null, OUTAGE_AFTER_MS - 1).entered, false);
  recordReadSuccess('b');
  recordReadFailure('b', null, OUTAGE_AFTER_MS);
  // A success in between starts the count again.
  assert.equal(recordReadFailure('b', null, OUTAGE_AFTER_MS + 1).inOutage, false);

  recordReadFailure('c', null, 0);
  assert.equal(recordReadFailure('c', null, OUTAGE_AFTER_MS).entered, true);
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
  // Two failures: the last values stand (one timeout must not blank a board).
  await poll(gladys, STOP_ID);
  await poll(gladys, STOP_ID);
  assert.equal(lastState(gladys, `${STOP_ID}:departure_1`), 2);
  assert.equal(reports, 0);
  // The third: unknown everywhere, and the status line told.
  const err = await poll(gladys, STOP_ID);
  assert.ok(err instanceof Error);
  assert.equal(calls.length, 1, 'the paused stop is not asked again');
  assert.equal(lastState(gladys, `${STOP_ID}:departure_1`), NO_DEPARTURE_MINUTES);
  assert.equal(lastState(gladys, `${STOP_ID}:departure_2`), NO_DEPARTURE_MINUTES);
  assert.equal(lastText(gladys, `${STOP_ID}:departure_1_route`), '');
  assert.match(
    lastText(gladys, `${STOP_ID}:departures`),
    /^Les données ouvertes .* ont mal répondu/,
  );
  assert.equal(reports, 1);
  const published = gladys.published.length;
  await poll(gladys, STOP_ID);
  assert.equal(gladys.published.length, published, 'the unknown states are published once');

  // The status line names it, and still attributes what the other shows (M4).
  const status = describeStatus(gladys, config);
  assert.equal(status.connected, true, 'the other stop still shows its values');
  assert.match(status.message.fr, /Prochain essai/);
  assert.match(status.message.fr, /1 appareil/);
  assert.match(status.message.en, /1 device\(s\) show/);
  assert.ok(status.message.en.endsWith(attribution(lastDates()).en), status.message.en);
  assert.ok(status.message.fr.endsWith(attribution(lastDates()).fr), status.message.fr);
  assert.match(status.message.fr, /données produites le .* relevées le /);

  // Back: real values again, and the status line told.
  restoreFetch();
  stubFetch(up);
  clearPauses();
  assert.equal(await poll(gladys, STOP_ID), 'ok');
  assert.equal(lastState(gladys, `${STOP_ID}:departure_1`), 2);
  assert.equal(reports, 2);
  assert.doesNotMatch(describeStatus(gladys, config).message.fr, /Prochain essai/);
});

test('every created device in outage: the integration is not "connected"', async () => {
  const gladys = createdGladys();
  stubFetch(DOWN);
  for (let i = 0; i < OUTAGE_AFTER_FAILURES; i += 1) {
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
  for (let i = 0; i < OUTAGE_AFTER_FAILURES; i += 1) {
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

test('an error without an explanation shows the plain "no data"', () => {
  const states = createStopBlueprint({ id: '2101', routes: [], name: null }).outageStates(
    createdGladys(),
    config,
    new Error('boom'),
  );
  assert.equal(states[0].text, NO_DATA_SUMMARY.fr);
});
