import {readFile} from 'node:fs/promises';
import {expect} from '@playwright/test';

export const KEY = 'dziennik-interwalow-v1';
export const EVENTS_KEY = 'dziennik-interwalow-events-v1';
export const DEVICE_KEY = 'dziennik-interwalow-device-v1';
export const CHECKPOINT_KEY = 'dziennik-interwalow-before-v4';
export const time = Date.parse('2026-01-15T11:00:00Z');
export const button = (page, name) => page.getByRole('button', {name, exact: true});
export const review = page => page.getByRole('region', {name: 'Podgląd importu'});
export const history = page => page.getByRole('region', {name: 'Historia interwałów'});
export const rawState = page => page.evaluate(key => localStorage.getItem(key), KEY);
export const state = async page => JSON.parse(await rawState(page));

export function backup(note) {
  return {
    schemaVersion: 3,
    session: null, current: null, editor: null, wake: false, filter: 'today', lastBackupAt: null,
    entries: [{id: 'synthetic-1', start: time - 120000, end: time - 60000, note, tag: '', blocked: false}],
  };
}

export async function openJournal(page, url = './') {
  await page.clock.setFixedTime(time);
  await page.goto(url);
  await expect(page.locator('#appRelease')).not.toBeEmpty();
}

export async function openSettings(page) {
  const summary = page.getByText('Ustawienia i dane', {exact: true});
  if (!await page.locator('#backupPanel').evaluate(panel => panel.open)) await summary.click();
}

export async function openRestore(page) {
  await openSettings(page);
  if (!await page.locator('#restorePanel').evaluate(panel => panel.open)) {
    await page.getByText('Przywróć z kopii', {exact: true}).click();
  }
}

export async function previewText(page, text) {
  await openRestore(page);
  await page.locator('#importJson').fill(text);
  await button(page, 'Sprawdź kopię').click();
}

export async function previewFile(page, file) {
  await openRestore(page);
  await page.locator('#importFile').setInputFiles(file);
  await expect(review(page)).toBeVisible();
}

export async function saveReview(page) {
  await button(page, 'Zapisz w dzienniku').click();
  await expect(page.locator('#importStatus')).toHaveText('Zapisano import.');
}

export async function download(page, name = 'Pobierz JSON') {
  await openSettings(page);
  return downloadFile(page, button(page, name));
}

export async function downloadFile(page, trigger) {
  const [file] = await Promise.all([page.waitForEvent('download'), trigger.click()]);
  return {name: file.suggestedFilename(), mimeType: 'application/json', buffer: await readFile(await file.path())};
}

export async function controlled(page) {
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  if (!await page.evaluate(() => !!navigator.serviceWorker.controller)) await page.reload();
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe('activated');
}

// Po zakończeniu interwału czekamy, aż edytor pokaże nowy, pusty wpis; dopiero wtedy piszemy notatkę.
export async function writeNewNote(page, text) {
  await expect.poll(async () => {
    const saved = await state(page);
    return saved.editor !== null && saved.editor === saved.entries[0]?.id && saved.entries[0].note === '';
  }).toBe(true);
  await page.getByRole('textbox', {name: 'Co robiłem?'}).fill(text);
}
