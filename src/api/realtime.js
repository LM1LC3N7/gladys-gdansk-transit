// -----------------------------------------------------------------------------
// The board of a stop, from the open data of the city: one small JSON document
// per stop, read without a key.
//
// What a board holds, and what this module makes of it:
//
//   - only the runs whose scheduled time is within the next 30 minutes or so,
//     and the late ones: "no departure" means "none in the next 30 minutes",
//     and every text of the integration says so;
//   - "REALTIME" entries (a vehicle, a delay) and "SCHEDULED" ones (the
//     timetable, shown with a "~"). A delay nobody can believe (over two hours)
//     or a prediction nobody refreshed for ten minutes is shown as scheduled;
//   - the vehicles that END at the stop, listed like the others: nobody boards
//     them, they are left out (`setsDownOnly` in src/api/stops.js);
//   - `lastUpdate`, the moment the board was produced. A board not produced
//     for ten minutes is not real time any more. A stop without any run today
//     keeps the board of the night before, empty: the integration then says
//     it knows nothing, not that no bus comes;
//   - an unknown stop gets a 200 with an empty body: an error here.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import {
  dateTime,
  noteDates,
  productionDate,
  readJson,
  RealtimeApiError,
  unreadable,
} from './openData.js';
import { stopPlatformId } from '../config.js';
import { readFloorMs } from '../devices/pollSchedule.js';
import { NETWORK } from '../network.js';
import { normalizeRoute, routeLabel, setsDownOnly, stopByCode } from './stops.js';
import { tidyHeadsign } from './transitous.js';

const logger = createLogger({ name: 'realtime' });

// A departure this far in the past is a vehicle that has left.
const DEPARTED_GRACE_SECONDS = 30;

/** A board older than this is not real time any more: the read fails. */
export const DEAD_BOARD_SECONDS = 10 * 60;

/** A prediction not refreshed for this long is no longer one. */
export const DEAD_PREDICTION_SECONDS = 10 * 60;

/**
 * The delays a run may carry, in seconds. On 2026-12-30, a day of heavy delays,
 * real buses came up to 60 minutes late (3 593 s) where one can board: two
 * hours leave twice that. The longer ones (up to six and a half hours) were all at
 * arrival poles, where nobody boards.
 */
export const MAX_DELAY_SECONDS = 2 * 60 * 60;
export const MIN_DELAY_SECONDS = -15 * 60;

/** The floor between two reads of a board: the server keeps it 20 s. */
export const BOARD_REBUILD_MS = NETWORK.departures.rebuildMs;

/**
 * @typedef {{ route: string, headsign: string, tripId: string, time: number,
 *   delaySeconds: number | undefined, realtime: boolean }} Run `time` in POSIX
 *   seconds
 * @typedef {{ mono: number, now: number, producedAt: number, runs: Run[] }} Board
 *   `now`: what the time was (ms, on the server's clock) when it was read, at
 *   `mono` on the monotonic clock
 */

/** @type {Map<string, Board | { mono: number, error: Error }>} the last read of each stop */
const boards = new Map();
/** @type {Map<string, Promise<Board>>} the reads in flight, per stop */
const inFlight = new Map();

/** Forget the boards (configuration change, tests). */
export function clearRealtimeCache() {
  boards.clear();
  inFlight.clear();
}

const seconds = (value) => {
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? Math.round(at / 1000) : null;
};

/**
 * One entry of a board, or null when it lacks a time or a line.
 * @param {object} entry
 * @param {number} nowSeconds
 * @returns {(Run & { departure: string, routeId: unknown, variant: unknown, startsHere: boolean }) | null}
 */
