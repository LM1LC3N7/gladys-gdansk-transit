// -----------------------------------------------------------------------------
// Dashboard widgets: every content must pass the SDK's own validator (the
// vocabulary and the budget the core enforces), and no failure may reach the
// dashboard as an exception.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { validateWidgetContent } from '@gladysassistant/integration-sdk';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { BOARD, board, world } from './helpers/fixtures.js';
import { normalizeConfig } from '../src/config.js';
import { clearReadings } from '../src/devices/readings.js';
import { clearRealtimeCache } from '../src/api/realtime.js';
import { departuresContent } from '../src/widgets/index.js';
import { truncate, WIDGETS } from '../src/widgets/index.js';

const config = normalizeConfig({ stops: '2101', language: 'fr' });

function routes() {
  return {
    ...world(Date.now(), {
      2101: Array.from({ length: 12 }, (_, index) => ({
        minutes: 1.1 + index * 4,
        route: index % 2 ? '9' : '8',
        delay: index === 3 ? 600 : index === 5 ? null : 0,
      })),
    }),
  };
}

function assertValid(content) {
  assert.deepEqual(validateWidgetContent(content), []);
}

beforeEach(() => {
  clearReadings();
  clearRealtimeCache();
});
afterEach(() => restoreFetch());

test('the departures board is valid and capped', async () => {
  stubFetch(routes());
  const content = await WIDGETS.departures(createFakeGladys(), {
    settings: { stop: 'transit-stop:2101' },
    config,
  });
  assertValid(content);
  const rows = content.components.find((component) => component.type === 'status');
  assert.equal(rows.items.length, 8);
  // Ten minutes late: the third to leave, five places down.
  const colors = rows.items.map((item) => item.color);
  assert.equal(colors.filter((color) => color === 'warning').length, 1);
  // A run nobody tracks keeps its scheduled time, marked "~".
  const scheduled = rows.items.filter((item) => item.color === 'neutral');
  assert.equal(scheduled.length, 1);
  assert.match(scheduled[0].value, /^~\d+ min$/);
  assert.deepEqual(Object.keys(WIDGETS), ['departures', 'network_messages']);
  // The source of the data and their dates, as the terms ask.
  assert.match(content.components.at(-1).text.fr, /^~ prévu\. Source : Zarząd .*, lu \d\d:\d\d$/);
});

test('failures become a card that says what is wrong', async () => {
  stubFetch({ [BOARD]: { status: 403, body: '' } });
  const refused = await WIDGETS.departures(createFakeGladys(), {
    settings: { stop: 'transit-stop:2101' },
    config,
  });
  assertValid(refused);
  assert.match(refused.components[0].text.en, /answered with an error \(HTTP 403\)/);

  const unset = await WIDGETS.departures(createFakeGladys(), { settings: {}, config });
  assertValid(unset);
  assert.match(unset.components[0].text.en, /Choose a stop/);
});

test('a board that is refused costs one request, however often the card is shown', async () => {
  for (const body of ['<html>maintenance</html>', board(Date.now(), [], { age: 3600 })]) {
    clearReadings();
    clearRealtimeCache();
    const calls = stubFetch({ [BOARD]: { status: 200, body } });
    for (let i = 0; i < 5; i += 1) {
      const card = await WIDGETS.departures(createFakeGladys(), {
        settings: { stop: 'transit-stop:2101' },
        config,
      });
      assertValid(card);
      assert.match(card.components[0].text.en, /unreadable|Nothing announced/);
    }
    assert.equal(calls.length, 1);
  }
});

test('a slow API gets a loading card rather than a dashboard error', async () => {
  // An answer that comes, but long after the card's deadline.
  globalThis.fetch = () =>
    new Promise((resolve) =>
      setTimeout(() => resolve({ ok: false, status: 503, text: async () => '' }), 100),
    );
  const content = await WIDGETS.departures(
    createFakeGladys(),
    { settings: { stop: 'transit-stop:2101' }, config },
    { deadlineMs: 10 },
  );
  assertValid(content);
  assert.match(content.components[0].text.en, /longer than usual/);
});

test('truncate', () => {
  assert.equal(truncate('abc', 5), 'abc');
  assert.equal(truncate('abcdef', 5), 'abcd…');
});

test('a scheduled board is grey, and marked "~"', () => {
  const now = Math.floor(Date.now() / 1000);
  const content = departuresContent('Arrêt', [
    { route: '8', headsign: 'Jelitkowo', minutes: 5, time: now + 300, realtime: false },
  ]);
  assertValid(content);
  const rows = content.components.find((component) => component.type === 'status');
  assert.equal(rows.items[0].color, 'neutral');
  assert.match(rows.items[0].value, /^~5 min$/);
  assert.match(content.components.at(-1).text.fr, /^~ prévu\. Source : Zarząd/);
});

test('an empty board says so', () => {
  const content = departuresContent('Arrêt', []);
  assertValid(content);
  assert.match(content.components[1].items[0].label.fr, /^Aucun passage dans les 30 min$/);
  assert.match(content.components.at(-1).text.en, /^Source: Zarząd/);
});
