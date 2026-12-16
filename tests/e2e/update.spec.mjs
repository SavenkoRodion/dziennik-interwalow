import {expect, test} from '@playwright/test';
import {gitAssets, serveE2E, workingAssets} from '../../tools/serve_e2e.mjs';
import {
  CHECKPOINT_KEY, DEVICE_KEY, EVENTS_KEY, KEY, backup, button, controlled, download, history,
  openJournal, openSettings, previewFile, previewText, rawState, review, saveReview, state, time, writeNewNote,
} from './journal.mjs';

// Last v3 on main, including the transfer fixes. Serve its committed bytes so worker integrity checks run.
const v3Commit = '9154270f55982f8e01d62052a57d18a5ffc34b93';
const v3Release = 'f03c10cc29bb1518';
const readKeys = (page, keys) => page.evaluate(keys => keys.map(key => localStorage.getItem(key)), keys);
const supported = ({id, start, end, note, tag, blocked}) => ({id, start, end, note, tag, blocked});

const releases = test.extend({
  releaseServer: async ({}, use) => {
    const v3 = gitAssets(v3Commit);
    const server = await serveE2E(v3);
    try {
      await use({...server, publishV3: () => server.publish(v3), publishV4: async () => server.publish(await workingAssets())});
    } finally {
      await server.close();
    }
  },
});

async function phoneRole(page) {
  await openSettings(page);
  const role = page.getByLabel('Tryb urządzenia');
  // Zmiana trybu przeładowuje stronę; czekamy na nowe wczytanie.
  if (await role.inputValue() !== 'phone') await Promise.all([role.page().waitForEvent('load'), role.selectOption('phone')]);
  await expect(button(page, 'Start')).toBeVisible();
}

async function recover(page) {
  await page.getByRole('checkbox', {name: /Odtwórz także stan pomiaru/}).check();
  await saveReview(page);
}

