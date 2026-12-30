// -----------------------------------------------------------------------------
// Configuration: defaults, type coercion, watch-list mini-syntax.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CONFIG,
  gladysPollFrequency,
  normalizeConfig,
  parseStopEntry,
  stopPlatformId,
} from '../src/config.js';

test('an empty configuration gets the defaults and watches nothing', () => {
  const config = normalizeConfig();
  assert.equal(config.departures_poll_frequency, DEFAULT_CONFIG.departures_poll_frequency);
  assert.equal(config.language, 'en');
  assert.deepEqual(config.watched, { stops: [] });
  assert.equal(config.watch_messages, true);
  assert.equal(config.nearby_stops, 3);
});

test('the stop syntax: code, route filter, custom name', () => {
  assert.deepEqual(parseStopEntry('2101'), { id: '2101', routes: [], name: null });
  // The code of the table, however it was typed: one stop, one device.
  assert.deepEqual(parseStopEntry('02101@8'), { id: '2101', routes: ['8'], name: null });
  // A code the table does not know is kept as typed (reported unknown later).
  assert.deepEqual(parseStopEntry('99999'), { id: '99999', routes: [], name: null });
  assert.deepEqual(parseStopEntry(' 1016 @ 111 | 0154 | m32 : Bus to work '), {
    id: '1016',
    // "0154" is the 154: leading zeros are dropped.
    routes: ['111', '154', 'M32'],
    name: 'Bus to work',
  });
  // The name may hold an '@': the name is cut first.
  assert.deepEqual(parseStopEntry('1016:Me@home'), {
    id: '1016',
    routes: [],
    name: 'Me@home',
  });
  assert.equal(parseStopEntry('@24'), null);
});

test('lists accept commas, semicolons and new lines, and drop duplicates', () => {
  const config = normalizeConfig({
    stops: '2101;1016@111\n2102, 01016@111; 2102',
  });
  assert.deepEqual(config.watched.stops.map(stopPlatformId), ['2101', '1016@111', '2102']);
});

test('numbers, booleans and the language are coerced and bounded', () => {
  const config = normalizeConfig({
    departures_poll_frequency: '5',
    max_departures: '9',
    language: 'de',
    watch_messages: 'false',
    messages_poll_frequency: 30,
  });
  // Never under the floor of the open data: 30 s.
  assert.equal(config.departures_poll_frequency, 30);
  const interval = (value) =>
    normalizeConfig({ departures_poll_frequency: value }).departures_poll_frequency;
  assert.equal(interval('abc'), DEFAULT_CONFIG.departures_poll_frequency);
  assert.equal(interval(45), 45);
  assert.equal(interval(99999), 3600);
  assert.equal(config.max_departures, 5);
  assert.equal(config.language, 'en');
  assert.equal(config.watch_messages, false);
  // The messages are rebuilt every minute.
  assert.equal(config.messages_poll_frequency, 60);
  assert.equal(normalizeConfig({}).messages_poll_frequency, 300);
});

test('poll frequencies map onto the values the Gladys scheduler accepts', () => {
  assert.equal(gladysPollFrequency(30), 30_000);
  assert.equal(gladysPollFrequency(60), 60_000);
  assert.equal(gladysPollFrequency(300), 60_000);
});

test('the suggestion counts are bounded, 0 turning them off', () => {
  const config = normalizeConfig({ nearby_stops: '0' });
  assert.equal(config.nearby_stops, 0);
  assert.equal(normalizeConfig({ nearby_stops: 99 }).nearby_stops, 8);
  assert.equal(normalizeConfig({ nearby_stops: 'x' }).nearby_stops, 3);
});
