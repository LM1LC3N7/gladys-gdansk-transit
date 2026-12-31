// -----------------------------------------------------------------------------
// Scene triggers (computed from one poll to the next) and scene actions.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { GladysApiError } from '@gladysassistant/integration-sdk';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { BOARD, board, world } from './helpers/fixtures.js';
import { normalizeConfig } from '../src/config.js';
import { pollDevice } from '../src/devices/index.js';
import { clearPollSchedule } from '../src/devices/pollSchedule.js';
import { clearStateCache } from '../src/devices/stateCache.js';
import { clearReadings } from '../src/devices/readings.js';
import {
  clearSceneMemory,
  departureCrossings,
  FORGET_RUN_MS,
  forgetSceneReading,
  publishSceneEvents,
  SCENE_TRIGGERS,
} from '../src/scenes/triggers.js';
import { SCENE_ACTIONS } from '../src/scenes/actions.js';
import { createStopBlueprint } from '../src/devices/stop.js';
import {
  clearRealtimeCache,
  DEAD_PREDICTION_SECONDS,
  MAX_DELAY_SECONDS,
} from '../src/api/realtime.js';

const config = normalizeConfig({ stops: '2101', language: 'fr' });

// The polls of a test share one origin: the same run read a second later would have
// another scheduled time, hence another id.
let origin = 0;

beforeEach(() => {
  origin = Date.now();
  clearPollSchedule();
  clearStateCache();
  clearReadings();
  clearSceneMemory();
  clearRealtimeCache();
});
afterEach(() => restoreFetch());

const tram = (tripId, minutes, realtime = true, route = '8') => ({
  tripId,
  route,
  minutes,
  realtime,
});

/** Follow the reads of a stop: the crossings of each, as "live:5". */
function follower() {
  const known = new Map();
  return (departures, now = 0) =>
    departureCrossings(known, departures, now).map(
      ({ tracking, threshold }) => `${tracking}:${threshold}`,
    );
}
const live = (crossings) => crossings.filter((crossing) => crossing.startsWith('live:'));

test('a vehicle is followed by its trip: every mark it crosses fires, once per scope', () => {
  let read = follower();
  assert.deepEqual(read([tram('A', 11)]), []);
  assert.deepEqual(read([tram('A', 4)]), ['live:5', 'all:5', 'live:10', 'all:10']);
  // The next one taking the place of the one that left is not a crossing.
  assert.deepEqual(read([tram('B', 9)]), []);
  // One appearing on the board did not approach, nor did the run of tomorrow
  // (another id, src/api/realtime.js).
  read = follower();
  assert.deepEqual(read([tram('1_A', 11)]), []);
  assert.deepEqual(read([tram('1_A', 11), tram('2_A', 2)]), []);
  assert.deepEqual(read([tram('2_A', 1)]), ['live:1', 'all:1']);
});

test('an estimate that swings fires each mark once per run', () => {
  const read = follower();
  const fired = [16, 15, 16, 14, 25, 15, 6, 5, 6, 5].flatMap((minutes) =>
    live(read([tram('A', minutes)])),
  );
  assert.deepEqual(fired, ['live:15', 'live:10', 'live:5']);
  // Still true after a gap on the board, not for another run.
  assert.deepEqual(read([tram('B', 16)]), []);
  assert.deepEqual(read([tram('A', 16), tram('B', 15)]), ['live:15', 'all:15']);
  assert.deepEqual(read([tram('A', 15), tram('B', 15)]), []);
});

test('a run not listed for three hours is forgotten', () => {
  const known = new Map();
  departureCrossings(known, [tram('A', 16)], 0);
  departureCrossings(known, [tram('B', 16)], FORGET_RUN_MS);
  assert.deepEqual([...known.keys()], ['A', 'B']);
  departureCrossings(known, [tram('B', 14)], FORGET_RUN_MS + 1);
  assert.deepEqual([...known.keys()], ['B']);
  // Listed again since: known three hours more.
  departureCrossings(known, [], 2 * FORGET_RUN_MS + 1);
  assert.deepEqual([...known.keys()], ['B']);
});

test('a scheduled countdown down to 0, then the bus tracked 43 min away', () => {
  // Line 110 at Astronautów 02 on 2026-12-30.
  const read = follower();
  const scheduled = [12, 8, 4, 2, 0].flatMap((minutes) => read([tram('A', minutes, false)]));
  assert.deepEqual(scheduled, ['all:10', 'all:5', 'all:2', 'all:3', 'all:1']);
  assert.deepEqual(read([tram('A', 43)]), []);
  // The scenes that count both had their event; the others get the real one.
  const tracked = [14, 9, 4].flatMap((minutes) => read([tram('A', minutes)]));
  assert.deepEqual(tracked, ['live:15', 'all:15', 'live:10', 'live:5']);
});

test('a run tracked only when it is near still starts its scene', () => {
  const read = follower();
  assert.deepEqual(read([tram('A', 6, false)]), []);
  assert.deepEqual(read([tram('A', 4, false)]), ['all:5']);
  assert.deepEqual(read([tram('A', 3)]), ['live:3', 'all:3', 'live:5']);
});