releases('PWA aktualizuje v3 do v4 pod tym samym adresem i zachowuje obie kopie v3',
  {tag: '@v3-update'}, async ({page, context, browser, releaseServer}) => {
    test.setTimeout(60_000);
    const url = releaseServer.url;
    await openJournal(page, url);
    await phoneRole(page);
    await controlled(page);
    const installed = page.locator('#appRelease');
    await expect(installed).toHaveText(v3Release);

    const seed = backup('Wpis i edytor sprzed aktualizacji');
    Object.assign(seed.entries[0], {tag: 'Praca', blocked: true});
    const event = {id: '3'.repeat(32), type: 'action', kind: 'edit', at: time - 500, offset: 60};
    Object.assign(seed, {
      editor: seed.entries[0].id, current: {start: time - 60000},
      session: {start: time - 120000, end: null}, filter: 'all', wake: true,
      lastBackupAt: time - 1000, events: [event],
    });
    const previousImport = JSON.stringify(seed);
    await previewText(page, previousImport);
    await recover(page);
    const before = await state(page);
    const [device] = await readKeys(page, [DEVICE_KEY]);
    expect(before).toMatchObject({schemaVersion: 3, entries: seed.entries, localTransfer: {receipts: [expect.any(String)]}});
    await expect.poll(async () => JSON.parse((await readKeys(page, [EVENTS_KEY]))[0])).toContainEqual(event);
    const rawBefore = await rawState(page);

    await releaseServer.publishV4();
    await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update(); });
    await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.ready).waiting?.state)).toBe('installed');
    const apply = button(page, 'Zaktualizuj');
    await expect(apply).toBeVisible();
    await expect(installed).toHaveText(v3Release);
    expect(await rawState(page)).toBe(rawBefore);
    expect(await readKeys(page, [CHECKPOINT_KEY])).toEqual([null]);
    // Recorded in the original document, then read after the app's own controllerchange reload.
    await page.evaluate(async () => {
      const waiting = (await navigator.serviceWorker.ready).waiting;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        sessionStorage.setItem('test-update-controller', String(navigator.serviceWorker.controller === waiting));
      }, {once: true});
    });
    await apply.click();
    await expect(installed).toHaveText(/^[0-9a-f]{16}$/);
    await expect(installed).not.toHaveText(v3Release);
    expect(page.url()).toBe(url);
    expect(await page.evaluate(() => sessionStorage.getItem('test-update-controller'))).toBe('true');
    await expect.poll(async () => (await state(page)).schemaVersion).toBe(4);
    const after = await state(page);
    expect(after).toMatchObject({
      session: before.session, current: before.current, editor: before.editor,
      wake: before.wake, filter: before.filter, lastBackupAt: before.lastBackupAt,
      localTransfer: before.localTransfer, manifest: [], journalId: expect.any(String),
    });
    expect(after.entries.map(supported)).toEqual(before.entries);
    expect(after.entries[0].revisionId).toEqual(expect.any(String));
    const [deviceAfter, , checkpoint] = await readKeys(page, [DEVICE_KEY, EVENTS_KEY, CHECKPOINT_KEY]);
    expect(deviceAfter).toBe(device);
    expect(JSON.parse(checkpoint)).toMatchObject(before);
    expect(JSON.parse(checkpoint).events).toContainEqual(event);
    await expect.poll(async () => {
      const records = JSON.parse((await readKeys(page, [EVENTS_KEY]))[0]);
      return records.some(record => record.type === 'usage' && record.id === 'usage:legacy:2026-01-15' && record.edit >= 1)
        && !records.some(record => record.type === 'visible' || record.type === 'action');
    }).toBe(true);
    const compacted = JSON.parse((await readKeys(page, [EVENTS_KEY]))[0]);
    expect(compacted.some(record => record.type === 'usage')).toBe(true);
    await expect(page.getByRole('textbox', {name: 'Co robiłem?'})).toHaveValue(seed.entries[0].note);
    await expect(page.locator('#blocked')).toBeChecked();
    await expect(button(page, 'Koniec interwału')).toBeVisible();

    await previewText(page, previousImport);
    await expect(review(page)).toContainText('Ten plik został już przyjęty.');
    await expect(button(page, 'Zapisz w dzienniku')).toBeDisabled();
    await button(page, 'Anuluj').click();

    const migrated = await rawState(page);
    await context.setOffline(true);
    await page.close();
    const offline = await context.newPage();
    await openJournal(offline, url);
    await expect(offline.locator('#appRelease')).not.toHaveText(v3Release);
    await expect(history(offline)).toContainText(seed.entries[0].note);
    await expect(button(offline, 'Koniec interwału')).toBeVisible();
    expect(await rawState(offline)).toBe(migrated);
    expect(await readKeys(offline, [CHECKPOINT_KEY])).toEqual([checkpoint]);

    await button(offline, 'Koniec interwału').click();
    await writeNewNote(offline, 'Wpis po aktualizacji');
    await expect.poll(async () => (await state(offline)).entries[0].note).toBe('Wpis po aktualizacji');
    // Zamknięcie edytora przed przejściem do ustawień: wyjście z pola notatki przesuwa układ strony.
    await button(offline, 'Gotowe').click();
    await expect.poll(async () => (await state(offline)).editor).toBeNull();
    const latest = await state(offline);
    await openSettings(offline);
    await offline.getByText('Kopie dla starszej wersji', {exact: true}).click();
    const copies = [
      {file: await download(offline, 'Pobierz kopię sprzed migracji'), expected: before, prefix: 'przed-migracja-', legacyEvent: true},
      {file: await download(offline, 'Pobierz historię i pomiar v3'), expected: latest, prefix: 'historia-v3-', legacyEvent: false},
    ];
    releaseServer.publishV3();
    for (const {file, expected, prefix, legacyEvent} of copies) {
      expect(file.name.startsWith(prefix)).toBe(true);
      const exported = JSON.parse(file.buffer);
      expect(exported).toMatchObject({schemaVersion: 3, entries: expected.entries.map(supported)});
      expect(exported).not.toHaveProperty('manifest');
      expect(exported).not.toHaveProperty('collections');
      expect(exported.events).toBeInstanceOf(Array);
      if (legacyEvent) expect(exported.events).toContainEqual(event);
      else expect(exported.events.some(record => record.type === 'visible' || record.type === 'action')).toBe(false);
      const recipient = await browser.newContext({timezoneId: 'Europe/Warsaw'});
      try {
        const old = await recipient.newPage();
        await openJournal(old, url);
        await expect(old.locator('#appRelease')).toHaveText(v3Release);
        await phoneRole(old);
        await previewFile(old, file);
        await recover(old);
        expect(await state(old)).toMatchObject({
          schemaVersion: 3, entries: expected.entries.map(supported), current: expected.current,
          session: expected.session, editor: expected.editor, wake: expected.wake,
          filter: expected.filter, lastBackupAt: exported.lastBackupAt,
        });
        await expect(button(old, 'Koniec interwału')).toBeVisible();
        if (legacyEvent) {
          await expect.poll(async () => JSON.parse((await readKeys(old, [EVENTS_KEY]))[0])).toContainEqual(event);
        } else {
          const oldRecords = JSON.parse((await readKeys(old, [EVENTS_KEY]))[0] ?? '[]');
          expect(oldRecords.some(record => record.type === 'usage')).toBe(false);
        }
      } finally {
        await recipient.close();
      }
    }
  });

