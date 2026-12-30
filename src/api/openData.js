// -----------------------------------------------------------------------------
// What the two open-data sources share (the board of a stop, the messages of
// the network): one bounded JSON read, errors the user can act on, the clock
// the data are judged with, and the dates their terms ask to show.
//
// The age of the data is judged with the server's own clock (its `Date`
// header) when it gives one: a home whose clock is ten minutes off must not
// take a live board for a dead one, nor show every bus ten minutes early.
// -----------------------------------------------------------------------------

import {
  MAX_ERROR_BODY_BYTES,
  readBodyText,
  request,
  ResponseTooLargeError,
  SourcePausedError,
} from './http.js';
import { NETWORK, TIME_ZONE } from '../network.js';

const SOURCE = NETWORK.operator;

/** Error of the open data, with the explanation the user can act on. */
export class RealtimeApiError extends Error {
  /**
   * @param {string} message technical message, for the logs
   * @param {{ status?: number, userMessage?: { en: string, fr: string } }} [details]
   */
  constructor(message, { status, userMessage } = {}) {
    super(message);
    this.name = 'RealtimeApiError';
    this.status = status;
    this.userMessage = userMessage;
  }
}

/** An answer that is not the data: a web page, an empty or cut file. */
export const UNREADABLE_MESSAGE = {
  en: `The ${SOURCE.en} answered something unreadable (a web page, an empty or cut file): the next refresh will try again.`,
  fr: `Les ${SOURCE.fr} ont répondu quelque chose d’illisible (une page web, un fichier vide ou coupé) : le prochain rafraîchissement réessaiera.`,
};

/**
 * @param {string} what the source, for the logs
 * @param {string} why
 */
export function unreadable(what, why) {
  return new RealtimeApiError(`${what}: ${why}`, { userMessage: UNREADABLE_MESSAGE });
}

const goneMessage = (status) => ({
  en: `The ${SOURCE.en} no longer publish this source (HTTP ${status}): no value is shown until it comes back.`,
  fr: `Les ${SOURCE.fr} ne publient plus cette source (HTTP ${status}) : aucune valeur n’est affichée jusqu’à son retour.`,
});

const isGone = (status) => status === 404 || status === 410;

/** What a refused request means for the user. */
function refusedMessage(status) {
  if (isGone(status)) return goneMessage(status);
  if (status === 429) {
    return {
      en: `The ${SOURCE.en} limit the requests right now: the integration waits before trying again.`,
      fr: `Les ${SOURCE.fr} limitent les requêtes en ce moment : l’intégration attend avant de réessayer.`,
    };
  }
  return {
    en: `The ${SOURCE.en} answered with an error (HTTP ${status}).`,
    fr: `Les ${SOURCE.fr} ont répondu par une erreur (HTTP ${status}).`,
  };
}

// No "next try in N min": the text stays on the device while the pause grows.
function pausedMessage(err) {
  const why = isGone(err.status)
    ? goneMessage(err.status)
    : {
        en: `The ${SOURCE.en} did not answer well lately.`,
        fr: `Les ${SOURCE.fr} ont mal répondu ces derniers temps.`,
      };
  return {
    en: `${why.en} The integration tries again by itself.`,
    fr: `${why.fr} L’intégration réessaie seule.`,
  };
}

/**
 * Read one JSON document of the open data.
 *
 * @param {string} url
 * @param {string} what the source, for the logs
 * @param {{ entry?: string }} [options] `entry`: see `request` in http.js
 * @returns {Promise<{ payload: unknown, serverNow: number | null }>} `payload`
 *   is undefined for an empty body; `serverNow` in ms, null without a readable
 *   `Date` header
 */
export async function readJson(url, what, { entry } = {}) {
  let response;
  let text;
  try {
    response = await request(url, {
      headers: { Accept: 'application/json' },
      // A source taken off the server is asked again ever later.
      pauseGone: true,
      entry,
    });
    // An error body is read too, and dropped: whatever its type, it is bounded.
    text = await readBodyText(response, response.ok ? undefined : MAX_ERROR_BODY_BYTES);
  } catch (err) {
    if (err instanceof SourcePausedError) {
      throw new RealtimeApiError(`${what}: ${err.message}`, { userMessage: pausedMessage(err) });
    }
    if (response && !response.ok) text = '';
    else if (err instanceof ResponseTooLargeError) throw unreadable(what, err.message);
    else {
      throw new RealtimeApiError(`${what} unreachable: ${err.message}`, {
        userMessage: {
          en: `The ${SOURCE.en} do not answer right now.`,
          fr: `Les ${SOURCE.fr} ne répondent pas pour l’instant.`,
        },
      });
    }
  }
  if (!response.ok) {
    throw new RealtimeApiError(`${what} answered HTTP ${response.status}`, {
      status: response.status,
      userMessage: refusedMessage(response.status),
    });
  }
  const date = Date.parse(response.headers.get('date') ?? '');
  const serverNow = Number.isFinite(date) ? date : null;
  if (text.trim() === '') return { payload: undefined, serverNow };
  try {
    return { payload: JSON.parse(text), serverNow };
  } catch {
    // The text itself is never quoted: it is the source's, not ours.
    throw unreadable(what, 'not JSON');
  }
}

