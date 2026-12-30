// -----------------------------------------------------------------------------
// Dashboard widgets (manifest `widgets`, Gladys >= 5.1.0).
//
// The devices already put every value on the dashboard, one feature per tile,
// and that is exactly what a departure board is bad at. A widget is a card
// the integration composes itself:
//   - departures       : the board of a stop, soonest first;
//   - network_messages : the messages in force on the network.
// Both carry the source of the data and their dates, which their terms ask for.
//
// Each card reads through the same `read` as the poll, and takes the poll's
// last reading while it is younger than the card's own lifetime on the
// dashboard (src/devices/readings.js): a dashboard left open on a tablet must
// not read the operator's API for nothing.
//
// Nothing here throws at the dashboard. A device of the wrong kind, a device
// removed from the watch lists or an API that is down all render as a card
// saying so — an empty or failed widget tells the user nothing.
// -----------------------------------------------------------------------------

import {
  createLogger,
  WIDGET_COLORS,
  WIDGET_TEXT_VARIANTS,
} from '@gladysassistant/integration-sdk';
import {
  DeviceSelectionError,
  deviceName,
  findSelectedBlueprint,
  messagesBlueprint,
} from '../devices/index.js';
import { sharedReading } from '../devices/readings.js';
import { DEVICE_TYPE as STOP_TYPE, NO_DEPARTURE } from '../devices/stop.js';
import { STATUS_LABELS } from '../devices/networkMessages.js';
import { MESSAGE_STATUS } from '../api/messages.js';
import { RealtimeApiError, shortAttribution } from '../api/openData.js';
import { datesOf } from '../api/realtime.js';
import { NETWORK } from '../network.js';

const logger = createLogger({ name: 'widgets' });

/** Keys of the `widgets` declared in the manifest. Never rename one. */
export const WIDGET_KEYS = {
  DEPARTURES: 'departures',
  MESSAGES: 'network_messages',
};

// How long the core may serve a card before pulling it again.
const TTL_SECONDS = {
  [WIDGET_KEYS.DEPARTURES]: 30,
  [WIDGET_KEYS.MESSAGES]: 120,
};

// The core waits 15 s for a widget, then shows "data unavailable" until the
// dashboard is reloaded. Past this deadline the card says it is loading, and
// the read keeps going: it is remembered, so the re-pull finds it.
export const PULL_DEADLINE_MS = 9000;
const LOADING_TTL_SECONDS = 15;

// The core caps a status list at ten rows, and a card is read at a glance.
const BOARD_ROWS = 8;
// The content budget of the widget contract (see the SDK's
// validateWidgetContent): a body text holds 300 characters, a heading 40.
const BODY_MAX = 300;
const HEADING_MAX = 40;

const { NEUTRAL, SUCCESS, WARNING } = WIDGET_COLORS;

/** Cut a text to a budget, with an ellipsis when it was longer. */
export function truncate(text, max) {
  const value = String(text ?? '');
  return value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Settle with the promise, or with null once the deadline passed.
 * @param {Promise<object>} promise
 * @param {number} deadlineMs
 * @returns {Promise<object|null>}
 */
function withDeadline(promise, deadlineMs) {
  promise.catch((err) => logger.debug(`Widget read failed after the deadline: ${err.message}`));
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), deadlineMs);
    timer.unref?.();
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** A one-paragraph card, for everything that is not data. */
function messageContent(ttlSeconds, message) {
  return {
    ttl_seconds: ttlSeconds,
    components: [{ type: 'text', variant: WIDGET_TEXT_VARIANTS.BODY, text: message }],
  };
}

const heading = (name) => ({
  type: 'text',
  variant: WIDGET_TEXT_VARIANTS.HEADING,
  // A localized name ({ en, fr }) is cut language by language.
  text:
    typeof name === 'string'
      ? truncate(name, HEADING_MAX)
      : { en: truncate(name.en, HEADING_MAX), fr: truncate(name.fr, HEADING_MAX) },
});

/**
 * The source of the data and their dates, as the last line of a card.
 * @param {{ producedAt: number, collectedAt: number } | undefined} dates
 * @param {{ en: string, fr: string }} [before] a note put in front
 */
function sourceCaption(dates, before = { en: '', fr: '' }) {
  const { en, fr } = shortAttribution(dates);
  return {
    type: 'text',
    variant: WIDGET_TEXT_VARIANTS.CAPTION,
    text: { en: `${before.en}${en}`, fr: `${before.fr}${fr}` },
  };
}

/**
 * The countdown of one departure as the board displays it.
 * @param {number} minutes
 */
function formatMinutes(minutes) {
  return minutes === 0 ? { en: 'Now', fr: 'À l’arrêt' } : `${minutes} min`;
}

/**
 * The card of a stop: the next departure as a tile, the board below.
 *
 * @param {string} name
 * @param {{ route: string, minutes: number, delaySeconds?: number }[]} departures
 * @param {{ producedAt: number, collectedAt: number }} [dates]
 */