for (const complete of [true, false]) {
  releases(`v3 chroni zapis v4 i eksportuje kopię ratunkową (pełna: ${complete})`,
    {tag: '@desktop'}, async ({page, browser, releaseServer, baseURL}) => {
      const fixture = backup('Wpis odzyskany z v4');
      const collection = {name: 'clusters', version: 1, key: 'dziennik-interwalow-data:clusters:synthetic'};
      const rows = [{id: 'synthetic-cluster', revisionId: 'cluster-r1', name: 'Odzyskany klaster', color: '#366bcd'}];
      const main = {key: KEY, raw: JSON.stringify({
        ...fixture, schemaVersion: 4, journalId: 'synthetic-journal', revision: 'journal-r1', timeZone: 'Europe/Warsaw',
        entries: fixture.entries.map(entry => ({...entry, revisionId: 'entry-r1'})),
        manifest: [collection], localTransfer: {deleted: ['deleted-entry']},
      })};
      const raw = complete ? JSON.stringify(rows, null, 2) + '\n' : null;
      await page.addInitScript(({main, collection, raw}) => {
        localStorage.setItem(main.key, main.raw);
        if (raw !== null) localStorage.setItem(collection.key, raw);
      }, {main, collection, raw});
      await openJournal(page, releaseServer.url);
      await expect(page.locator('#appRelease')).toHaveText(v3Release);
      await expect(page.getByRole('alert')).toContainText('Zapis jest zablokowany');
      await expect(page.locator('#measure')).toBeDisabled();
      await openSettings(page);
      await expect(button(page, 'Wyczyść wszystko')).toBeDisabled();
      await expect(page.locator('#importBackup')).toBeHidden();
      await expect(page.locator('#importBackup')).toBeDisabled();
      const rescue = await download(page);
      expect(rescue.name).toMatch(complete ? /^ratunkowa-\d/ : /^ratunkowa-niepelna-/);
      const archive = JSON.parse(rescue.buffer);
      expect(archive).toMatchObject({format: 'journal-recovery/v1', complete, main, collections: [{...collection, raw}]});
      expect(archive.issues).toHaveLength(complete ? 0 : 1);
      if (!complete) await expect(page.locator('#backupStatus')).toContainText('Kopia niepełna.');
      expect(await readKeys(page, [KEY, collection.key])).toEqual([main.raw, raw]);

      const recipient = await browser.newContext({timezoneId: 'Europe/Warsaw'});
      try {
        const target = await recipient.newPage();
        await openJournal(target, baseURL);
        if (complete) {
          await previewFile(target, rescue);
          await saveReview(target);
          const restored = JSON.parse((await download(target)).buffer);
          expect(restored).toMatchObject({
            entries: JSON.parse(main.raw).entries, journalId: 'synthetic-journal',
            collections: {clusters: rows}, deletedEntries: ['deleted-entry'],
          });
        } else {
          await previewText(target, rescue.buffer.toString('utf8'));
          await expect(target.locator('#importStatus')).toContainText('Niepełna kopia ratunkowa');
          await expect(review(target)).toBeHidden();
          expect(await rawState(target)).toBeNull();
        }
      } finally {
        await recipient.close();
      }
    });
}