test('a run whose tracking stops fires nothing on its scheduled time', () => {
  const read = follower();
  read([tram('A', 75)]);
  assert.deepEqual(read([tram('A', 14, false)]), []);
  assert.deepEqual(read([tram('A', 4, false)]), []);
  assert.deepEqual(live(read([tram('A', 60)])), []);
  assert.deepEqual(live(read([tram('A', 14)])), ['live:15']);
});

const STOP_DEVICE = { external_id: 'transit-stop:2101' };
const sent = (gladys) => gladys.sceneEvents.map(({ data }) => `${data.tracking}:${data.threshold}`);

/** Poll the stop on a board written now. */
async function poll(gladys, departures, cfg = config) {
  restoreFetch();
  clearPollSchedule();
  clearRealtimeCache();
  const payload = world(origin, { 2101: departures });
  stubFetch(payload);
  await pollDevice(gladys, STOP_DEVICE, cfg);
}

test('no scene when a real delay, or a prediction, passes what is believed', async () => {
  // [scheduled in, delay, age of the prediction], then the same run after.
  for (const [before, after] of [
    [
      { minutes: 15.5, delay: MAX_DELAY_SECONDS - 10 },
      { minutes: 14.5, delay: MAX_DELAY_SECONDS + 10 },
    ],
    [
      { minutes: 6.5, delay: 540, refreshed: DEAD_PREDICTION_SECONDS - 10 },
      { minutes: 4.5, delay: 540, refreshed: DEAD_PREDICTION_SECONDS + 10 },
    ],
  ]) {
    clearSceneMemory();
    const gladys = createFakeGladys();
    const now = Date.now();
    const start = now + before.minutes * 60_000;
    for (const departure of [before, after]) {
      restoreFetch();
      clearPollSchedule();
      clearRealtimeCache();
      const payload = world(now, { 2101: [departure] });
      // One run: its scheduled time does not move, the clock of the server does.
      const later = start - departure.minutes * 60_000;
      const body = board(later, [departure]);
      assert.equal(Date.parse(body.departures[0].theoreticalTime), Math.floor(start / 1000) * 1000);
      stubFetch({
        ...payload,
        [BOARD]: { status: 200, body, headers: { Date: new Date(later).toUTCString() } },
      });
      await pollDevice(gladys, STOP_DEVICE, config);
    }
    assert.deepEqual(sent(gladys), []);
  }
});

test('the departure trigger carries the stop, the mark as a string, and how the time is known', async () => {
  const gladys = createFakeGladys();
  // Scheduled in 7.5 minutes; then the board says 3 minutes early.
  await poll(gladys, [{ minutes: 7.5 }]);
  await poll(gladys, [{ minutes: 7.5, delay: -180 }]);
  const data = {
    stop: 'transit-stop:2101',
    stop_name: 'Gdańsk – Brama Wyżynna 02',
    route: '8',
    threshold: '5',
    minutes: 4,
    realtime: true,
    timing: 'suivi en direct',
  };
  assert.deepEqual(
    gladys.sceneEvents,
    ['live', 'all'].map((tracking) => ({
      key: SCENE_TRIGGERS.DEPARTURE_APPROACHING,
      data: { ...data, tracking },
    })),
  );
});

test('a scheduled departure only answers the scenes that ask for it, and says so', async () => {
  const known = new Map();
  assert.deepEqual(departureCrossings(known, [tram('A', 6, false)]), []);
  const gladys = createFakeGladys();
  const blueprint = createStopBlueprint({ id: '2101', routes: [], name: null });
  const publish = (minutes, language) =>
    publishSceneEvents(gladys, blueprint, 'Arrêt', [tram('A', minutes, false)], language);
  await publish(6, 'fr');
  await publish(5, 'fr');
  await publish(3, 'en');
  assert.deepEqual(
    gladys.sceneEvents.map(({ data }) => [
      data.tracking,
      data.threshold,
      data.realtime,
      data.timing,
    ]),
    [
      ['all', '5', false, 'prévu, non suivi'],
      ['all', '3', false, 'scheduled, not tracked'],
    ],
  );
});

/** A stop read at `minutes`; `answers` fails the events of a read, or null. */
function scenesOf(answers) {
  clearSceneMemory();
  const gladys = createFakeGladys();
  const blueprint = createStopBlueprint({ id: '2101', routes: [], name: null });
  const accept = gladys.publishSceneEvent;
  /** What left for Gladys during each read, taken or not. */
  return {
    blueprint,
    async read(minutes, failure = null, more = {}) {
      const left = [];
      gladys.publishSceneEvent = async (key, data) => {
        left.push(`${data.tracking}:${data.threshold}`);
        const error = failure && (answers[failure] ?? null);
        if (error) throw error;
        return accept.call(gladys, key, data);
      };
      const departures = minutes === null ? [] : [{ ...tram('A', minutes), ...more }];
      await publishSceneEvents(gladys, blueprint, 'Arrêt', departures, 'fr');
      return live(left);
    },
  };
}
const failed = (cause) => new TypeError('fetch failed', { cause });
const coded = (code, syscall) => Object.assign(new Error(code), { code, syscall });
const ANSWERS = {
  timeout: new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
  cut: failed(coded('ECONNRESET', 'read')),
  closed: failed(coded('UND_ERR_SOCKET')),
  refused: new GladysApiError(503, 'SERVER_ERROR', 'busy'),
  unreached: failed(coded('ECONNREFUSED')),
  unrouted: failed(coded('EHOSTUNREACH', 'connect')),
  addresses: failed(new AggregateError([coded('ETIMEDOUT', 'connect')])),
};

