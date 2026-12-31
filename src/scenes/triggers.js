// -----------------------------------------------------------------------------
// Scene triggers (manifest `scene_triggers`, Gladys >= 5.1.0).
//
// A device feature is a state, and Gladys already knows how to start a scene
// on a state. A scene trigger is the other thing: an event, something that
// HAPPENED between two reads — the bus crossed the "5 minutes away"
// mark, a message was published for the trams. The core matches the event against the filters the scene author configured, and it
// only does equality and membership: every threshold is decided here, and
// travels as a plain value the scene can compare for equality.
//
// Events are computed from the consecutive reads of the same device, in the
// poll path (see `pollDevice` in src/devices/index.js):
//   - nothing fires on the first read after a start: there is no transition
//     without a previous value, and a container restart must not announce
//     a tram that was already there;
//   - a value the feed did not send is not a transition either.
//
// The source keeps a late run at its SCHEDULED time ("~") until it has an
// estimate, which came 42 to 44 minutes ahead on 2026-12-30: the countdown goes
// down to 0, then jumps to 43. So a scene waits, by default, for a vehicle
// tracked live; the timetable only counts for the scenes that ask for it
// (`tracking` field).
// -----------------------------------------------------------------------------

import { createLogger, GladysApiError } from '@gladysassistant/integration-sdk';
import { DEVICE_TYPE as STOP_TYPE } from '../devices/stop.js';
import { DEVICE_TYPE as MESSAGES_TYPE } from '../devices/networkMessages.js';
import { boundMessage, MESSAGE_STATUS } from '../api/messages.js';

const logger = createLogger({ name: 'scenes' });

/** Keys of the `scene_triggers` declared in the manifest. Never rename one. */
export const SCENE_TRIGGERS = {
  DEPARTURE_APPROACHING: 'departure_approaching',
  NETWORK_MESSAGE: 'network_message_changed',
};

/** Values of the `event` field of the network message trigger. */
export const MESSAGE_EVENTS = {
  NEW: 'new_message',
  CLEARED: 'cleared',
};

/**
 * The "minutes before the departure" marks a scene can wait for. They are the
 * options of the `threshold` select of the manifest: test/manifest.test.js
 * keeps both lists identical.
 */
export const DEPARTURE_THRESHOLDS = [1, 2, 3, 5, 10, 15];

/**
 * Which departures a scene counts: the options of the `tracking` select of the
 * manifest. A trigger field cannot be a checkbox (the core refuses it), and the
 * core only compares for equality: a crossing is sent once per value it
 * answers to, and the field is required so that no scene matches both.
 */
export const TRACKING = { LIVE: 'live', ALL: 'all' };

/** How a time is known, for the messages a scene writes. */
export const TIMING_LABELS = {
  live: { en: 'tracked live', fr: 'suivi en direct' },
  scheduled: { en: 'scheduled, not tracked', fr: 'prévu, non suivi' },
};

/**
 * Whether a departure is tracked, for the scene variables: a yes/no a
 * condition compares, and the words a message shows.
 * @param {{ realtime: boolean } | undefined} departure
 * @param {string} language
 */
export function timingOf(departure, language) {
  if (!departure) return { realtime: null, timing: '' };
  const label = departure.realtime ? TIMING_LABELS.live : TIMING_LABELS.scheduled;
  return { realtime: departure.realtime, timing: label[language] };
}

/** @type {Map<string, unknown>} previous reading of the messages, per blueprint key. */
const previousReadings = new Map();

/**
 * @typedef {{ above: Set<number>, tracked: boolean, fired: Set<string>, refused: Set<string>, seenAt: number, missed?: boolean }} FollowedRun
 *   `above`: the marks the run was seen above; `tracked`: a vehicle was seen on
 *   it; `fired`: the events already sent; `refused`: those of the last read that
 *   Gladys did not take; `seenAt` on the monotonic clock; `missed`: whether the last
 *   read failed
 */
/** @type {Map<string, Map<string, FollowedRun>>} per blueprint key, then run. */
const followedRuns = new Map();

/** A run not listed for this long is over: longer than the longest delay shown. */
export const FORGET_RUN_MS = 3 * 60 * 60_000;

/**
 * Forget where the runs and the messages of one device stood: the next reading
 * starts afresh (a stop in a long outage, src/devices/outage.js). What was
 * already sent is remembered: the same bus is not announced twice.
 * @param {string} key the blueprint key
 */
