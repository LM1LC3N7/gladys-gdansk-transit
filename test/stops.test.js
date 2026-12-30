// -----------------------------------------------------------------------------
// The stop and line tables (gtfs/) and the script that generates them.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  fold,
  modeOfLine,
  normalizeRoute,
  routeLabel,
  searchStops,
  setsDownOnly,
  stopByCode,
  stopsNear,
} from '../src/api/stops.js';
import { boardingCollector, buildRoutes, buildStops } from '../scripts/update-stops.mjs';
import { parseCsv, zipEntries } from '../scripts/gtfsZip.mjs';
import { NETWORK } from '../src/network.js';
import { makeZip } from './helpers/zip.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('a stop code gives its name and its position', () => {
  const stop = stopByCode('2101');
  assert.equal(stop.name, 'Brama Wyżynna 02');
  assert.ok(Math.abs(stop.lat - 54.3504) < 0.001 && Math.abs(stop.lon - 18.646) < 0.001);
  assert.equal(stopByCode(' 2101 '), stop);
  assert.equal(stopByCode('99999'), null);
});

test('the shipped tables: the stops one can board at, the lines and their mode', () => {
  const { stops } = JSON.parse(read('gtfs/stops.json'));
  assert.ok(stops.length > 1400 && stops.length < 2000, `${stops.length} stops`);
  for (const [code, name, lat, lon, setDown = []] of stops) {
    assert.match(code, /^\d{1,5}$/);
    assert.ok(name.length > 0 && !name.startsWith('Zajezdnia '), name);
    assert.ok(lat > 54 && lat < 54.8 && lon > 18 && lon < 19.3, `${code}: ${lat}, ${lon}`);
    for (const run of setDown) assert.match(run, /^\d+:\d+$/);
  }
  assert.equal(new Set(stops.map(([code]) => code)).size, stops.length);
  const { routes } = JSON.parse(read('gtfs/routes.json'));
  assert.deepEqual(routes[8], { label: '8', mode: 'tram' });
  assert.deepEqual(routes[111], { label: '111', mode: 'bus' });
  assert.deepEqual(routes[332], { label: 'M32', mode: 'bus' });
});

test('line labels: the short name, else the table, never a sentence', () => {
  assert.equal(routeLabel('8'), '8');
  assert.equal(routeLabel('', 332), 'M32');
  assert.equal(routeLabel(null, 'nope'), null);
  assert.equal(routeLabel(8), '8');
  assert.equal(routeLabel('9'.repeat(16)), '9'.repeat(16));
  assert.equal(routeLabel('9'.repeat(17)), null);
  assert.equal(routeLabel('<b>8</b>'), null);
  assert.equal(normalizeRoute(' 0130 '), '130');
  assert.equal(normalizeRoute('0'), '0');
  assert.equal(normalizeRoute('m32'), 'M32');
});

test('trams and the others, for a line known or not', () => {
  assert.deepEqual(['8', '08', 'N0', '99'].map(modeOfLine), Array(4).fill('tram'));
  assert.deepEqual(['111', 'M32', 'N1', 'X9'].map(modeOfLine), Array(4).fill('bus'));
});

test('a run that only sets down: from the table, else from its destination', () => {
  const stop = { name: 'Oliwa 03', setDown: new Set(['6:61']) };
  const run = { routeId: 6, variant: 60, headsign: 'Jelitkowo', startsHere: false };
  assert.equal(setsDownOnly(stop, run), false);
  assert.equal(setsDownOnly(stop, { ...run, variant: 61 }), true);
  assert.equal(setsDownOnly(stop, { ...run, headsign: 'oliwa' }), true);
  assert.equal(setsDownOnly(stop, { ...run, headsign: 'oliwa', startsHere: true }), false);
  assert.equal(setsDownOnly({ ...stop, name: '01' }, { ...run, headsign: '' }), false);
  assert.equal(setsDownOnly(null, { ...run, variant: 61 }), false);
});

test('the stops near a point come closest first, within the radius', () => {
  const near = stopsNear({ lat: 54.350446, lon: 18.646014 }, 150);
  assert.ok(near.length > 1);
  assert.ok(near.every((stop) => stop.distance <= 150));
  assert.deepEqual(
    near.map((stop) => stop.distance),
    [...near.map((stop) => stop.distance)].sort((a, b) => a - b),
  );
  assert.equal(near[0].code, '2101');
  assert.equal(near[0].distance, 0);
});

