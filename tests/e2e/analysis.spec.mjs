import {devices, expect, test} from '@playwright/test';
import {
  backup, button, download, downloadFile, history, openJournal, previewFile,
  previewText, rawState, review, saveReview, state,
} from './journal.mjs';

test('desktop klasyfikuje wpis, telefon otwiera źródło z osi, a pełna kopia odtwarza decyzje',
  {tag: '@phone'}, async ({page: phone, browser, baseURL}) => {
    const note = 'Czytanie i notowanie';
    await openJournal(phone);
    await previewText(phone, JSON.stringify(backup(note)));
    await saveReview(phone);
    const source = await state(phone);
    const phoneBackup = await download(phone);
    const desktop = await browser.newContext({...devices['Desktop Chrome'], timezoneId: 'Europe/Warsaw'});
    try {
      const laptop = await desktop.newPage();
      await openJournal(laptop, baseURL);
      await expect(laptop.getByRole('heading', {name: 'Atlas', exact: true})).toBeVisible();
      await previewFile(laptop, phoneBackup);
      await saveReview(laptop);
      expect((await state(laptop)).journalId).toBe(source.journalId);
      await button(laptop, 'Atlas dnia').click();
      await laptop.getByText('Klasyfikacja z własnym modelem', {exact: true}).click();
      await button(laptop, 'Przygotuj żądanie').click();
      const requestFile = await downloadFile(laptop, button(laptop, 'Zapisz partię i pobierz JSON'));
      const request = JSON.parse(requestFile.buffer);
      expect(request).toMatchObject({
        format: 'cluster-request/v1', records: [{entryId: source.entries[0].id, note, sourceHash: expect.any(String)}],
      });
      const response = {
        format: 'cluster-proposal/v1', batchId: request.batchId,
        dictionary: [
          {id: 'reading', name: 'Czytanie', color: '#366bcd'},
          {id: 'notes', name: 'Notowanie', color: '#9a5245'},
        ],
        proposals: [{
          entryId: request.records[0].entryId, sourceHash: request.records[0].sourceHash,
          quote: note, reason: 'Obie czynności w jednej notatce', clusterIds: ['reading', 'notes'], kind: 'mixed',
        }],
      };
      await laptop.locator('#aiFile').setInputFiles({
        name: 'odpowiedz.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(response)),
      });
      await expect(laptop.locator('#aiRows')).toContainText('Oryginał · ' + note);
      await expect(laptop.locator('#aiRows')).toContainText('Czytanie + Notowanie');
      await button(laptop, 'Zatwierdź decyzje').click();
      await expect(laptop.locator('#analysisStatus')).toHaveText('Zapisano decyzje.');
      const decisions = await downloadFile(laptop, button(laptop, 'Pobierz decyzje dla telefonu'));

      const before = await rawState(phone);
      await previewFile(phone, decisions);
      await expect(review(phone)).toContainText(note + ' → Czytanie + Notowanie');
      expect(await rawState(phone)).toBe(before);
      await saveReview(phone);
      await button(phone, 'Atlas dnia').click();
      await expect(phone.locator('#axisSummary')).toContainText('Zapisano 1 min');
      const part = phone.locator('#axisParts').getByRole('button', {name: /Mieszane/});
      await expect(part).toHaveCount(1);
      await part.click();
      await expect(phone.locator('#axisDetail')).toContainText(note);
      await expect(phone.locator('#axisDetail')).toContainText('Czytanie + Notowanie');
      await button(phone, 'Otwórz wpis w dzienniku').click();
      await expect(history(phone)).toContainText(note);

      const full = await download(phone);
      const exported = JSON.parse(full.buffer);
      expect(exported).toMatchObject({
        schemaVersion: 4, journalId: source.journalId, entries: source.entries,
        collections: {classifications: [{kind: 'mixed', clusterIds: ['reading', 'notes']}], ai: [{status: 'reviewed'}]},
      });
      const recipient = await browser.newContext({...devices['Pixel 7'], timezoneId: 'Europe/Warsaw'});
      try {
        const restored = await recipient.newPage();
        await openJournal(restored, baseURL);
        await previewFile(restored, full);
        await saveReview(restored);
        expect((await state(restored)).journalId).toBe(source.journalId);
        const copy = JSON.parse((await download(restored)).buffer);
        expect(copy.entries).toEqual(exported.entries);
        expect(copy.collections).toEqual(exported.collections);
      } finally {
        await recipient.close();
      }
    } finally {
      await desktop.close();
    }
  });
