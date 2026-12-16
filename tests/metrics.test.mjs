process.env.TZ = 'UTC';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  EVENTS_KEY, readMetricArray, packMetrics, metricSnapshot, recordMetric,
  clearMetrics, hideMetrics, queueImportedMetrics
} from '../js/metrics.js';

const counters = [
  'opens', 'resumes', 'stop', 'edit', 'delete', 'copy', 'restore', 'update',
  'state_write', 'clipboard', 'sw_register', 'future_schema', 'standalone', 'browser', 'other',
];
const id = n => n.toString(16).padStart(32, '0');
const deviceId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const usage = (day, offset = 0, extra = {}) => ({
  id: `usage:${deviceId}:${day}`, type: 'usage', day, offset,
  ...Object.fromEntries(counters.map(key => [key, 0])), ...extra,
});

test('stare visible/action zwijają się do podsumowania dnia, a stare wpisy wypadają', () => {
  const now = Date.parse('2026-12-16T12:00:00Z');
  const at = Date.parse('2026-12-16T10:00:00Z');
  const events = [
    {id: id(1), type: 'visible', kind: 'open', mode: 'standalone', at, offset: 0},
    {id: id(2), type: 'visible', kind: 'resume', mode: 'standalone', at: at + 1000, offset: 0},
    {id: id(3), type: 'action', kind: 'stop', at: at + 2000, offset: 0},
    {id: id(4), type: 'action', kind: 'delete', at: Date.parse('2026-10-01T10:00:00Z'), offset: 0},
    {id: id(5), type: 'error', kind: 'clipboard', at: at + 3000, offset: 0},
    {id: id(6), type: 'note', at: at + 4000, offset: 0, firstMs: 1000, lastMs: 5000, chars: 5, end: 'done'},
  ];
  const packed = packMetrics([], events, {now});
  const records = packed.events;
  assert.equal(records.some(event => event.type === 'visible' || event.type === 'action'), false);
  const dayUsage = records.find(event => event.type === 'usage');
  assert.equal(dayUsage.id, 'usage:legacy:2026-12-16');
  assert.equal(dayUsage.opens, 1);
  assert.equal(dayUsage.resumes, 1);
  assert.equal(dayUsage.standalone, 2);
  assert.equal(dayUsage.stop, 1);
  assert.equal(dayUsage.delete, 0);
  assert.equal(dayUsage.clipboard, 1);
  assert.equal(records.filter(event => event.type === 'error').length, 1);
  assert.equal(records.filter(event => event.type === 'note').length, 1);
});

test('usage scala liczniki maksymalnie i nie dubluje się przy ponownym imporcie', () => {
  const now = Date.parse('2026-12-16T12:00:00Z');
  const local = usage('2026-12-15', 60, {opens: 5, stop: 1});
  const incoming = usage('2026-12-15', 60, {opens: 3, stop: 4});
  const duplicated = readMetricArray([local, incoming]);
  assert.equal(duplicated.length, 1);
  assert.equal(duplicated[0].opens, 5);
  assert.equal(duplicated[0].stop, 4);
  const packed = packMetrics([{event: incoming, imported: true}], [local], {now});
  const record = packed.events.find(event => event.type === 'usage');
  assert.equal(record.opens, 5);
  assert.equal(record.stop, 4);
});

test('retencja logów wynosi 30 dni, a limit chroni rozmiar kopii', () => {
  const now = Date.parse('2026-12-16T12:00:00Z');
  const kept = {id: id(1), type: 'note', at: Date.parse('2026-11-17T12:00:00Z'), offset: 0,
    firstMs: 1, lastMs: 2, chars: 3, end: 'done'};
  const expired = {...kept, id: id(2), at: Date.parse('2026-11-16T12:00:00Z')};
  const packed = packMetrics([], [kept, expired], {now});
  assert.deepEqual(packed.events.map(event => event.id), [id(1)]);
  assert.deepEqual(packMetrics([], [expired], {now}).events, []);

  const notes = Array.from({length: 600}, (_, index) => ({
    id: id(index + 1), type: 'note', at: now - index * 1000, offset: 0,
    firstMs: 1, lastMs: 2, chars: 3, end: 'done',
  }));
  const bounded = packMetrics([], notes, {now});
  assert.ok(bounded.events.length <= 500);
  assert.ok(bounded.serialized.length <= 60000);
  const keptIds = new Set(bounded.events.map(event => event.id));
  assert.equal(keptIds.has(id(1)), true);
  assert.equal(keptIds.has(id(600)), false);
});

test('bieżące akcje trafiają do licznika dnia, nie do osobnych zdarzeń', () => {
  const store = new Map();
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: key => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: key => store.delete(key),
    },
  });
  try {
    clearMetrics();
    store.set('dziennik-interwalow-device-v1', JSON.stringify({deviceId, role: 'phone'}));
    recordMetric('action', 'edit');
    recordMetric('action', 'edit');
    recordMetric('error', 'clipboard');
    hideMetrics();
    const saved = JSON.parse(store.get(EVENTS_KEY));
    const today = new Date(Date.now()).toISOString().slice(0, 10);
    const dayUsage = saved.find(event => event.type === 'usage');
    assert.equal(dayUsage.id, `usage:${deviceId}:${today}`);
    assert.equal(dayUsage.edit, 2);
    assert.equal(dayUsage.clipboard, 1);
    assert.equal(saved.filter(event => event.type === 'action').length, 0);
    assert.equal(saved.filter(event => event.type === 'error').length, 1);
    assert.equal(metricSnapshot().some(event => event.type === 'action'), false);
  } finally {
    clearMetrics();
    if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage);
    else delete globalThis.localStorage;
  }
});

test('import starych zdarzeń jest zwijany przy zapisie', () => {
  const store = new Map();
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: key => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: key => store.delete(key),
    },
  });
  try {
    clearMetrics();
    store.set('dziennik-interwalow-device-v1', JSON.stringify({deviceId, role: 'phone'}));
    const now = Date.now();
    queueImportedMetrics([
      {id: id(1), type: 'visible', kind: 'open', mode: 'standalone', at: now, offset: 0},
      {id: id(2), type: 'action', kind: 'copy', at: now, offset: 0},
    ]);
    hideMetrics();
    const saved = JSON.parse(store.get(EVENTS_KEY));
    assert.equal(saved.some(event => event.type === 'visible' || event.type === 'action'), false);
    const dayUsage = saved.find(event => event.type === 'usage');
    assert.equal(dayUsage.id, `usage:legacy:${new Date(now).toISOString().slice(0, 10)}`);
    assert.equal(dayUsage.opens, 1);
    assert.equal(dayUsage.standalone, 1);
    assert.equal(dayUsage.copy, 1);
  } finally {
    clearMetrics();
    if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage);
    else delete globalThis.localStorage;
  }
});