export function forgetSceneReading(key) {
  previousReadings.delete(key);
  for (const run of followedRuns.get(key)?.values() ?? []) {
    run.above.clear();
    run.refused.clear();
  }
}

/**
 * A read of one device failed: a bus it would have shown then gone is not announced
 * at the next good read, when it is on the board for a few seconds more.
 * @param {string} key the blueprint key
 */
export function missSceneReading(key) {
  for (const run of followedRuns.get(key)?.values() ?? []) run.missed = true;
}

/** Forget every reading (configuration change, tests). */
export function clearSceneMemory() {
  previousReadings.clear();
  followedRuns.clear();
}

/**
 * The marks the departures of a stop just crossed.
 *
 * The source identifies the run, and its scheduled time the day: a bus is
 * followed by its run, so the next bus of the same route taking the place of
 * the one that just left is never mistaken for a crossing. Every mark crossed
 * fires, not only the closest one: a stop read every five minutes can go from
 * 11 to 4 in one step, and a scene waiting for "10" is as entitled to run as
 * one waiting for "5". A run never seen above a mark does not fire it — it
 * appeared, it did not approach.
 *
 * A mark fires once per run: an estimate that goes 5, 6, 5 is one bus. Once a
 * run was tracked, its scheduled time says nothing any more: a bus 75 minutes
 * away whose tracking stops must not read as 15 minutes away.
 *
 * An event Gladys did not take is tried once more, by the next read, when it
 * is still the lowest mark of a vehicle that has not left.
 *
 * @param {Map<string, FollowedRun>} runs what is known of the runs, updated
 * @param {{ tripId: string, route: string, minutes: number, realtime: boolean, gone?: boolean }[]} departures
 * @param {number} [now] monotonic clock
 * @returns {{ departure: object, threshold: number, tracking: string, refused?: () => void }[]}
 *   `refused`: to call when Gladys did not take the event
 */
export function departureCrossings(runs, departures, now = performance.now()) {
  // What Gladys refused after the previous read is tried again by this one only.
  const refused = new Map();
  for (const [id, run] of runs) {
    refused.set(id, run.refused);
    run.refused = new Set();
    if (now - run.seenAt > FORGET_RUN_MS) runs.delete(id);
  }
  const crossings = [];
  for (const departure of departures) {
    const run = runs.get(departure.tripId) ?? {
      above: new Set(),
      tracked: false,
      fired: new Set(),
      refused: new Set(),
    };
    runs.set(departure.tripId, run);
    run.seenAt = now;
    run.tracked ||= departure.realtime;
    if (run.tracked && !departure.realtime) continue;
    // It left while the reads were failing: too late for any mark.
    const { missed } = run;
    run.missed = false;
    if (missed && departure.gone) continue;
    const answersTo = departure.realtime ? [TRACKING.LIVE, TRACKING.ALL] : [TRACKING.ALL];
    const markOf = (tracking, threshold) => `${tracking}:${threshold}`;
    for (const threshold of DEPARTURE_THRESHOLDS) {
      if (departure.minutes > threshold) {
        run.above.add(threshold);
        continue;
      }
      if (!run.above.has(threshold)) continue;
      for (const tracking of answersTo) {
        const mark = markOf(tracking, threshold);
        if (run.fired.has(mark)) continue;
        run.fired.add(mark);
        crossings.push({ departure, threshold, tracking, refused: () => run.refused.add(mark) });
      }
    }
    if (departure.gone) continue;
    for (const tracking of answersTo) {
      // "10 minutes" is not worth saying any more once "3 minutes" is true.
      const lowest = DEPARTURE_THRESHOLDS.find(
        (threshold) => departure.minutes <= threshold && run.fired.has(markOf(tracking, threshold)),
      );
      if (refused.get(departure.tripId)?.has(markOf(tracking, lowest))) {
        crossings.push({ departure, threshold: lowest, tracking });
      }
    }
  }
  return crossings;
}

/** The connection was never made: the event did not leave. */
const NOT_CONNECTED = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/**
 * Whether Gladys certainly did not take an event: it answered with a refusal,
 * or was never reached. An answer that does not come (the timeout, a connection
 * cut) says nothing: the scene may have run, and must not run twice.
 * @param {Error & { cause?: Error & { code?: string, syscall?: string, errors?: Error[] } }} err
 */
export function wasNotTaken(err) {
  if (err instanceof GladysApiError) return true;
  // One error per address tried, when the name of Gladys has several.
  return [err?.cause, ...(err?.cause?.errors ?? [])].some(
    (cause) => NOT_CONNECTED.has(cause?.code) || cause?.syscall === 'connect',
  );
}