/** How far ahead of the clock a date of the data may read (clocks drift). */
export const FUTURE_SECONDS = 5 * 60;

/**
 * The date the data were produced, checked.
 * @param {unknown} value
 * @param {number} now ms
 * @param {string} what the source, for the logs
 * @returns {number} ms
 */
export function productionDate(value, now, what) {
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(at)) throw unreadable(what, 'no production date');
  if (at - now > FUTURE_SECONDS * 1000) {
    throw new RealtimeApiError(`${what} is dated in the future`, {
      userMessage: {
        en: `The ${SOURCE.en} are dated in the future: they cannot be trusted, no value is shown.`,
        fr: `Les ${SOURCE.fr} sont datées dans le futur : impossible de s’y fier, aucune valeur n’est affichée.`,
      },
    });
  }
  return at;
}

// --- Dates ---------------------------------------------------------------------

// One formatter per language, made once: a new Intl.DateTimeFormat at every
// call makes the memory of the container grow.
const DATE_TIME = {
  en: new Intl.DateTimeFormat('en-GB', {
    timeZone: TIME_ZONE,
    dateStyle: 'medium',
    timeStyle: 'short',
  }),
  fr: new Intl.DateTimeFormat('fr-FR', {
    timeZone: TIME_ZONE,
    dateStyle: 'short',
    timeStyle: 'short',
  }),
};

// "30/12, 15:59" and "15:59", for the one line a widget has.
const DAY_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});
const TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
});

/**
 * A date and time as people read it, in the time of Gdańsk.
 * @param {number} ms
 * @returns {{ en: string, fr: string }}
 */
export function dateTime(ms) {
  return { en: DATE_TIME.en.format(ms), fr: DATE_TIME.fr.format(ms) };
}

/**
 * The attribution the terms ask for: the source, the date the data were
 * produced and the date they were collected.
 * @param {{ producedAt: number, collectedAt: number } | null} dates
 * @returns {{ en: string, fr: string }}
 */
export function attribution(dates) {
  const { source } = NETWORK.attribution;
  if (!dates) return { en: `Source: ${source}.`, fr: `Source : ${source}.` };
  const produced = dateTime(dates.producedAt);
  const collected = dateTime(dates.collectedAt);
  return {
    en: `Source: ${source}, data produced ${produced.en}, collected ${collected.en}.`,
    fr: `Source : ${source}, données produites le ${produced.fr}, relevées le ${collected.fr}.`,
  };
}

/**
 * The same in the 80 characters of a widget caption, less the 9 of its note on
 * the scheduled times: the source without its address.
 * @param {{ producedAt: number, collectedAt: number } | null | undefined} dates
 * @returns {{ en: string, fr: string }}
 */
export function shortAttribution(dates) {
  const { shortSource } = NETWORK.attribution;
  if (!dates) return { en: `Source: ${shortSource}`, fr: `Source : ${shortSource}` };
  const produced = DAY_TIME.format(dates.producedAt).replace(',', '');
  const collected = TIME.format(dates.collectedAt);
  return {
    en: `Source: ${shortSource}, ${produced}, read ${collected}`,
    fr: `Source : ${shortSource}, ${produced}, lu ${collected}`,
  };
}

/** How often, at most, the status line is refreshed for its dates alone. */
export const DATES_REFRESH_MS = 60 * 60_000;

/** @type {{ producedAt: number, collectedAt: number } | null} */
let latestDates = null;
/** @type {number | null} on the monotonic clock */
let announcedAt = null;
/** @type {(() => unknown) | null} */
let listener = null;

/** The dates of the last good read, for the status line. */
export function lastDates() {
  return latestDates;
}

/**
 * Called after the first good read, then once an hour at most: the status
 * line carries the dates of the data.
 * @param {(() => unknown) | null} fn
 */
export function setDatesListener(fn) {
  listener = fn;
}

/**
 * Remember the dates of a good read.
 * @param {{ producedAt: number, collectedAt: number }} dates
 * @param {number} [mono]
 */
export function noteDates(dates, mono = performance.now()) {
  latestDates = dates;
  if (announcedAt !== null && mono - announcedAt < DATES_REFRESH_MS) return;
  announcedAt = mono;
  listener?.();
}

/** Forget the dates (configuration change, tests). */
export function clearDates() {
  latestDates = null;
  announcedAt = null;
}
