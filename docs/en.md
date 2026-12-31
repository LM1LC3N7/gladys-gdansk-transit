# Gdańsk Transit

The **next bus and tram departures** in real time near your home in Gdańsk
(Poland), and the messages of the network, in Gladys.

Unofficial integration: it is not affiliated with, nor endorsed by, the City of
Gdańsk, Zarząd Transportu Miejskiego w Gdańsku (ZTM) or Gdańskie Autobusy i
Tramwaje (GAiT). It carries no logo, and its names do not use these brands
(devices start with **Gdańsk –**).

It was tested against the live open data, never in a real house: tell us on
the Gladys forum how it behaves for you.

## Get started in 3 steps

No technical knowledge is needed, and no account: there is **nothing to
create, no key**.

1. **Check the address of your house in Gladys**: _Settings → Houses_. The
   house must have a position on the map. The integration uses it to find the
   stops near you. The position stays in your Gladys.
2. **Install the integration** from the integration catalog, and accept the
   access to the house location. Open its configuration page and press
   **Save**, without filling anything in.
3. Open the **Discover** tab of the integration. The 3 stops closest to your
   home are offered there, with their name, the number of the pole and the
   direction of their lines, e.g. "Gdańsk – Brama Wyżynna 01 (8 → …)". Press
   **Add** on each one you want.

That's it. You now get the **next departures** at each stop.

The message at the top of the configuration page tells you what to do next.
For example: "Ready: 3 stops and the traffic messages to add. Open the Discover tab…".

Device names start with **Gdańsk –**, so they are easy to find in the device
list of Gladys. You can rename them freely in Gladys.

### Showing the departures on the dashboard

1. Open the dashboard, then press **Edit**.
2. Add a widget and choose **Gdańsk departures**.
3. Choose the stop, then save.

Departures tracked in real time are green. Scheduled times carry a **~** and
are grey: "~12 min" means "scheduled in 12 minutes".

## Where the departures come from

- **The board of each stop**: the open data of Gdańsk gives, for each stop, the
  runs of the coming minutes with their line, their direction, their scheduled
  time and, for a vehicle on its way, its real time. It is read once a minute
  by default for each of your stops; the shortest interval you can set is 30
  seconds.
- **The next 30 minutes only**: the source looks no further. "No departure in
  the next 30 min" does not mean that the service is over.
- **A scheduled time (~)**: the vehicle has not started, does not report, or
  the source gives a delay that cannot be believed (over two hours). The time is
  then the one of the timetable.
- **A "~" can hide a long delay**: the source keeps the scheduled time of a late
  run until it has an estimate. On a day of heavy delays, "~0 min" became
  "43 min" that way: the real time only came late. Do not count on a "~"
  without a margin, and see **Scenes** below.
- **Buses and trams that end their run at the stop** are left out: you cannot
  board them.
- **Directions shown in the Discover tab**: Transitous, a free community
  service, asked about once a day per stop (a restart of the integration asks
  again).

When a server is overloaded (HTTP 429, 5xx), no longer publishes the data (HTTP
404, 410) or does not answer, the integration leaves it alone for a minute, then
2, 4… up to 6 hours, or longer if the server asks for it (`Retry-After`, capped
at 6 hours). This pause survives a restart of the integration. One failed read
changes nothing on the devices; after about 3 minutes of failures (3 failed
reads in a row at least), they show 999, an empty line and the reason in the
summary, which the status line of the integration gives too, until the next good
read. If the reason changes, so does the text. A board the source has not
updated for more than 10 minutes is treated the same way.

**A stop not served today** (a line that only runs on school days, for example)
keeps its last board, hours old. The integration cannot tell it from a source
that has stopped: it says "Nothing announced…", with the date of the last board,
"the stop is not served right now, or the source has stopped", and 999.

## The messages of the network

The **Gdańsk – Traffic messages** device says whether the traffic control room
has a message in force for the **trams**, and for the **buses and other lines**:

- **status**: "No message", "Message", or "Unknown" when the source does not
  answer, or when a message has an unexpected form (a date or a line that cannot
  be read): its text is then shown all the same;
- **message**: the text, empty without any message. It starts with the lines it
  is about, and it is **written in Polish**.

The source does not say how serious a message is: the integration does not
guess. A message that names no line counts for both. To do without this device,
turn **Watch the traffic messages** off in the configuration.

No message was in force while the integration was written: how a real one shows
could not be checked.

## Watching other stops (work, school…)

For a stop far from home:

1. At the bottom of the configuration page, press **Find a stop**. Type the
   name of the stop, e.g. "Dworzec Główny" or "brama wyzynna" (the Polish
   letters are optional).
2. The answer lists the stops with their code and the direction of their lines.
3. Copy the code (`2101`) in **Stops**, save, then add the stop in the
   **Discover** tab.

