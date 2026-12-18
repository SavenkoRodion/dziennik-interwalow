// Wybór wpisów do częściowego pliku kopii: całe wpisy, nigdy przycięte do północy.
import {midnight} from './time.js';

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
