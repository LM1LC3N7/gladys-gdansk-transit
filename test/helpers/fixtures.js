// -----------------------------------------------------------------------------
// Payloads shared by the suites, all synthetic: the board of a stop, the
// messages of the network and the Transitous answers, trimmed to the fields
// the integration reads.
//
// Stops are network landmarks of the stop table (gtfs/stops.json):
//   2101 Brama Wyżynna 02, 2102 Brama Wyżynna 01 (trams), 1033 Brama Wyżynna 04,
//   1016 Dworzec Główny 07 (buses).
// -----------------------------------------------------------------------------

import { NETWORK } from '../../src/network.js';

/** What `stubFetch` recognises each source by. */
export const BOARD = '/departures?stopId=';
export const MESSAGES = '/bsk.json';

export const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');

/**
 * One entry of a board.
 * @param {number} now ms
 * @param {{ minutes: number, delay?: number | null, route?: string, headsign?: string,
 *   trip?: number, variant?: number, routeId?: number, refreshed?: number,
 *   start?: number, duty?: string }} departure `minutes` from now to the SCHEDULED time;
 *   `delay` in seconds, null for a run nobody tracks; `refreshed`: the age of
 *   the prediction, in seconds
 */
export function entry(
  now,
  {
    minutes,
    delay = 0,
    route = '8',
    headsign = 'Jelitkowo',
    trip = 1,
    variant = 9999,
    routeId = Number(route) || 1,
    refreshed = 20,
    start = minutes - 15,
    duty = `${route}-${trip}`,
  },
) {
  const scheduled = now + minutes * 60_000;
  const tracked = delay !== null;
  return {
    id: `T${variant}R${routeId}`,
    delayInSeconds: delay,
    estimatedTime: iso(scheduled + (delay ?? 0) * 1000),
    headsign,
    routeId,
    routeShortName: route,
    scheduledTripStartTime: iso(now + start * 60_000),
    tripId: variant,
    status: tracked ? 'REALTIME' : 'SCHEDULED',
    theoreticalTime: iso(scheduled),
    timestamp: iso(now - refreshed * 1000),
    trip,
    vehicleCode: tracked ? 1000 : null,
    vehicleId: tracked ? 1 : null,
    vehicleService: duty,
  };
}

/**
 * The board of a stop.
 * @param {number} now ms
 * @param {object[]} departures see `entry`; each gets its own run by default
 * @param {{ age?: number }} [options] of the board, in seconds
 */
export function board(now, departures, { age = 20 } = {}) {
  return {
    lastUpdate: iso(now - age * 1000),
    departures: departures.map((departure, index) => entry(now, { trip: index + 1, ...departure })),
  };
}

/**
 * The routes of `stubFetch` for a few stops and a quiet network.
 * @param {number} now ms
 * @param {Record<string, object[]>} stops stop id → departures
 */
export function world(now, stops) {
  return {
    ...Object.fromEntries(
      Object.entries(stops).map(([id, departures]) => [`${BOARD}${id}`, board(now, departures)]),
    ),
    [MESSAGES]: messages(now, []),
  };
}

/**
 * The document of the messages.
 * @param {number} now ms
 * @param {object[]} results
 * @param {{ age?: number }} [options] of the document, in seconds
 */
export function messages(now, results, { age = 30 } = {}) {
  return {
    metadata: { title: 'Bieżąca sytuacja komunikacyjna', generationDate: iso(now - age * 1000) },
    count: results.length,
    results,
  };
}

/** `/v5/stoptimes` for one stop: departures `minutes` from `now` (ms). */
export function stopTimesPayload(now, entries) {
  const at = (ms) => new Date(ms).toISOString();
  const prefix = NETWORK.transitousPrefix;
  return {
    stopTimes: entries.map(
      (
        {
          minutes,
          routeId = '8',
          shortName = '8',
          headsign = 'Jelitkowo',
          stopId = '2101',
          cancelled = false,
          pickupType = 'NORMAL',
        },
        index,
      ) => ({
        place: {
          name: 'Brama Wyżynna 02',
          stopId: `${prefix}${stopId}`,
          departure: at(now + minutes * 60_000),
          scheduledDeparture: at(now + minutes * 60_000),
          pickupType,
        },
        headsign,
        tripId: `20261224_04:31_${prefix}T${index}`,
        routeId: `${prefix}${routeId}`,
        routeShortName: shortName,
        cancelled,
        tripCancelled: false,
      }),
    ),
  };
}
