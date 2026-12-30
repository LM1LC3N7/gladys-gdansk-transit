// -----------------------------------------------------------------------------
// Devices: discovery payloads, polling, publication, manifest actions.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { BOARD, stopTimesPayload, world } from './helpers/fixtures.js';
import { GLADYS_POLL_FREQUENCIES_MS, normalizeConfig } from '../src/config.js';
import {
  ACTIONS,
  buildBlueprints,
  buildDiscoveredDevices,
  findSelectedBlueprint,
  DeviceSelectionError,
  pollDevice,
  refreshDeviceNow,
} from '../src/devices/index.js';
import { NO_DEPARTURE_MINUTES } from '../src/devices/stop.js';
import { assertCoreDevice } from './helpers/coreFeature.js';
import { clearPollSchedule } from '../src/devices/pollSchedule.js';
import { clearStateCache } from '../src/devices/stateCache.js';
import { clearPublishReports } from '../src/devices/publish.js';
import { clearReadings } from '../src/devices/readings.js';
import { clearSceneMemory } from '../src/scenes/triggers.js';
import { clearRealtimeCache } from '../src/api/realtime.js';
import { clearTransitousCache } from '../src/api/transitous.js';
import { clearSuggestions } from '../src/devices/suggestions.js';

const config = normalizeConfig({
  stops: '2101, 1016@111:Bus to work',
  max_departures: 2,
  language: 'fr',
});

/** One tram of the 8 at 2101, buses of the 111 and the 154 at 1016. */
function routes(extra = {}) {
  return {
    ...world(Date.now(), {
      2101: [{ minutes: 3.1 }],
      1016: [
        { minutes: 5.5, route: '111', headsign: 'Plac Solidarności' },
        { minutes: 8.5, route: '154', headsign: 'Jana z Kolna' },
      ],
    }),
    '/v5/stoptimes': stopTimesPayload(Date.now(), [{ minutes: 3 }]),
    ...extra,
  };
}

beforeEach(() => {
  clearPollSchedule();
  clearStateCache();
  clearPublishReports();
  clearReadings();
  clearSceneMemory();
  clearRealtimeCache();
  clearTransitousCache();
  clearSuggestions();
});
afterEach(() => restoreFetch());

test('one device per watched stop, and one for the messages', () => {
  const gladys = createFakeGladys();
  const devices = buildDiscoveredDevices(gladys, config);
  assert.deepEqual(
    devices.map((device) => device.name),
    ['Gdańsk – Brama Wyżynna 02', 'Bus to work', 'Gdańsk – Messages du réseau'],
  );
  assert.deepEqual(
    devices.map((device) => device.external_id),
    ['transit-stop:2101', 'transit-stop:1016@111', 'transit-messages:network'],
  );
  const off = normalizeConfig({ ...config, watch_messages: false });
  assert.equal(buildDiscoveredDevices(gladys, off).length, 2);
  // A stop the table does not know keeps its code in its name.
  const [unknown] = buildDiscoveredDevices(gladys, normalizeConfig({ stops: '99999' }));
  assert.equal(unknown.name, 'Gdańsk – stop 99999');
});

test('every discovery payload is one the core accepts', () => {
  const gladys = createFakeGladys();
  for (const device of buildDiscoveredDevices(gladys, config)) {
    assert.ok(GLADYS_POLL_FREQUENCIES_MS.includes(device.poll_frequency), device.name);
    assert.equal(device.should_poll, true, `${device.name} must be scheduled by the core`);
    const ids = new Set();
    for (const feature of device.features) {
      // t_device_feature.min / max are NOT NULL in the core.
      assert.equal(typeof feature.min, 'number', `${feature.name} needs a min`);
      assert.equal(typeof feature.max, 'number', `${feature.name} needs a max`);
      assert.equal(feature.read_only, true);
      assert.ok(!ids.has(feature.external_id), `duplicate feature ${feature.external_id}`);
      ids.add(feature.external_id);
    }
  }
  // 2 departures x (minutes + route) + summary.
  assert.equal(buildDiscoveredDevices(gladys, config)[0].features.length, 5);
});

test('every feature of every device kind has a numeric min and max and the other core fields', () => {
  const gladys = createFakeGladys();
  let features = 0;
  for (const language of ['en', 'fr']) {
    for (let max = 1; max <= 5; max += 1) {
      const cfg = normalizeConfig({ ...config, max_departures: max, language });
      for (const device of buildDiscoveredDevices(gladys, cfg)) {
        features += assertCoreDevice(device, `${device.name} ${max} ${language}`);
      }
    }
  }
  // Per language and per max = 1..5: two stops of 2 x max + 1 features, and
  // the four of the messages.
  assert.equal(features, 2 * (2 * (3 + 5 + 7 + 9 + 11) + 5 * 4));
});

test('feature names follow the configured language', () => {
  const gladys = createFakeGladys();
  const [stop] = buildDiscoveredDevices(gladys, normalizeConfig({ ...config, language: 'en' }));
  assert.equal(stop.features[0].name, 'Next departure');
  const [arret] = buildDiscoveredDevices(gladys, config);
  assert.equal(arret.features[0].name, 'Prochain passage');
});

test('polling a stop publishes the board, and the sentinel for missing departures', async () => {
  stubFetch(routes());
  const gladys = createFakeGladys();
  await pollDevice(gladys, { external_id: 'transit-stop:2101' }, config);

  const byFeature = Object.fromEntries(
    gladys.published.map((state) => [state.featureExternalId, state.state ?? state.text]),
  );
  assert.equal(byFeature['transit-stop:2101:departure_1'], 3);
  assert.equal(byFeature['transit-stop:2101:departure_1_route'], '8');
  assert.equal(byFeature['transit-stop:2101:departure_2'], NO_DEPARTURE_MINUTES);
  assert.equal(byFeature['transit-stop:2101:departure_2_route'], '');
  assert.equal(byFeature['transit-stop:2101:departures'], '8 3 min');
});

