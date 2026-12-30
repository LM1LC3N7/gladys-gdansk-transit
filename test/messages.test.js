// -----------------------------------------------------------------------------
// src/api/messages.js and its device: the messages of the network, what "no
// message" takes, and the scene events.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { validateWidgetContent } from '@gladysassistant/integration-sdk';
import {
  boundMessage,
  compareNow,
  DEAD_MESSAGES_SECONDS,
  fetchMessages,
  flattenText,
  MAX_MESSAGE,
  parseMessages,
} from '../src/api/messages.js';
import { RealtimeApiError } from '../src/api/openData.js';
import { normalizeConfig } from '../src/config.js';
import { pollDevice } from '../src/devices/index.js';
import { clearOutages } from '../src/devices/outage.js';
import { clearPollSchedule } from '../src/devices/pollSchedule.js';
import { clearReadings } from '../src/devices/readings.js';
import { clearStateCache } from '../src/devices/stateCache.js';
import { SCENE_ACTIONS } from '../src/scenes/actions.js';
import { clearSceneMemory, messageEvents } from '../src/scenes/triggers.js';
import { messagesContent, WIDGETS } from '../src/widgets/index.js';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { iso, MESSAGES, messages } from './helpers/fixtures.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';

const NOW = Date.UTC(2026, 11, 30, 15, 0, 0); // 16:00 in Gdańsk
const DEVICE = 'transit-messages:network';
const config = normalizeConfig({ language: 'fr' });

beforeEach(() => {
  clearPollSchedule();
  clearStateCache();
  clearReadings();
  clearSceneMemory();
  clearOutages();
});
afterEach(() => restoreFetch());

const parse = (results, options) => parseMessages(messages(NOW, results, options), NOW);
const statuses = (results) => parse(results).lines.map((line) => line.status);
const refusal = (pattern) => (err) => {
  assert.ok(err instanceof RealtimeApiError, `${err.name}: ${err.message}`);
  assert.match(err.userMessage.en, pattern);
  return true;
};

test('a fresh empty document: no message, for both', () => {
  const { lines, producedAt } = parse([]);
  assert.deepEqual(
    lines.map(({ id, status, message }) => [id, status, message]),
    [
      ['tram', 'clear', ''],
      ['bus', 'clear', ''],
    ],
  );
  assert.equal(producedAt, NOW - 30_000);
});

test('a message is about the lines it names, or about everything', () => {
  assert.deepEqual(statuses([{ title: 'A', lineNumbers: ['8', '9'] }]), ['message', 'clear']);
  assert.deepEqual(statuses([{ title: 'A', lineNumbers: ['N0'] }]), ['message', 'clear']);
  assert.deepEqual(statuses([{ title: 'A', lineNumbers: ['111'] }]), ['clear', 'message']);
  assert.deepEqual(statuses([{ title: 'A', lineNumbers: '8, 111' }]), ['message', 'message']);
  assert.deepEqual(statuses([{ title: 'A', lineNumbers: [8] }]), ['message', 'clear']);
  for (const lineNumbers of [[], undefined, null, [' '], {}]) {
    assert.deepEqual(statuses([{ title: 'A', lineNumbers }]), ['message', 'message']);
  }
});

test('the text: the lines, the title, then the summary or the content, without HTML', () => {
  const text = (entry) => parse([entry]).lines[0].message;
  assert.equal(
    text({ lineNumbers: ['8', '9'], title: 'Objazd', summary: 'Ul. Długa zamknięta' }),
    '8, 9: Objazd – Ul. Długa zamknięta',
  );
  assert.equal(
    text({
      title: 'Objazd',
      content: '<p>Linia&nbsp;8</p><p>k&oacute;&#322;ko &amp; <b>dalej</b></p>',
    }),
    'Objazd – Linia 8 kółko & dalej',
  );
  assert.equal(text({ title: 'Objazd', summary: 'Objazd' }), 'Objazd');
  assert.equal(text({ summary: 'Tylko opis' }), 'Tylko opis');
  // A message without any text is still a message.
  assert.equal(text({ url: 'https://example.org/1' }), 'https://example.org/1');
  assert.equal(text({}), '(…)');
  assert.equal(flattenText('&bogus; &#0; &#x2019;'), '&bogus; &#0; ’');
  assert.equal(flattenText(12), '');
});

