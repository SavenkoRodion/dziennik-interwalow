import {devices, expect, test} from '@playwright/test';
import {
  KEY, backup, button, download, history, openJournal, openSettings,
  previewFile, previewText, rawState, review, saveReview, state, time,
} from './journal.mjs';

test('telefon zapisuje kolejne interwały po ponownym otwarciu offline', {tag: '@phone'}, async ({page, context}) => {
  await openJournal(page);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);

  await button(page, 'Start').tap();
  await expect(button(page, 'Koniec interwału')).toBeVisible();
  await page.clock.setFixedTime(time + 60000);
  await button(page, 'Koniec interwału').tap();
  const note = page.getByRole('textbox', {name: 'Co robiłem?'});
  await note.fill('Notatka przed odłączeniem sieci');
  await expect.poll(async () => (await state(page)).entries[0].note).toBe('Notatka przed odłączeniem sieci');
  const before = await state(page);
  expect(before.entries[0]).toMatchObject({start: time, end: time + 60000});
  expect(before.current.start).toBe(before.entries[0].end);

  await context.setOffline(true);
  await page.close();
  const offline = await context.newPage();
  await openJournal(offline);
  await offline.clock.setFixedTime(time + 120000);
  await expect(history(offline)).toContainText(before.entries[0].note);
  await expect(button(offline, 'Koniec interwału')).toBeVisible();
  expect((await state(offline)).current).toEqual(before.current);
  await button(offline, 'Koniec interwału').tap();
  await offline.getByRole('textbox', {name: 'Co robiłem?'}).fill('Notatka zapisana offline');
  await expect.poll(async () => (await state(offline)).entries[0].note).toBe('Notatka zapisana offline');
  await offline.reload();
  await expect(history(offline)).toContainText('Notatka zapisana offline');
  await expect(history(offline)).toContainText(before.entries[0].note);
  const after = await state(offline);
  expect(after.entries[0].start).toBe(before.current.start);
  expect(after.current.start).toBe(after.entries[0].end);
});

test('plik przechodzi z telefonu na desktop i wraca z rozstrzygnięciem konfliktu', {tag: '@phone'},
  async ({page: phone, browser, baseURL}) => {
    await openJournal(phone);
    await button(phone, 'Start').tap();
    await expect(button(phone, 'Koniec interwału')).toBeVisible();
    await phone.clock.setFixedTime(time + 60000);
    await button(phone, 'Koniec interwału').tap();
    await phone.getByRole('textbox', {name: 'Co robiłem?'}).fill('Wersja z telefonu');
    await expect.poll(async () => (await state(phone)).entries[0].note).toBe('Wersja z telefonu');
    const phoneState = await state(phone);
    const outbound = await download(phone);
    expect(outbound.name).toMatch(/^dziennik-.*\.json$/);
    const packet = JSON.parse(outbound.buffer);
    expect(packet.entries).toEqual(phoneState.entries);
    expect(packet.current).toEqual(phoneState.current);

    const laptop = await browser.newContext({...devices['Desktop Chrome'], baseURL, timezoneId: 'Europe/Warsaw'});
    try {
      const desktop = await laptop.newPage();
      await openJournal(desktop);
      await openSettings(desktop);
      await desktop.getByLabel('Tryb urządzenia').selectOption('desktop');
      await expect(desktop.getByRole('heading', {name: 'Atlas'})).toBeVisible();
      const empty = await rawState(desktop);
      await previewFile(desktop, outbound);
      await button(desktop, 'Otwórz na tę sesję').click();
      const session = desktop.getByRole('dialog', {name: 'Historia na tę sesję'});
      await expect(session).toContainText('Wersja z telefonu');
      await expect(session).toContainText('pomiar w chwili eksportu był aktywny');
      await button(session, 'Zamknij').click();
      await expect(session).toBeHidden();
      expect(await rawState(desktop)).toBe(empty);

      await previewFile(desktop, outbound);
      expect(await rawState(desktop)).toBe(empty);
      await saveReview(desktop);
      await expect(history(desktop)).toContainText('Wersja z telefonu');
      expect((await state(desktop)).current).toBeNull();
      await desktop.reload();
      await desktop.setViewportSize({width: 390, height: 844});
      await expect(desktop.getByRole('heading', {name: 'Atlas'})).toBeVisible();
      await expect(desktop.locator('#snapshot')).toContainText('W chwili eksportu trwał interwał');
      await expect(button(desktop, 'Start')).toBeHidden();
      await expect(history(desktop).getByRole('button')).toHaveCount(0);
      await expect(history(desktop)).toContainText('Wersja z telefonu');

      const updated = {...packet, entries: [{...packet.entries[0], note: 'Wersja z laptopa'}]};
      await previewText(desktop, JSON.stringify(updated));
      await chooseIncoming(desktop, 'Wersja z telefonu', 'Wersja z laptopa');
      await saveReview(desktop);
      await expect(history(desktop)).toContainText('Wersja z laptopa');
      const desktopState = await rawState(desktop);
      await previewText(desktop, JSON.stringify(updated));
      await expect(review(desktop)).toContainText('Ten plik został już przyjęty.');
      await expect(button(desktop, 'Zapisz w dzienniku')).toBeDisabled();
      expect(await rawState(desktop)).toBe(desktopState);
      await button(desktop, 'Anuluj').click();

      await previewFile(phone, await download(desktop));
      await chooseIncoming(phone, 'Wersja z telefonu', 'Wersja z laptopa');
      await saveReview(phone);
      await expect(history(phone)).toContainText('Wersja z laptopa');
      expect((await state(phone)).current).toEqual(phoneState.current);
      expect((await state(phone)).session).toEqual(phoneState.session);
    } finally {
      await laptop.close();
    }
  });