The poles of a place share its name, not their number ("Brama Wyżynna 01",
"Brama Wyżynna 02"…): they are its directions and platforms. Pick the one you
board at.

### Going further

The **Stops** field accepts several codes separated by commas, a line filter
after `@` and a name after `:`.

| Entry                  | Meaning                              |
| ---------------------- | ------------------------------------ |
| `1016`                 | every line calling at stop 1016      |
| `1016@111`             | line 111 only                        |
| `1016@111\|154`        | lines 111 and 154                    |
| `1016@111:Bus to work` | line 111, displayed as "Bus to work" |
| `2101, 1016`           | two stops                            |

Lines are named by their number, as signed: `8`, `111`, `N1`, `M32`.

## What each stop device holds

- **Next departure**, **Departure 2**…: the minutes to wait. 999 means no
  departure in the next 30 minutes, or no data right now (the summary tells
  which).
- **Next departure route**…: the line ("8", "111").
- **Next departures**: a summary, e.g. `8 3 min · 9 ~11 min`.

On the device, only the summary carries the **~**: the minutes alone do not say
whether the time is tracked or only scheduled.

## Scenes

**Trigger – Departure approaching**: a departure gets under 1, 2, 3, 5, 10 or
15 minutes. Example: "when the 8 is 5 minutes away, turn the hall light on".

- **Departures that count**: "Tracked live only", the initial setting, starts
  the scene for a tracked vehicle only. "Also scheduled, not tracked" counts the
  times marked **~** too: the scene may then start for a bus that comes 45
  minutes later, or more. A run already seen live only counts by its tracked
  time.
- A run starts the scene once for a given number of minutes, even when its time
  swings, or when it is first scheduled, then tracked (a restart of the
  integration forgets it).
- The scene gets the stop, the line, the minutes, **Tracked live** (yes/no) and
  **Tracked or scheduled** (in words).

**Action – Read the next departures**: e.g. a message every morning "Your 8
comes in {{minutes}} minutes ({{timing}})". It gives the first departure even
when it is only scheduled: **Tracked live** and **Tracked or scheduled** say so,
**Following one tracked live** says it for the one after.

**Trigger – Traffic message**: a new message is published for the trams or the
buses, or there is none left. Example: "when a new message is published for the
trams, send it to me".

**Action – Read the traffic messages**: the messages in force, now.

## Troubleshooting

| Message or symptom                                | What to do                                                                                                                         |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| "set the address of your house"                   | _Settings → Houses_: place the house on the map, then save the configuration of the integration again.                             |
| "Gladys did not share the location of your house" | Reinstall the integration and accept the location access, or type stop codes.                                                      |
| Nothing in the Discover tab                       | Read the message of the configuration page: it says what is missing.                                                               |
| "Stop … is not in the stop list"                  | Check the code with **Find a stop**. A brand new stop comes with the next version of the integration.                              |
| "Nothing announced at stop …"                     | The stop has no run today, or the source has stopped: compare with another stop.                                                   |
| "have no departure board for stop …"              | The source does not know this stop: choose the pole next to it.                                                                    |
| "did not answer well lately"                      | Nothing to do: the integration tries again by itself, less and less often (up to 6 hours between two tries); the devices show 999. |
| A stop stays at 999                               | No departure in the next 30 minutes, or a line filter matching no line of the stop.                                                |
| Every departure carries a ~                       | The vehicles of this stop do not report yet: the times are the ones of the timetable, which show no delay.                         |
| The "Departure approaching" scene does not start  | The vehicle was not tracked live (**~**): see **Departures that count**.                                                           |

## Privacy, data and licences

- The house location is only used to look the nearby stops up, in the stop
  list shipped with the integration: the position itself is sent nowhere.
- Data: **Source: Zarząd Transportu Miejskiego w Gdańsku**
  (<http://www.ztm.gda.pl/otwarty_ztm>) — the stop list (updated with the
  versions of the integration), the departures and the messages (read at run
  time), from the
  [open data of Gdańsk](https://ckan.multimediagdansk.pl/dataset/tristar),
  CC BY. The status line and the widgets give the date the data were
  **produced** and the date they were **collected**; the status line refreshes
  them once an hour. The waits are computed by the integration from the times
  of the source. The data come "as is", without any guarantee.
- To read the departures, the integration sends the numbers of your stops to
  the open data server of Gdańsk, and those of the stops it suggests to
  Transitous.
- ZTM and GAiT and their logos are or may be names and trademarks of their
  owners; this integration is unofficial, not affiliated with nor endorsed by
  them, and uses no logo.
- Directions and stop descriptions: [Transitous](https://transitous.org/sources/),
  a free community service, from the same data.
- Integration code: Apache 2.0 licence.