/**
 * The message events between two reads: a text that was not there before, or
 * the last message gone. A message that only leaves others behind is no event.
 *
 * @param {{ lines: { id: string, status: string, messages: string[] }[] }} previous
 * @param {{ lines: { id: string, status: string, message: string, messages: string[] }[] }} current
 * @returns {{ line: object, event: string, message: string }[]}
 */
export function messageEvents(previous, current) {
  const before = new Map(previous.lines.map((line) => [line.id, line]));
  const events = [];
  for (const line of current.lines) {
    const was = before.get(line.id);
    if (!was) continue;
    const fresh = line.messages.filter((text) => !was.messages.includes(text));
    if (fresh.length > 0) {
      events.push({ line, event: MESSAGE_EVENTS.NEW, message: boundMessage(fresh.join(' · ')) });
    } else if (was.messages.length > 0 && line.status === MESSAGE_STATUS.CLEAR) {
      events.push({ line, event: MESSAGE_EVENTS.CLEARED, message: '' });
    }
  }
  return events;
}

/**
 * The messages to compare the next ones with: a line whose messages were announced
 * but not given (unknown, without a text) keeps those it had.
 * @param {{ lines: { id: string, messages: string[] }[] } | undefined} previous
 * @param {{ lines: { id: string, status: string, messages: string[] }[] }} current
 */
function lastKnownMessages(previous, current) {
  const before = new Map((previous?.lines ?? []).map((line) => [line.id, line]));
  const hidden = ({ status, messages }) =>
    status === MESSAGE_STATUS.UNKNOWN && messages.length === 0;
  return {
    lines: current.lines.map((line) => (hidden(line) ? (before.get(line.id) ?? line) : line)),
  };
}

/**
 * The scene events a read produced, as `{ key, data, refused }`: `key` and `data`
 * ready for `publishSceneEvent`.
 *
 * The `stop` field is a `source: "devices"` select: the core compares the
 * external_id sent here with the device the author picked. The network message
 * trigger has no device field — there is one such device — but a `line` one.
 *
 * @param {object} blueprint the blueprint that was read
 * @param {string} deviceExternalId
 * @param {string} name the name of the device, for the scene variables
 * @param {unknown} reading the reading that was just made
 * @param {string} language of the names given to the scene
 * @returns {{ key: string, data: Record<string, string | number | boolean | null>,
 *   refused?: () => void }[]}
 */
function sceneEventsOf(blueprint, deviceExternalId, name, reading, language) {
  if (blueprint.type === MESSAGES_TYPE) {
    const previous = previousReadings.get(blueprint.key);
    previousReadings.set(blueprint.key, lastKnownMessages(previous, reading));
    if (previous === undefined) return [];
    return messageEvents(previous, reading).map(({ line, event, message }) => ({
      key: SCENE_TRIGGERS.NETWORK_MESSAGE,
      data: { line: line.id, line_name: line.name[language], event, message },
    }));
  }
  if (blueprint.type !== STOP_TYPE) return [];
  if (!followedRuns.has(blueprint.key)) followedRuns.set(blueprint.key, new Map());
  return departureCrossings(followedRuns.get(blueprint.key), reading).map(
    ({ departure, threshold, tracking, refused }) => ({
      key: SCENE_TRIGGERS.DEPARTURE_APPROACHING,
      data: {
        stop: deviceExternalId,
        stop_name: name,
        route: departure.route,
        threshold: String(threshold),
        tracking,
        minutes: departure.minutes,
        ...timingOf(departure, language),
      },
      refused,
    }),
  );
}

/**
 * Remember a fresh reading of a device and fire the scene events it produced.
 *
 * @param {object} gladys
 * @param {object} blueprint
 * @param {string} name the name of the device, for the scene variables
 * @param {unknown} reading what `blueprint.onPoll` returned
 * @param {string} language of the names given to the scene
 */
export async function publishSceneEvents(gladys, blueprint, name, reading, language) {
  if (reading === undefined || reading === null) {
    return;
  }
  const events = sceneEventsOf(
    blueprint,
    blueprint.deviceExternalId(gladys),
    name,
    reading,
    language,
  );
  for (const { key, data, refused } of events) {
    try {
      await gladys.publishSceneEvent(key, data);
      logger.info(`Scene event ${key} fired for ${name}`);
    } catch (err) {
      if (wasNotTaken(err)) refused?.();
      logger.warn(`Scene event ${key} for ${name} could not be published: ${err.message}`);
    }
  }
}