async function chooseIncoming(page, localNote, incomingNote) {
  const panel = review(page);
  await expect(panel).toBeVisible();
  const local = panel.getByRole('radio', {name: /Na urządzeniu/});
  const incoming = panel.getByRole('radio', {name: /Z pliku/});
  await expect(local).toHaveAccessibleName(new RegExp(localNote));
  await expect(incoming).toHaveAccessibleName(new RegExp(incomingNote));
  await expect(button(page, 'Zapisz w dzienniku')).toBeDisabled();
  await incoming.check();
}

for (const recover of [false, true]) {
  test(`pusty telefon odtwarza pomiar tylko po wyborze (${recover})`, {tag: '@phone'}, async ({page}) => {
    await openJournal(page);
    const packet = {...backup('Interwał z kopii'), session: {start: time - 120000, end: null}, current: {start: time - 60000}};
    await previewText(page, JSON.stringify(packet));
    const option = page.getByRole('checkbox', {name: /Odtwórz także stan pomiaru/});
    await expect(option).not.toBeChecked();
    if (recover) await option.check();
    await saveReview(page);
    await expect(history(page)).toContainText('Interwał z kopii');
    expect((await state(page)).current).toEqual(recover ? packet.current : null);
    await expect(button(page, recover ? 'Koniec interwału' : 'Start')).toBeVisible();
  });
}

test('odmowa trwałej pamięci zachowuje historię i rolę desktopu', {tag: '@desktop'}, async ({page, context}) => {
  await context.addInitScript(() => {
    Object.defineProperties(navigator.storage, {
      persist: {value: async () => false},
      persisted: {value: async () => false},
    });
  });
  await openJournal(page);
  await openSettings(page);
  await expect(page.locator('#persistenceStatus')).toContainText('przeglądarka nie przyznała ochrony');
  await page.getByLabel('Tryb urządzenia').selectOption('desktop');
  await expect(page.getByRole('heading', {name: 'Atlas'})).toBeVisible();
  const packet = backup('Historia przy odmowie ochrony');
  await previewText(page, JSON.stringify(packet));
  await saveReview(page);
  await page.close();
  const reopened = await context.newPage();
  await openJournal(reopened);
  await expect(reopened.getByRole('heading', {name: 'Atlas'})).toBeVisible();
  await expect(history(reopened)).toContainText(packet.entries[0].note);
  expect(JSON.parse((await download(reopened)).buffer).entries).toEqual(packet.entries);
});

