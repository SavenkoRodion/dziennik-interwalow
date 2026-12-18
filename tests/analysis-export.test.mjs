process.env.TZ = 'Europe/Warsaw';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fresh} from '../js/migration.js';
import {selectEntries} from '../js/analysis-export.js';

const at = text => Date.parse(text);
const entry = (id, start, end, note, extra = {}) =>
  ({id, start: at(start), end: at(end), note, tag: '', blocked: false, revisionId: 'r-' + id, updatedAt: at(end), ...extra});
const state = {
  ...fresh(),
  entries: [
    entry('gra', '2026-12-04T19:00:00+01:00', '2026-12-04T22:30:00+01:00', 'Total War'),
    entry('rutyna', '2026-12-04T22:30:00+01:00', '2026-12-04T23:10:00+01:00', 'Rutyna przed snem'),
    entry('sen', '2026-12-04T23:10:00+01:00', '2026-12-05T07:40:00+01:00', 'Sen'),
    entry('rano', '2026-12-05T07:40:00+01:00', '2026-12-05T08:30:00+01:00', 'Poranna rutyna', {blocked: true}),
  ],
  session: {start: at('2026-12-04T19:00:00+01:00'), end: null},
  current: {start: at('2026-12-05T08:30:00+01:00')},
};
const now = at('2026-12-05T09:00:00+01:00');
const ids = list => list.map(item => item.id);

test('ostatni dzień zawiera cały sen przez północ i ostatnią aktywność poprzedniego dnia', () => {
  assert.deepEqual(ids(selectEntries(state, 'day', now)), ['rutyna', 'sen', 'rano']);
});

test('sen i granie po północy: wpisy kończące się dziś są całe, przed nimi jeden z poprzedniego dnia', () => {
  const late = {...state, entries: [
    entry('wieczor', '2026-12-04T20:00:00+01:00', '2026-12-04T22:00:00+01:00', 'Kolacja'),
    entry('gra', '2026-12-04T22:00:00+01:00', '2026-12-05T02:30:00+01:00', 'Granie do drugiej'),
    entry('sen', '2026-12-05T02:30:00+01:00', '2026-12-05T10:00:00+01:00', 'Sen'),
  ]};
  assert.deepEqual(ids(selectEntries(late, 'day', at('2026-12-05T11:00:00+01:00'))), ['wieczor', 'gra', 'sen']);
});

test('od ostatniego kopiowania: nowe wpisy oraz starsze z notatką zmienioną później', () => {
  const since = at('2026-12-05T07:00:00+01:00');
  const edited = {...state, entries: state.entries.map(item => item.id === 'gra' ? {...item, updatedAt: at('2026-12-05T08:00:00+01:00')} : item)};
  assert.deepEqual(ids(selectEntries(edited, 'since', now, since)), ['gra', 'sen', 'rano']);
  assert.deepEqual(ids(selectEntries(state, 'since', now, null)), ids(selectEntries(state, 'all', now)));
});

