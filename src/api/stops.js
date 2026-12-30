// -----------------------------------------------------------------------------
// The stop table of the network: every stop pole riders board at, with its
// name, its position and the runs that only set down there (gtfs/stops.json),
// and the lines with their mode (gtfs/routes.json). Both are generated from the operator's
// static GTFS by `npm run update-stops` (see scripts/update-stops.mjs for why
// the table ships with the image).
//
// It answers, without any request:
//   - which stops are near this house          (stopsNear);
//   - which stops match "Brama Wyżynna"          (searchStops);
//   - which stop is behind a code                (stopByCode);
//   - whether a run only sets down at a stop     (setsDownOnly);
//   - whether a line is a tram                   (modeOfLine).
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

const DATA_DIR = new URL('../../gtfs/', import.meta.url);

/**
 * @typedef {{ code: string, name: string, lat: number, lon: number,
 *   setDown: Set<string> }} Stop
 */

/** @type {{ stops: Stop[], byCode: Map<string, Stop> } | null} */
let table = null;
/** @type {{ byId: Record<string, { label: string, mode: string }>, modes: Map<string, string> } | null} */
let routes = null;

/** The stop table, read on first use (not at import time). */
function loadStops() {
  if (!table) {
    const raw = JSON.parse(readFileSync(new URL('stops.json', DATA_DIR), 'utf8'));
    const stops = raw.stops.map(([code, name, lat, lon, setDown = []]) => ({
      code,
      name,
      lat,
      lon,
      setDown: new Set(setDown),
    }));
    table = {
      stops,
      byCode: new Map(stops.map((stop) => [stop.code, stop])),
    };
  }
  return table;
}

function loadRoutes() {
  if (!routes) {
    const byId = JSON.parse(readFileSync(new URL('routes.json', DATA_DIR), 'utf8')).routes;
    routes = {
      byId,
      modes: new Map(Object.values(byId).map(({ label, mode }) => [normalizeRoute(label), mode])),
    };
  }
  return routes;
}

/**
 * The stop behind a code, or null when the table does not know it (a typo, or
 * a stop opened after the table was generated).
 * @param {string} code
 * @returns {Stop | null}
 */
export function stopByCode(code) {
  return loadStops().byCode.get(String(code).trim()) ?? null;
}

/** The longest route label shown: a line number, not a sentence. */
const MAX_LABEL = 16;

/**
 * The label of a line, or null when nothing names it: the short name the
 * source gives, else the one of its route_id in gtfs/routes.json.
 * @param {unknown} shortName
 * @param {unknown} [routeId]
 * @returns {string | null}
 */
export function routeLabel(shortName, routeId) {
  const known = loadRoutes().byId[String(routeId ?? '')]?.label;
  const label = String(shortName ?? '').trim() || known || '';
  return label && label.length <= MAX_LABEL && /^[\p{L}\p{N}._ -]+$/u.test(label) ? label : null;
}

/**
 * Whether a run only sets passengers down at a stop: its last stop, or an
 * arrival pole. The boards list those runs like any other, but nobody boards
 * them. Known from the table for the runs of the timetable it was generated
 * from; for a newer one, a run whose destination bears the name of this very
 * stop is at its end, unless it starts here.
 *
 * @param {Stop | null} stop
 * @param {{ routeId: unknown, variant: unknown, headsign: string, startsHere: boolean }} run
 */
export function setsDownOnly(stop, { routeId, variant, headsign, startsHere }) {
  if (!stop) return false;
  if (stop.setDown.has(`${routeId}:${variant}`)) return true;
  return !startsHere && headsign !== '' && fold(stop.name).replace(/ \d+$/, '') === fold(headsign);
}

/**
 * The mode of a line named in a message: "tram" or "bus" (every other line).
 * A line the table does not know is a tram from 1 to 99, as the source numbers
 * them, and N0, the night tram; a bus with three digits, or letters then digits
 * ("N14", "M33"). Anything else ("8 i 9", "linia 8") is no line number: null.
 * @param {unknown} line
 * @returns {'tram' | 'bus' | null}
 */
export function modeOfLine(line) {
  const label = normalizeRoute(line);
  const known = loadRoutes().modes.get(label);
  if (known) return known === 'tram' ? 'tram' : 'bus';
  if (/^[1-9]\d?$/.test(label) || label === 'N0') return 'tram';
  return /^(?:\d{3}|[A-Z]{1,2}\d{1,3})$/.test(label) ? 'bus' : null;
}

/**
 * A route as a filter compares it: upper case, without the leading zeros
 * some operators publish ("099" is the 99).
 * @param {string} route
 */
export function normalizeRoute(route) {
  return String(route ?? '')
    .trim()
    .replace(/^0+(?=.)/, '')
    .toUpperCase();
}

/**
 * Distance in meters between two points (haversine): enough precision to sort
 * the stops of a neighborhood.
 */
export function distanceMeters(a, b) {
  const toRad = (degrees) => (degrees * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return Math.round(6_371_000 * 2 * Math.asin(Math.sqrt(h)));
}

/**
 * The stops within `radiusMeters` of a point, closest first.
 * @param {{ lat: number, lon: number }} point
 * @param {number} radiusMeters
 * @returns {(Stop & { distance: number })[]}
 */
export function stopsNear(point, radiusMeters) {
  // A cheap box first: a degree of latitude is 111 km everywhere.
  const dLat = radiusMeters / 111_320;
  const dLon = radiusMeters / (111_320 * Math.cos((point.lat * Math.PI) / 180));
  return loadStops()
    .stops.filter(
      (stop) => Math.abs(stop.lat - point.lat) <= dLat && Math.abs(stop.lon - point.lon) <= dLon,
    )
    .map((stop) => ({ ...stop, distance: distanceMeters(point, stop) }))
    .filter((stop) => stop.distance <= radiusMeters)
    .sort((a, b) => a.distance - b.distance);
}

/**
 * Lower case, without accents nor punctuation: "Dworzec Główny" matches
 * "dworzec glowny". The Polish "ł" has no decomposition: it is folded by hand.
 */
export function fold(text) {
  return String(text)
    .replace(/[łŁ]/g, (letter) => (letter === 'ł' ? 'l' : 'L'))
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^\p{Letter}\p{Number}]+/gu, ' ')
    .toLowerCase()
    .trim();
}

/**
 * The stops whose name holds every word of the query, or whose code is the
 * query: "brama wyzynna", "2101", "wyzynna brama".
 * @param {string} query
 * @param {{ limit?: number }} [options]
 * @returns {Stop[]}
 */
export function searchStops(query, { limit = 8 } = {}) {
  const words = fold(query).split(' ').filter(Boolean);
  if (words.length === 0) return [];
  const exact = stopByCode(query);
  const folded = words.join(' ');
  // The best answers first: the stop named exactly so
  // ("Brama Wyżynna 01"), then the names that start with the query, then the others.
  const rank = (stop) => {
    const name = fold(stop.name);
    if (name === folded) return 0;
    return name.startsWith(folded) ? 1 : 2;
  };
  const matches = loadStops()
    .stops.filter((stop) => {
      if (stop === exact) return false;
      const name = ` ${fold(stop.name)} `;
      return words.every((word) => name.includes(` ${word}`));
    })
    .map((stop) => ({ stop, rank: rank(stop) }))
    .sort((a, b) => a.rank - b.rank || a.stop.name.localeCompare(b.stop.name, 'pl'))
    .map(({ stop }) => stop);
  return [...(exact ? [exact] : []), ...matches].slice(0, limit);
}