test('the ticks inside the refresh interval do not read the API again', async () => {
  const calls = stubFetch(routes());
  const gladys = createFakeGladys();
  await pollDevice(gladys, { external_id: 'transit-stop:2101' }, config);
  await pollDevice(gladys, { external_id: 'transit-stop:2101' }, config);
  const reads = () => calls.filter((call) => call.url.includes(BOARD)).length;
  assert.equal(reads(), 1);

  // A device just created is read right away, whole.
  clearRealtimeCache();
  const before = gladys.published.length;
  await refreshDeviceNow(gladys, { external_id: 'transit-stop:2101' }, config);
  assert.equal(reads(), 2);
  assert.equal(gladys.published.length - before, 5);
});

test('unchanged values are not published twice', async () => {
  stubFetch(routes());
  const gladys = createFakeGladys();
  await pollDevice(gladys, { external_id: 'transit-stop:1016@111' }, config);
  clearPollSchedule();
  clearRealtimeCache();
  const before = gladys.published.length;
  await pollDevice(gladys, { external_id: 'transit-stop:1016@111' }, config);
  assert.equal(gladys.published.length, before);
});

test('a device removed from the configuration is ignored', async () => {
  const calls = stubFetch({});
  await pollDevice(createFakeGladys(), { external_id: 'transit-stop:00000' }, config);
  assert.equal(calls.length, 0);
});

test('a filtered stop reads the real time, its filter on the route', async () => {
  const calls = stubFetch(routes());
  const gladys = createFakeGladys();
  const platform = normalizeConfig({ stops: '1016@111' });
  const [blueprint] = buildBlueprints(gladys, platform);
  assert.equal(blueprint.pollIntervalMs(platform), 60_000);
  const board = await blueprint.read(platform);
  // The 154 calls at the same stop: the filter keeps the 111 only.
  assert.deepEqual(
    board.map((departure) => [departure.route, departure.realtime]),
    [['111', true]],
  );
  assert.ok(calls.every((call) => !call.url.includes('/v5/stoptimes')));
});

test('a stop code missing from the stop table says so', async () => {
  const unknown = normalizeConfig({ stops: '99999' });
  const [blueprint] = buildBlueprints(createFakeGladys(), unknown);
  await assert.rejects(blueprint.read(unknown), (err) =>
    /n’est pas dans la liste des arrêts/.test(err.userMessage.fr),
  );
});

test('a widget pointing at nothing gets an explanation', () => {
  const gladys = createFakeGladys();
  assert.throws(
    () => findSelectedBlueprint(gladys, '', config, 'transit-stop'),
    (err) => err instanceof DeviceSelectionError && /Choose a stop/.test(err.userMessage.en),
  );
});

test('the open data has no key to test: no such button', () => {
  assert.equal(ACTIONS.test_api_key, undefined);
  assert.equal(typeof ACTIONS.search_stops, 'function');
});

test('a created device keeps refreshing once it is neither typed nor suggested', async () => {
  stubFetch(routes());
  const gladys = createFakeGladys();
  const empty = normalizeConfig({ watch_messages: false });
  gladys.devices = [
    {
      external_id: 'transit-stop:2101@8',
      name: 'Bus to work',
      params: [
        { name: 'stop_code', value: '2101' },
        { name: 'routes', value: '8' },
      ],
    },
  ];
  assert.deepEqual(
    buildDiscoveredDevices(gladys, empty).map((device) => device.external_id),
    ['transit-stop:2101@8'],
  );
  await pollDevice(gladys, { external_id: 'transit-stop:2101@8' }, empty);
  const first = gladys.published.find((state) => state.featureExternalId.endsWith(':departure_1'));
  assert.equal(first.state, 3);
});

test('the board is read every minute, and never from Transitous', async () => {
  const calls = stubFetch(routes());
  const gladys = createFakeGladys();
  const off = normalizeConfig({ stops: '2101' });
  const [stop] = buildDiscoveredDevices(gladys, off);
  assert.equal(stop.poll_frequency, 60_000);
  const [blueprint] = buildBlueprints(gladys, off);
  assert.equal(blueprint.pollIntervalMs(off), 60_000);
  const board = await blueprint.read(off);
  assert.equal(board[0].route, '8');
  assert.equal(board[0].realtime, true);
  // Transitous is not asked for the board.
  assert.ok(calls.every((call) => !call.url.includes('/v5/stoptimes')));
});

test('search_stops lists the codes with the directions of their routes', async () => {
  stubFetch({ '/v5/stoptimes': stopTimesPayload(Date.now(), [{ minutes: 3 }]) });
  const message = await ACTIONS.search_stops(createFakeGladys(), {
    fields: { query: 'brama wyzynna' },
    config,
  });
  assert.match(message.fr, /^Collez un code dans « Arrêts »/);
  assert.match(message.fr, /2101 — Brama Wyżynna 02 \(8 → Jelitkowo\)/);
});

test('search_stops still lists the stops when Transitous does not answer', async () => {
  stubFetch({ '/v5/stoptimes': { status: 503, body: '' } });
  const message = await ACTIONS.search_stops(createFakeGladys(), {
    fields: { query: '2101' },
    config,
  });
  assert.match(message.en, /^2101 — Brama Wyżynna 02$/m);
  const none = await ACTIONS.search_stops(createFakeGladys(), {
    fields: { query: 'zzzz qqqq' },
    config,
  });
  assert.match(none.en, /No stop matches/);
});