test('several messages: joined, each once, and bounded', () => {
  const one = { title: 'A' };
  assert.equal(parse([one, one, { title: 'B' }]).lines[0].message, 'A · B');
  const long = parse([{ title: 'słowo '.repeat(400) }]).lines[0];
  assert.ok(long.message.length <= MAX_MESSAGE);
  assert.match(long.message, /słowo…$/);
  assert.equal(boundMessage('x'.repeat(MAX_MESSAGE)).length, MAX_MESSAGE);
  assert.equal(boundMessage('x'.repeat(MAX_MESSAGE + 1)).length, MAX_MESSAGE);
});

test('the dates of a message, in the time of Gdańsk without a zone', () => {
  assert.equal(compareNow('2026-12-30 16:00', NOW), 0);
  assert.equal(compareNow('2026-12-30T15:59:59', NOW), 1);
  assert.equal(compareNow('2026-12-30 16:01', NOW), -1);
  assert.equal(compareNow('2026-12-30', NOW), 0);
  assert.equal(compareNow('2026-12-29', NOW), 1);
  assert.equal(compareNow('2026-12-30T15:30:00Z', NOW), -1);
  assert.equal(compareNow('2026-12-30T15:30:00+01:00', NOW), 1);
  for (const unread of ['jutro', '', null, undefined, 1_798_642_800]) {
    assert.equal(compareNow(unread, NOW), 0);
  }
  const inForce = (publishFrom, publishTo) =>
    statuses([{ title: 'A', publishFrom, publishTo }])[0] === 'message';
  assert.equal(inForce('2026-12-30 08:00', '2026-12-30 20:00'), true);
  assert.equal(inForce('2026-12-30 17:00', '2026-12-30 20:00'), false);
  assert.equal(inForce('2026-12-30 08:00', '2026-12-30 15:00'), false);
  assert.equal(inForce('2026-12-01', '2026-12-30'), true);
  // A date nobody can read never hides a message.
  assert.equal(inForce('od rana', 'do odwołania'), true);
  assert.equal(inForce(undefined, null), true);
});

test('"no message" is never said of an old, empty or broken document', () => {
  assert.equal(parse([], { age: DEAD_MESSAGES_SECONDS }).lines[0].status, 'clear');
  assert.throws(() => parse([], { age: DEAD_MESSAGES_SECONDS + 1 }), refusal(/for 15 min/));
  assert.throws(() => parse([], { age: -301 }), refusal(/dated in the future/));
  const bad = [
    undefined,
    null,
    [],
    {},
    { results: [] },
    { metadata: { generationDate: 'x' }, results: [] },
    { ...messages(NOW, []), results: null },
    { ...messages(NOW, []), count: 2 },
    messages(NOW, ['text']),
    messages(NOW, [null, []]),
  ];
  for (const payload of bad) {
    assert.throws(
      () => parseMessages(payload, NOW),
      refusal(/unreadable/),
      JSON.stringify(payload),
    );
  }
});

test('the clock of the server judges the document', async () => {
  const headers = { Date: new Date(NOW).toUTCString() };
  stubFetch({ [MESSAGES]: { status: 200, body: messages(NOW, []), headers } });
  const reading = await fetchMessages({ now: NOW + 86_400_000 });
  assert.equal(reading.collectedAt, NOW);
  stubFetch({ [MESSAGES]: messages(NOW, []) });
  await assert.rejects(fetchMessages({ now: NOW + 86_400_000 }), refusal(/not been updated/));
});

const at = (gladys, key) =>
  gladys.published.filter((state) => state.featureExternalId === `${DEVICE}:${key}`).at(-1)?.text;
async function poll(gladys, results) {
  clearPollSchedule();
  stubFetch({ [MESSAGES]: messages(Date.now(), results) });
  await pollDevice(gladys, { external_id: DEVICE }, config);
}

