# TODO

## Decisions

- **Outage** (2026-12-31, from gladys-edmonton-transit): 3 failed reads in a row
  and 170 s since the first; the approaches are forgotten after 5 min of
  failures. The pauses of `src/api/http.js` (1, 2, 4… min after a 429 or a 5xx)
  make a failure of 4 min last about 7 min here: some thresholds are still lost
  then. The messages are kept through an outage like the status of a line: they
  are compared by their exact text, so what changed meanwhile is news once.
- **Version 0.1.0** set by hand in package.json, the lock, the manifest and
  `docker_image` (first release; the Release workflow takes over after). No
  test pins it. SDK `^0.16.1`.
- **Access and terms read 2026-12-30**: the rules (PDF of the "tristar" dataset,
  update of 2024-01-08) in full, and the CC BY licence of the dataset. Free, no
  key, no account, no request to send. Duties: name the source (with its
  address when possible), give the date the data were produced and the date
  they were collected, keep them up to date. No indemnity clause: the authority
  only declines its own liability.
- **Attribution** in the status line (`attribution` in `src/api/openData.js`,
  refreshed after the first good read, then hourly) and in the caption of both
  widgets; README, docs and notices (locked by `test/stops.test.js`). A widget
  caption holds 80 characters: the source without its address there.
- **No logo, no brand as a shown name**: the terms grant no right to either.
  Store name "Gdańsk Transit" (14 characters), device prefix "Gdańsk – ";
  `test/manifest.test.js` forbids ZTM and GAiT in the manifest and the names.
- **Base**: gladys-poznan-transit (5b521d1), itself from gladys-krakow-transit.
  Removed, not left unused: the timetable at run time, the GTFS-Realtime
  decoder, everything about keys.
- **One JSON board per stop** (`departures?stopId=`), not the GTFS-Realtime
  feed: line, direction, timetable and real time are already matched. The board
  of all the stops is 4 MB: never read.
- **"In the next 30 minutes"**: every one of 10 285 entries was scheduled within
  31 minutes, so an empty board never means "service over".
- **An old empty board is "unknown"**, not "no departure": 26 stops of 2779 had
  one, those without any run that day, but a source that stopped looks the
  same.
- **Dates judged on the server's clock** (`Date` header), ours without it.
- **Delays** over 2 hours or more than 15 minutes early, and predictions not
  refreshed for 10 minutes: shown at the scheduled time ("~"), gone once it is
  past. Two hours is twice the longest delay met where one can board: 3 593 s
  (155-02) and 3 513 s (156-09) on 2026-12-30, in five boards of the whole network
  (42 000 entries) and the review. The longer ones, up to 6.6 h, were all at the
  end of a run, where nobody boards. No tighter bound at the first stop (as Poznań has):
  checked on 369 departures, up to 40 min late there, none early, and the
  estimate is ahead of now and close to the ones of the next stops: a real
  prediction, not the time gone by.
- **A vehicle under two runs** at the same time (same duty number: 1 case) is
  one departure; two vehicles at the same time are two. The night buses written
  on two service days seen in Poznań do not exist in the timetable of 30
  December to 13 January (one service per date, no run twice).
- **Terminating vehicles left out**: 6 % of the entries. By the shipped table
  (`<route>:<variant>` that never boards at the stop), else by the destination
  bearing the name of the stop.
- **A failure pauses its stop only**, a 429 all of them (`entry` in
  `src/api/http.js`). A pause is only lifted by a request sent after it. The
  boards refused together by a 429 (ten widgets shown at once) are one failure:
  each one used to double the pause of them all. A
  failed read stands as long as a good one (about 55 s) for the widgets.
- **Scenes wait for a vehicle tracked live** by default: a late run stays at its
  scheduled time until its estimate comes (42 to 44 min ahead on 2026-12-30),
  so "~0 min" became "43 min". The `tracking` field ("live" or "all") is a
  select, not a checkbox: Gladys refuses a boolean in a trigger. It only
  compares for equality: a tracked crossing is sent twice, once per value, and
  the field is required (an empty one would match both).
- **One event per run (scheduled time included), mark and `tracking` value**,
  never armed again. Known while the container runs: a restart forgets it.
  An answer of Gladys that is lost (timeout, connection cut) counts as sent. A
  refusal, or a connection never made: one more try, at the next read, for the
  lowest mark still true, never for a vehicle that has left.
- **Texts left on a device carry a date, never a duration**: they stay there
  while the outage lasts. They are sent again only when they change.
- **Traffic messages**: "a message is in force", no severity: the source gives
  none. A message in an unexpected form (date, line, no text, entry not read) is
  "unknown" with its text, never "no message".
- **Workflows**: the template's `.github/` is kept, nothing changed by hand.
- **No `keywords`** in the manifest; `countries: ["PL"]` with
  `gladys_version: ">=5.3.0"`.
- **Tests**: no real answer is committed; the fixtures are synthetic.

## Open questions for Louis

- None.

## Next

- **`gi install` not done** (asked by the lot): install in a real Gladys and look
  at the devices, the widgets and the scenes before the release.
- **Measure one night** before the release, started at 23:30 local time:
  `node scripts/feed-age.mjs 270 120 2101,1016,2001 > feed-age.csv`. Unknown:
  does `lastUpdate` stay fresh after the last run? If it does not, a stop reads
  "Nothing announced… unknown" at night rather than "no departure".
- **Look at a first real message**: `bsk.json` was empty on 2026-12-30. The
  format of its dates and of its line numbers comes from the documentation.
- **Compare a board with the display of a stop**: not done.
- `displayMessages` (texts of the displays, per stop) works and is not used: a
  message per stop is possible later.
- `gtfs/` is regenerated by hand (`npm run update-stops`) before a release.
- Mutants: run `node scripts/mutants.mjs` again after a change of a guard.

## Next patch

Next patch: with tracking=all, keep the remaining thresholds of a trip that loses its live tracking near the stop unless its last tracked delay was large (src/scenes/triggers.js:155); not seen in Gdansk (0 of 390 crossings missed over 15 minutes); a stop always refused with a 429 before the others are served makes the pause grow for all of them (src/api/http.js, see gladys-dutch-transit 5f1f0b2)

Next patch: say in the docs (EN, FR) that after an outage a threshold may start late, and advise {{minutes}} in the message; one unreadable traffic message out of two in a read is announced again later (src/scenes/triggers.js:251)
