import {test, expect} from '@playwright/test';
import {
  backup, button, history, openJournal, openRestore, openSettings,
  previewFile, previewText, rawState, review, saveReview, state, time, writeNewNote, KEY,
} from './journal.mjs';

test('panel udostępniania przyjmuje pełną kopię TXT', {tag: '@phone'}, async ({page, browser, baseURL}) => {
  await page.addInitScript(() => {
    Object.defineProperties(navigator, {
      canShare: {value: ({files}) => files.length === 1},
      share: {value: async ({files: [file]}) => {
        if (file.type !== 'text/plain') throw new DOMException('Permission denied', 'NotAllowedError');
        window.sharedBackup = {name: file.name, type: file.type, text: await file.text()};
      }},
    });
  });
  await openJournal(page);
  const source = backup('Pełna notatka z polskimi znakami');
  await previewText(page, JSON.stringify(source));
  await saveReview(page);
  await button(page, 'Udostępnij plik').tap();
  await expect(page.locator('#backupStatus')).toHaveText('Przekazano plik do udostępnienia.');
  const share = await page.evaluate(() => window.sharedBackup);
  expect(share.name).toMatch(/\.txt$/);
  expect(share.type).toBe('text/plain');
  expect(JSON.parse(share.text)).toMatchObject({
    schemaVersion: 4, entries: (await state(page)).entries, lastBackupAt: expect.any(Number),
  });
  expect(JSON.parse(share.text).entries[0]).toMatchObject(source.entries[0]);

  const receiver = await browser.newContext({baseURL});
  try {
    const target = await receiver.newPage();
    await openJournal(target);
    await openRestore(target);
    const accept = (await target.locator('#importFile').getAttribute('accept')).split(',');
    expect(accept).toContain('.txt');
    expect(accept).toContain('text/plain');
    await previewFile(target, {name: share.name, mimeType: share.type, buffer: Buffer.from(share.text)});
    await saveReview(target);
    await expect(history(target)).toContainText(source.entries[0].note);
  } finally {
    await receiver.close();
  }
});

for (const outcome of ['unsupported', 'denied', 'cancelled']) {
  test(`udostępnianie obsługuje wynik ${outcome}`, {tag: '@phone'}, async ({page}) => {
    await page.addInitScript(outcome => {
      Object.defineProperties(navigator, {
        canShare: {value: () => outcome !== 'unsupported'},
        share: {value: async ({files: [file]}) => {
          document.documentElement.dataset.shareType = file.type;
          throw new DOMException('Test share failure', outcome === 'cancelled' ? 'AbortError' : 'NotAllowedError');
        }},
      });
    }, outcome);
    await openJournal(page);
    await openSettings(page);
    const share = button(page, 'Udostępnij plik');
    const status = page.locator('#backupStatus');
    if (outcome === 'unsupported') {
      const [file] = await Promise.all([page.waitForEvent('download'), share.tap()]);
      expect(file.suggestedFilename()).toMatch(/\.json$/);
      await expect(status).toContainText('Pobrany plik');
    } else if (outcome === 'denied') {
      await share.tap();
      await expect(status).toContainText('Pobierz JSON');
      await expect(status).toContainText('Kopiuj dane');
    } else {
      await share.tap();
      await expect(page.locator('html')).toHaveAttribute('data-share-type', 'text/plain');
      await expect(status).toBeEmpty();
    }
  });
}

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
