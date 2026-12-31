// -----------------------------------------------------------------------------
// Transitous (https://transitous.org): where the lines of a stop go.
//
// Transitous is a free, community-run public transport routing service (MOTIS)
// that loads the timetables of the network among a thousand others. It needs
// no key, and it answers what the stop table (src/api/stops.js) cannot: which
// routes call at a stop, and which way they go. The departures shown never
// come from it.
//
// Its usage policy (https://transitous.org/api/) asks for a User-Agent naming
// the application and a contact (src/api/http.js sends it), for open-source,
// non-commercial use only, and to stay light: it is only asked for the
// suggested stops and the stop search, and the answers are cached for a day.
//
// Transitous ids are the GTFS ids prefixed with the feed (NETWORK.transitousPrefix).
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { readBodyJson, request } from './http.js';
import { NETWORK } from '../network.js';
import { routeLabel, stopByCode } from './stops.js';

const logger = createLogger({ name: 'transitous' });

export const TRANSITOUS_API_URL = 'https://api.transitous.org/api';

// What a stop is (the routes calling there) only changes with the operator's
// schedule, a few times a year: a day is plenty.
const DESCRIPTION_MAX_AGE_MS = 24 * 60 * 60_000;

/** Error of the Transitous API. */
export class TransitousError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TransitousError';
  }
}

async function getJson(path) {
  const response = await request(`${TRANSITOUS_API_URL}${path}`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new TransitousError(`Transitous ${path.split('?')[0]} answered HTTP ${response.status}`);
  }
  return readBodyJson(response);
}

/**
 * The GTFS id behind a Transitous id: `pl-Gdańsk_1016` → `1016`.
 * @param {unknown} transitousId
 */
export function gtfsId(transitousId) {
  const value = String(transitousId ?? '');
  const at = value.lastIndexOf(NETWORK.transitousPrefix);
  return at === -1 ? value : value.slice(at + NETWORK.transitousPrefix.length);
}

/**
 * The label of the route of a Transitous stop time: the name Transitous gives,
 * else the one of the line table.
 * @param {object} entry
 * @returns {string}
 */
function entryRoute(entry) {
  return routeLabel(entry?.routeShortName, gtfsId(entry?.routeId)) ?? '';
}

/**
 * A headsign without the route it repeats ("8 Jelitkowo" on a board already
 * showing the 8), nor a "/" left at its end.
 * @param {string} headsign
 * @param {string} route
 */
export function tidyHeadsign(headsign, route) {
  // A headsign is a few words: the cap keeps the regex below linear on a
  // hostile one (80 000 spaces).
  let value = String(headsign ?? '')
    .trim()
    .slice(0, MAX_HEADSIGN);
  const prefix = `${route} `;
  if (route && value.toLowerCase().startsWith(prefix.toLowerCase())) {
    value = value.slice(prefix.length);
  }
  value = value.replace(/[\s/]+$/, '').trim();
  return value || String(headsign ?? '').trim();
}

// Only the stop itself: by default Transitous answers for the stops around it
// too (the other side of the street, the next bay), and a busy one fills the answer:
// the quiet stop next to it would read as empty. One metre: some poles are drawn
// two metres apart.
const THIS_STOP_ONLY = '&radius=1&exactRadius=true';

/**
 * The next departures at one Transitous stop id, restricted to the GTFS stops
 * of the code: Transitous answers for every stop of a group (the poles
 * of Brama Wyżynna), and the sign of one pole is not the sign of the next.
 * @param {string} id GTFS stop_id
 * @param {number} count
 */
