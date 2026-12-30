# CLAUDE.md

Guidance for Claude Code (and any other contributor) working in this repository.

## What this project is

An **external Gladys Assistant integration** for the public transport of
Gdańsk (Poland): the buses and the trams. It runs as a Docker container next to
a Gladys instance, talks to Gladys through the official SDK
(`@gladysassistant/integration-sdk`), and publishes **read-only** devices: one
per watched stop, and one for the traffic messages.

Unofficial: not affiliated with nor endorsed by the City of Gdańsk, ZTM or GAiT.
Data (CC BY): the static GTFS (shipped as a stop table in `gtfs/`), the board of
each stop and the traffic messages (JSON, keyless), with the attribution
"Zarząd Transportu Miejskiego w Gdańsku (http://www.ztm.gda.pl/otwarty_ztm)" and
the dates of production and of collection (docs, notices, status line,
widgets), and Transitous (directions). **No key anywhere. No logo, and ZTM or
GAiT name nothing the integration shows** besides that attribution (store name
"Gdańsk Transit", device prefix "Gdańsk – "). A test locks it.

**An empty board says "none in the next 30 minutes", no more**, and only when
it is fresh. Old, empty body, unreadable: an **error with a message**, never an
empty board.

**Design goal: usable by somebody who is not technical.** Nothing to type to
start: the house location (`location: true`) gives the suggested stops, there
is no key, and the connection status line (`src/status.js`) says what to do
next. Keep it that way: every new setting needs a default that works, and
every failure a message that says what to do.

**Sister integrations.** `gladys-poznan-transit` (the base of this one),
`gladys-krakow-transit` and the others derived from `gladys-stm` share this code
base. Everything that names the network lives in `src/network.js`, its data in
`gtfs/`, its texts in the manifest and the docs. New here: `src/api/openData.js`,
the JSON boards, the messages without a severity, the pause per stop. Gone from
the base: the timetable at run time, the GTFS-Realtime decoder, the keys.

## Commands

```bash
npm ci
npm test               # node --test --test-timeout=60000, no network access
npm run lint           # eslint
npm run format         # prettier --write .
npm run format:check   # what CI checks
npm run update-stops   # regenerate gtfs/ from the static GTFS (network)
node scripts/mutants.mjs   # mutants of scripts/mutants.json: each must fail the suite
node scripts/feed-age.mjs  # freshness of the sources, bounded (network)
npx github:GladysAssistant/integration-store .   # store admission checks
```

Run `npm test`, `npm run lint` and `npm run format:check` before every commit:
CI (`.github/workflows/ci.yml`) runs the three. The CI minutes are counted:
batch the pushes (one push a day at most, unless asked otherwise).

## Layout

```
index.js                      builds the SDK object, starts src/app.js
src/app.js                    SDK wiring: handlers, lifecycle, status (tested on a fake Gladys)
src/network.js                the network: names, addresses, attribution
src/config.js                 defaults, type coercion, watch-list mini-syntax
src/configLoader.js           getConfig() on `connected`, tried again until it answers
src/api/http.js               fetch with timeout, User-Agent, pause per source or stop (/data), bounded bodies
src/api/stops.js              the stop table (gtfs/): search, nearby, set-down runs, line modes
src/api/openData.js           one JSON read, its errors, the server clock, the dates to show
src/api/realtime.js           the board of a stop: checks, cache, departures
src/api/messages.js           the traffic messages, for the trams and the other lines
src/api/transitous.js         Transitous: directions and descriptions of a stop
src/status.js                 the connection status line: what the user must do next
src/devices/index.js          device registry (typed + suggested + created) + manifest actions
src/devices/suggestions.js    the stops closest to the house
src/devices/stop.js           one device per watched stop
src/devices/networkMessages.js the device of the traffic messages
src/devices/pollSchedule.js   drops the poll ticks inside the configured interval
src/devices/stateCache.js     drops the states that did not move since the last read
src/devices/publish.js        publishes only to the features the created device has
src/devices/readings.js       last reading per device, shared with the widgets
src/devices/refreshLoop.js    the container's own ticker over the created devices
src/devices/outage.js         reads failing in a row: unknown states once, status line
src/scenes/triggers.js        scene events, computed from the consecutive polls of a device
src/scenes/actions.js         scene actions: a fresh read handed to the scene
src/widgets/index.js          dashboard widgets
scripts/update-stops.mjs      generates gtfs/ from the static GTFS (no dependency)
scripts/gtfsZip.mjs           bounded ZIP + CSV reader, for update-stops
scripts/feed-age.mjs          measures the freshness of the sources, for a bounded time
gtfs/                         the stop table, shipped with the image
test/                         node:test suites; helpers: fake SDK, fetch stub, synthetic boards and messages
docs/en.md, docs/fr.md        user documentation (re-hosted by Gladys)
gladys-assistant-integration.json   the store manifest
```

