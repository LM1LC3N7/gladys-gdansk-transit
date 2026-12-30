// -----------------------------------------------------------------------------
// "Near my home": the stops suggested from the house location,
// and the connection status that tells the user what to do next.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { stopTimesPayload } from './helpers/fixtures.js';
import { normalizeConfig } from '../src/config.js';
import {
  clearSuggestions,
  getSuggestions,
  refreshSuggestions,
  suggestedStopLabel,
} from '../src/devices/suggestions.js';
import { buildDiscoveredDevices } from '../src/devices/index.js';
import { clearTransitousCache } from '../src/api/transitous.js';
import { attribution, clearDates } from '../src/api/openData.js';
import { describeStatus, inventory } from '../src/status.js';

function routes() {
  return {
    '/v5/stoptimes': stopTimesPayload(Date.now(), [{ minutes: 3 }, { minutes: 9 }]),
  };
}

beforeEach(() => {
  clearSuggestions();
  clearTransitousCache();
  clearDates();
});
afterEach(() => restoreFetch());

test('the closest stops are suggested, named the way people know them', async () => {
  stubFetch(routes());
  const gladys = createFakeGladys();
  const config = normalizeConfig({ nearby_stops: 3 });

  const found = await refreshSuggestions(gladys, config);

  assert.equal(found.status, 'ok');
  // The poles of Brama Wyżynna around the house, closest first.
  assert.deepEqual(
    found.stops.map((stop) => stop.id),
    ['2101', '2102', '1033'],
  );

  // Without typing anything, the Discovery screen offers them.
  const names = buildDiscoveredDevices(gladys, config).map((device) => device.name);
  assert.match(names[0], /^Gdańsk – Brama Wyżynna 02 \(8 → Jelitkowo\)/);
  assert.ok(names.every((name) => name.startsWith('Gdańsk – ')));
});

test('no located house, no permission, nothing wanted: each has its own status', async () => {
  stubFetch(routes());
  const gladys = createFakeGladys();
  const config = normalizeConfig({});

  gladys.houses = [{ id: 'h', name: 'Home', latitude: null, longitude: null }];
  assert.equal((await refreshSuggestions(gladys, config)).status, 'no_location');

  gladys.houses = new Error('HTTP 403');
  assert.equal((await refreshSuggestions(gladys, config)).status, 'no_house');

  const off = normalizeConfig({ nearby_stops: 0 });
  assert.equal((await refreshSuggestions(gladys, off)).status, 'disabled');
});

test('a house far from the network gets nothing to suggest, without failing', async () => {
  stubFetch(routes());
  const gladys = createFakeGladys();
  gladys.houses = [{ id: 'h', name: 'Cottage', latitude: 51.18, longitude: -115.57 }];
  const found = await refreshSuggestions(gladys, normalizeConfig({}));
  assert.equal(found.status, 'ok');
  assert.deepEqual(getSuggestions().stops, []);
});

test('a name the user typed is never prefixed', async () => {
  stubFetch(routes());
  const gladys = createFakeGladys();
  const config = normalizeConfig({
    stops: '2101:My tram, 1016@111',
    nearby_stops: 0,
    watch_messages: false,
  });
  await refreshSuggestions(gladys, config);
  assert.deepEqual(
    buildDiscoveredDevices(gladys, config).map((device) => device.name),
    ['My tram', 'Gdańsk – Dworzec Główny 07 (111)'],
  );
});

test('a suggested label: the name, then the first routes and their direction', () => {
  assert.equal(suggestedStopLabel({ code: '1', name: 'Main St' }, null), 'Main St');
  assert.equal(suggestedStopLabel({ code: '1', name: '' }, null), '1');
  const busy = {
    name: 'Hub',
    routes: Array.from({ length: 12 }, (_, index) => ({
      route: String(index + 1),
      headsigns: ['Somewhere far away'],
    })),
  };
  const label = suggestedStopLabel({ code: '1', name: 'Hub' }, busy);
  assert.match(label, /^Hub \(1 → Somewhere far away, 2 → Somewhere far away, …\)$/);
});

test('status: nothing found asks to locate the house', async () => {
  stubFetch(routes());
  const gladys = createFakeGladys();
  gladys.houses = [];
  const nothing = normalizeConfig({});
  await refreshSuggestions(gladys, nothing);
  const status = describeStatus(gladys, nothing);
  assert.equal(status.connected, false);
  assert.match(status.message.fr, /Paramètres → Maisons/);
});

test('status: devices waiting point to the Discovery tab', async () => {
  stubFetch(routes());
  const gladys = createFakeGladys();
  const config = normalizeConfig({ nearby_stops: 2 });
  await refreshSuggestions(gladys, config);

  const status = describeStatus(gladys, config);
  assert.equal(status.connected, true);
  assert.equal(
    status.message.fr,
    'Prêt : 2 arrêts et les messages du réseau à ajouter. Ouvrez l’onglet « Découverte » de ' +
      `cette intégration et cliquez sur « Ajouter ». ${attribution(null).fr}`,
  );
});

test('status: once everything is added, what is watched, and the source', async () => {
  stubFetch(routes());
  const gladys = createFakeGladys();
  const config = normalizeConfig({ nearby_stops: 1 });
  await refreshSuggestions(gladys, config);
  gladys.devices = buildDiscoveredDevices(gladys, config);

  const status = describeStatus(gladys, config);
  assert.equal(
    status.message.en,
    `Connected. Watching 1 stop and the traffic messages. ${attribution(null).en}`,
  );
  assert.equal(
    status.message.fr,
    `Connecté. Surveille 1 arrêt et les messages du réseau. ${attribution(null).fr}`,
  );
});

test('status: the messages alone, not added, still ask for a stop', async () => {
  const gladys = createFakeGladys();
  const config = normalizeConfig({ nearby_stops: 0 });
  await refreshSuggestions(gladys, config);
  assert.equal(describeStatus(gladys, config).connected, false);
  // Added, and nothing else: that is what the user wants.
  gladys.devices = buildDiscoveredDevices(gladys, config);
  const status = describeStatus(gladys, config);
  assert.equal(status.connected, true);
  assert.match(status.message.en, /^Connected\. Watching the traffic messages\./);
});

test('inventory', () => {
  assert.deepEqual(inventory({ stops: 3, messages: true }), {
    en: '3 stops and the traffic messages',
    fr: '3 arrêts et les messages du réseau',
  });
  assert.deepEqual(inventory({ stops: 1, messages: false }), { en: '1 stop', fr: '1 arrêt' });
});
