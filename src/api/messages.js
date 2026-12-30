// -----------------------------------------------------------------------------
// The messages of the traffic control room ("Bieżąca sytuacja komunikacyjna"),
// from the open data of the city: one JSON document for the whole network,
// rebuilt every minute, holding the messages in force — none, most of the time.
//
// A message names lines, not a severity: the integration says "a message is in
// force for the trams", never "disrupted" or "normal", which the source does
// not say. A line number is a tram or not from the line table
// (src/api/stops.js); a message without any line is about everything.
//
// "No message" is only said on the word of a fresh, well-formed document: an
// old, empty or broken one is a failed read.
//
// The document was empty on 2026-12-30: the fields come from its published
// description, and every one of them is read as possibly missing. A message in
// a form nobody expected (a date or a line that cannot be read, no text) may
// or may not be about the trams, or in force: the lines it may be about are
// "unknown", with its text, never "no message".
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
import { modeOfLine } from './stops.js';
import { NETWORK, TIME_ZONE } from '../network.js';

const logger = createLogger({ name: 'messages' });

/** The lines of the device, from src/network.js. Never rename an id. */
export const LINES = NETWORK.messages.lines;

/** What a line can be, from the integration's point of view. */
export const MESSAGE_STATUS = { CLEAR: 'clear', MESSAGE: 'message', UNKNOWN: 'unknown' };

/** A document older than this says nothing about now (it is rebuilt each minute). */
export const DEAD_MESSAGES_SECONDS = 15 * 60;

/** The longest text published for a line. */
export const MAX_MESSAGE = 500;
/** The longest field read: the message is cut at MAX_MESSAGE anyway. */
const MAX_FIELD = 20_000;
/** The most messages read. */
const MAX_MESSAGES = 200;

const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  bdquo: '„',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
  oacute: 'ó',
  Oacute: 'Ó',
};

/** The character of an HTML entity; an unknown one is kept as written. */
function readEntity(entity, name) {
  const numeric = /^#(?:x([0-9a-f]{1,6})|(\d{1,7}))$/i.exec(name);
  if (!numeric) return ENTITIES[name] ?? entity;
  const code = numeric[1] ? parseInt(numeric[1], 16) : Number(numeric[2]);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
}

/**
 * An HTML text read as one line of plain text: tags dropped, entities read,
 * blank runs folded.
 * @param {unknown} text
 */