test('schowek i ręczne kopiowanie przekazują kompletny tekst', {tag: '@desktop'}, async ({page, browser, baseURL}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {value: async text => {
      if (window.denyClipboard) throw new DOMException('Denied', 'NotAllowedError');
      window.copiedBackup = text;
    }});
  });
  await openJournal(page);
  await previewText(page, JSON.stringify(backup('Długa notatka — '.repeat(1500))));
  await saveReview(page);
  const file = JSON.parse((await download(page)).buffer);
  await button(page, 'Kopiuj dane').click();
  await expect(page.locator('#backupStatus')).toContainText('Dane skopiowane');
  const text = await page.evaluate(() => window.copiedBackup);
  const journal = ({events, ...data}) => data;
  expect(journal(JSON.parse(text))).toEqual(journal(file));

  const recipient = await browser.newContext({baseURL, timezoneId: 'Europe/Warsaw'});
  try {
    const target = await recipient.newPage();
    await openJournal(target);
    await previewText(target, text);
    await saveReview(target);
    expect((await state(target)).entries).toEqual(file.entries);
  } finally {
    await recipient.close();
  }
  await page.evaluate(() => {window.denyClipboard = true;});
  await button(page, 'Kopiuj dane').click();
  await expect(page.locator('#backupStatus')).toContainText('Skopiuj zaznaczony tekst');
  const manual = page.getByRole('textbox', {name: 'Kopia do ręcznego skopiowania'});
  await expect(manual).toBeVisible();
  expect(await manual.evaluate(field => field.value.slice(field.selectionStart, field.selectionEnd))).toBe(await manual.inputValue());
  expect(journal(JSON.parse(await manual.inputValue()))).toEqual(journal(file));
  await button(page, 'Potwierdzam zapisanie kopii').click();
  await expect(manual).toBeHidden();
});

for (const complete of [true, false]) {
  test(`v3 chroni zapis przyszłej wersji i eksportuje surową kopię (pełna: ${complete})`, {tag: '@desktop'}, async ({page}) => {
    const collection = {name: 'clusters', version: 1, key: 'dziennik-interwalow-data:clusters:synthetic'};
    const main = {key: KEY, raw: JSON.stringify({...backup('Dane przyszłej wersji'), schemaVersion: 4, manifest: [collection]})};
    const raw = complete ? '{"items": []}\n' : null;
    await page.addInitScript(({main, collection, raw}) => {
      localStorage.setItem(main.key, main.raw);
      if (raw !== null) localStorage.setItem(collection.key, raw);
    }, {main, collection, raw});
    await openJournal(page);
    await expect(page.getByRole('alert')).toContainText('Zapis jest zablokowany');
    await expect(page.locator('#measure')).toBeDisabled();
    await openSettings(page);
    await expect(button(page, 'Wyczyść wszystko')).toBeDisabled();
    await expect(button(page, 'Sprawdź kopię')).toBeHidden();
    await expect(page.locator('#importBackup')).toBeDisabled();
    const file = await download(page);
    expect(file.name).toMatch(complete ? /^ratunkowa-\d/ : /^ratunkowa-niepelna-/);
    const archive = JSON.parse(file.buffer);
    expect(archive).toMatchObject({format: 'journal-recovery/v1', complete, main, collections: [{...collection, raw}]});
    if (!complete) {
      expect(archive.issues).toHaveLength(1);
      await expect(page.locator('#backupStatus')).toContainText('Kopia niepełna.');
    } else {
      expect(archive.issues).toEqual([]);
    }
    expect(await rawState(page)).toBe(main.raw);
    expect(await page.evaluate(key => localStorage.getItem(key), collection.key)).toBe(raw);
  });
}
