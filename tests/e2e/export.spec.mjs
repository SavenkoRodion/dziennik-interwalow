import {devices, expect, test} from '@playwright/test';
import {
  EVENTS_KEY, KEY, button, download, history, openJournal, openSettings, previewFile, previewText,
  rawState, review, saveReview, state, time,
} from './journal.mjs';

const T = text => Date.parse(text);
const wpis = (id, start, end, note = '') => ({id, start: T(start), end: T(end), note, tag: '', blocked: false});
const e1 = wpis('e1', '2026-01-14T20:00:00+01:00', '2026-01-14T22:00:00+01:00', 'Wieczór');
const e2 = wpis('e2', '2026-01-15T08:00:00+01:00', '2026-01-15T10:00:00+01:00', 'Ranek');
const range = page => page.locator('#exportRange');

async function openEmergency(page) {
  if (!await page.locator('#manualBackup').evaluate(el => el.open))
    await page.locator('#manualBackup > summary').click();
}

async function seed(page, entries) {
  await openJournal(page);
  await previewText(page, JSON.stringify({
    schemaVersion: 3, entries, session: null, current: null, editor: null,
    wake: false, filter: 'today', lastBackupAt: null,
  }));
  await saveReview(page);
}

async function setMarkers(page, {lastBackupAt, analysisCopiedAt}) {
  const raw = JSON.parse(await rawState(page));
  if (lastBackupAt !== undefined) raw.lastBackupAt = lastBackupAt;
  raw.localTransfer = {...(raw.localTransfer ?? {})};
  if (analysisCopiedAt === null) delete raw.localTransfer.analysisCopiedAt;
  else if (analysisCopiedAt !== undefined) raw.localTransfer.analysisCopiedAt = analysisCopiedAt;
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [KEY, JSON.stringify(raw)]);
  await page.reload();
  await expect(page.locator('#appRelease')).not.toBeEmpty();
  await openSettings(page);
}

async function expectNoDownload(page, act) {
  const outcome = page.waitForEvent('download', {timeout: 2500}).then(() => 'downloaded', () => 'none');
  await act();
  expect(await outcome).toBe('none');
}

