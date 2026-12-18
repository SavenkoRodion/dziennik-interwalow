process.env.TZ = 'Europe/Warsaw';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fresh, upgradeEntry} from '../js/migration.js';
import {encodeBackup, encodePartialBackup, decodeBackup, resolveImport} from '../js/exchange.js';

const at = text => Date.parse(text);
const entry = (id, start, end, note, extra = {}) =>
  upgradeEntry({id, start: at(start), end: at(end), note, tag: '', blocked: false, ...extra});
const now = at('2026-12-05T09:00:00+01:00');

const base = {
  ...fresh(),
  entries: [
    entry('gra', '2026-12-04T19:00:00+01:00', '2026-12-04T22:30:00+01:00', 'Gra'),
    entry('rutyna', '2026-12-04T22:30:00+01:00', '2026-12-04T23:10:00+01:00', 'Rutyna'),
    entry('sen', '2026-12-04T23:10:00+01:00', '2026-12-05T07:40:00+01:00', 'Sen'),
    entry('rano', '2026-12-05T07:40:00+01:00', '2026-12-05T08:30:00+01:00', 'Rano'),
  ],
  session: {start: at('2026-12-04T19:00:00+01:00'), end: null},
  current: {start: at('2026-12-05T08:30:00+01:00')},
  editor: 'sen',
  lastBackupAt: at('2026-12-01T10:00:00+01:00'),
  localTransfer: {deleted: ['usuniety'], analysisCopiedAt: at('2026-12-05T07:00:00+01:00')},
  collections: {
    clusters: [
      {id: 'c-sen', name: 'Sen', color: '#366bcd', revisionId: 'cs1'},
      {id: 'c-gra', name: 'Gra', color: '#112233', revisionId: 'cg1'},
    ],
    classifications: [
      {id: 'sen', kind: 'single', clusterIds: ['c-sen'], entryRevision: 'r-sen', origin: 'ai', revisionId: 'a-sen'},
      {id: 'gra', kind: 'single', clusterIds: ['c-gra'], entryRevision: 'r-gra', origin: 'ai', revisionId: 'a-gra'},
    ],
    ai: [{id: 'batch1', revisionId: 'ai1', status: 'reviewed', decided: [], sources: []}],
  },
  manifest: [
    {name: 'clusters', version: 1, key: 'dziennik-interwalow-data:clusters:klucz-c'},
    {name: 'classifications', version: 1, key: 'dziennik-interwalow-data:classifications:klucz-a'},
    {name: 'ai', version: 1, key: 'dziennik-interwalow-data:ai:klucz-ai'},
  ],
};
const ids = list => list.map(item => item.id);
const parse = text => JSON.parse(text);

test('builder day: cały wpis przez północ i poprzednia aktywność, bez przycinania', () => {
  const file = parse(encodePartialBackup(base, {range: 'day', at: now, events: []}));
  assert.deepEqual(ids(file.entries), ['rutyna', 'sen', 'rano']);
  const sen = file.entries.find(item => item.id === 'sen');
  assert.equal(sen.start, at('2026-12-04T23:10:00+01:00'));
  assert.equal(sen.end, at('2026-12-05T07:40:00+01:00'));
});

test('builder since: po end i updatedAt; bez markera cały zakres', () => {
  const file = parse(encodePartialBackup(base, {range: 'since', at: now, events: []}));
  assert.deepEqual(ids(file.entries), ['sen', 'rano']);
  const edited = {...base, entries: base.entries.map(item =>
    item.id === 'gra' ? {...item, updatedAt: at('2026-12-05T08:00:00+01:00')} : item)};
  assert.deepEqual(ids(parse(encodePartialBackup(edited, {range: 'since', at: now, events: []})).entries),
    ['gra', 'sen', 'rano']);
  const noMarker = {...base, localTransfer: {deleted: []}};
  assert.deepEqual(ids(parse(encodePartialBackup(noMarker, {range: 'since', at: now, events: []})).entries),
    ids(base.entries));
});

test('builder: editor null, puste deletedEntries, brak ai, manifest, pola częściowe, lastBackupAt bez zmian', () => {
  const file = parse(encodePartialBackup(base, {range: 'day', at: now, events: []}));
  assert.equal(file.editor, null);
  assert.deepEqual(file.deletedEntries, []);
  assert.equal(file.collections.ai, undefined);
  assert.deepEqual(ids(file.collections.clusters), ['c-sen', 'c-gra']);
  assert.deepEqual(ids(file.collections.classifications), ['sen']);
  assert.deepEqual(file.manifest, [
    {name: 'clusters', version: 1, key: 'dziennik-interwalow-data:clusters:klucz-c'},
    {name: 'classifications', version: 1, key: 'dziennik-interwalow-data:classifications:klucz-a'},
  ]);
  assert.equal(file.lastBackupAt, base.lastBackupAt);
  assert.equal(file.partial, true);
  assert.equal(file.exportRange, 'day');
  assert.equal(file.exportedAt, now);
  assert.equal(file.schemaVersion, 4);
  assert.equal(file.journalId, base.journalId);
  assert.deepEqual(file.current, base.current);
  assert.deepEqual(file.session, base.session);
  assert.deepEqual(file.events, []);
});