test('the device: published, then the scene events', async () => {
  const gladys = createFakeGladys();
  await poll(gladys, []);
  assert.equal(at(gladys, 'tram_status'), 'Aucun message');
  assert.equal(at(gladys, 'tram_message'), '');
  assert.deepEqual(gladys.sceneEvents, []);

  await poll(gladys, [{ title: 'Objazd', lineNumbers: ['8'] }]);
  assert.equal(at(gladys, 'tram_status'), 'Message');
  assert.equal(at(gladys, 'tram_message'), '8: Objazd');
  assert.equal(at(gladys, 'bus_status'), 'Aucun message');
  const line = { line: 'tram', line_name: 'Tramways' };
  assert.deepEqual(gladys.sceneEvents, [
    {
      key: 'network_message_changed',
      data: { ...line, event: 'new_message', message: '8: Objazd' },
    },
  ]);

  await poll(gladys, []);
  assert.deepEqual(gladys.sceneEvents.at(-1).data, { ...line, event: 'cleared', message: '' });
  assert.equal(gladys.sceneEvents.length, 2);
});

test('the events: only what is new, nothing when one of two messages ends', () => {
  const state = (...texts) => ({
    lines: [{ id: 'tram', status: texts.length ? 'message' : 'clear', messages: texts }],
  });
  const events = (a, b) => messageEvents(a, b).map(({ event, message }) => [event, message]);
  assert.deepEqual(events(state('A'), state('A', 'B')), [['new_message', 'B']]);
  assert.deepEqual(events(state('A', 'B'), state('B')), []);
  assert.deepEqual(events(state('A'), state('A')), []);
  assert.deepEqual(events(state(), state()), []);
  assert.deepEqual(events({ lines: [] }, state('A')), []);
});

test('an outage shows "unknown" with its cause, and fires nothing when it ends', async () => {
  const gladys = createFakeGladys();
  await poll(gladys, []);
  for (let i = 0; i < 3; i += 1) {
    clearPollSchedule();
    stubFetch({ [MESSAGES]: messages(Date.now(), [], { age: 3600 }) });
    await assert.rejects(pollDevice(gladys, { external_id: DEVICE }, config));
  }
  assert.equal(at(gladys, 'bus_status'), 'Inconnu');
  assert.match(at(gladys, 'bus_message'), /plus mis à jour depuis 60 min/);
  await poll(gladys, [{ title: 'Objazd' }]);
  assert.equal(at(gladys, 'bus_status'), 'Message');
  assert.deepEqual(gladys.sceneEvents, []);
});

test('the widget: valid, a message about both written once, the source and its dates', async () => {
  stubFetch({ [MESSAGES]: messages(Date.now(), [{ title: 'Objazd '.repeat(80) }]) });
  const content = await WIDGETS.network_messages(createFakeGladys(), { config });
  assert.deepEqual(validateWidgetContent(content), []);
  assert.deepEqual(
    content.components.map(({ type, variant }) => variant ?? type),
    ['status', 'body', 'caption'],
  );
  assert.deepEqual(
    content.components[0].items.map((item) => item.color),
    ['warning', 'warning'],
  );
  assert.match(content.components.at(-1).text.fr, /^Source : Zarząd .*, lu \d\d:\d\d$/);
  const many = parse(Array.from({ length: 30 }, (_, index) => ({ title: `Komunikat ${index}` })));
  assert.deepEqual(validateWidgetContent(messagesContent({ ...many, collectedAt: NOW })), []);

  const quiet = messagesContent({ ...parse([]), collectedAt: NOW });
  assert.deepEqual(validateWidgetContent(quiet), []);
  assert.equal(quiet.components[0].text.fr, 'Messages du réseau');

  const off = await WIDGETS.network_messages(createFakeGladys(), {
    config: normalizeConfig({ watch_messages: false }),
  });
  assert.match(off.components[0].text.en, /not watched/);
});

test('the scene action reads now', async () => {
  const gladys = createFakeGladys();
  stubFetch({ [MESSAGES]: messages(Date.now(), [{ title: 'Objazd', lineNumbers: ['111'] }]) });
  const get = (line, cfg = config) =>
    SCENE_ACTIONS.get_network_messages(gladys, { fields: { line }, config: cfg });
  assert.deepEqual(await get('bus'), {
    line_name: 'Bus et autres lignes',
    status: 'message',
    status_label: 'Message',
    message: '111: Objazd',
    clear: false,
  });
  assert.equal((await get('tram')).clear, true);
  await assert.rejects(get('metro'), /Unknown lines/);
  await assert.rejects(get('tram', normalizeConfig({ watch_messages: false })), /not watched/);
});

test('the dates of the fixtures are the ones of the source', () => {
  assert.equal(iso(NOW), '2026-12-30T15:00:00Z');
});