export function readRun(entry, nowSeconds) {
  const scheduled = seconds(entry?.theoreticalTime);
  const route = routeLabel(entry?.routeShortName, entry?.routeId);
  if (scheduled === null || !route) return null;
  const estimated = seconds(entry.estimatedTime);
  const refreshed = seconds(entry.timestamp);
  const delay = estimated === null ? null : estimated - scheduled;
  const realtime =
    entry.status === 'REALTIME' &&
    delay !== null &&
    delay <= MAX_DELAY_SECONDS &&
    delay >= MIN_DELAY_SECONDS &&
    refreshed !== null &&
    nowSeconds - refreshed <= DEAD_PREDICTION_SECONDS;
  // One run may call twice at a stop (a loop): the scheduled time tells the two
  // calls apart, and today's run from tomorrow's.
  const tripId = `${entry.trip ?? entry.id}_${scheduled}`;
  return {
    route,
    headsign: tidyHeadsign(entry.headsign, route),
    tripId,
    time: realtime ? estimated : scheduled,
    delaySeconds: realtime ? delay : undefined,
    realtime,
    // One vehicle on one duty: the same departure, however often it is listed.
    departure: JSON.stringify([route, scheduled, entry.headsign, entry.vehicleService ?? tripId]),
    routeId: entry.routeId,
    variant: entry.tripId,
    startsHere: seconds(entry.scheduledTripStartTime) === scheduled,
  };
}

/**
 * The runs of a board one can board, checked entry by entry.
 * @param {unknown} payload the JSON of the source, undefined for an empty body
 * @param {string} id the stop
 * @param {number} now ms
 * @returns {{ producedAt: number, runs: Run[] }}
 */
export function parseBoard(payload, id, now) {
  const what = `Board of stop ${id}`;
  if (payload === undefined) {
    throw new RealtimeApiError(`${what}: empty answer, the source does not know this stop`, {
      userMessage: {
        en: `The ${NETWORK.operator.en} have no departure board for stop ${id}: its departures are unknown.`,
        fr: `Les ${NETWORK.operator.fr} n’ont pas de tableau des passages pour l’arrêt ${id} : ses passages sont inconnus.`,
      },
    });
  }
  if (!Array.isArray(payload?.departures)) throw unreadable(what, 'no list of departures');
  const producedAt = productionDate(payload.lastUpdate, now, what);
  const nowSeconds = Math.floor(now / 1000);
  const age = nowSeconds - Math.floor(producedAt / 1000);
  if (age > DEAD_BOARD_SECONDS) {
    const minutes = Math.round(age / 60);
    // The date of the board, not its age: the text stays on the device.
    const since = dateTime(producedAt);
    throw new RealtimeApiError(`${what} is ${minutes} minutes old`, {
      userMessage:
        payload.departures.length === 0
          ? {
              en: `Nothing announced at stop ${id} since ${since.en} (Gdańsk time): the stop is not served right now, or the source has stopped. Departures unknown.`,
              fr: `Rien d’annoncé à l’arrêt ${id} depuis le ${since.fr} (heure de Gdańsk) : l’arrêt n’est pas desservi en ce moment, ou la source est arrêtée. Passages inconnus.`,
            }
          : {
              en: `The board of stop ${id} has not been updated since ${since.en} (Gdańsk time): no departure is shown.`,
              fr: `Le tableau de l’arrêt ${id} n’est plus mis à jour depuis le ${since.fr} (heure de Gdańsk) : aucun passage n’est affiché.`,
            },
    });
  }
  const read = payload.departures.map((entry) => readRun(entry, nowSeconds)).filter(Boolean);
  if (payload.departures.length > 0 && read.length === 0) {
    throw unreadable(what, 'no readable departure');
  }
  const stop = stopByCode(id);
  // A vehicle listed under two runs at once (seen 2026-12-30, 1 in 10 000) is
  // one departure; two vehicles at the same time are two. Merged after the
  // terminating runs are dropped, so the one that goes on is the one kept.
  const merged = new Map();
  for (const run of read) {
    if (setsDownOnly(stop, run)) continue;
    const twin = merged.get(run.departure);
    if (!twin) {
      merged.set(run.departure, run);
      continue;
    }
    // The tracked one is shown, under one identity whatever the order of the
    // list: the scenes follow it from one read to the next.
    const tripId = run.tripId < twin.tripId ? run.tripId : twin.tripId;
    merged.set(run.departure, { ...(twin.realtime ? twin : run), tripId });
  }
  const runs = [...merged.values()]
    .map(
      ({
        routeId: _routeId,
        variant: _variant,
        startsHere: _startsHere,
        departure: _departure,
        ...run
      }) => run,
    )
    .sort((a, b) => a.time - b.time);
  return { producedAt, runs };
}

