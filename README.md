# Gdańsk Transit for Gladys

External integration for [Gladys Assistant](https://gladysassistant.com) that
brings the public transport of Gdańsk (Poland) into your smart home, from the
open data of the city: the **next bus and tram departures in real time** for
every stop, and the **messages of the traffic control room**.

**Nothing to configure, no key, no account:** the integration reads the
location of the house from Gladys and offers the closest stops in the
Discover tab, named the way people know them ("Gdańsk – Brama Wyżynna 01",
with the direction of its lines).

**Unofficial**: not affiliated with, nor endorsed by, the City of Gdańsk,
Zarząd Transportu Miejskiego w Gdańsku (ZTM) or Gdańskie Autobusy i Tramwaje
(GAiT). These names and their logos are or may be trademarks of their owners;
no logo is used, and these names name nothing the integration shows (store
entry, devices, widgets): they only name the source of the data.

**Data**: Source: Zarząd Transportu Miejskiego w Gdańsku
(<http://www.ztm.gda.pl/otwarty_ztm>), from the
[open data of Gdańsk](https://ckan.multimediagdansk.pl/dataset/tristar), CC BY.
The status line of the integration gives the date the data were produced and
the date they were collected.

User documentation: [français](docs/fr.md) · [English](docs/en.md).

## What you get in Gladys

| Kind                  | Content                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------- |
| Devices               | one per stop (minutes to wait, line, summary), one for the messages of the network          |
| Dashboard widgets     | departures board, traffic messages                                                          |
| Scene triggers        | departure approaching (1–15 min, tracked live by default), new traffic message or none left |
| Scene actions         | read the next departures of a stop, read the traffic messages                               |
| Configuration buttons | find a stop by name                                                                         |

Requires Gladys **5.3.0** or later.

## How it works

- **Departures** (`src/api/realtime.js`): the city answers one small JSON board
  per stop, with the lines, the directions, the timetable and the real time.
  One read per stop and per interval (60 s by default, 30 s at least), shared
  by the devices of one stop.
- **The next 30 minutes only**: the boards look no further. "No departure"
  means none in the next 30 minutes, and every text says so.
- **What is not believed**: a delay over two hours or a prediction nobody
  refreshed for 10 minutes is shown at its scheduled time ("~"), and not at all
  once that time is past. A vehicle that ends its run at the stop is left out:
  nobody boards it.
- **Traffic messages** (`src/api/messages.js`): one JSON document for the
  network, read every 5 minutes by default. It names lines, not a severity: the
  integration says "a message is in force", never "disrupted". A message in an
  unexpected form reads "unknown", with its text, never "no message".
- **The stop table** (`gtfs/stops.json`, `gtfs/routes.json`) is generated from
  the static GTFS by `npm run update-stops` and ships with the image. It
  answers the stop search and the "near my home" suggestions without any
  request.
- **Directions of the suggested stops**: [Transitous](https://transitous.org/sources/).
- **A "~" can hide a long delay**: the source keeps a late run at its scheduled
  time until it has an estimate (42 to 44 minutes ahead on 2026-12-30). So the
  scene trigger only counts the vehicles tracked live, unless the scene asks
  for the scheduled ones too, and the scenes are told which one it is.
- **A failed read is never "no departure"**: an error, an empty answer, a web
  page or a board not updated for 10 minutes is said as such. What an
  empty board can still hide is a run with a delay over two hours, or whose
  prediction is no longer refreshed. A stop
  without any run today keeps its last board, hours old: it reads "unknown".
- **Politeness**: a User-Agent naming the integration, bounded bodies, and a
  pause after a 429, a 5xx, a 404/410 or no answer (1 minute doubling up to 6
  hours, `Retry-After` kept), saved in `/data/pauses.json`. The failure of one
  stop pauses that stop only; a 429 pauses them all. A refused board is not
  asked again for about a minute, however many dashboards show it.

## Development

```bash
npm install
npm test               # node --test, no network access
npm run lint           # ESLint
npm run format:check   # Prettier, as the CI runs it
npm run update-stops   # regenerate gtfs/ from the static GTFS
node scripts/mutants.mjs   # the mutants of scripts/mutants.json, each must fail a test
node scripts/feed-age.mjs  # measure the freshness of the sources (bounded, see TODO.md)
npx github:GladysAssistant/integration-store .   # store admission checks
```

The project follows the official
[integration template](https://github.com/GladysAssistant/integration-template-js):
Node 22+, ES modules, the Gladys SDK as the only runtime dependency, a Docker
image published to GHCR by the Release workflow. It shares its code with
[gladys-krakow-transit](https://github.com/LM1LC3N7/gladys-krakow-transit) and
the other networks of the family: the network lives in `src/network.js`. See
[CLAUDE.md](CLAUDE.md) for the architecture and the conventions.

### Publishing a version

1. In GitHub: **Actions → Release → Run workflow**. It bumps the version
   everywhere, rolls the changelog, tags, builds the multi-arch image
   (`linux/amd64`, `linux/arm64`) and creates the GitHub Release.
2. The first time only: make the GHCR package **public**
   (`github.com/LM1LC3N7/gladys-gdansk-transit/pkgs/container/gladys-gdansk-transit`
   → Package settings → Change visibility). The store refuses an image it
   cannot pull.
3. Add the topic `gladys-assistant-integration` to the repository: the store
   indexer picks the integration up within the hour.

## Data and licences

- Stop list, departures and messages: Source: Zarząd Transportu Miejskiego w
  Gdańsku (<http://www.ztm.gda.pl/otwarty_ztm>), published on
  <https://ckan.multimediagdansk.pl/dataset/tristar> under CC BY and the rules
  of that page. Changes made: the stop list keeps the ids, names and positions
  of the stops one can board at, and the names of the lines; the waits are
  computed from the times of the boards. Provided "as is", without warranty; no
  endorsement implied.
- ZTM and GAiT are or may be names and trademarks of their owners; this
  integration is unofficial, not affiliated with nor endorsed by them.
- Directions and stop descriptions: [Transitous](https://transitous.org/sources/)
  (free community service; the integration sends a User-Agent naming it and
  caches every description for a day).
- Code: Apache License 2.0. Parts of `src/devices/` are adapted from
  [prohand/gladys-transport-commun-lyonnais](https://github.com/prohand/gladys-transport-commun-lyonnais)
  (Apache-2.0), see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
