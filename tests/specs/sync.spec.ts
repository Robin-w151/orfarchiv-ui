import { randomUUID } from 'node:crypto';
import { expect, type Browser, type BrowserContext } from '@playwright/test';
import jsQR from 'jsqr';
import { test } from '../fixtures';
import { SettingsPage, APPEARANCE_SECTION_TITLE, SYNC_SECTION_TITLE, type BookmarkSeed } from '../pages/settings.page';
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

async function expectScrollReleased(settingsPage: SettingsPage): Promise<void> {
  await expect(settingsPage.dialog).toHaveCount(0);
  await expect.poll(() => settingsPage.getScrollLock()).toEqual({ html: '', body: '' });
}

function uniqueName(prefix: string): string {
  return `${prefix} ${randomUUID().slice(0, 6)}`;
}

function decodeQrCode({ size, path }: { size: number; path: string }): string | undefined {
  const moduleSize = 4;
  const width = size * moduleSize;
  const data = new Uint8ClampedArray(width * width * 4).fill(255);
  for (const [, x, y, length] of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
    for (let py = Number(y) * moduleSize; py < (Number(y) + 1) * moduleSize; py++) {
      const start = (py * width + Number(x) * moduleSize) * 4;
      for (let pixel = start; pixel < start + Number(length) * moduleSize * 4; pixel += 4) {
        data.fill(0, pixel, pixel + 3);
      }
    }
  }
  return jsQR(data, width, width)?.data;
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

  test('validates the manual secret when leaving the field', async ({ settingsPage }) => {
    await settingsPage.syncJoinSecretButton.click();
    await settingsPage.syncSecretInput.fill('abc');
    await settingsPage.syncSecretInput.press('Tab');

    await expect(settingsPage.syncSection.getByRole('alert')).toHaveText('Ungültiger Schlüssel');

    await settingsPage.syncSecretInput.fill(randomUUID());
    await expect(settingsPage.syncSection.getByRole('alert')).toBeHidden();
    await settingsPage.syncSecretInput.press('Tab');
    await expect(settingsPage.syncSection.getByRole('alert')).toBeHidden();
  });

  test('keeps the entered secret when the form is hidden and shown again', async ({ settingsPage }) => {
    const secret = randomUUID();

    await settingsPage.syncJoinSecretButton.click();
    await settingsPage.syncSecretInput.fill(secret);
    await settingsPage.syncJoinSecretButton.click();
    await expect(settingsPage.syncSecretInput).toBeHidden();
    await settingsPage.syncJoinSecretButton.click();

    await expect(settingsPage.syncSecretInput).toHaveValue(secret);
  });

  test('joins with a valid manual secret', async ({ settingsPage }) => {
    const secret = randomUUID();

    await settingsPage.syncJoinSecretButton.click();
    await settingsPage.syncSecretInput.fill(` ${secret.toUpperCase()} `);
    await settingsPage.syncConnectButton.click();

    await expect(settingsPage.syncDeviceNameInput).toBeVisible();
    expect(await settingsPage.getSyncSecret()).toBe(secret);
  });

  test('copies the secret inside the connect dialog', async ({ settingsPage }) => {
    const getClipboardText = await settingsPage.mockClipboard();
    const secret = randomUUID();
    await settingsPage.setSyncSettings({ secret, deviceName: 'Testgerät' });
    await settingsPage.reloadSite();

    await settingsPage.openSyncOptions();
    await settingsPage.syncConnectDeviceButton.click();
    const dialog = settingsPage.getDialog('Gerät verbinden');
    await dialog.getByRole('button', { name: 'Schlüssel kopieren' }).click();

    await expect(dialog.getByRole('status')).toHaveText('Schlüssel kopiert');
    expect(await getClipboardText()).toBe(secret);
  });

  test('copies the sync link to the clipboard', async ({ page, settingsPage }) => {
    const getClipboardText = await settingsPage.mockClipboard();
    const secret = randomUUID();
    await settingsPage.setSyncSettings({ secret, deviceName: 'Testgerät' });
    await settingsPage.reloadSite();

    await settingsPage.openSyncOptions();
    await settingsPage.syncCopyLinkButton.click();

    await expect(settingsPage.getNotification('Link kopiert')).toBeVisible();
    expect(await getClipboardText()).toBe(`${new URL(page.url()).origin}/settings#sync=${secret}`);
  });

  test('switches to another manual secret after confirming', async ({ settingsPage }) => {
    const secret = randomUUID();
    const newSecret = randomUUID();
    await settingsPage.setSyncSettings({ secret, deviceName: 'Testgerät' });
    await settingsPage.reloadSite();

    await settingsPage.openSyncOptions();
    await settingsPage.syncEnterSecretButton.click();
    const dialog = settingsPage.getDialog('Anderen Schlüssel eingeben');
    await settingsPage.syncSecretInput.fill('abc');
    await settingsPage.syncConnectButton.click();
    await expect(dialog.getByRole('alert')).toHaveText('Ungültiger Schlüssel');

    await settingsPage.syncSecretInput.fill(` ${newSecret.toUpperCase()} `);
    await settingsPage.syncConnectButton.click();
    await expect(dialog).toBeHidden();
    await expect(settingsPage.dialog).toContainText('Mit diesem Schlüssel synchronisieren?');
    expect(await settingsPage.getSyncSecret()).toBe(secret);

    await settingsPage.dialogConfirmButton.click();
    await expectScrollReleased(settingsPage);
    expect(await settingsPage.getSyncSecret()).toBe(newSecret);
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
    // Nothing observable happens when no socket opens, so give the page time to open one by mistake.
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

    await settingsPage.openSyncOptions();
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
    await expectScrollReleased(deviceB.settingsPage);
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
    await expectScrollReleased(settingsPage);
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

  test('creates a new secret after confirming and keeps it when cancelled', async ({ settingsPage }) => {
    const secret = randomUUID();
    await settingsPage.setSyncSettings({ secret, deviceName: 'Testgerät' });
    await settingsPage.reloadSite();

    await settingsPage.openSyncOptions();
    await settingsPage.syncRenewSecretButton.click();
    await expect(settingsPage.dialog).toContainText('Neuen Schlüssel erstellen?');
    await settingsPage.dialogCancelButton.click();
    await expectScrollReleased(settingsPage);
    expect(await settingsPage.getSyncSecret()).toBe(secret);

    await settingsPage.openSyncOptions();
    await settingsPage.syncRenewSecretButton.click();
    await settingsPage.dialogConfirmButton.click();
    await expectScrollReleased(settingsPage);
    const newSecret = await settingsPage.getSyncSecret();
    expect(newSecret).toMatch(/^[0-9a-f-]{36}$/);
    expect(newSecret).not.toBe(secret);
  });

  test('keeps the secret when ending sync is cancelled', async ({ settingsPage }) => {
    const secret = randomUUID();
    await settingsPage.setSyncSettings({ secret, deviceName: 'Testgerät' });
    await settingsPage.reloadSite();

    await settingsPage.openSyncOptions();
    await settingsPage.syncEndButton.click();
    await expect(settingsPage.dialog).toContainText('Synchronisierung beenden?');
    await settingsPage.dialogCancelButton.click();
    await expectScrollReleased(settingsPage);
    expect(await settingsPage.getSyncSecret()).toBe(secret);
  });

  test('shows the join dialog across the full width of a small screen', async ({ page, settingsPage }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await settingsPage.openSite(`/settings#sync=${randomUUID()}`);

    await expect(settingsPage.dialog).toContainText('Mit diesem Schlüssel synchronisieren?');
    await expect
      .poll(async () => (await settingsPage.dialog.boundingBox())?.width)
      .toBeGreaterThanOrEqual(375 - 2 * 16 - 1);

    await settingsPage.dialogConfirmButton.click();
    await expectScrollReleased(settingsPage);
  });

  test('renders the section after the appearance settings', async ({ settingsPage }) => {
    const titles = await settingsPage.getSectionTitles();
    expect(titles.indexOf(SYNC_SECTION_TITLE)).toBe(titles.indexOf(APPEARANCE_SECTION_TITLE) + 1);
  });

  test('shows the status with a decorative dot and the devices in one item', async ({
    browser,
    baseURL,
    settingsPage,
  }) => {
    const secret = randomUUID();
    const nameB = uniqueName('Gerät B');
    await settingsPage.setSyncSettings({ secret, deviceName: uniqueName('Gerät A') });
    await settingsPage.reloadSite();

    await expect(settingsPage.syncStatus).toHaveText('Verbunden');
    await expect(settingsPage.syncStatusDot).toHaveAttribute('aria-hidden', 'true');
    await expect(settingsPage.syncOnlineDevicesItem).toContainText('Keine anderen Geräte gefunden.');

    const device = await openDevice(browser, baseURL);
    await device.settingsPage.setSyncSettings({ secret, deviceName: nameB });
    await device.settingsPage.openSite();

    await expect(
      settingsPage.syncOnlineDevicesItem.getByRole('button', { name: `Lesezeichen von ${nameB} abrufen` }),
    ).toBeVisible();
    await expect(settingsPage.syncOnlineDevicesItem).not.toContainText('Keine anderen Geräte gefunden.');
  });

  test('ends sync and keeps bookmarks', async ({ page, settingsPage }) => {
    const sockets = settingsPage.trackRelaySockets();
    await settingsPage.seedBookmarks([story('1', 'Bleibt erhalten')]);
    await settingsPage.setSyncSettings({ secret: randomUUID(), deviceName: 'Testgerät' });
    await settingsPage.reloadSite();
    await expect(settingsPage.syncStatus).toHaveText('Verbunden');
    const bookmarkIds = await settingsPage.getBookmarkIds();

    await settingsPage.openSyncOptions();
    await settingsPage.syncEndButton.focus();
    await page.keyboard.press('Enter');
    await expect(settingsPage.dialog).toContainText('Synchronisierung beenden?');
    await settingsPage.dialogConfirmButton.click();

    await expect(settingsPage.syncCreateSecretButton).toBeVisible();
    expect(await settingsPage.getSyncSecret()).toBeUndefined();
    await expectScrollReleased(settingsPage);
    await expect.poll(() => sockets.every((socket) => socket.isClosed())).toBe(true);
    expect(await settingsPage.getBookmarkIds()).toEqual(bookmarkIds);
  });

  test.describe('QR code', () => {
    test('shows the sync link as QR code', async ({ page, settingsPage }) => {
      await settingsPage.syncCreateSecretButton.click();
      await settingsPage.openSyncOptions();
      await settingsPage.syncConnectDeviceButton.click();

      const dialog = settingsPage.getDialog('Gerät verbinden');
      await expect(dialog).toContainText('Mit dem anderen Gerät scannen');
      await expect(dialog.getByTestId('sync-secret')).toHaveText((await settingsPage.getSyncSecret()) ?? '');
      await expect(settingsPage.syncQrCode).toBeVisible();
      const box = await settingsPage.syncQrCode.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(240);

      const secret = await settingsPage.getSyncSecret();
      expect(decodeQrCode(await settingsPage.getSyncQrCode())).toBe(
        `${new URL(page.url()).origin}/settings#sync=${secret}`,
      );

      await dialog.getByRole('button', { name: 'Schließen' }).click();
      await expect(dialog).toBeHidden();
      await expectScrollReleased(settingsPage);
    });

    test('pairs via the in-app scanner and ignores other codes', async ({ page, settingsPage }) => {
      const secret = randomUUID();
      await settingsPage.mockCamera();
      await settingsPage.reloadSite();
      await settingsPage.showQrCodeToCamera('https://example.com/settings');

      await settingsPage.syncScanQrCodeButton.click();
      const scanner = settingsPage.getDialog('QR-Code scannen');
      await expect(scanner.getByRole('status')).toHaveText('Kein ORF-Archiv-Code');
      expect(await settingsPage.getCameraTrackStates()).toEqual(['live']);
      expect(await settingsPage.getCameraConstraints()).toEqual([
        { video: { facingMode: 'environment' }, audio: false },
      ]);

      await settingsPage.showQrCodeToCamera(`https://orfarchiv.news/settings#sync=${secret}`);

      const confirmation = settingsPage.getDialog('Mit diesem Schlüssel synchronisieren?');
      await expect(confirmation).toBeVisible();
      await expect(scanner).toBeHidden();
      expect(await settingsPage.getCameraTrackStates()).toEqual(['ended']);

      await confirmation.getByRole('button', { name: 'Ja', exact: true }).click();
      await expect(settingsPage.syncDeviceNameInput).toBeVisible();
      expect(await settingsPage.getSyncSecret()).toBe(secret);
      expect(await page.evaluate(() => location.hash)).toBe('');
      await expectScrollReleased(settingsPage);
    });

    test('scans a bare secret while sync is on', async ({ settingsPage }) => {
      const secret = randomUUID();
      await settingsPage.mockCamera();
      await settingsPage.setSyncSettings({ secret: randomUUID(), deviceName: 'Testgerät' });
      await settingsPage.reloadSite();
      await settingsPage.showQrCodeToCamera(secret.toUpperCase());

      await settingsPage.openSyncOptions();
      await settingsPage.syncOptionsScanQrCodeButton.click();

      const confirmation = settingsPage.getDialog('Mit diesem Schlüssel synchronisieren?');
      await expect(confirmation).toContainText('aktuelle Synchronisierungsgruppe');
      await confirmation.getByRole('button', { name: 'Ja', exact: true }).click();
      await expect.poll(() => settingsPage.getSyncSecret()).toBe(secret);
      await expectScrollReleased(settingsPage);
    });

    test('stops the camera when the scanner closes or the page is hidden', async ({ page, settingsPage }) => {
      await settingsPage.mockCamera();
      await settingsPage.reloadSite();

      await settingsPage.syncScanQrCodeButton.click();
      const scanner = settingsPage.getDialog('QR-Code scannen');
      await expect(scanner.getByTestId('sync-qr-video')).toBeVisible();
      await expect.poll(() => settingsPage.getCameraTrackStates()).toEqual(['live']);

      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(await settingsPage.getCameraTrackStates()).toEqual(['ended']);

      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await expect.poll(() => settingsPage.getCameraTrackStates()).toEqual(['ended', 'live']);

      await scanner.getByRole('button', { name: 'Schließen' }).click();
      await expect(scanner).toBeHidden();
      expect(await settingsPage.getCameraTrackStates()).toEqual(['ended', 'ended']);
      await expectScrollReleased(settingsPage);
    });

    test('shows a message when camera access is denied', async ({ page, settingsPage }) => {
      await settingsPage.mockCamera({ denyPermission: true });
      await settingsPage.reloadSite();
      const consoleErrors: Array<string> = [];
      page.on('console', (message) => {
        if (message.type() === 'error' || message.type() === 'warning') {
          consoleErrors.push(message.text());
        }
      });

      await settingsPage.syncScanQrCodeButton.click();

      const scanner = settingsPage.getDialog('QR-Code scannen');
      await expect(scanner.getByRole('alert')).toHaveText('Kamerazugriff verweigert');
      await expect(scanner).toContainText('Link oder die manuelle Eingabe');
      expect(consoleErrors).toEqual([]);
    });

    test('hides the scan button without a camera', async ({ settingsPage }) => {
      await settingsPage.mockCamera({ hasCamera: false });
      await settingsPage.reloadSite();
      await expect(settingsPage.syncCreateSecretButton).toBeVisible();
      await expect(settingsPage.syncScanQrCodeButton).toBeHidden();

      await settingsPage.syncCreateSecretButton.click();
      await settingsPage.openSyncOptions();
      await expect(settingsPage.syncConnectDeviceButton).toBeVisible();
      await expect(settingsPage.syncOptionsScanQrCodeButton).toBeHidden();
    });
  });
});
