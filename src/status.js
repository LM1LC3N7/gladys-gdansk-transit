// -----------------------------------------------------------------------------
// The connection status shown in the Configuration screen of the integration.
//
// For somebody who is not technical, this line IS the user interface: it is
// the one place Gladys shows what the integration is doing. So it never says
// "connected" and stops there — it says what the user has to do next, in the
// order they have to do it:
//   1. nothing to show yet: locate the house in Gladys, or type a stop code;
//   2. devices waiting: open the Discovery tab and press "Add";
//   3. everything added: what is watched, and where the data come from.
//
// Each message fits in a couple of lines of the Configuration screen.
// -----------------------------------------------------------------------------

import { buildBlueprints } from './devices/index.js';
import { outageOf } from './devices/outage.js';
import { getSuggestions } from './devices/suggestions.js';
import { DEVICE_TYPE as MESSAGES_TYPE } from './devices/networkMessages.js';
import { attribution, lastDates } from './api/openData.js';
import { NETWORK } from './network.js';

/** "3 arrêts et les messages du réseau" — or its English twin. */
export function inventory({ stops, messages }) {
  const plural = stops > 1 ? 's' : '';
  const en = stops > 0 ? [`${stops} stop${plural}`] : [];
  const fr = stops > 0 ? [`${stops} arrêt${plural}`] : [];
  if (messages) {
    en.push('the traffic messages');
    fr.push('les messages du réseau');
  }
  return { en: en.join(' and '), fr: fr.join(' et ') };
}

/** What a list of blueprints holds, for `inventory`. */
function countOf(blueprints) {
  const messages = blueprints.filter(({ type }) => type === MESSAGES_TYPE).length;
  return { stops: blueprints.length - messages, messages: messages > 0 };
}

const NOTHING_YET = {
  no_location: {
    en: 'To find the stops near you, set the address of your house in Gladys (Settings → Houses), then save this configuration again. Or type a stop code below.',
    fr: 'Pour trouver les arrêts près de chez vous, indiquez l’adresse de votre maison dans Gladys (Paramètres → Maisons), puis enregistrez à nouveau cette configuration. Ou tapez un code d’arrêt ci-dessous.',
  },
  no_house: {
    en: 'Gladys did not share the location of your house: type a stop code below, or reinstall the integration and accept the location access.',
    fr: 'Gladys n’a pas partagé la position de votre maison : tapez un code d’arrêt ci-dessous, ou réinstallez l’intégration en acceptant l’accès à la position.',
  },
  failed: {
    en: 'The stops near your house could not be looked up right now: save the configuration again in a few minutes, or type a stop code below.',
    fr: 'Les arrêts près de chez vous n’ont pas pu être cherchés : enregistrez à nouveau la configuration dans quelques minutes, ou tapez un code d’arrêt ci-dessous.',
  },
  disabled: {
    en: 'Nothing to watch yet: type a stop code below, or turn the suggestions near your house back on.',
    fr: 'Rien à surveiller : tapez un code d’arrêt ci-dessous, ou réactivez les suggestions près de chez vous.',
  },
};

/**
 * What the status line says, and whether the integration counts as connected.
 *
 * @param {object} gladys
 * @param {ReturnType<import('./config.js').normalizeConfig>} config
 * @returns {{ connected: boolean, message: { en: string, fr: string } }}
 */
export function describeStatus(gladys, config) {
  const blueprints = buildBlueprints(gladys, config);
  const created = new Set((gladys.devices ?? []).map((device) => device.external_id));
  const isCreated = (blueprint) => created.has(blueprint.deviceExternalId(gladys));
  const stopless = blueprints.every(({ type }) => type === MESSAGES_TYPE);
  // The messages device alone is not a stop found: say how to get one, until
  // the user added that device and nothing else on purpose.
  if (stopless && !blueprints.some(isCreated)) {
    const reason = NOTHING_YET[getSuggestions().status] ?? NOTHING_YET.disabled;
    return { connected: false, message: reason };
  }

  const waiting = blueprints.filter((blueprint) => !isCreated(blueprint));

  // Devices whose source has not answered for a while (src/devices/outage.js):
  // said first, and "connected" only while another created device still reads.
  const createdKeys = blueprints.filter(isCreated).map((blueprint) => blueprint.key);
  const outage = outageOf(createdKeys);
  // The data shown carries its attribution, also while another device is in
  // outage.
  const { en, fr } = attribution(lastDates());
  const credit = { en: ` ${en}`, fr: ` ${fr}` };
  if (outage.keys.length > 0) {
    const why = outage.userMessage ?? {
      en: `The ${NETWORK.operator.en} do not answer right now.`,
      fr: `Les ${NETWORK.operator.fr} ne répondent pas pour l’instant.`,
    };
    const all = outage.keys.length === createdKeys.length;
    return {
      connected: !all,
      message: {
        en: `${why.en} ${all ? 'Every device shows' : `${outage.keys.length} device(s) show`} “Unknown” or 999 until the next good read.${all ? '' : credit.en}`,
        fr: `${why.fr} ${all ? 'Tous les appareils affichent' : `${outage.keys.length} appareil(s) affiche(nt)`} « Inconnu » ou 999 jusqu’à la prochaine bonne lecture.${all ? '' : credit.fr}`,
      },
    };
  }

  if (waiting.length > 0) {
    const what = inventory(countOf(waiting));
    return {
      connected: true,
      message: {
        en: `Ready: ${what.en} to add. Open the “Discover” tab of this integration and press “Add”.${credit.en}`,
        fr: `Prêt : ${what.fr} à ajouter. Ouvrez l’onglet « Découverte » de cette intégration et cliquez sur « Ajouter ».${credit.fr}`,
      },
    };
  }

  const what = inventory(countOf(blueprints));
  // The terms of the data ask for its source and its dates.
  return {
    connected: true,
    message: {
      en: `Connected. Watching ${what.en}.${credit.en}`,
      fr: `Connecté. Surveille ${what.fr}.${credit.fr}`,
    },
  };
}
