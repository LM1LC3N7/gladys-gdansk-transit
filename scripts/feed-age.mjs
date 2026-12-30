// -----------------------------------------------------------------------------
// Measures the freshness of the open data (not part of the image, not run by
// the CI): one line of CSV per read and per source, on the standard output.
// Meant for one night (23:30-04:00 local): does the board of a stop stay fresh
// once its last run is gone? A board older than 10 minutes makes the
// integration say "unknown", not "no departure".
// It stops by itself; Ctrl-C stops it earlier.
// Run: node scripts/feed-age.mjs [minutes, 1-720] [seconds between reads, 30-3600] [stop ids]
//   e.g. node scripts/feed-age.mjs 270 120 2101,1016,2001 > feed-age.csv
// -----------------------------------------------------------------------------

import { setTimeout as sleep } from 'node:timers/promises';

import { readJson } from '../src/api/openData.js';
import { NETWORK } from '../src/network.js';

function bounded(value, fallback, min, max) {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(number)) throw new Error(`"${value}" is not a number`);
  return Math.min(max, Math.max(min, number));
}

const minutes = bounded(process.argv[2], 1, 1, 720);
const interval = bounded(process.argv[3], 60, 30, 3600) * 1000;
// Five stops at most: a measure, not a crawl.
const stops = (process.argv[4] ?? '2101,1016').split(',').filter(Boolean).slice(0, 5);

const sources = [
  ...stops.map((id) => ({
    name: `stop ${id}`,
    url: NETWORK.departures.urlOf(id),
    entry: id,
    date: (payload) => payload?.lastUpdate,
    rows: (payload) => payload?.departures,
  })),
  {
    name: 'messages',
    url: NETWORK.messages.url,
    date: (payload) => payload?.metadata?.generationDate,
    rows: (payload) => payload?.results,
  },
];

/** One read: the age of the document (s) and its entries; or the error. */
async function measure({ name, url, entry, date, rows }) {
  const at = new Date().toISOString();
  try {
    // `readJson` keeps the pauses asked by the server, as the integration does.
    const { payload, serverNow } = await readJson(url, name, { entry });
    const produced = Date.parse(date(payload));
    const age = Math.round(((serverNow ?? Date.now()) - produced) / 1000);
    return [at, name, Number.isFinite(age) ? age : '', rows(payload)?.length ?? '', ''];
  } catch (err) {
    return [at, name, '', '', JSON.stringify(err.message)];
  }
}

const end = performance.now() + minutes * 60_000;
console.log('time,source,age_s,entries,error');
for (;;) {
  const started = performance.now();
  for (const source of sources) console.log((await measure(source)).join(','));
  const next = started + interval;
  if (next >= end) break;
  await sleep(Math.max(0, next - performance.now()));
}
