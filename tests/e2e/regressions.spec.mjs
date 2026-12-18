import {test, expect} from '@playwright/test';
import {
  EVENTS_KEY, backup, button, download, history, openJournal, openRestore, openSettings,
  previewFile, previewText, rawState, review, saveReview, state, time, writeNewNote, KEY,
} from './journal.mjs';

test('pobranie JSON oznacza kopię jako zapisaną, a import nadal przyjmuje TXT', async ({page, browser, baseURL}) => {
  await openJournal(page);
  const source = backup('Pełna notatka z polskimi znakami');
  await previewText(page, JSON.stringify(source));
  await saveReview(page);
  await openSettings(page);
  await expect(page.locator('#sendFile')).toHaveCount(0);
  await expect(page.locator('#role')).toHaveCount(0);
  await expect(button(page, 'Pobierz JSON')).toBeVisible();
  await expect(button(page, 'Skopiuj tekst kopii')).toHaveCount(0);
  await expect(button(page, 'Kopiuj do analizy')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('LocalSend');
  const outbound = await download(page);
  expect(outbound.name).toMatch(/^dziennik-.*\.json$/);
  await expect(page.locator('#backupStatus')).toContainText(`Pobrano ${outbound.name}`);
  await expect.poll(async () => (await state(page)).lastBackupAt).toBe(time);
  const parsed = JSON.parse(outbound.buffer);
  expect(parsed.entries[0]).toMatchObject(source.entries[0]);
  expect(parsed.events).toEqual([]);

  await page.reload();
  await openSettings(page);
  await expect(page.locator('#lastBackupStatus')).toContainText('2026-01-15');
  await expect(page.locator('#backupReminder')).toBeHidden();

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

test('RT1: zmiana z drugiej karty przy wstrzymanej blokadzie nie daje fałszywego sukcesu', {tag: '@phone'}, async ({page}) => {
  await openJournal(page);
  await previewText(page, JSON.stringify(backup('Dane przed RT1')));
  await saveReview(page);
  await openSettings(page);
  await expect(page.locator('#lastBackupStatus')).toContainText('Ostatnia kopia: brak.');
  await expect(page.locator('#backupReminder')).toBeVisible();
  await page.evaluate(key => new Promise(locked => {
    navigator.locks.request(key, () => new Promise(release => {window.releaseWriteLock = release; locked();}));
  }), KEY);
  const downloadPromise = page.waitForEvent('download');
  try {
    await button(page, 'Pobierz JSON').click();
    const other = JSON.parse(await rawState(page));
    other.entries[0].note = 'Zmiana z drugiej karty';
    await page.evaluate(([key, raw]) => localStorage.setItem(key, raw), [KEY, JSON.stringify(other)]);
  } finally {
    await page.evaluate(() => window.releaseWriteLock());
  }
  await downloadPromise;
  await expect(page.locator('#backupStatus')).toContainText('nie udało się zapisać daty');
  await expect(page.locator('#backupStatus')).not.toContainText('Pobrano');
  await expect(page.locator('#lastBackupStatus')).toContainText('Ostatnia kopia: brak.');
  await expect(page.locator('#backupReminder')).toBeVisible();
  await expect(page.locator('#storageError')).toContainText('innej karty');
  expect(JSON.parse(await rawState(page)).lastBackupAt).toBeNull();
  await page.reload();
  await openSettings(page);
  await expect(page.locator('#lastBackupStatus')).toContainText('Ostatnia kopia: brak.');
  await expect(page.locator('#backupReminder')).toBeVisible();
});

test('RT2: błąd zapisu markera cofa go w pamięci i nie pokazuje sukcesu', {tag: '@phone'}, async ({page}) => {
  await openJournal(page);
  await previewText(page, JSON.stringify(backup('Dane przed RT2')));
  await saveReview(page);
  await openSettings(page);
  await expect(page.locator('#lastBackupStatus')).toContainText('Ostatnia kopia: brak.');
  await expect(page.locator('#backupReminder')).toBeVisible();
  try {
    await page.evaluate(eventsKey => {
      localStorage.removeItem(eventsKey);
      const original = Storage.prototype.setItem;
      window.originalSetItem = original;
      Storage.prototype.setItem = function (name, value) {
        if (this === localStorage && name === 'dziennik-interwalow-v1') {
          throw new DOMException('Synthetic quota failure', 'QuotaExceededError');
        }
        return original.call(this, name, value);
      };
    }, EVENTS_KEY);
    const outbound = await download(page);
    expect(outbound.name).toMatch(/^dziennik-.*\.json$/);
    await expect(page.locator('#backupStatus')).toContainText('nie udało się zapisać daty');
    await expect(page.locator('#backupStatus')).not.toContainText('Pobrano');
    await expect(page.locator('#lastBackupStatus')).toContainText('Ostatnia kopia: brak.');
    await expect(page.locator('#backupReminder')).toBeVisible();
    expect(JSON.parse(await rawState(page)).lastBackupAt).toBeNull();
  } finally {
    await page.evaluate(() => {Storage.prototype.setItem = window.originalSetItem;});
  }
  await page.reload();
  await openSettings(page);
  await expect(page.locator('#lastBackupStatus')).toContainText('Ostatnia kopia: brak.');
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