test('builder: brakujący manifest dostaje klucz zapasowy zgodny z walidacją', async () => {
  const noManifest = {...base, manifest: []};
  const text = encodePartialBackup(noManifest, {range: 'day', at: now, events: []});
  const file = parse(text);
  assert.match(file.manifest.find(item => item.name === 'clusters').key,
    /^dziennik-interwalow-data:clusters:[0-9a-f-]{36}$/);
  const packet = await decodeBackup(text);
  assert.equal(packet.incoming.entries.length, 3);
});

test('builder: klasyfikacja wskazująca brakujący klaster jest pomijana, plik się dekoduje', async () => {
  const broken = {...base, collections: {...base.collections, classifications: [
    {id: 'sen', kind: 'single', clusterIds: ['c-brakujacy'], entryRevision: 'r-sen', origin: 'ai', revisionId: 'a-sen'},
    {id: 'rano', kind: 'unknown', clusterIds: [], entryRevision: 'r-rano', origin: 'ai', revisionId: 'a-rano'},
  ]}};
  const text = encodePartialBackup(broken, {range: 'day', at: now, events: []});
  const file = parse(text);
  assert.deepEqual(ids(file.collections.classifications), ['rano']);
  const packet = await decodeBackup(text);
  assert.equal(packet.incoming.entries.length, 3);
});

test('builder: pusty wybór daje null, sam current daje plik bez wpisów', () => {
  const empty = {...fresh(), entries: [], session: null, current: null};
  assert.equal(encodePartialBackup(empty, {range: 'day', at: now, events: []}), null);
  const onlyCurrent = {...empty, session: {start: now - 60000, end: null}, current: {start: now - 60000}};
  const file = parse(encodePartialBackup(onlyCurrent, {range: 'since', at: now, events: []}));
  assert.deepEqual(file.entries, []);
  assert.deepEqual(file.current, {start: now - 60000});
});

test('builder: logi włączone trafiają do pliku, wyłączone dają pustą listę', () => {
  const event = {id: '1'.repeat(32), type: 'action', kind: 'edit', at: now, offset: 60};
  const withLogs = parse(encodePartialBackup(base, {range: 'day', at: now, events: [event]}));
  assert.deepEqual(withLogs.events, [event]);
  const without = parse(encodePartialBackup(base, {range: 'day', at: now, events: []}));
  assert.deepEqual(without.events, []);
});

test('round-trip: częściowy plik importuje się do pustego stanu bez pól częściowych lokalnie', async () => {
  const packet = await decodeBackup(encodePartialBackup(base, {range: 'day', at: now, events: []}));
  assert.equal(packet.incoming.partial, true);
  const next = resolveImport(fresh(), packet, new Map());
  assert.deepEqual(ids(next.entries).sort(), ['rano', 'rutyna', 'sen']);
  assert.equal(next.partial, undefined);
  assert.equal(next.exportedAt, undefined);
  assert.equal(next.exportRange, undefined);
  assert.equal(next.current, null);
});

test('import częściowy do niepustego stanu nie usuwa wpisów spoza zakresu', async () => {
  const packet = await decodeBackup(encodePartialBackup(base, {range: 'day', at: now, events: []}));
  const local = {...fresh(), entries: [entry('gra', '2026-12-04T19:00:00+01:00', '2026-12-04T22:30:00+01:00', 'Gra lokalnie')]};
  const next = resolveImport(local, packet, new Map());
  assert.deepEqual(ids(next.entries).sort(), ['gra', 'rano', 'rutyna', 'sen']);
});

test('migawka desktopu dla pliku częściowego używa exportedAt', async () => {
  const packet = await decodeBackup(encodePartialBackup(base, {range: 'day', at: now, events: []}));
  const next = resolveImport(fresh(), packet, new Map(), {desktop: true});
  assert.equal(next.localTransfer.snapshot.at, now);
  assert.deepEqual(next.localTransfer.snapshot.current, base.current);
  assert.deepEqual(next.localTransfer.snapshot.session, base.session);
});