async function readBoard(id, now, mono) {
  const { payload, serverNow } = await readJson(
    NETWORK.departures.urlOf(id),
    `Board of stop ${id}`,
    // A failure pauses this stop only (src/api/http.js).
    { entry: id },
  );
  const at = serverNow ?? now;
  const board = { mono, now: at, ...parseBoard(payload, id, at) };
  noteDates({ producedAt: board.producedAt, collectedAt: at }, mono);
  return board;
}

/** A board is never served older than this, however slow the refresh is. */
const MAX_BOARD_AGE_MS = 60_000;

/**
 * How long a board stands for the next asker: a little under the shortest gap
 * the poll schedule lets two reads of a device through (`readFloorMs`, 55 s
 * for 60 s), so a tick the schedule lets through always reads — never a 60 s
 * refresh served the same board twice, two minutes old. The second of margin
 * covers the time between the schedule's clock reading and this one.
 * @param {ReturnType<import('../config.js').normalizeConfig>} config
 */
export function boardMaxAgeMs(config) {
  const interval = Math.min(config.departures_poll_frequency * 1000, MAX_BOARD_AGE_MS);
  return readFloorMs(Math.max(interval, BOARD_REBUILD_MS)) - 1_000;
}

/**
 * The board of a stop, read once per refresh interval whatever the number of
 * devices on that stop, and once for concurrent askers. A failure stands as
 * long as a board would: a dashboard reloaded on a stop that is not served
 * must not ask the source every time.
 */
async function boardOf(config, id, now, mono) {
  const last = boards.get(id);
  if (last && mono - last.mono < boardMaxAgeMs(config)) {
    if (last.error) throw last.error;
    return last;
  }
  const pending = inFlight.get(id);
  if (pending) return pending;
  const keep = (read) => {
    // A configuration change since then dropped this read.
    if (inFlight.get(id) === promise) boards.set(id, read);
  };
  const promise = readBoard(id, now, mono)
    .then(
      (board) => {
        keep(board);
        return board;
      },
      (error) => {
        keep({ mono, error });
        throw error;
      },
    )
    .finally(() => {
      if (inFlight.get(id) === promise) inFlight.delete(id);
    });
  inFlight.set(id, promise);
  return promise;
}

/** @type {WeakMap<object, { producedAt: number, collectedAt: number }>} */
const datesOfReading = new WeakMap();

/**
 * The dates of the data behind a reading, which their terms ask to show.
 * @param {object[]} departures what `fetchDepartures` returned
 */
export function datesOf(departures) {
  return datesOfReading.get(departures);
}

/**
 * The upcoming departures of one watched stop, soonest first, route filter
 * applied.
 *
 * @param {ReturnType<import('../config.js').normalizeConfig>} config
 * @param {{ id: string, routes: string[] }} stop
 * @param {{ now?: number, mono?: number }} [options] `now` only stands in for a
 *   server that does not give the time; `mono` ages the board
 * @returns {Promise<(Run & { minutes: number, gone: boolean })[]>}
 */
export async function fetchDepartures(
  config,
  stop,
  { now = Date.now(), mono = performance.now() } = {},
) {
  const board = await boardOf(config, stop.id, now, mono);
  // The time it is now: the one of the read, plus the time gone by since.
  const nowSeconds = Math.floor((board.now + Math.max(0, mono - board.mono)) / 1000);
  const departures = board.runs
    .filter((run) => run.time >= nowSeconds - DEPARTED_GRACE_SECONDS)
    .filter((run) => stop.routes.length === 0 || stop.routes.includes(normalizeRoute(run.route)))
    .map((run) => ({
      ...run,
      minutes: Math.max(0, Math.floor((run.time - nowSeconds) / 60)),
      // Its time is past: listed for the grace, not to be announced late.
      gone: run.time < nowSeconds,
    }));
  datesOfReading.set(departures, { producedAt: board.producedAt, collectedAt: board.now });
  logger.debug(`Stop ${stopPlatformId(stop)}: ${departures.length} departure(s)`);
  return departures;
}
