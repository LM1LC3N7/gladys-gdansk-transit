// -----------------------------------------------------------------------------
// Scene triggers (computed between two polls) and scene actions.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { world } from './helpers/fixtures.js';
import { normalizeConfig } from '../src/config.js';
import { pollDevice } from '../src/devices/index.js';
import { clearPollSchedule } from '../src/devices/pollSchedule.js';
import { clearStateCache } from '../src/devices/stateCache.js';
import { clearReadings } from '../src/devices/readings.js';
import { clearSceneMemory, departureCrossings, SCENE_TRIGGERS } from '../src/scenes/triggers.js';
import { SCENE_ACTIONS } from '../src/scenes/actions.js';
import { clearRealtimeCache } from '../src/api/realtime.js';

const config = normalizeConfig({ stops: '2101', language: 'fr' });

beforeEach(() => {
  clearPollSchedule();
  clearStateCache();
  clearReadings();
  clearSceneMemory();
  clearRealtimeCache();
});
afterEach(() => restoreFetch());

const tram = (tripId, minutes, route = '8') => ({ tripId, route, minutes });

test('a vehicle is followed by its trip: every threshold it crosses fires once', () => {
  assert.deepEqual(
    departureCrossings([tram('A', 11)], [tram('A', 4)]).map((crossing) => crossing.threshold),
    [5, 10],
  );
  // The next one taking the place of the one that left is not a crossing.
  assert.deepEqual(departureCrossings([tram('A', 1)], [tram('B', 9)]), []);
  // One appearing on the board did not approach.
  assert.deepEqual(departureCrossings([], [tram('A', 2)]), []);
  // The same run tomorrow is another departure (src/api/realtime.js).
  assert.deepEqual(departureCrossings([tram('1_A', 11)], [tram('2_A', 4)]), []);
});

test('the departure trigger carries the stop device and the threshold as a string', async () => {
  const gladys = createFakeGladys();
  // Scheduled in 7.5 minutes; then the board says 3 minutes early.
  const now = Date.now();
  stubFetch(world(now, { 2101: [{ minutes: 7.5 }] }));
  await pollDevice(gladys, { external_id: 'transit-stop:2101' }, config);
  restoreFetch();
  stubFetch(world(now, { 2101: [{ minutes: 7.5, delay: -180 }] }));
  clearPollSchedule();
  clearRealtimeCache();
  await pollDevice(gladys, { external_id: 'transit-stop:2101' }, config);

  assert.deepEqual(gladys.sceneEvents, [
    {
      key: SCENE_TRIGGERS.DEPARTURE_APPROACHING,
      data: {
        stop: 'transit-stop:2101',
        stop_name: 'Gdańsk – Brama Wyżynna 02',
        route: '8',
        threshold: '5',
        minutes: 4,
      },
    },
  ]);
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
    following_minutes: null,
    summary: '8 6 min',
    count: 1,
  });
});
