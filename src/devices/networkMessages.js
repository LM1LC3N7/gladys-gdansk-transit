// -----------------------------------------------------------------------------
// Device type: NETWORK MESSAGES
//
// One device for the whole network, created when "Watch the traffic messages"
// is on. Read-only, refreshed at `messages_poll_frequency`.
//
// Features, for the trams and for the other lines:
//   - "<lines> – status"  : "No message" / "Message" / "Unknown", in the
//                           configured language (text sensor) — what a scene
//                           condition or a dashboard tile compares;
//   - "<lines> – message" : the messages in force, empty without any (text
//                           sensor). They are written in Polish.
//
// The statuses keep an history: they change a few times a day at most, and the
// state cache only publishes the changes.
// -----------------------------------------------------------------------------

import {
  createLogger,
  DEVICE_FEATURE_CATEGORIES,
  DEVICE_FEATURE_TYPES,
} from '@gladysassistant/integration-sdk';
import { gladysPollFrequency } from '../config.js';
import { TEXT_FEATURE_RANGE } from './featureRange.js';
import { changedStates } from './stateCache.js';
import { publishDeviceStates } from './publish.js';
import { fetchMessages, LINES, MESSAGE_STATUS } from '../api/messages.js';
import { NETWORK } from '../network.js';

export const DEVICE_TYPE = 'transit-messages';
const PLATFORM_ID = 'network';

const logger = createLogger({ name: DEVICE_TYPE });

/** Feature key of the status of a line. */
export const statusFeatureKey = (lineId) => `${lineId}_status`;
/** Feature key of the messages of a line. */
export const messageFeatureKey = (lineId) => `${lineId}_message`;

/** The status labels, as published in the text features. */
export const STATUS_LABELS = {
  [MESSAGE_STATUS.CLEAR]: { en: 'No message', fr: 'Aucun message' },
  [MESSAGE_STATUS.MESSAGE]: { en: 'Message', fr: 'Message' },
  [MESSAGE_STATUS.UNKNOWN]: { en: 'Unknown', fr: 'Inconnu' },
};

const LABELS = {
  en: { status: 'status', message: 'message' },
  fr: { status: 'état', message: 'message' },
};

/** The blueprint of the network messages device. */
export function createMessagesBlueprint() {
  const states = (gladys, config, lines) => {
    const ids = gladys.externalIds(DEVICE_TYPE, PLATFORM_ID);
    return lines.flatMap((line) => [
      {
        device_feature_external_id: ids.feature(statusFeatureKey(line.id)),
        text: STATUS_LABELS[line.status][config.language],
      },
      {
        device_feature_external_id: ids.feature(messageFeatureKey(line.id)),
        text: line.message,
      },
    ]);
  };

  return {
    key: `${DEVICE_TYPE}:${PLATFORM_ID}`,
    type: DEVICE_TYPE,

    deviceExternalId(gladys) {
      return gladys.externalIds(DEVICE_TYPE, PLATFORM_ID).device;
    },

    pollIntervalMs(config) {
      return config.messages_poll_frequency * 1000;
    },

    buildDevice(gladys, config) {
      const ids = gladys.externalIds(DEVICE_TYPE, PLATFORM_ID);
      const labels = LABELS[config.language];
      const feature = (line, key, label, keepHistory) => ({
        name: `${line.name[config.language]} – ${label}`,
        external_id: ids.feature(key),
        category: DEVICE_FEATURE_CATEGORIES.TEXT,
        type: DEVICE_FEATURE_TYPES.TEXT.TEXT,
        ...TEXT_FEATURE_RANGE,
        read_only: true,
        has_feedback: false,
        keep_history: keepHistory,
      });
      return {
        name: `${NETWORK.stopPrefix}${NETWORK.messages.name[config.language]}`,
        external_id: ids.device,
        poll_frequency: gladysPollFrequency(config.messages_poll_frequency),
        should_poll: true,
        features: LINES.flatMap((line) => [
          feature(line, statusFeatureKey(line.id), labels.status, true),
          feature(line, messageFeatureKey(line.id), labels.message, false),
        ]),
      };
    },

    /** The messages in force (see src/api/messages.js). */
    read() {
      return fetchMessages();
    },

    /** Everything "unknown", with the cause as its message (src/devices/outage.js). */
    outageStates(gladys, config, err) {
      const message = err?.userMessage?.[config.language] ?? '';
      return states(
        gladys,
        config,
        LINES.map((line) => ({ ...line, status: MESSAGE_STATUS.UNKNOWN, message })),
      );
    },

    async onPoll(gladys, config) {
      const reading = await this.read();
      logger.info(
        `Messages: ${reading.lines.map((line) => `${line.id}=${line.status}`).join(', ')}`,
      );
      const updates = changedStates(states(gladys, config, reading.lines));
      if (updates.length > 0) {
        await publishDeviceStates(gladys, this.deviceExternalId(gladys), updates);
      }
      return reading;
    },
  };
}