export function departuresContent(name, departures, dates) {
  const components = [heading(name)];
  const [next] = departures;
  if (!next) {
    // A row, not a text: a card holds two texts, its name and its source.
    components.push({
      type: 'status',
      items: [{ label: NO_DEPARTURE, value: '–', color: NEUTRAL }],
    });
    components.push(sourceCaption(dates));
    return { ttl_seconds: TTL_SECONDS[WIDGET_KEYS.DEPARTURES], components };
  }

  const scheduled = departures.slice(0, BOARD_ROWS).some((departure) => !departure.realtime);
  components.push({
    type: 'value',
    value: next.minutes,
    unit: 'min',
    label: routeLabel(next, 24),
    icon: 'clock',
    color: next.realtime ? SUCCESS : NEUTRAL,
  });
  components.push({
    type: 'status',
    items: departures.slice(0, BOARD_ROWS).map((departure) => ({
      label: routeLabel(departure, 40),
      value: departure.realtime
        ? formatMinutes(departure.minutes)
        : formatScheduled(departure.minutes),
      // Green is a vehicle the operator tracks, grey the timetable; a tracked
      // one more than five minutes late is worth a glance before leaving.
      color: !departure.realtime
        ? NEUTRAL
        : (departure.delaySeconds ?? 0) > 300
          ? WARNING
          : SUCCESS,
    })),
  });
  components.push(
    sourceCaption(dates, scheduled ? { en: '~ sched. ', fr: '~ prévu. ' } : undefined),
  );
  return { ttl_seconds: TTL_SECONDS[WIDGET_KEYS.DEPARTURES], components };
}

/**
 * "Route 8 → Jelitkowo": the route, and where it goes when the source said so.
 * @param {{ route: string, headsign?: string }} departure
 * @param {number} max the budget of the component
 */
function routeLabel(departure, max) {
  const direction = departure.headsign ? ` → ${departure.headsign}` : '';
  return {
    en: truncate(`Route ${departure.route}${direction}`, max),
    fr: truncate(`Ligne ${departure.route}${direction}`, max),
  };
}

/** A scheduled countdown, marked "~". */
function formatScheduled(minutes) {
  return minutes === 0 ? { en: '~ Now', fr: '~ À l’arrêt' } : `~${minutes} min`;
}

const STATUS_COLORS = {
  [MESSAGE_STATUS.CLEAR]: SUCCESS,
  [MESSAGE_STATUS.MESSAGE]: WARNING,
  [MESSAGE_STATUS.UNKNOWN]: NEUTRAL,
};

/**
 * The card of the network messages: one row per kind of line, then the
 * messages in force, a message about both written once. A card holds two texts:
 * the messages take the place of its name.
 * @param {Awaited<ReturnType<import('../api/messages.js').fetchMessages>>} reading
 */
export function messagesContent(reading) {
  const texts = [...new Set(reading.lines.flatMap((line) => line.messages))];
  const components = texts.length > 0 ? [] : [heading(NETWORK.messages.name)];
  components.push({
    type: 'status',
    items: reading.lines.map((line) => ({
      label: line.name,
      value: STATUS_LABELS[line.status],
      color: STATUS_COLORS[line.status],
    })),
  });
  if (texts.length > 0) {
    components.push({
      type: 'text',
      variant: WIDGET_TEXT_VARIANTS.BODY,
      text: truncate(texts.join(' · '), BODY_MAX),
    });
  }
  components.push(sourceCaption(reading));
  return { ttl_seconds: TTL_SECONDS[WIDGET_KEYS.MESSAGES], components };
}

/** The poll's last reading when fresh enough, else one shared read. */
function latestReading(blueprint, config, widgetKey) {
  return sharedReading(blueprint, config, { maxAgeMs: TTL_SECONDS[widgetKey] * 1000 });
}

const RAW_WIDGETS = {
  async [WIDGET_KEYS.DEPARTURES](gladys, { settings, config }) {
    const blueprint = findSelectedBlueprint(gladys, settings.stop, config, STOP_TYPE);
    const departures = await latestReading(blueprint, config, WIDGET_KEYS.DEPARTURES);
    return departuresContent(
      deviceName(gladys, blueprint, config),
      departures,
      datesOf(departures),
    );
  },

  async [WIDGET_KEYS.MESSAGES](_gladys, { config }) {
    const blueprint = messagesBlueprint(config);
    return messagesContent(await latestReading(blueprint, config, WIDGET_KEYS.MESSAGES));
  },
};

/**
 * Handlers of the widgets, by key, with every failure turned into a card that
 * says what is wrong.
 */
export const WIDGETS = Object.fromEntries(
  Object.entries(RAW_WIDGETS).map(([key, handler]) => [
    key,
    async (gladys, context, { deadlineMs = PULL_DEADLINE_MS } = {}) => {
      try {
        const content = await withDeadline(handler(gladys, context), deadlineMs);
        if (content === null) {
          logger.info(`Widget ${key}: no answer within ${deadlineMs} ms, serving a loading card`);
          return messageContent(LOADING_TTL_SECONDS, {
            en: 'Reading the data, this takes longer than usual…',
            fr: 'Lecture des données, plus longue que d’habitude…',
          });
        }
        return content;
      } catch (err) {
        if (err instanceof DeviceSelectionError) {
          return messageContent(TTL_SECONDS[key], err.userMessage);
        }
        if (err instanceof RealtimeApiError && err.userMessage) {
          logger.warn(`Widget ${key} failed: ${err.message}`);
          return messageContent(TTL_SECONDS[key], err.userMessage);
        }
        logger.warn(`Widget ${key} failed: ${err.message}`);
        return messageContent(TTL_SECONDS[key], {
          en: truncate(`The data could not be read right now (${err.message}).`, BODY_MAX),
          fr: truncate(
            `Les données n’ont pas pu être lues pour l’instant (${err.message}).`,
            BODY_MAX,
          ),
        });
      }
    },
  ]),
);
