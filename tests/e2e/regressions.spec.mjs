import {test, expect} from '@playwright/test';
import {
  backup, button, download, history, openJournal, openRestore, openSettings,
  previewFile, previewText, rawState, review, saveReview, state, time, writeNewNote, KEY,
} from './journal.mjs';

test('pobranie JSON działa bez udostępniania pliku, a import nadal przyjmuje TXT', async ({page, browser, baseURL}) => {
  await openJournal(page);
  const source = backup('Pełna notatka z polskimi znakami');
  await previewText(page, JSON.stringify(source));
  await saveReview(page);
  await openSettings(page);
  await expect(page.locator('#sendFile')).toHaveCount(0);
  await expect(page.locator('#role')).toHaveCount(0);
  const outbound = await download(page);
  expect(outbound.name).toMatch(/^dziennik-.*\.json$/);
  await expect(page.locator('#backupStatus')).toContainText('Pobrany plik możesz wysłać przez LocalSend.');
  expect(JSON.parse(outbound.buffer).entries[0]).toMatchObject(source.entries[0]);

  const receiver = await browser.newContext({baseURL});
  try {
    const target = await receiver.newPage();
    await openJournal(target);
    await openRestore(target);
    const accept = (await target.locator('#importFile').getAttribute('accept')).split(',');
    expect(accept).toContain('.txt');
    expect(accept).toContain('text/plain');
    await previewFile(target, {name: 'kopia.txt', mimeType: 'text/plain', buffer: outbound.buffer});
    await saveReview(target);
    await expect(history(target)).toContainText(source.entries[0].note);
  } finally {
    await receiver.close();
  }
});

test('ucięty tekst unieważnia stary podgląd bez zapisu', async ({page}) => {
  await openJournal(page);
  await previewText(page, JSON.stringify(backup('Zapis bazowy')));
  await saveReview(page);
  const before = await rawState(page);
  expect(JSON.parse(before).localTransfer.receipts).toHaveLength(1);
  const packet = backup('W'.repeat(22000));
  packet.entries[0].id = 'synthetic-long';
  const full = JSON.stringify(packet);
  expect(full.length).toBeGreaterThan(20000);
  const valid = JSON.stringify(backup('Poprzedni podgląd'));
  const status = page.locator('#importStatus');
  await previewText(page, valid);
  await expect(review(page)).toBeVisible();

  for (const prefix of [full.slice(0, 20000), full.slice(0, 1300), full.slice(0, -1)]) {
    await previewText(page, prefix);
    await expect(status).toHaveText(/Kopia jest prawdopodobnie ucięta.*pełny plik/);
    await expect(review(page)).toBeHidden();
    await expect(button(page, 'Zapisz w dzienniku')).toBeHidden();
    expect(await rawState(page)).toBe(before);
  }

  await previewText(page, '{"schemaVersion": 3, "entries": [1,]}');
  await expect(status).toHaveText(/Nieprawidłowa składnia JSON/);
  await expect(review(page)).toBeHidden();
  expect(await rawState(page)).toBe(before);
  await previewText(page, full);
  await expect(review(page)).toBeVisible();
  expect(await rawState(page)).toBe(before);
  await saveReview(page);
  expect((await state(page)).entries).toContainEqual(expect.objectContaining({
    ...packet.entries[0], revisionId: expect.any(String),
  }));
});

test('notatka wpisana tuż po zakończeniu interwału nie ginie', {tag: '@phone'}, async ({page}) => {
  await openJournal(page);
  await button(page, 'Start').tap();
  await expect(button(page, 'Koniec interwału')).toBeVisible();
  await page.clock.setFixedTime(time + 60000);
  await button(page, 'Koniec interwału').tap();
  await writeNewNote(page, 'Pierwszy wpis');
  await expect.poll(async () => (await state(page)).entries[0].note).toBe('Pierwszy wpis');
  // Odtworzenie wyścigu z CI: blokada zapisu jest zajęta, więc zakończenie interwału
  // i wpisany tekst czekają w kolejce jedno za drugim.
  await page.evaluate(key => new Promise(locked => {
    navigator.locks.request(key, () => new Promise(release => {window.releaseWriteLock = release; locked();}));
  }), KEY);
  await page.clock.setFixedTime(time + 120000);
  await button(page, 'Koniec interwału').tap();
  const note = page.getByRole('textbox', {name: 'Co robiłem?'});
  await note.fill('Pierwszy wpis, dopisane od razu');
  await page.evaluate(() => window.releaseWriteLock());
  await expect.poll(async () => (await state(page)).entries.length).toBe(2);
  const saved = await state(page);
  // Tekst trafia do wpisu, który był w edytorze w chwili pisania, a nowy wpis zostaje pusty.
  expect(saved.entries[1].note).toBe('Pierwszy wpis, dopisane od razu');
  expect(saved.entries[0].note).toBe('');
});