export function flattenText(text) {
  if (typeof text !== 'string') return '';
  return text
    .slice(0, MAX_FIELD)
    .replace(/<\/?(p|li|ul|ol|div|br|tr|td|h\d)\b[^<>]*>/gi, ' ')
    .replace(/<[^<>]*>/g, '')
    .replace(/&(#?\w{1,10});/g, readEntity)
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * A message cut cleanly at a word within the limit, with an ellipsis.
 * @param {string} text
 */
export function boundMessage(text) {
  if (text.length <= MAX_MESSAGE) return text;
  const cut = text.slice(0, MAX_MESSAGE - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > MAX_MESSAGE / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

// "2026-12-30 16:05:00" in the time of Gdańsk. Made once: a new formatter at
// every call makes the memory grow.
const LOCAL_TIME = new Intl.DateTimeFormat('sv-SE', {
  timeZone: TIME_ZONE,
  dateStyle: 'short',
  timeStyle: 'medium',
});

// "0000-00-00", "0001-01-01" and "1970-01-01" are how software writes "none".
const FIRST_YEAR = '2000';

/**
 * A date of a message, or null when it cannot be read: `wall`, what the clocks
 * of Gdańsk show then (a day alone stays a day), and `at` (ms) when it carries
 * a zone.
 * @param {unknown} value
 * @returns {{ wall: string, at?: number } | null}
 */
function readDate(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text < FIRST_YEAR) return null;
  // The 13th month, or the 30th of February, is no date.
  const day = text.slice(0, 10);
  const midnight = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(midnight) || !new Date(midnight).toISOString().startsWith(day)) return null;
  const local = /^.{10}(?:[T ]((?:[01]\d|2[0-4]):[0-5]\d(?::[0-5]\d)?)(?:\.\d+)?)?$/.exec(text);
  if (local) return { wall: local[1] ? `${day} ${local[1]}` : day };
  if (!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:?\d\d)$/.test(text)) return null;
  const at = Date.parse(text);
  return Number.isFinite(at) ? { wall: LOCAL_TIME.format(at), at } : null;
}

/**
 * Where now stands against a date of a message: before it (-1), at or after it
 * (1), or 0 when the date cannot be read. A date without a zone is in the time
 * of Gdańsk; a day alone counts whole.
 * @param {unknown} value
 * @param {number} now ms
 */
export function compareNow(value, now) {
  const date = readDate(value);
  if (!date) return 0;
  if (date.at !== undefined) return Math.sign(now - date.at);
  const current = LOCAL_TIME.format(now).slice(0, date.wall.length);
  return current < date.wall ? -1 : current === date.wall ? 0 : 1;
}

const isMissing = (value) =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

/**
 * Whether the dates of a message can be trusted: each one missing (no limit)
 * or readable, and its end not before its start.
 */
function hasClearPeriod({ publishFrom, publishTo }) {
  const [from, to] = [readDate(publishFrom), readDate(publishTo)];
  if ((!from && !isMissing(publishFrom)) || (!to && !isMissing(publishTo))) return false;
  if (!from || !to) return true;
  const length = Math.min(from.wall.length, to.wall.length);
  return from.wall.slice(0, length) <= to.wall.slice(0, length);
}

/** Whether a message is in force. A date that is missing never hides one. */
export function isInForce(entry, now) {
  return compareNow(entry.publishFrom, now) >= 0 && compareNow(entry.publishTo, now) <= 0;
}

/** The longest list of lines shown in front of a message. */
const MAX_LINES = 100;

/**
 * The lines of a message, given as a list or as "8, 12".
 * @param {unknown} value
 * @returns {{ named: string, modes: Set<string>, clear: boolean }} `clear`:
 *   every line named was recognised, or none is named
 */
function readLines(value) {
  const items = (Array.isArray(value) ? value : [value]).filter((item) => !isMissing(item));
  const readable = items.filter((item) => typeof item === 'string' || Number.isFinite(item));
  const numbers = readable
    .flatMap((item) => flattenText(String(item)).split(/[,;]/))
    .map((line) => line.trim())
    .filter(Boolean);
  const modes = numbers.map(modeOfLine);
  return {
    named: numbers.join(', ').slice(0, MAX_LINES),
    modes: new Set(modes.filter(Boolean)),
    clear: readable.length === items.length && !modes.includes(null),
  };
}

/** "title – summary": the text of one message, empty when it has none. */
function messageText(entry) {
  const title = flattenText(entry.title);
  const detail = flattenText(entry.summary) || flattenText(entry.content);
  const parts = detail && detail !== title ? [title, detail] : [title];
  return parts.filter(Boolean).join(' – ') || flattenText(entry.url);
}

/**
 * The state of each line out of the document.
 *
 * @param {unknown} payload the JSON of the source, undefined for an empty body
 * @param {number} now ms
 * @returns {{ producedAt: number, lines: { id: string, name: { en: string, fr: string },
 *   status: string, message: string, messages: string[] }[] }}
 */
export function parseMessages(payload, now) {
  const what = 'Traffic messages';
  const results = payload?.results;
  if (!Array.isArray(results)) throw unreadable(what, 'no list of messages');
  const producedAt = productionDate(payload.metadata?.generationDate, now, what);
  const minutes = Math.round((now - producedAt) / 60_000);
  if (now - producedAt > DEAD_MESSAGES_SECONDS * 1000) {
    throw new RealtimeApiError(`${what} are ${minutes} minutes old`, {
      userMessage: {
        // The date of the document, not its age: the text stays on the device.
        en: `The traffic messages have not been updated since ${dateTime(producedAt).en} (Gdańsk time): unknown.`,
        fr: `Les messages du réseau ne sont plus mis à jour depuis le ${dateTime(producedAt).fr} (heure de Gdańsk) : état inconnu.`,
      },
    });
  }
  const entries = results
    .slice(0, MAX_MESSAGES)
    .filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry));
  // Messages announced, none of them readable: not "no message".
  if (entries.length === 0 && (results.length > 0 || payload.count > 0)) {
    throw unreadable(what, 'messages announced but not readable');
  }

  // A message announced but not read may be about anything.
  const unread = entries.length < results.length || payload.count > results.length;

  const messages = new Map(LINES.map(({ id }) => [id, []]));
  /** The lines a message is about without a doubt. */
  const certain = new Set();
  for (const entry of entries) {
    const clearPeriod = hasClearPeriod(entry);
    if (clearPeriod && !isInForce(entry, now)) continue;
    const { named, modes, clear } = readLines(entry.lineNumbers);
    const written = messageText(entry);
    const text = `${named ? `${named}: ` : ''}${written || '(…)'}`;
    const concerned = clear && modes.size > 0 ? modes : messages.keys();
    for (const mode of concerned) {
      if (!messages.get(mode).includes(text)) messages.get(mode).push(text);
      const about = modes.has(mode) || (clear && modes.size === 0);
      if (about && clearPeriod && written) certain.add(mode);
    }
  }
  const statusOf = (id) => {
    if (certain.has(id)) return MESSAGE_STATUS.MESSAGE;
    return messages.get(id).length > 0 || unread ? MESSAGE_STATUS.UNKNOWN : MESSAGE_STATUS.CLEAR;
  };
  return {
    producedAt,
    lines: LINES.map((line) => {
      const own = messages.get(line.id);
      return {
        ...line,
        status: statusOf(line.id),
        message: boundMessage(own.join(' · ')),
        messages: own,
      };
    }),
  };
}

/**
 * Read the messages in force.
 * @param {{ now?: number }} [options] stands in for a server that does not
 *   give the time
 */
export async function fetchMessages({ now = Date.now() } = {}) {
  const { payload, serverNow } = await readJson(NETWORK.messages.url, 'Traffic messages');
  const at = serverNow ?? now;
  const state = { collectedAt: at, ...parseMessages(payload, at) };
  noteDates({ producedAt: state.producedAt, collectedAt: at });
  logger.debug(`Messages: ${state.lines.map((line) => `${line.id}=${line.status}`).join(', ')}`);
  return state;
}
