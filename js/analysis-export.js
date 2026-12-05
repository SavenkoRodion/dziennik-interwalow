// Czytelny tekst do analizy w LLM: całe wpisy (nigdy przycięte do północy), bez zdarzeń technicznych.
import {currentAssignment} from './collections.js';
import {pad, date, midnight} from './time.js';

export const ranges = {
  day: 'ostatni dzień i ostatnia aktywność poprzedniego dnia',
  since: 'od ostatniego kopiowania do analizy',
  all: 'cała historia',
};
const weekdays = ['nd.', 'pn.', 'wt.', 'śr.', 'czw.', 'pt.', 'sob.'];
const clock = ts => {const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`;};
const length = ms => {const minutes = Math.max(0, Math.round(ms / 60000)); return `${Math.floor(minutes / 60)}:${pad(minutes % 60)}`;};

// Zwraca wpisy z wybranego zakresu, od najstarszego.
export function selectEntries(state, range, now, since = null) {
  const entries = [...state.entries].sort((a, b) => a.start - b.start || a.end - b.end);
  if (range === 'all' || (range === 'since' && since === null)) return entries;
  if (range === 'since') return entries.filter(entry => entry.end > since || (entry.updatedAt ?? 0) > since);
  const today = midnight(now);
  const fromToday = entries.filter(entry => entry.end > today);
  const earlier = entries.filter(entry => entry.end <= today);
  return earlier.length ? [earlier[earlier.length - 1], ...fromToday] : fromToday;
}

function clusterNames(state, entry) {
  const clusters = new Map((state.collections?.clusters ?? []).map(cluster => [cluster.id, cluster.name]));
  const row = (state.collections?.classifications ?? []).find(item => item.id === entry.id);
  const assignment = currentAssignment(row, entry);
  return assignment ? assignment.clusterIds.map(id => clusters.get(id)).filter(Boolean) : [];
}

export function analysisText(state, {range, now, since = null}) {
  const entries = selectEntries(state, range, now, since);
  const label = range === 'since' && since === null ? ranges.all : ranges[range];
  const lines = [
    `Dziennik interwałów · ${label} · stan na ${date(now)} ${clock(now)}`,
    'Format: początek–koniec (czas h:mm) [klastry] notatka. Wpisy są całe, także te przechodzące przez północ.',
  ];
  let day = null;
  const heading = ts => {
    const key = date(ts);
    if (key !== day) {day = key; lines.push('', `${key} (${weekdays[new Date(ts).getDay()]})`);}
  };
  for (const entry of entries) {
    heading(entry.start);
    const end = date(entry.end) === date(entry.start) ? clock(entry.end) : `${date(entry.end)} ${clock(entry.end)}`;
    const names = clusterNames(state, entry);
    const marks = [names.length ? `[${names.join(' + ')}]` : '', entry.tag ? `#${entry.tag}` : '', entry.blocked ? '! blokada' : ''];
    lines.push([`${clock(entry.start)}–${end} (${length(entry.end - entry.start)})`, ...marks, entry.note || '(bez notatki)'].filter(Boolean).join(' '));
  }
  if (state.current) {
    heading(state.current.start);
    lines.push(`${clock(state.current.start)}–teraz (${length(now - state.current.start)}) trwa`);
  }
  return {text: lines.join('\n'), count: entries.length};
}