async function stopTimesAt(id, count) {
  const payload = await getJson(
    `/v5/stoptimes?stopId=${encodeURIComponent(NETWORK.transitousPrefix + id)}&n=${count}${THIS_STOP_ONLY}`,
  );
  const departures = [];
  for (const entry of Array.isArray(payload?.stopTimes) ? payload.stopTimes : []) {
    if (entry?.cancelled || entry?.tripCancelled) continue;
    const place = entry?.place ?? {};
    if (place.stopId && gtfsId(place.stopId) !== id) continue;
    // A terminus: the trip ends here, nobody boards it.
    if (place.pickupType === 'NOT_ALLOWED') continue;
    const at = Date.parse(place.departure ?? place.arrival);
    const scheduled = Date.parse(place.scheduledDeparture ?? place.scheduledArrival);
    if (!Number.isFinite(at)) continue;
    const route = entryRoute(entry);
    departures.push({
      route,
      headsign: tidyHeadsign(entry.headsign, route),
      tripId: gtfsId(entry.tripId),
      time: Math.floor(at / 1000),
      realtime: entry.realTime === true,
      delaySeconds: Number.isFinite(scheduled) ? Math.round((at - scheduled) / 1000) : 0,
    });
  }
  return departures;
}

/**
 * The next departures of a stop, from Transitous.
 *
 * @param {string} code
 * @param {{ count?: number }} [options]
 * @returns {Promise<{ route: string, headsign: string, tripId: string, time: number,
 *   realtime: boolean, delaySeconds: number }[]>}
 */
export async function stopTimes(code, { count = 10 } = {}) {
  const stop = stopByCode(code);
  if (!stop) {
    throw new TransitousError(`Stop ${code} is not in the stop table`);
  }
  const departures = await stopTimesAt(stop.code, count);
  return departures.sort((a, b) => a.time - b.time);
}

/** The longest headsign read; the rest is cut. */
const MAX_HEADSIGN = 200;

/** @type {Map<string, { at: number, value: object }>} per stop; `at` on the monotonic clock. */
const descriptions = new Map();

/** Forget every stop description (tests). */
export function clearTransitousCache() {
  descriptions.clear();
}

/**
 * The routes calling at a stop, each with its direction — what tells
 * "Brama Wyżynna 01 (8 → Jelitkowo)" from the stop across the street —
 * cached for a day; `null` when Transitous cannot answer (the caller falls back on the stop
 * name).
 *
 * @param {string} code
 * @param {{ mono?: number }} [options] `mono`: monotonic time, the age of the cache
 * @returns {Promise<{ code: string, name: string,
 *   routes: { route: string, headsigns: string[] }[] } | null>}
 */
export async function describeStop(code, { mono = performance.now() } = {}) {
  const cached = descriptions.get(code);
  // Monotonic age; a negative one is stale.
  if (cached && mono - cached.at >= 0 && mono - cached.at < DESCRIPTION_MAX_AGE_MS) {
    return cached.value;
  }
  const stop = stopByCode(code);
  if (!stop) return null;
  try {
    // Twenty departures cover every route of all but the busiest stops.
    const departures = await stopTimes(code, { count: 20 });
    // A route may call in both directions at a terminus or on a loop: keep
    // every direction, in order of appearance.
    const byRoute = new Map();
    for (const departure of departures) {
      const headsigns = byRoute.get(departure.route) ?? [];
      if (departure.headsign && !headsigns.includes(departure.headsign)) {
        headsigns.push(departure.headsign);
      }
      byRoute.set(departure.route, headsigns);
    }
    const routes = [...byRoute]
      .map(([route, headsigns]) => ({ route, headsigns }))
      .sort((a, b) => a.route.localeCompare(b.route, 'en', { numeric: true }));
    const value = { code, name: stop.name, routes };
    descriptions.set(code, { at: mono, value });
    return value;
  } catch (err) {
    logger.debug(`Stop ${code} could not be described: ${err.message}`);
    return cached?.value ?? null;
  }
}

/**
 * "8 → Jelitkowo, 9 → Strzyża PKM": the routes of a stop with their directions.
 * @param {{ routes: { route: string, headsigns: string[] }[] } | null} description
 */
export function formatRoutes(description) {
  return (description?.routes ?? [])
    .map(({ route, headsigns }) =>
      headsigns?.length ? `${route} → ${headsigns.join('/')}` : route,
    )
    .join(', ');
}
