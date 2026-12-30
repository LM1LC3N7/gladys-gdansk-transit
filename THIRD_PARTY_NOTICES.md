# Third-party notices

Gdańsk Transit for Gladys (gladys-gdansk-transit)
Copyright 2026 the gladys-gdansk-transit contributors, Apache License 2.0
(see LICENSE).

## Code

This product includes software adapted from:

- gladys-transport-commun-lyonnais
  (https://github.com/prohand/gladys-transport-commun-lyonnais), licensed
  under the Apache License 2.0: src/devices/pollSchedule.js, stateCache.js,
  readings.js, featureRange.js, publish.js, refreshLoop.js, and the
  structure of index.js, src/devices/index.js, src/scenes/ and src/widgets/.
- integration-template-js
  (https://github.com/GladysAssistant/integration-template-js), licensed
  under the Apache License 2.0: the GitHub workflows, the release script, the
  Dockerfile and the lint configuration.
- gladys-krakow-transit (https://github.com/LM1LC3N7/gladys-krakow-transit),
  gladys-poznan-transit and their sister integrations, licensed under the Apache License 2.0: the rest
  of the code.

The only runtime dependency, @gladysassistant/integration-sdk, is licensed
under the Apache License 2.0.

## Data

This product includes data derived from the static GTFS of the public
transport of Gdańsk (gtfs/stops.json, gtfs/routes.json).

Source: Zarząd Transportu Miejskiego w Gdańsku
(http://www.ztm.gda.pl/otwarty_ztm)

Dataset and rules: https://ckan.multimediagdansk.pl/dataset/tristar

Licence: Creative Commons Attribution (CC BY)

The date the data were produced and the date they were collected are written in
the "produced" and "collected" fields of the two files.

Changes made: the stop table keeps the id, name and position of each stop one
can board at, and the variants of the lines that only set down there; the route
table keeps the short name and the kind of each line. The data are provided "as
is", without warranty. Their use here does not imply that the City of Gdańsk,
ZTM or the operators participate in, sponsor, approve or endorse this software.

Data sources read at run time (not distributed with this software):

- the departures of a stop (https://ckan2.multimediagdansk.pl/departures) and
  the current traffic messages
  (https://files.cloudgdansk.pl/d/otwarte-dane/ztm/bsk.json), same source, same
  licence;
- Transitous (https://transitous.org/sources/), community routing service
  built on the same timetables and OpenStreetMap (© OpenStreetMap
  contributors, ODbL).

## Trademarks

ZTM (Zarząd Transportu Miejskiego w Gdańsku), GAiT (Gdańskie Autobusy i
Tramwaje) and their logos are or may be names and trademarks of their owners;
this integration is unofficial, not affiliated with nor endorsed by them. No
logo is used, and these names name nothing the integration shows, besides the
source of the data.