Keep the separation: `index.js` holds no transit logic, `src/api/` only reads
the sources, `src/devices/` only turns a reading into features, `src/scenes/`
and `src/widgets/` only turn a blueprint's `read` into events, outputs and
cards.

## Data sources: what is known and how

- **Board of a stop**: `ckan2.multimediagdansk.pl/departures?stopId=<id>`,
  ~10 KB, `max-age=20`, with a `Date`. `lastUpdate` is 20 s old (60 s at most)
  for a served stop, hours old for one without any run that day. An unknown stop
  answers 200 with an **empty body**. Runs scheduled within 30 minutes, and the
  late ones. `status` REALTIME ⇔ a delay and a vehicle; a late run stays
  SCHEDULED, at its scheduled time, until it has an estimate (42-44 min ahead
  seen): **never start a scene on a scheduled time by default**. `trip` names the run,
  `tripId` its variant (the middle part of the GTFS trip_id), `vehicleService`
  the duty. Terminating vehicles are listed too.
- **Messages**: `files.cloudgdansk.pl/d/otwarte-dane/ztm/bsk.json?v=2`, rebuilt
  every minute, empty most of the time: never seen with a message.
- **Static GTFS**: 27 MB, daily, 14 days ahead. `stop_code` equals `stop_id`;
  names hold the pole number and are unique. Route types 900 (tram), 700 (bus).
- **Transitous**: ids are `pl-Gdańsk_<stop_id>`. Usage policy: open-source
  non-commercial, User-Agent with a contact, stay light: keep the caches.
- **Politeness** (`src/api/http.js`): every request names the integration;
  a 429 pauses that source (origin + path), a 5xx or no answer that stop, for
  1 minute doubling to 6 hours, never shorter than `Retry-After` (capped at 6 h).
  Requests in flight together that fail together are one failure;
  pauses run on the monotonic clock and are saved in `/data/pauses.json`
  dated on the wall clock.

## Conventions

- ES modules, Node >= 22, no runtime dependency besides the SDK. Do not add
  one without a strong reason (256 MB sandbox).
- Prettier decides formatting; ESLint decides the rest.
- Comments explain **why**, in full sentences, in English.
- Every user-visible string in the manifest, actions and widgets is bilingual
  (`{ en, fr }`); text features follow the `language` setting.
- **External ids, feature keys, manifest keys are forever**: Gladys keys the
  devices, their history, the scenes and the dashboards on them.
- **Features follow the core model.** Every feature has a numeric `min` and
  `max` (0/0 for text, `src/devices/featureRange.js`), `read_only` and
  `has_feedback`: Gladys answers HTTP 422 otherwise
  (`test/helpers/coreFeature.js` checks every device kind). Every device
  carries `poll_frequency` and `should_poll: true`: Gladys 5.3 polls them,
  and `src/devices/refreshLoop.js` covers the devices created before.
- **Created devices** are rebuilt from their params (`stop_code`, `routes`): never rename those params.
- **Versions belong to the Release workflow**: never edit `version` in
  `package.json` / the manifest, nor the `docker_image` tag, by hand.
- **Changelog**: every user-visible change adds a line under
  `## [Unreleased]` in `CHANGELOG.md`.
- **Never commit a personal stop**: use network landmarks in examples and
  tests (2101 and 2102 Brama Wyżynna, trams; 1016 Dworzec Główny 07, buses).
- Tests never touch the network: `test/helpers/stubFetch.js` routes `fetch`.
  They do read the real `gtfs/` table: a regeneration that drops a landmark
  shows there.

## Roadmap ideas

- The texts of the displays, per stop (`displayMessages`).
- Vehicle positions, if a "where is my tram" feature is wanted.
- Screenshots in the user documentation.
