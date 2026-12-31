// -----------------------------------------------------------------------------
// Transitous client: departures of a stop code, route labels, descriptions.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearTransitousCache,
  describeStop,
  formatRoutes,
  gtfsId,
  stopTimes,
  tidyHeadsign,
  TransitousError,
} from '../src/api/transitous.js';
import { distanceMeters } from '../src/api/stops.js';
import { stopTimesPayload } from './helpers/fixtures.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';

const HOME = { lat: 54.3504, lon: 18.646 };
const NOW = Date.UTC(2026, 9, 11, 16, 0, 0);

beforeEach(() => clearTransitousCache());
afterEach(() => restoreFetch());

test('Transitous ids give back the GTFS ids', () => {
  assert.equal(gtfsId('pl-Gdańsk_1016'), '1016');
  assert.equal(gtfsId('20261224_04:31_pl-Gdańsk_8_1'), '8_1');
  assert.equal(gtfsId(undefined), '');
});

test('a stop code is asked by its GTFS id, with a User-Agent', async () => {
  const calls = stubFetch({ '/v5/stoptimes': stopTimesPayload(NOW, [{ minutes: 3 }]) });
  await stopTimes('2101');
  assert.match(calls[0].url, /stopId=pl-Gda%C5%84sk_2101&n=10/);
  assert.match(calls[0].headers['User-Agent'], /^gladys-gdansk-transit\/.*github\.com/);
  assert.equal(calls.length, 1);
  await assert.rejects(stopTimes('00000'), TransitousError);
});

test('the departures: route labels, other poles and termini dropped', async () => {
  stubFetch({
    '/v5/stoptimes': stopTimesPayload(NOW, [
      { minutes: 3 },
      // Without its short name, the line table names it.
      { minutes: 7, routeId: '332', shortName: '', headsign: 'Jasień' },
      // Transitous answers for a group of stops: the other side of the street
      // is another pole.
      { minutes: 8, stopId: '2102' },
      { minutes: 9, cancelled: true },
      { minutes: 10, pickupType: 'NOT_ALLOWED' },
      // A route the table does not know: its short name.
      { minutes: 11, routeId: 'new line', shortName: '13', headsign: 'Oliwa' },
    ]),
  });
  const departures = await stopTimes('2101');
  assert.deepEqual(
    departures.map(({ route, headsign }) => [route, headsign]),
    [
      ['8', 'Jelitkowo'],
      ['M32', 'Jasień'],
      ['13', 'Oliwa'],
    ],
  );
});

test('headsigns lose the route they repeat', () => {
  assert.equal(tidyHeadsign('8 Jelitkowo', '8'), 'Jelitkowo');
  assert.equal(tidyHeadsign(' Jelitkowo', '8'), 'Jelitkowo');
  assert.equal(tidyHeadsign('5', '5'), '5');
  // A headsign that only starts with the same digits is kept.
  assert.equal(tidyHeadsign('51 Pułku', '5'), '51 Pułku');
  assert.equal(tidyHeadsign('W Mall', ''), 'W Mall');
  assert.equal(tidyHeadsign('', '10'), '');
  assert.equal(tidyHeadsign('Żabinko/', '690'), 'Żabinko');
  assert.equal(tidyHeadsign('Rogalin / Świątniki / ', '690'), 'Rogalin / Świątniki');
});

test('a stop description is cached for a day, and survives a failed refresh', async () => {
  const calls = stubFetch({
    '/v5/stoptimes': stopTimesPayload(NOW, [
      { minutes: 1, routeId: '9', shortName: '9', headsign: 'Strzyża PKM' },
      { minutes: 2 },
      { minutes: 3 },
    ]),
  });
  const description = await describeStop('2101', { mono: 1000 });
  assert.equal(formatRoutes(description), '8 → Jelitkowo, 9 → Strzyża PKM');
  assert.equal(description.name, 'Brama Wyżynna 02');
  await describeStop('2101', { mono: 1000 + 3_600_000 });
  assert.equal(calls.length, 1);

  restoreFetch();
  stubFetch({ '/v5/stoptimes': { status: 503, body: 'down' } });
  const stale = await describeStop('2101', { mono: 1000 + 2 * 86_400_000 });
  assert.equal(stale, description);
  assert.equal(await describeStop('00000', { mono: 1000 }), null);
});

test('a route serving both directions lists both', async () => {
  stubFetch({
    '/v5/stoptimes': stopTimesPayload(NOW, [
      { minutes: 1, headsign: 'West' },
      { minutes: 2, headsign: 'East' },
      { minutes: 3, headsign: 'West' },
    ]),
  });
  assert.equal(formatRoutes(await describeStop('2101', { mono: 1000 })), '8 → West/East');
});

test('distances', () => {
  assert.equal(distanceMeters(HOME, HOME), 0);
  const oneKmNorth = { lat: HOME.lat + 1 / 111.2, lon: HOME.lon };
  assert.ok(Math.abs(distanceMeters(HOME, oneKmNorth) - 1000) < 5);
});

test('a hostile headsign is cut and read in linear time', () => {
  const hostile = `a${' '.repeat(80_000)}b`;
  const started = performance.now();
  const value = tidyHeadsign(hostile, '10');
  assert.ok(performance.now() - started < 300, 'quadratic regex');
  assert.ok(value.length <= 200);
  assert.ok(tidyHeadsign(`x${' /'.repeat(40_000)}`, '').length <= 200);
});

test('the stop description ages on the monotonic clock, never on the wall clock', async (t) => {
  const calls = stubFetch({ '/v5/stoptimes': stopTimesPayload(NOW, [{ minutes: 1 }]) });
  await describeStop('2101', { mono: 5_000_000 });
  // A wall clock jumping a day ahead ages nothing.
  t.mock.method(Date, 'now', () => NOW + 86_400_000 * 3);
  await describeStop('2101', { mono: 5_000_000 + 1000 });
  assert.equal(calls.length, 1);
  // A time before the recorded one is stale, never fresh.
  await describeStop('2101', { mono: 4_000_000 });
  assert.equal(calls.length, 2);
  await describeStop('2101', { mono: 4_000_000 + 2000 });
  assert.equal(calls.length, 2);
});

/**
 * Transitous at a crossing: it answers for the stops around too, soonest first and
 * `n` at most, unless asked for this stop only (as measured on 2026-12-31).
 */
const crossing = (own) => (href) => {
  const query = new URL(href).searchParams;
  const alone = query.get('radius') === '1' && query.get('exactRadius') === 'true';
  const busy = Array.from({ length: 30 }, (_, i) => ({ minutes: 1 + 3 * i, stopId: 'busy' }));
  const listed = [...own, ...(alone ? [] : busy)].sort((a, b) => a.minutes - b.minutes);
  return stopTimesPayload(NOW, listed.slice(0, Number(query.get('n'))));
};

test('a quiet stop next to a busy one shows its own departures, in one request', async () => {
  // Pomorska - Osiedle 03, next to a busy stop.
  const own = [{ minutes: 125, stopId: '1570' }];
  const calls = stubFetch({ '/v5/stoptimes': crossing(own) });
  assert.equal((await stopTimes('1570')).length, 1);
  assert.equal(calls.length, 1);
  assert.notEqual(formatRoutes(await describeStop('1570')), '');
});