for (const key of [CHECKPOINT_KEY, EVENTS_KEY, KEY]) {
  test(`awaria zapisu (${key}) blokuje migrację do ponownego otwarcia`, {tag: '@desktop'}, async ({page}) => {
    const embedded = {id: 'b'.repeat(32), type: 'action', kind: 'edit', at: time - 1000, offset: 60};
    const event = {...embedded, id: 'a'.repeat(32)};
    const fixture = {...backup('Dane zachowane mimo awarii'), events: [embedded]};
    const before = [JSON.stringify(fixture), JSON.stringify([event])];
    await page.addInitScript(({key, keys, before}) => {
      const set = Storage.prototype.setItem;
      if (!sessionStorage.getItem('test-fault-seeded')) {
        keys.forEach((key, index) => set.call(localStorage, key, before[index]));
        sessionStorage.setItem('test-fault-seeded', 'true');
      }
      Storage.prototype.setItem = function (name, value) {
        if (this === localStorage && name === key && !sessionStorage.getItem('test-fault-cleared')) {
          throw new DOMException('Synthetic quota failure', 'QuotaExceededError');
        }
        return set.call(this, name, value);
      };
    }, {key, keys: [KEY, EVENTS_KEY], before});
    await openJournal(page);
    await expect(page.getByRole('alert')).toContainText('Migracja zatrzymana');
    await expect(page.locator('#measure')).toBeDisabled();
    await expect(page.locator('#importBackup')).toBeDisabled();
    expect(await readKeys(page, [KEY, EVENTS_KEY])).toEqual(before);
    const exported = JSON.parse((await download(page)).buffer);
    expect(exported).toMatchObject({schemaVersion: 3, entries: fixture.entries});
    expect(exported.events).toEqual(expect.arrayContaining([event, embedded]));
    await page.evaluate(() => sessionStorage.setItem('test-fault-cleared', 'true'));
    await page.reload();
    await expect.poll(async () => (await state(page)).schemaVersion).toBe(4);
    await expect(page.getByRole('alert')).toBeHidden();
    expect((await state(page)).entries.map(supported)).toEqual(fixture.entries);
    await expect.poll(async () => {
      const records = JSON.parse((await readKeys(page, [EVENTS_KEY]))[0]);
      return records.some(record => record.id === 'usage:legacy:2026-01-15' && record.edit === 2)
        && !records.some(record => record.type === 'visible' || record.type === 'action');
    }).toBe(true);
    const [, checkpoint] = await readKeys(page, [EVENTS_KEY, CHECKPOINT_KEY]);
    // Kopia sprzed migracji to główny zapis v3 wraz ze wszystkimi zdarzeniami: osadzonymi i przechowywanymi osobno.
    const {events: savedEvents, ...savedMain} = JSON.parse(checkpoint);
    const {events: _fixtureEvents, ...fixtureMain} = fixture;
    expect(savedMain).toEqual(fixtureMain);
    expect(savedEvents).toEqual(expect.arrayContaining([event, embedded]));
  });
}
