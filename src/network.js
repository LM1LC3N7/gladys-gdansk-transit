// -----------------------------------------------------------------------------
// The transit network this integration serves: the public transport of
// Gdańsk (Poland) — the trams and the buses — as published in open data by the
// city's public transport authority ("Otwarte dane ZTM w Gdańsku", on the
// Otwarty Gdańsk portal).
//
// Everything that names the network or its sources lives here, so the rest of
// the code reads "the network", "the sources" — and the sister integrations
// (Kraków, Poznań, Hamilton, Adelaide…) differ from this one by this file,
// their gtfs/ folder and their texts, more than by their logic.
//
// One thing sets Gdańsk apart: it answers one JSON board per stop, with the
// real time and the timetable already matched, the line and the direction. No
// GTFS-Realtime feed to decode, no timetable to download.
//
// The brand of the authority is never a name the integration shows (store
// name, device prefix, messages) and no logo is used: the terms grant no right
// to either. The name is only written in the attribution of the data, which the
// terms ask for, and in the trademark notice of the docs.
// -----------------------------------------------------------------------------

/** The time zone of the network, for the dates shown and the message periods. */
export const TIME_ZONE = 'Europe/Warsaw';

export const NETWORK = {
  /** How the messages name the source of the data: the open data, not the brand. */
  operator: { en: 'Gdańsk open data', fr: 'données ouvertes de Gdańsk' },
  /** The device names start with it: "Gdańsk – Dworzec Główny 07". */
  stopPrefix: 'Gdańsk – ',
  /** The language of the texts when the user did not choose one. */
  defaultLanguage: 'en',

  /** The static GTFS (27 MB), only read by `npm run update-stops`. */
  gtfs: {
    url: 'https://ckan.multimediagdansk.pl/dataset/c24aa637-3619-4dc2-a171-a23eec8f2172/resource/30e783e4-2bec-4a7d-bb22-ee3e3b26ca96/download/gtfsgoogle.zip',
    // The terms the redistributed stop table stays under; written into gtfs/*.json.
    termsUrl: 'https://ckan.multimediagdansk.pl/dataset/tristar',
  },

  /** Transitous ids are the GTFS stop_ids behind this prefix: `pl-Gdańsk_1016`. */
  transitousPrefix: 'pl-Gdańsk_',

  /** The board of a stop, open: no key, no account. */
  departures: {
    /** @param {string} id the stop id, digits only (src/api/realtime.js checks it) */
    urlOf: (id) => `https://ckan2.multimediagdansk.pl/departures?stopId=${encodeURIComponent(id)}`,
    /** The server keeps a board 20 s: never read again faster than every 30 s. */
    rebuildMs: 30_000,
    /** How far ahead the server looks (every departure of 2026-12-30 was within it). */
    horizonMinutes: 30,
  },

  /** The messages of the traffic control room, rebuilt every minute. */
  messages: {
    url: 'https://files.cloudgdansk.pl/d/otwarte-dane/ztm/bsk.json?v=2',
    rebuildMs: 60_000,
    name: { en: 'Traffic messages', fr: 'Messages du réseau' },
    /** The lines of the device. Ids are forever: never rename one. */
    lines: [
      { id: 'tram', name: { en: 'Trams', fr: 'Tramways' } },
      { id: 'bus', name: { en: 'Buses and other lines', fr: 'Bus et autres lignes' } },
    ],
  },

  /**
   * The attribution the terms ask for: the source, its address, the date the
   * data were produced and the date they were collected.
   */
  attribution: {
    source: 'Zarząd Transportu Miejskiego w Gdańsku (http://www.ztm.gda.pl/otwarty_ztm)',
    /** The short form, for a widget caption. */
    shortSource: 'Zarząd Transportu Miejskiego w Gdańsku',
  },

  /** The search example of the "Find a stop" answers: a network landmark. */
  examples: { search: 'Brama Wyżynna' },
};