test('pusty profil nie pokazuje stopu, blokady ani LocalSend', {tag: '@phone'}, async ({page}) => {
  await openJournal(page);
  await openSettings(page);
  await expect(page.locator('#stop')).toHaveCount(0);
  await expect(page.locator('#blocked')).toHaveCount(0);
  await expect(page.locator('#backup')).toHaveCount(0);
  await expect(page.locator('#analysisCopy')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('LocalSend');
  await expect(button(page, 'Pobierz JSON')).toBeVisible();
  await expect(range(page)).toHaveValue('all');
});

test('macierz markerów eksportu z przesuwanym zegarem', {tag: '@phone'}, async ({page}) => {
  await seed(page, [e1, e2]);
  const old = time - 8 * 86400000;
  await setMarkers(page, {lastBackupAt: old, analysisCopiedAt: T('2026-01-14T23:00:00+01:00')});

  // since z markerem: tylko nowsze wpisy, rośnie wyłącznie marker częściowy.
  await range(page).selectOption('since');
  let out = await download(page);
  let file = JSON.parse(out.buffer);
  expect(out.name).toMatch(/^dziennik-czesciowy-od-/);
  expect(file.partial).toBe(true);
  expect(file.exportRange).toBe('since');
  expect(file.entries.map(entry => entry.id)).toEqual(['e2']);
  expect(file.deletedEntries).toEqual([]);
  expect(file.events).toEqual([]);
  await expect(page.locator('#backupStatus')).toContainText(`Pobrano ${out.name}`);
  await expect(page.locator('#backupStatus')).toContainText('nie jest pełna kopia');
  let saved = await state(page);
  expect(saved.lastBackupAt).toBe(old);
  expect(saved.localTransfer.analysisCopiedAt).toBe(time);

  // since ponownie po godzinie: pusty wybór, brak pobrania, markery bez zmian.
  await page.clock.setFixedTime(time + 3600000);
  await expectNoDownload(page, () => button(page, 'Pobierz JSON').click());
  await expect(page.locator('#backupStatus')).toContainText('Brak wpisów');
  saved = await state(page);
  expect(saved.localTransfer.analysisCopiedAt).toBe(time);
  expect(saved.lastBackupAt).toBe(old);

  // day po dwóch godzinach: oba wpisy, marker częściowy rośnie, pełny bez zmian.
  await page.clock.setFixedTime(time + 2 * 3600000);
  await range(page).selectOption('day');
  out = await download(page);
  file = JSON.parse(out.buffer);
  expect(out.name).toMatch(/^dziennik-czesciowy-dzien-/);
  expect(file.entries.map(entry => entry.id)).toEqual(['e1', 'e2']);
  await expect(page.locator('#backupStatus')).toContainText(`Pobrano ${out.name}`);
  saved = await state(page);
  expect(saved.localTransfer.analysisCopiedAt).toBe(time + 2 * 3600000);
  expect(saved.lastBackupAt).toBe(old);

  // since bez markera skutecznie pobiera pełną kopię i rusza tylko marker pełny.
  await setMarkers(page, {analysisCopiedAt: null});
  await page.clock.setFixedTime(time + 3 * 3600000);
  await range(page).selectOption('since');
  await expect(page.locator('#exportRangeHint')).toContainText('pełna kopia');
  out = await download(page);
  file = JSON.parse(out.buffer);
  expect(out.name).toMatch(/^dziennik-\d/);
  expect(file.partial).toBeUndefined();
  expect(file.entries.map(entry => entry.id).sort()).toEqual(['e1', 'e2']);
  await expect(page.locator('#backupStatus')).toContainText(`Pobrano ${out.name}`);
  await expect(page.locator('#backupStatus')).not.toContainText('nie jest pełna kopia');
  saved = await state(page);
  expect(saved.lastBackupAt).toBe(time + 3 * 3600000);
  expect(saved.localTransfer.analysisCopiedAt).toBeUndefined();

  // all po czterech godzinach: rośnie wyłącznie marker pełny.
  await page.clock.setFixedTime(time + 4 * 3600000);
  await range(page).selectOption('all');
  const last = await download(page);
  await expect(page.locator('#backupStatus')).toContainText(`Pobrano ${last.name}`);
  saved = await state(page);
  expect(saved.lastBackupAt).toBe(time + 4 * 3600000);
  expect(saved.localTransfer.analysisCopiedAt).toBeUndefined();
});

test('sekcja awaryjna: tekst równy plikowi, czyszczenie przy zmianie, potwierdzenie z właściwym markerem', {tag: '@phone'}, async ({page}) => {
  await seed(page, [e1, e2]);
  const old = time - 8 * 86400000;
  await setMarkers(page, {lastBackupAt: old, analysisCopiedAt: null});
  await range(page).selectOption('day');
  const first = await download(page);
  expect(await page.locator('#manualBackup').evaluate(el => el.open)).toBe(false);
  await openEmergency(page);
  await expect(page.locator('#backupJson')).toBeVisible();
  expect(await page.locator('#backupJson').inputValue()).toBe(first.buffer.toString('utf8'));
  await expect(page.locator('#backupSaved')).toBeVisible();

  // Zmiana zakresu unieważnia przygotowany tekst.
  await range(page).selectOption('all');
  expect(await page.locator('#backupJson').inputValue()).toBe('');
  await expect(page.locator('#backupSaved')).toBeHidden();

  // Ponowne pobranie dnia po godzinie; zmiana checkboxa logów też czyści tekst.
  await page.clock.setFixedTime(time + 3600000);
  await range(page).selectOption('day');
  const second = await download(page);
  expect(await page.locator('#backupJson').inputValue()).toBe(second.buffer.toString('utf8'));
  await page.locator('#exportLogs').check();
  expect(await page.locator('#backupJson').inputValue()).toBe('');
  await expect(page.locator('#backupSaved')).toBeHidden();

  // Trzecie pobranie i ręczne potwierdzenie: tylko marker częściowy.
  const third = await download(page);
  expect(await page.locator('#manualBackup').evaluate(el => el.open)).toBe(false);
  await openEmergency(page);
  await expect(page.locator('#backupJson')).toBeVisible();
  expect(await page.locator('#backupJson').inputValue()).toBe(third.buffer.toString('utf8'));
  await expect(page.locator('#backupSaved')).toBeVisible();
  await page.locator('#backupSaved').click();
  await expect(page.locator('#backupStatus')).toHaveText('Zapisanie kopii potwierdzone.');
  await expect(page.locator('#backupSaved')).toBeHidden();
  const saved = await state(page);
  expect(saved.lastBackupAt).toBe(old);
  expect(saved.localTransfer.analysisCopiedAt).toBe(time + 3600000);
});

test('awaryjne potwierdzenie po błędzie zapisu częściowego: rusza tylko marker częściowy', {tag: '@phone'}, async ({page}) => {
  await seed(page, [e1, e2]);
  const old = time - 8 * 86400000;
  const partialOld = T('2026-01-14T23:00:00+01:00');
  await setMarkers(page, {lastBackupAt: old, analysisCopiedAt: partialOld});
  await range(page).selectOption('since');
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
    const out = await download(page);
    expect(out.name).toMatch(/^dziennik-czesciowy-od-/);
    await expect(page.locator('#backupStatus')).toContainText('nie udało się zapisać daty');
    const duringFailure = await state(page);
    expect(duringFailure.lastBackupAt).toBe(old);
    expect(duringFailure.localTransfer.analysisCopiedAt).toBe(partialOld);
  } finally {
    await page.evaluate(() => {Storage.prototype.setItem = window.originalSetItem;});
  }
  await openEmergency(page);
  await expect(page.locator('#backupSaved')).toBeVisible();
  await page.locator('#backupSaved').click();
  await expect(page.locator('#backupStatus')).toHaveText('Zapisanie kopii potwierdzone.');
  const saved = await state(page);
  expect(saved.lastBackupAt).toBe(old);
  expect(saved.localTransfer.analysisCopiedAt).toBe(time);
});