test('bez recover lokalny session/current zostają bez zmian po imporcie częściowym', async () => {
  const packet = await decodeBackup(encodePartialBackup(base, {range: 'day', at: now, events: []}));
  const local = {...fresh(), session: {start: 1000, end: null}, current: {start: 2000}};
  const next = resolveImport(local, packet, new Map());
  assert.deepEqual(next.session, local.session);
  assert.deepEqual(next.current, local.current);
});

test('decode odrzuca nieprawidłowe pola partial', async () => {
  const good = parse(encodePartialBackup(base, {range: 'day', at: now, events: []}));
  const reject = async patch => {
    await assert.rejects(decodeBackup(JSON.stringify({...good, ...patch})), /częściowej/);
  };
  await reject({partial: false});
  await reject({exportRange: 'all'});
  await reject({exportedAt: 0});
  await reject({exportedAt: 9000000000000000});
  await reject({exportedAt: 'jutro'});
  await reject({schemaVersion: 3});
  await reject({format: 'cluster-decisions/v1'});
  const noExported = {...good}; delete noExported.exportedAt;
  await assert.rejects(decodeBackup(JSON.stringify(noExported)), /częściowej/);
  const accepted = await decodeBackup(JSON.stringify(good));
  assert.equal(accepted.incoming.partial, true);
});

test('wpis legacy z blocked:true zachowuje pole i deterministyczną rewizję', async () => {
  const legacy = {id: 'stary', start: at('2026-12-04T10:00:00+01:00'), end: at('2026-12-04T11:00:00+01:00'),
    note: 'Stary wpis', tag: '', blocked: true};
  const upgraded = upgradeEntry(legacy);
  assert.equal(upgraded.blocked, true);
  assert.equal(upgraded.revisionId, upgradeEntry(legacy).revisionId);
  const source = {...fresh(), schemaVersion: 3, entries: [legacy], session: null, current: null,
    editor: null, wake: false, filter: 'today', lastBackupAt: null};
  delete source.journalId; delete source.revision; delete source.manifest; delete source.collections; delete source.timeZone;
  const packet = await decodeBackup(JSON.stringify(source));
  assert.equal(packet.incoming.entries[0].blocked, true);
  assert.equal(packet.incoming.entries[0].revisionId, upgraded.revisionId);
});

// Scenariusze zatrucia tombstone'ami (sekcja 14.1): pakiety budowane przez JSON + decodeBackup.
const wpisA = entry('A', '2026-12-04T10:00:00+01:00', '2026-12-04T11:00:00+01:00', 'Wpis A');
const wpisB = entry('B', '2026-12-04T11:00:00+01:00', '2026-12-04T12:00:00+01:00', 'Wpis B');
async function partialPacket(entries, deletedEntries) {
  const source = {...fresh(), entries, session: null, current: null, editor: null,
    lastBackupAt: 111, deletedEntries, partial: true, exportRange: 'day', exportedAt: 222,
    collections: {}, manifest: [], events: []};
  return decodeBackup(JSON.stringify(source));
}

test('zatrucie (a): pusty odbiorca nie przejmuje tombstone\u2019a z pliku częściowego', async () => {
  const packet = await partialPacket([wpisB], ['A']);
  const restored = resolveImport(fresh(), packet, new Map());
  assert.deepEqual(ids(restored.entries), ['B']);
  assert.equal((restored.localTransfer.deleted ?? []).includes('A'), false);
  const olderFull = await decodeBackup(encodeBackup(
    {...fresh(), entries: [wpisA, wpisB], session: null, current: null}, 333, []));
  const next = resolveImport(restored, olderFull, new Map());
  assert.deepEqual(ids(next.entries).sort(), ['A', 'B']);
});

test('zatrucie (b): częściowy z tombstone\u2019em lokalnego wpisu go nie usuwa', async () => {
  const packet = await partialPacket([wpisB], ['A']);
  const local = {...fresh(), entries: [wpisA]};
  const next = resolveImport(local, packet, new Map());
  assert.deepEqual(ids(next.entries).sort(), ['A', 'B']);
  assert.equal((next.localTransfer.deleted ?? []).includes('A'), false);
});

test('zatrucie (c): pełna kopia nadal scala tombstone\u2019y', async () => {
  const source = {...fresh(), entries: [wpisB], session: null, current: null,
    localTransfer: {deleted: ['A']}};
  const packet = await decodeBackup(encodeBackup(source, 444, []));
  const next = resolveImport(fresh(), packet, new Map());
  assert.deepEqual(ids(next.entries), ['B']);
  assert.deepEqual(next.localTransfer.deleted, ['A']);
});
