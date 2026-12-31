# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.3] - 2026-12-31

### Fixed

- A short failure of the Gdańsk open data empties the devices and loses events less often. They show 999
  or "Unknown" after about 3 minutes, three failed reads in a row at least; it was after three failed
  reads, one minute when the refresh interval is 30 seconds. "Departure approaching" forgets the
  thresholds crossed meanwhile only after 5 minutes without a good read.
- "Traffic message" starts, once, for a message published or ended while the source was not answering,
  at the first good read. Such an event was lost after three failed reads.
- A vehicle that left while the reads were failing is not announced any more when they work again.
- States that Gladys does not accept, for instance while it restarts, no longer count as a failure of
  the source.

## [0.1.2] - 2026-12-31

### Fixed

- The lines and directions given with a stop, by the stop search and in the suggestions, could be missing
  or incomplete next to a busy stop, for instance at 1570 (Pomorska - Osiedle 03): Transitous also
  answered for the stops around it, whose departures filled the list. Only the stop itself is asked now.
  The departure times of your devices come from the real time and do not change; the number of requests
  does not either.

### Security

- `ws` 8.23.4 in the lock (GHSA-8862-65x6-997w and GHSA-25qv-j4h4-x525, denial of service;
  dependency of the integration SDK).

## [0.1.1] - 2026-12-31

### Added

- First version, derived from gladys-poznan-transit and gladys-krakow-transit.
- Next departures of the Gdańsk bus and tram stops, in real time, without any
  key or account, read once a minute by default (30 s at least). The source
  announces the next 30 minutes. A run nobody tracks shows its scheduled time
  ("~"); a vehicle that ends at the stop is left out.
- The messages of the traffic control room: one device (trams, buses and other
  lines), a widget, a scene trigger and a scene action. It can be turned off.
- The closest stops suggested from the house location; stop search by name
  (Polish letters optional) or code, in the stop list shipped with the image.
- Attribution of the data, with their dates of production and of collection, in
  the status line and the widgets.
- Departures widget, "departure approaching" scene trigger, "read the next
  departures" scene action. The trigger counts the vehicles tracked live; an
  option of the trigger adds the scheduled departures ("~"), which can hide a
  long delay. Both tell the scene whether the time is tracked or scheduled. A
  run starts a scene once per number of minutes.
- A pause after a 429, a 5xx, a source taken off the server or no answer (1
  minute doubling up to 6 hours, `Retry-After` kept), saved in `/data`, for the
  failing stop only except after a 429, where the boards refused together count as
  one failure; bounded response bodies; a board older
  than 10 minutes, empty or unreadable is said as such, never as "no
  departure".

[Unreleased]: https://github.com/LM1LC3N7/gladys-gdansk-transit/compare/v0.1.3...HEAD
[0.1.3]: https://github.com/LM1LC3N7/gladys-gdansk-transit/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/LM1LC3N7/gladys-gdansk-transit/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-gdansk-transit/releases/tag/v0.1.1
