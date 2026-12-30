// -----------------------------------------------------------------------------
// Regenerate gtfs/stops.json and gtfs/routes.json from the static GTFS of the
// network (`npm run update-stops`).
//
// Why a table shipped with the image: the stop search and the "near my home"
// suggestions work at once, without any request, and the archive (27 MB, 170
// inflated) is not something a home should download.
//
// Two things the boards of the source do not say come from the timetable:
//   - the poles nobody boards at (depots, arrival platforms): left out;
//   - the runs that only set down at a pole (their last stop): listed with the
//     pole as "<route_id>:<variant>", the variant being the middle part of the
//     GTFS trip_id and the `tripId` of the boards.
//
// The archive covers the next 14 days at most: run this before a release, not
// when only a holiday timetable is ahead.
//
//   npm run update-stops                    downloads the archive
//   npm run update-stops -- gtfsgoogle.zip  reads this file
// -----------------------------------------------------------------------------

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseCsv, readCsvColumns, zipEntries } from './gtfsZip.mjs';
import { NETWORK } from '../src/network.js';
import { USER_AGENT } from '../src/api/http.js';

/** The extended GTFS route types the network uses. */
const MODES = { 900: 'tram', 700: 'bus', 1200: 'ferry' };

/**
 * The route table: route_id → label and mode.
 * @param {Record<string, string>[]} rows routes.txt
 */
export function buildRoutes(rows) {
  return Object.fromEntries(
    rows
      .map((row) => [
        row.route_id,
        { label: row.route_short_name || row.route_id, mode: MODES[row.route_type] ?? 'bus' },
      ])
      .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true })),
  );
}

/**
 * Collects, pole by pole, which variants board and which only set down.
 * @param {Map<string, string>} routeOfTrip trip_id → route_id
 */
export function boardingCollector(routeOfTrip) {
  /** @type {Map<string, Map<string, boolean>>} stop_id → variant → boards */
  const stops = new Map();
  return {
    /** @param {Record<string, string>} row stop_times.txt */
    add(row) {
      const route = routeOfTrip.get(row.trip_id);
      if (route === undefined) return;
      const key = `${route}:${row.trip_id.split('_')[1]}`;
      let variants = stops.get(row.stop_id);
      if (!variants) stops.set(row.stop_id, (variants = new Map()));
      variants.set(key, (variants.get(key) ?? false) || row.pickup_type !== '1');
    },
    /** The variants that never board there, or null when nothing does. */
    setDownAt(stopId) {
      const variants = [...(stops.get(stopId) ?? [])];
      if (!variants.some(([, boards]) => boards)) return null;
      return variants
        .filter(([, boards]) => !boards)
        .map(([key]) => key)
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    },
  };
}

/**
 * The stop table: [code, name, lat, lon, set-down variants (left out if none)].
 * @param {Record<string, string>[]} rows stops.txt
 * @param {(stopId: string) => string[] | null} setDownAt
 */
export function buildStops(rows, setDownAt) {
  return rows
    .map((row) => {
      const setDown = setDownAt(row.stop_id);
      if (!setDown) return null;
      const position = [row.stop_lat, row.stop_lon].map((value) =>
        Number(Number(value).toFixed(6)),
      );
      const stop = [row.stop_id, row.stop_name.replace(/\s+/g, ' ').trim(), ...position];
      return setDown.length > 0 ? [...stop, setDown] : stop;
    })
    .filter(Boolean)
    .sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true }));
}

async function archive() {
  if (process.argv[2]) return { zip: readFileSync(process.argv[2]), published: null };
  const { url } = NETWORK.gtfs;
  console.log(`Downloading ${url}…`);
  const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`);
  return {
    zip: Buffer.from(await response.arrayBuffer()),
    published: response.headers.get('last-modified'),
  };
}

async function main() {
  const { zip, published } = await archive();
  const entries = zipEntries(zip);
  const read = (name) => {
    const entry = entries.get(name);
    if (!entry) throw new Error(`${name} missing from the archive`);
    return parseCsv(entry().toString('utf8'));
  };
  const bounds = { maxInflatedBytes: 512 * 1024 * 1024, maxRows: 10_000_000 };
  const routeOfTrip = new Map();
  await readCsvColumns(
    zip,
    'trips.txt',
    ['trip_id', 'route_id'],
    (row) => routeOfTrip.set(row.trip_id, row.route_id),
    bounds,
  );
  const boarding = boardingCollector(routeOfTrip);
  await readCsvColumns(
    zip,
    'stop_times.txt',
    ['trip_id', 'stop_id', 'pickup_type'],
    (row) => boarding.add(row),
    bounds,
  );
  const stops = buildStops(read('stops.txt'), boarding.setDownAt);
  const routes = buildRoutes(read('routes.txt'));
  if (stops.length === 0) throw new Error('No stop in the archive');

  // The terms ask for the date the data were produced and collected.
  const head = {
    source: NETWORK.attribution.source,
    url: NETWORK.gtfs.url,
    terms: NETWORK.gtfs.termsUrl,
    produced: published ? new Date(published).toISOString().slice(0, 10) : null,
    collected: new Date().toISOString().slice(0, 10),
  };
  mkdirSync('gtfs', { recursive: true });
  // One stop per line: the diff of a regeneration then reads stop by stop.
  writeFileSync(
    'gtfs/stops.json',
    `${JSON.stringify(head).slice(0, -1)},"stops":[\n` +
      stops.map((stop) => JSON.stringify(stop)).join(',\n') +
      '\n]}\n',
  );
  writeFileSync('gtfs/routes.json', `${JSON.stringify({ ...head, routes }, null, 1)}\n`);
  console.log(`${stops.length} stops, ${Object.keys(routes).length} routes written to gtfs/`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
