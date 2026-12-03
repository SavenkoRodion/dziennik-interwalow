import {readFile} from 'node:fs/promises';
import {expect} from '@playwright/test';

export const KEY = 'dziennik-interwalow-v1';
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

export async function openJournal(page) {
  await page.clock.setFixedTime(time);
  await page.goto('./');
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
  const [file] = await Promise.all([page.waitForEvent('download'), button(page, name).click()]);
  return {name: file.suggestedFilename(), mimeType: 'application/json', buffer: await readFile(await file.path())};
}