test('an event whose answer is lost counts as sent: never the same scene twice', async () => {
  for (const lost of ['timeout', 'cut', 'closed']) {
    const { read } = scenesOf(ANSWERS);
    await read(12);
    assert.deepEqual(await read(5, lost), ['live:5', 'live:10'], lost);
    assert.deepEqual(await read(4, lost), [], lost);
    assert.deepEqual(await read(3, lost), ['live:3'], lost);
    assert.deepEqual(await read(2), ['live:2'], lost);
  }
});

test('an event Gladys did not take is tried once more, the lowest mark only', async () => {
  for (const refusal of ['refused', 'unreached', 'unrouted', 'addresses']) {
    const { read } = scenesOf(ANSWERS);
    await read(12);
    assert.deepEqual(await read(5, refusal), ['live:5', 'live:10'], refusal);
    assert.deepEqual(await read(4, refusal), ['live:5'], `${refusal}: once more, without "10"`);
    assert.deepEqual(await read(4), [], `${refusal}: not a third time`);
  }
  // A lower mark crossed since takes its place.
  let { read } = scenesOf(ANSWERS);
  await read(12);
  assert.deepEqual(await read(9, 'refused'), ['live:10']);
  assert.deepEqual(await read(0), ['live:1', 'live:2', 'live:3', 'live:5']);
  // Taken: nothing to try again. No longer true: neither.
  ({ read } = scenesOf(ANSWERS));
  await read(12);
  assert.deepEqual(await read(9), ['live:10']);
  assert.deepEqual(await read(8), []);
  ({ read } = scenesOf(ANSWERS));
  await read(12);
  await read(9, 'refused');
  assert.deepEqual(await read(11), []);
  assert.deepEqual(await read(9), []);
});

test('no late event for a vehicle that left, nor after a read without it', async () => {
  const start = async () => {
    const scenes = scenesOf(ANSWERS);
    await scenes.read(2);
    assert.deepEqual(await scenes.read(1, 'refused'), ['live:1']);
    return scenes;
  };
  let scenes = await start();
  assert.deepEqual(await scenes.read(0, null, { gone: false }), ['live:1']);
  scenes = await start();
  assert.deepEqual(await scenes.read(0, null, { gone: true }), []);
  scenes = await start();
  assert.deepEqual(await scenes.read(null), []);
  assert.deepEqual(await scenes.read(0), []);
  scenes = await start();
  forgetSceneReading(scenes.blueprint.key);
  assert.deepEqual(await scenes.read(0), []);
});

test('an outage compares nothing across the hole, and repeats nothing', async () => {
  const { blueprint, read } = scenesOf(ANSWERS);
  await read(6);
  assert.deepEqual(await read(5), ['live:5']);
  forgetSceneReading(blueprint.key);
  assert.deepEqual(await read(3), []);
  await read(6);
  assert.deepEqual(await read(3), ['live:3']);
});

test('scene action get_next_departures reads now and filters by route', async () => {
  stubFetch(
    world(Date.now(), {
      2101: [
        { minutes: 1.5, route: '9' },
        { minutes: 6.5, route: '8' },
      ],
    }),
  );
  const outputs = await SCENE_ACTIONS.get_next_departures(createFakeGladys(), {
    // "08" reads as the 8.
    fields: { stop: 'transit-stop:2101', route: '08' },
    config,
  });
  assert.deepEqual(outputs, {
    route: '8',
    minutes: 6,
    realtime: true,
    timing: 'suivi en direct',
    following_minutes: null,
    following_realtime: null,
    summary: '8 6 min',
    count: 1,
  });
});

test('scene action get_next_departures says which times are only scheduled', async () => {
  const run = async (departures, language = 'fr') => {
    clearRealtimeCache();
    stubFetch(world(Date.now(), { 2101: departures }));
    const { realtime, timing, following_realtime } = await SCENE_ACTIONS.get_next_departures(
      createFakeGladys(),
      { fields: { stop: 'transit-stop:2101' }, config: { ...config, language } },
    );
    return [realtime, timing, following_realtime];
  };
  const scheduled = { minutes: 3.5, delay: null };
  assert.deepEqual(await run([scheduled, { minutes: 9.5 }]), [false, 'prévu, non suivi', true]);
  assert.deepEqual(await run([{ minutes: 1.5 }, scheduled], 'en'), [true, 'tracked live', false]);
  assert.deepEqual(await run([]), [null, '', null]);
});