test('the search matches every word of the query, or the code itself', () => {
  const codes = searchStops('dworzec glowny', { limit: 30 }).map((stop) => stop.code);
  assert.ok(codes.includes('1016') && codes.includes('2001'), codes.join());
  assert.ok(searchStops('wyzynna brama').every((stop) => /^Brama Wyżynna/.test(stop.name)));
  // The stop named exactly so comes first.
  assert.equal(searchStops('brama wyzynna 02')[0].code, '2101');
  assert.equal(searchStops('plac').length, 8);
  // "ł" has no decomposition: folded by hand.
  assert.equal(fold('Główny ŁÓDŹ'), 'glowny lodz');
  assert.equal(searchStops('1016')[0].code, '1016');
  assert.deepEqual(searchStops('   '), []);
});

test('the CSV parser handles quotes, commas in fields and a byte order mark', () => {
  const rows = parseCsv('\ufeffstop_id,stop_name\r\n1,"Main St, ""North"""\n2,Plain\n').map(
    (row) => ({ ...row }),
  );
  assert.deepEqual(rows, [
    { stop_id: '1', stop_name: 'Main St, "North"' },
    { stop_id: '2', stop_name: 'Plain' },
  ]);
});

test('the stop table: no pole nobody boards at, and the runs that only set down', () => {
  const boarding = boardingCollector(
    new Map([
      ['8202612301200_11_8-1', '8'],
      ['8202612301300_12_8-1', '8'],
      ['8202612301400_12_8-2', '8'],
    ]),
  );
  const rows = [
    ['8202612301200_11_8-1', '2101', '0'],
    ['8202612301200_11_8-1', '7', '1'],
    ['8202612301300_12_8-1', '2101', '1'],
    // The same variant boards on another run: not a terminus.
    ['8202612301300_12_8-1', '9', '1'],
    ['8202612301400_12_8-2', '9', ''],
    ['unknown', '2101', '0'],
  ];
  for (const [trip_id, stop_id, pickup_type] of rows) {
    boarding.add({ trip_id, stop_id, pickup_type });
  }
  const stops = parseCsv(
    [
      'stop_id,stop_name,stop_lat,stop_lon,stop_code',
      '2101,"Brama  Wyżynna 02",54.350445864838,18.646014491156,2101',
      '7,"Zajezdnia",54.4,18.6,7',
      '9,"Oliwa 01",54.4,18.5,9',
      '3,"Never served",54.4,18.5,3',
    ].join('\n'),
  );
  assert.deepEqual(buildStops(stops, boarding.setDownAt), [
    ['9', 'Oliwa 01', 54.4, 18.5],
    ['2101', 'Brama Wyżynna 02', 54.350446, 18.646014, ['8:12']],
  ]);
  assert.deepEqual(
    buildRoutes([
      { route_id: '332', route_short_name: 'M32', route_type: '700' },
      { route_id: '8', route_short_name: '', route_type: '900' },
    ]),
    { 8: { label: '8', mode: 'tram' }, 332: { label: 'M32', mode: 'bus' } },
  );
});

test('the ZIP reader finds a deflated file in an archive', () => {
  const entries = zipEntries(makeZip({ 'stops.txt': 'stop_id\n1\n' }));
  assert.equal(entries.get('stops.txt')().toString(), 'stop_id\n1\n');
  assert.throws(() => zipEntries(Buffer.alloc(40)), /Not a ZIP/);
});

test('the source, its address and its dates travel with the data and every text', () => {
  const { source } = NETWORK.attribution;
  for (const path of ['README.md', 'docs/en.md', 'docs/fr.md', 'THIRD_PARTY_NOTICES.md']) {
    const text = read(path);
    assert.ok(text.includes('Zarząd Transportu Miejskiego w Gdańsku'), `${path}: no source`);
    assert.ok(text.includes('http://www.ztm.gda.pl/otwarty_ztm'), `${path}: no address`);
  }
  for (const path of ['gtfs/stops.json', 'gtfs/routes.json']) {
    const table = JSON.parse(read(path));
    assert.equal(table.source, source, path);
    assert.equal(table.terms, NETWORK.gtfs.termsUrl, path);
    assert.match(table.produced, /^\d{4}-\d\d-\d\d$/, `${path} lacks its production date`);
    assert.match(table.collected, /^\d{4}-\d\d-\d\d$/, `${path} lacks its collection date`);
  }
});
