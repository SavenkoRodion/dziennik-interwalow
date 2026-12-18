import {devices, expect, test} from '@playwright/test';
import {
  backup, button, controlled, download, history, openJournal, openSettings,
  previewFile, previewText, rawState, review, saveReview, state, time, writeNewNote,
} from './journal.mjs';

test('telefon zapisuje kolejne interwały po ponownym otwarciu offline', {tag: '@phone'}, async ({page, context}) => {
  await openJournal(page);
  await controlled(page);

  await button(page, 'Start').tap();
  await expect(button(page, 'Koniec interwału')).toBeVisible();
  await page.clock.setFixedTime(time + 60000);
  await button(page, 'Koniec interwału').tap();
  await writeNewNote(page, 'Notatka przed odłączeniem sieci');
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
  await writeNewNote(offline, 'Notatka zapisana offline');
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
    await writeNewNote(phone, 'Wersja z telefonu');
    await expect.poll(async () => (await state(phone)).entries[0].note).toBe('Wersja z telefonu');
    const phoneState = await state(phone);
    const outbound = await download(phone);
    expect(outbound.name).toMatch(/^dziennik-.*\.json$/);
    const packet = JSON.parse(outbound.buffer);
    expect(packet.schemaVersion).toBe(4);
    expect(packet.entries).toEqual(phoneState.entries);
    expect(packet.current).toEqual(phoneState.current);

    const laptop = await browser.newContext({...devices['Desktop Chrome'], baseURL, timezoneId: 'Europe/Warsaw'});
    try {
      const desktop = await laptop.newPage();
      await openJournal(desktop);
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

      const {id, start, end, tag, blocked} = packet.entries[0];
      const updated = {
        ...backup('Wersja z laptopa'),
        entries: [{id, start, end, tag, blocked, note: 'Wersja z laptopa'}],
        current: packet.current, session: packet.session, lastBackupAt: packet.lastBackupAt,
      };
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
  await expect(page.getByRole('heading', {name: 'Atlas'})).toBeVisible();
  const packet = backup('Historia przy odmowie ochrony');
  await previewText(page, JSON.stringify(packet));
  await saveReview(page);
  await page.close();
  const reopened = await context.newPage();
  await openJournal(reopened);
  await expect(reopened.getByRole('heading', {name: 'Atlas'})).toBeVisible();
  await expect(history(reopened)).toContainText(packet.entries[0].note);
  const exported = JSON.parse((await download(reopened)).buffer);
  expect(exported.schemaVersion).toBe(4);
  expect(exported.entries).toEqual((await state(reopened)).entries);
  expect(exported.entries[0]).toMatchObject(packet.entries[0]);
});

test('otwarty podgląd importu uwzględnia zapis z drugiej karty', {tag: '@desktop'}, async ({page, context}) => {
  await openJournal(page);
  const pending = backup('Dane z otwartego podglądu');
  await previewText(page, JSON.stringify(pending));
  await expect(review(page)).toBeVisible();
  const other = await context.newPage();
  await openJournal(other);
  await previewText(other, JSON.stringify(backup('Dane zapisane w drugiej karcie')));
  await saveReview(other);
  const committed = await rawState(other);
  await expect(history(page)).toContainText('Dane zapisane w drugiej karcie');
  await button(page, 'Zapisz w dzienniku').click();
  await expect(page.locator('#importStatus')).toContainText('Dane zmieniły się');
  await expect(button(page, 'Zapisz w dzienniku')).toBeDisabled();
  expect(await rawState(page)).toBe(committed);
  await chooseIncoming(page, 'Dane zapisane w drugiej karcie', pending.entries[0].note);
  await saveReview(page);
  await expect(history(other)).toContainText(pending.entries[0].note);
});

for (const version of [1, 2, 3]) {
  test(`v4 importuje historyczną kopię v${version}`, {tag: '@desktop'}, async ({page}) => {
    await openJournal(page);
    const source = backup('Wpis z kopii v' + version);
    const packet = structuredClone(source);
    packet.schemaVersion = version;
    if (version === 1) {
      delete packet.schemaVersion;
      packet.version = 1;
      delete packet.lastBackupAt;
      delete packet.entries[0].tag;
    }
    await previewText(page, JSON.stringify(packet));
    await expect(review(page)).toBeVisible();
    expect(await rawState(page)).toBeNull();
    await saveReview(page);
    const saved = await state(page);
    expect(saved).toMatchObject({schemaVersion: 4, entries: [{...source.entries[0], revisionId: expect.any(String)}]});
    await expect(history(page)).toContainText(source.entries[0].note);
  });
}

const T = text => Date.parse(text);
const wpis = (id, start, end, note = '') => ({id, start: T(start), end: T(end), note, tag: '', blocked: false});
const keyOf = ts => {const d = new Date(ts); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();};
const summaryOf = (page, dayText) => page.locator(`details[data-day="${keyOf(T(dayText))}"] > summary`);

async function seedDays(page, entries, nowText, extra = {}) {
  await openJournal(page);
  const packet = {schemaVersion: 3, entries, session: extra.session ?? null,
    current: extra.current ?? null, editor: null, wake: false, filter: 'today', lastBackupAt: null};
  await previewText(page, JSON.stringify(packet));
  if (extra.recover) await page.getByRole('checkbox', {name: /Odtwórz także/}).check();
  await saveReview(page);
  await page.clock.setFixedTime(T(nowText));
  await page.reload();
  await expect(page.locator('#appRelease')).not.toBeEmpty();
}

test('etykiety dni: pełny dzień bez dopisku, pierwszy dzień z godziną, dziś bez żywego fragmentu', {tag: '@phone'}, async ({page}) => {
  await seedDays(page, [
    wpis('d12', '2026-01-12T10:00:00+01:00', '2026-01-12T12:00:00+01:00'),
    wpis('d13', '2026-01-13T00:00:00+01:00', '2026-01-14T00:00:00+01:00'),
    wpis('d15', '2026-01-15T08:00:00+01:00', '2026-01-15T10:00:00+01:00'),
  ], '2026-01-15T12:00:00+01:00');
  await expect(summaryOf(page, '2026-01-12T00:00:00+01:00')).toContainText('początek zapisów');
  await expect(summaryOf(page, '2026-01-12T00:00:00+01:00')).toContainText('od 10:00');
  await expect(summaryOf(page, '2026-01-13T00:00:00+01:00')).not.toContainText('Zapisano');
  await expect(summaryOf(page, '2026-01-13T00:00:00+01:00')).not.toContainText('początek zapisów');
  await expect(summaryOf(page, '2026-01-13T00:00:00+01:00')).not.toContainText('zapisano');
  await expect(summaryOf(page, '2026-01-15T00:00:00+01:00')).not.toContainText('w trakcie');
});

test('pierwszy dzień: najwcześniejszy fragment liczony po starcie, nie po kolejności wierszy', {tag: '@phone'}, async ({page}) => {
  await seedDays(page, [
    wpis('pozny', '2026-01-12T06:00:00+01:00', '2026-01-12T08:00:00+01:00'),
    wpis('wczesny', '2026-01-12T01:30:00+01:00', '2026-01-12T06:00:00+01:00'),
    wpis('dzis', '2026-01-15T08:00:00+01:00', '2026-01-15T09:00:00+01:00'),
  ], '2026-01-15T12:00:00+01:00');
  await expect(summaryOf(page, '2026-01-12T00:00:00+01:00')).toContainText('początek zapisów · od 01:30');
});

test('środkowy dzień z luką ponad minutę pokazuje zapisano, z luką 60 s nie', {tag: '@phone'}, async ({page}) => {
  await seedDays(page, [
    wpis('d12', '2026-01-12T10:00:00+01:00', '2026-01-12T12:00:00+01:00'),
    wpis('d13', '2026-01-13T00:00:00+01:00', '2026-01-13T20:00:00+01:00'),
    wpis('d14a', '2026-01-14T00:00:00+01:00', '2026-01-14T12:00:00+01:00'),
    wpis('d14b', '2026-01-14T12:01:00+01:00', '2026-01-15T00:00:00+01:00'),
    wpis('d15', '2026-01-15T08:00:00+01:00', '2026-01-15T10:00:00+01:00'),
  ], '2026-01-15T12:00:00+01:00');
  await expect(summaryOf(page, '2026-01-13T00:00:00+01:00')).toContainText('zapisano 20 godz. 00 min');
  await expect(summaryOf(page, '2026-01-14T00:00:00+01:00')).not.toContainText('zapisano');
});

test('dzień 23-godzinny 29.03.2026 bez dopisku przy pełnym pokryciu', {tag: '@phone'}, async ({page}) => {
  await seedDays(page, [
    wpis('d28', '2026-03-28T10:00:00+01:00', '2026-03-28T12:00:00+01:00'),
    wpis('d29', '2026-03-29T00:00:00+01:00', '2026-03-30T00:00:00+02:00'),
    wpis('d30', '2026-03-30T08:00:00+02:00', '2026-03-30T10:00:00+02:00'),
  ], '2026-03-30T12:00:00+02:00');
  await expect(summaryOf(page, '2026-03-29T00:00:00+01:00')).not.toContainText('zapisano');
});

test('dzień 25-godzinny 25.10.2026 bez dopisku przy pełnym pokryciu', {tag: '@phone'}, async ({page}) => {
  await seedDays(page, [
    wpis('d24', '2026-10-24T10:00:00+02:00', '2026-10-24T12:00:00+02:00'),
    wpis('d25', '2026-10-25T00:00:00+02:00', '2026-10-26T00:00:00+01:00'),
    wpis('d26', '2026-10-26T08:00:00+01:00', '2026-10-26T10:00:00+01:00'),
  ], '2026-10-26T12:00:00+01:00');
  await expect(summaryOf(page, '2026-10-25T00:00:00+02:00')).not.toContainText('zapisano');
});

test('pierwszy dzień będący dziś łączy dopiski, a w trakcie przetrwa przesunięcie zegara', {tag: '@phone'}, async ({page}) => {
  const start = T('2026-01-15T09:30:00+01:00');
  await seedDays(page, [
    wpis('rano', '2026-01-15T09:30:00+01:00', '2026-01-15T10:30:00+01:00'),
  ], '2026-01-15T12:00:00+01:00', {
    session: {start, end: null}, current: {start: T('2026-01-15T10:30:00+01:00')}, recover: true,
  });
  await expect(summaryOf(page, '2026-01-15T00:00:00+01:00')).toContainText('początek zapisów · od 09:30 · w trakcie');
  await page.clock.setFixedTime(T('2026-01-15T13:00:00+01:00'));
  await expect(page.locator('#timer')).toHaveText('2:30:00');
  await expect(summaryOf(page, '2026-01-15T00:00:00+01:00')).toContainText('w trakcie');
  await page.reload();
  await expect(page.locator('#appRelease')).not.toBeEmpty();
  await expect(summaryOf(page, '2026-01-15T00:00:00+01:00')).toContainText('w trakcie');
  await expect(page.locator('#timer')).toHaveText('2:30:00');
});

test('sam bieżący interwał od wczoraj wyznacza pierwszy dzień', {tag: '@phone'}, async ({page}) => {
  const start = T('2026-01-14T23:00:00+01:00');
  await seedDays(page, [], '2026-01-15T01:00:00+01:00', {
    session: {start, end: null}, current: {start}, recover: true,
  });
  await expect(summaryOf(page, '2026-01-14T00:00:00+01:00')).toContainText('początek zapisów');
  await expect(summaryOf(page, '2026-01-14T00:00:00+01:00')).toContainText('od 23:00');
  await expect(summaryOf(page, '2026-01-15T00:00:00+01:00')).toContainText('w trakcie');
  await expect(summaryOf(page, '2026-01-15T00:00:00+01:00')).not.toContainText('początek zapisów');
});

test('wyszukiwanie na desktopie nie przesuwa pierwszego dnia', {tag: '@desktop'}, async ({page}) => {
  await seedDays(page, [
    wpis('pierwszy', '2026-01-12T05:00:00+01:00', '2026-01-12T06:00:00+01:00', 'Aaa pierwszy'),
    wpis('srodek', '2026-01-13T08:00:00+01:00', '2026-01-13T09:00:00+01:00', 'Szukany środek'),
    wpis('dzisiaj', '2026-01-15T08:00:00+01:00', '2026-01-15T09:00:00+01:00', 'Szukany dziś'),
  ], '2026-01-15T12:00:00+01:00');
  await page.locator('#searchHistory').fill('Szukany');
  await expect(summaryOf(page, '2026-01-13T00:00:00+01:00')).toBeVisible();
  await expect(summaryOf(page, '2026-01-13T00:00:00+01:00')).not.toContainText('początek zapisów');
  const summaries = await page.locator('details[data-day] > summary').allTextContents();
  expect(summaries.some(text => text.includes('początek zapisów'))).toBe(false);
  await expect(page.locator(`details[data-day="${keyOf(T('2026-01-12T00:00:00+01:00'))}"]`)).toHaveCount(0);
});
