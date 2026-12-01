import { randomUUID } from 'node:crypto';
import { expect, type Browser, type BrowserContext } from '@playwright/test';
import { test } from '../fixtures';
import { SettingsPage, type BookmarkSeed } from '../pages/settings.page';
import { waitForTestReady } from '../shared/waitForTestReady';

const story = (id: string, title: string, isViewed = 0): BookmarkSeed => ({
  id: `sync-test:${id}`,
  title,
  url: `https://orf.at/stories/${id}/`,
  timestamp: '2022-09-07T18:47:35.000Z',
  source: 'news',
  isBookmarked: 1,
  isViewed,
});

function uniqueName(prefix: string): string {
  return `${prefix} ${randomUUID().slice(0, 6)}`;
}

test.describe('Sync', () => {
  const contexts: Array<BrowserContext> = [];

  async function openDevice(browser: Browser, baseURL: string | undefined, path = '/bookmarks') {
    const context = await browser.newContext({ baseURL, extraHTTPHeaders: { 'x-vercel-skip-toolbar': '1' } });
    contexts.push(context);
    const errors: Array<unknown> = [];
    context.on('weberror', (error) => errors.push(error));
    const page = await context.newPage();
    const settingsPage = new SettingsPage(page);
    await settingsPage.openSite(path);
    return { page, settingsPage, errors };
  }

  test.beforeEach(async ({ settingsPage }) => {
    await settingsPage.visitSite();
    const available = await settingsPage.isSyncAvailable();
    if (process.env['TEST_SYNC_REQUIRED'] === 'true') {
      expect(available, 'Sync section must be rendered because TEST_SYNC_REQUIRED=true').toBe(true);
    }
    test.skip(!available, 'Sync section is hidden because PUBLIC_SYNC_RELAY_URL is unset');
  });

  test.afterEach(async () => {
    await Promise.all(contexts.splice(0).map((context) => context.close()));
  });

  test('creates a secret that persists across reloads', async ({ settingsPage }) => {
    await settingsPage.syncCreateSecretButton.click();

    await expect(settingsPage.syncDeviceNameInput).toBeVisible();
    const secret = await settingsPage.getSyncSecret();
    expect(secret).toMatch(/^[0-9a-f-]{36}$/);

    await settingsPage.reloadSite();

    await expect(settingsPage.syncDeviceNameInput).toBeVisible();
    expect(await settingsPage.getSyncSecret()).toBe(secret);
  });

  test('rejects an invalid manual secret', async ({ settingsPage }) => {
    await settingsPage.syncJoinSecretButton.click();
    await settingsPage.syncSecretInput.fill('abc');
    await settingsPage.syncConnectButton.click();

    await expect(settingsPage.syncSection.getByRole('alert')).toHaveText('Ungültiger Schlüssel');
    await expect(settingsPage.syncCreateSecretButton).toBeVisible();
    expect(await settingsPage.getSyncSecret()).toBeUndefined();
  });

  test('joins with a valid manual secret', async ({ settingsPage }) => {
    const secret = randomUUID();

    await settingsPage.syncJoinSecretButton.click();
    await settingsPage.syncSecretInput.fill(` ${secret.toUpperCase()} `);
    await settingsPage.syncConnectButton.click();

    await expect(settingsPage.syncDeviceNameInput).toBeVisible();
    expect(await settingsPage.getSyncSecret()).toBe(secret);
  });

  test('connects to the relay only while the section is open', async ({ page, settingsPage, newsPage }) => {
    const sockets = settingsPage.trackRelaySockets();
    const openSockets = () => sockets.filter((socket) => !socket.isClosed()).length;

    await settingsPage.syncCreateSecretButton.click();
    await expect(settingsPage.syncStatus).toHaveText('Verbunden');
    expect(openSockets()).toBe(1);

    await newsPage.newsLink.click();
    await expect.poll(openSockets).toBe(0);

    await page.reload();
    await waitForTestReady(page);
    await page.waitForTimeout(1_000);
    expect(openSockets()).toBe(0);
    const socketCount = sockets.length;

    await settingsPage.visitSite();
    await expect(settingsPage.syncStatus).toHaveText('Verbunden');
    expect(sockets.length).toBeGreaterThan(socketCount);
    expect(openSockets()).toBe(1);
  });

  test('pairs a device via share link and pulls its bookmarks', async ({ browser, baseURL, page, settingsPage }) => {
    const nameA = uniqueName('Gerät A');
    const nameB = uniqueName('Gerät B');
    const shared = story('1', 'Geteilter Artikel');
    const storyY = story('2', 'Artikel von Gerät B');
    const storyZ = story('3', 'Noch ein Artikel von Gerät B');

    const getSharedUrl = await settingsPage.mockShare();
    await settingsPage.seedBookmarks([shared]);
    await settingsPage.reloadSite();
    await settingsPage.syncCreateSecretButton.click();
    await settingsPage.setSyncDeviceName(nameA);
    await expect(settingsPage.syncStatus).toHaveText('Verbunden');

    await settingsPage.syncShareLinkButton.click();
    const secret = await settingsPage.getSyncSecret();
    const link = await getSharedUrl();
    expect(link).toBe(`${new URL(page.url()).origin}/settings#sync=${secret}`);

    const deviceB = await openDevice(browser, baseURL);
    await deviceB.settingsPage.seedBookmarks([{ ...shared, isViewed: 1 }, storyY, storyZ]);
    await deviceB.settingsPage.openSite(link);

    await expect(deviceB.settingsPage.dialog).toContainText('Mit diesem Schlüssel synchronisieren?');
    await deviceB.settingsPage.dialogConfirmButton.click();
    await expect(deviceB.settingsPage.dialog).toBeHidden();
    expect(await deviceB.page.evaluate(() => location.hash)).toBe('');
    expect(await deviceB.settingsPage.getSyncSecret()).toBe(secret);
    await deviceB.settingsPage.setSyncDeviceName(nameB);

    await expect(settingsPage.getSyncPullButton(nameB)).toBeVisible();
    await expect(deviceB.settingsPage.getSyncPullButton(nameA)).toBeVisible();

    await settingsPage.getSyncPullButton(nameB).click();

    await expect(settingsPage.getNotification('Lesezeichen abgerufen')).toContainText(
      '2 hinzugefügt, 1 als gelesen markiert',
    );
    await expect(deviceB.settingsPage.getNotification('Lesezeichen abgerufen')).toContainText(
      `${nameA} hat deine Lesezeichen abgerufen.`,
    );
    expect(await settingsPage.getBookmarkIds()).toEqual([shared.id, storyY.id, storyZ.id]);

    await page.locator('header nav').getByRole('link', { name: 'Lesezeichen' }).click();
    await expect(page.locator('#bookmarks')).toContainText(storyY.title);
    await expect(page.locator('#bookmarks')).toContainText(storyZ.title);
    expect(deviceB.errors).toHaveLength(0);
  });

  test('disables all pull buttons while a pull is running', async ({ browser, baseURL, settingsPage }) => {
    const secret = randomUUID();
    const nameB = uniqueName('Gerät B');
    const nameC = uniqueName('Gerät C');

    await settingsPage.setSyncSettings({ secret, deviceName: uniqueName('Gerät A') });
    await settingsPage.reloadSite();

    const devices = [];
    for (const deviceName of [nameB, nameC]) {
      const device = await openDevice(browser, baseURL);
      await device.settingsPage.setSyncSettings({ secret, deviceName });
      await device.settingsPage.openSite();
      devices.push(device);
    }

    await expect(settingsPage.getSyncPullButton(nameB)).toBeVisible();
    await expect(settingsPage.getSyncPullButton(nameC)).toBeVisible();

    await devices[0].page.evaluate(() => {
      const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
      crypto.subtle.encrypt = async (...args: Parameters<SubtleCrypto['encrypt']>) => {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        return encrypt(...args);
      };
    });

    await settingsPage.getSyncPullButton(nameB).click();

    await expect(settingsPage.syncPullButtons).toHaveCount(2);
    await expect(settingsPage.getSyncPullButton(nameB)).toBeDisabled();
    await expect(settingsPage.getSyncPullButton(nameC)).toBeDisabled();

    await expect(settingsPage.getNotification('Lesezeichen abgerufen')).toContainText('Bereits aktuell');
    await expect(settingsPage.getSyncPullButton(nameB)).toBeEnabled();
    await expect(settingsPage.getSyncPullButton(nameC)).toBeEnabled();
  });

  test('keeps the current secret when the link dialog is cancelled', async ({ page, settingsPage }) => {
    const secret = randomUUID();
    await settingsPage.openSite('/bookmarks');
    await settingsPage.setSyncSettings({ secret, deviceName: 'Testgerät' });

    await settingsPage.openSite(`/settings#sync=${randomUUID()}`);

    await expect(settingsPage.dialog).toContainText('aktuelle Synchronisierungsgruppe');
    await settingsPage.dialogCancelButton.click();
    await expect(settingsPage.dialog).toBeHidden();
    expect(await settingsPage.getSyncSecret()).toBe(secret);
    expect(await page.evaluate(() => location.hash)).toBe('');
  });

  test('shows an error for an invalid link', async ({ page, settingsPage }) => {
    await settingsPage.openSite('/settings#sync=abc');

    await expect(settingsPage.getNotification('Ungültiger Link')).toBeVisible();
    await expect(settingsPage.dialog).toBeHidden();
    expect(await settingsPage.getSyncSecret()).toBeUndefined();
    expect(await page.evaluate(() => location.hash)).toBe('');
  });

  test('shows an info for a link with the current secret', async ({ page, settingsPage }) => {
    const secret = randomUUID();
    await settingsPage.openSite('/bookmarks');
    await settingsPage.setSyncSettings({ secret, deviceName: 'Testgerät' });

    await settingsPage.openSite(`/settings#sync=${secret}`);

    await expect(settingsPage.getNotification('Bereits verbunden')).toBeVisible();
    await expect(settingsPage.dialog).toBeHidden();
    expect(await page.evaluate(() => location.hash)).toBe('');
  });

  test('ends sync and keeps bookmarks', async ({ page, settingsPage }) => {
    const sockets = settingsPage.trackRelaySockets();
    await settingsPage.seedBookmarks([story('1', 'Bleibt erhalten')]);
    await settingsPage.setSyncSettings({ secret: randomUUID(), deviceName: 'Testgerät' });
    await settingsPage.reloadSite();
    await expect(settingsPage.syncStatus).toHaveText('Verbunden');
    const bookmarkIds = await settingsPage.getBookmarkIds();

    await settingsPage.syncEndButton.focus();
    await page.keyboard.press('Enter');
    await expect(settingsPage.dialog).toContainText('Synchronisierung beenden?');
    await settingsPage.dialogConfirmButton.click();

    await expect(settingsPage.syncCreateSecretButton).toBeVisible();
    expect(await settingsPage.getSyncSecret()).toBeUndefined();
    await expect.poll(() => sockets.every((socket) => socket.isClosed())).toBe(true);
    expect(await settingsPage.getBookmarkIds()).toEqual(bookmarkIds);
  });
});