test('futureData: kontrolki zakresu wyłączone, wymuszona kopia ratunkowa bez zmian w surowym stanie', {tag: '@desktop'}, async ({page}) => {
  const raw = JSON.stringify({schemaVersion: 999, entries: [], note: 'przyszłość'});
  await page.addInitScript(({key, value}) => localStorage.setItem(key, value), {key: KEY, value: raw});
  await openJournal(page);
  await expect(page.locator('#storageError')).toContainText('Pobierz JSON');
  await openSettings(page);
  await expect(range(page)).toBeDisabled();
  await expect(page.locator('#exportLogs')).toBeDisabled();
  const out = await download(page);
  expect(out.name).toMatch(/^ratunkowa-/);
  const archive = JSON.parse(out.buffer);
  expect(archive.main.raw).toBe(raw);
  expect(await rawState(page)).toBe(raw);
  expect(await page.locator('#manualBackup').evaluate(el => el.open)).toBe(false);
  await openEmergency(page);
  await expect(page.locator('#backupJson')).toBeVisible();
  expect(await page.locator('#backupJson').inputValue()).toBe(out.buffer.toString('utf8'));
  await expect(page.locator('#backupSaved')).toBeHidden();
});

test('desktop: częściowy plik zawiera parę sesji z migawki, a widok sesji ostrzega o częściowości', {tag: '@desktop'}, async ({page}) => {
  await openJournal(page);
  const session = {start: T('2026-01-14T19:00:00+01:00'), end: null};
  const current = {start: T('2026-01-15T10:00:00+01:00')};
  await previewText(page, JSON.stringify({
    schemaVersion: 3, entries: [e1, e2], session, current, editor: null,
    wake: false, filter: 'today', lastBackupAt: T('2026-01-10T10:00:00+01:00'),
  }));
  await saveReview(page);
  await openSettings(page);
  await range(page).selectOption('day');
  const out = await download(page);
  const file = JSON.parse(out.buffer);
  expect(file.partial).toBe(true);
  expect(file.session).toEqual(session);
  expect(file.current).toEqual(current);
  expect(file.entries.map(entry => entry.id)).toEqual(['e1', 'e2']);

  await previewFile(page, out);
  await button(page, 'Otwórz na tę sesję').click();
  const dialog = page.getByRole('dialog', {name: 'Historia na tę sesję'});
  await expect(dialog.locator('#sessionSummary')).toContainText('częściowy');
  await button(dialog, 'Zamknij').click();
});

test('częściowy plik na pustym telefonie: ostrzeżenie w podglądzie, ukryty recover, brak zapisu przed potwierdzeniem', {tag: '@phone'}, async ({page, browser, baseURL}) => {
  await seed(page, [e1, e2]);
  await openSettings(page);
  await range(page).selectOption('day');
  const out = await download(page);
  const receiver = await browser.newContext({...devices['Pixel 7'], baseURL});
  try {
    const target = await receiver.newPage();
    await openJournal(target);
    const before = await rawState(target);
    await previewFile(target, out);
    await expect(review(target)).toContainText('częściowy');
    await expect(review(target)).toContainText('tylko zakres z tego pliku');
    await expect(target.locator('#recoverLabel')).toBeHidden();
    expect(await rawState(target)).toBe(before);
    await saveReview(target);
    await expect(history(target)).toContainText('Ranek');
  } finally {
    await receiver.close();
  }
});
