import {test, expect} from '@playwright/test';
import {backup, button, openJournal, openSettings, previewText, saveReview, state, time} from './journal.mjs';

const hour = 3600000;
test('kopia do analizy: cały sen przez północ, potem tylko nowe wpisy', {tag: '@phone'}, async ({page}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {value: async text => {window.copiedAnalysis = text;}});
  });
  await openJournal(page);
  // time = 15.01.2026 12:00 w Warszawie; sen od 23:00 poprzedniego dnia do 07:00.
  const journal = backup('');
  journal.entries = [
    {id: 'gra', start: time - 17 * hour, end: time - 14 * hour, note: 'Granie wieczorem', tag: '', blocked: false},
    {id: 'rutyna', start: time - 14 * hour, end: time - 13 * hour, note: 'Rutyna przed snem', tag: '', blocked: false},
    {id: 'sen', start: time - 13 * hour, end: time - 5 * hour, note: 'Sen', tag: '', blocked: false},
    {id: 'rano', start: time - 5 * hour, end: time - hour, note: 'Poranek', tag: '', blocked: false},
  ];
  await previewText(page, JSON.stringify(journal));
  await saveReview(page);
  await openSettings(page);
  await page.getByLabel('Kopia tekstowa do analizy w LLM').selectOption('day');
  await button(page, 'Kopiuj do analizy').click();
  await expect(page.locator('#analysisCopyStatus')).toHaveText('Skopiowano wpisy do analizy: 3.');
  const text = await page.evaluate(() => window.copiedAnalysis);
  expect(text).toContain('22:00–23:00 (1:00) Rutyna przed snem');
  expect(text).toContain('23:00–2026-01-15 07:00 (8:00) Sen');
  expect(text).not.toContain('Granie wieczorem');
  expect(text).not.toContain('"events"');
  expect((await state(page)).localTransfer.analysisCopiedAt).toBe(time);

  await page.getByLabel('Kopia tekstowa do analizy w LLM').selectOption('since');
  await button(page, 'Kopiuj do analizy').click();
  await expect(page.locator('#analysisCopyStatus')).toHaveText('Brak nowych wpisów od ostatniego kopiowania do analizy.');
});
