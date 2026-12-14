import type { Locator, Page, WebSocket } from '@playwright/test';
import { encode } from 'uqr';
import { waitForTestReady } from '../shared/waitForTestReady';

export const SYNC_SECTION_TITLE = 'Synchronisierung';
export const APPEARANCE_SECTION_TITLE = 'Darstellung';

export interface BookmarkSeed {
  id: string;
  title: string;
  url: string;
  timestamp: string;
  source: string;
  isBookmarked: number;
  isViewed: number;
}

export interface FakeCameraOptions {
  hasCamera?: boolean;
  denyPermission?: boolean;
}

interface FakeCameraWindow {
  cameraQrCode?: Array<Array<boolean>>;
  cameraStreams: Array<MediaStream>;
  cameraConstraints: Array<MediaStreamConstraints | undefined>;
}

export class SettingsPage {
  get isPageActive(): Promise<boolean> {
    return this.page.waitForURL('/settings').then(() => true);
  }

  get settingsLink(): Locator {
    return this.page.locator('header nav').getByRole('link', { name: 'Einstellungen' });
  }

  get syncSection(): Locator {
    return this.page.locator('main section', {
      has: this.page.locator(`header > h2:text-is("${SYNC_SECTION_TITLE}")`),
    });
  }

  get syncStatus(): Locator {
    return this.syncSection.getByRole('status');
  }

  get syncStatusDot(): Locator {
    return this.syncStatus.locator('xpath=preceding-sibling::span[@aria-hidden="true"]');
  }

  get syncOnlineDevicesItem(): Locator {
    return this.getListSection(SYNC_SECTION_TITLE).locator('> li', {
      has: this.page.locator('h3:text-is("Online-Geräte")'),
    });
  }

  get syncDeviceNameInput(): Locator {
    return this.getListSectionInput(SYNC_SECTION_TITLE, 'Gerätename');
  }

  get syncCreateSecretButton(): Locator {
    return this.syncSection.getByRole('button', { name: 'Neuen Schlüssel erstellen' });
  }

  get syncJoinSecretButton(): Locator {
    return this.syncSection.getByRole('button', { name: 'Mit vorhandenem Schlüssel verbinden' });
  }

  get syncSecretInput(): Locator {
    return this.page.locator('label', { has: this.page.locator('text="Vorhandener Schlüssel"') });
  }

  get syncConnectButton(): Locator {
    return this.page.getByRole('button', { name: 'Verbinden', exact: true });
  }

  get syncOptionsButton(): Locator {
    return this.syncSection.getByRole('button', { name: 'Synchronisierungsoptionen' });
  }

  get syncOptionsPopover(): Locator {
    return this.page.locator('div[data-testid="popover"]');
  }

  get syncShareLinkButton(): Locator {
    return this.syncOptionsPopover.getByRole('button', { name: 'Link teilen' });
  }

  get syncCopyLinkButton(): Locator {
    return this.syncOptionsPopover.getByRole('button', { name: 'Link kopieren' });
  }

  get syncConnectDeviceButton(): Locator {
    return this.syncOptionsPopover.getByRole('button', { name: 'Gerät verbinden' });
  }

  get syncOptionsScanQrCodeButton(): Locator {
    return this.syncOptionsPopover.getByRole('button', { name: 'QR-Code scannen' });
  }

  get syncEnterSecretButton(): Locator {
    return this.syncOptionsPopover.getByRole('button', { name: 'Anderen Schlüssel eingeben' });
  }

  get syncRenewSecretButton(): Locator {
    return this.syncOptionsPopover.getByRole('button', { name: 'Neuen Schlüssel erstellen' });
  }

  get syncScanQrCodeButton(): Locator {
    return this.syncSection.getByRole('button', { name: 'QR-Code scannen' });
  }

  get syncQrCode(): Locator {
    return this.page.getByTestId('sync-qr-code');
  }

  get syncEndButton(): Locator {
    return this.syncOptionsPopover.getByRole('button', { name: 'Synchronisierung beenden' });
  }

  get syncPullButtons(): Locator {
    return this.syncSection.getByRole('button', { name: /^Lesezeichen von .+ abrufen$/ });
  }

  get dialog(): Locator {
    return this.page.locator('dialog');
  }

  getDialog(label: string): Locator {
    return this.page.getByRole('dialog', { name: label });
  }

  get dialogConfirmButton(): Locator {
    return this.dialog.getByRole('button', { name: 'Ja', exact: true });
  }

  get dialogCancelButton(): Locator {
    return this.dialog.getByRole('button', { name: 'Abbrechen' });
  }

  constructor(private readonly page: Page) {}

  async visitSite(): Promise<void> {
    await this.settingsLink.click();
  }

  async openSite(path = '/settings'): Promise<void> {
    await this.page.goto(path);
    await waitForTestReady(this.page);
  }

  async isSyncAvailable(): Promise<boolean> {
    await this.page.waitForURL('/settings');
    await this.page.locator('main section header > h2:text-is("Allgemein")').waitFor();
    return this.syncSection.isVisible();
  }

  getSectionTitles(): Promise<Array<string>> {
    return this.page.locator('main section > header > h2').allTextContents();
  }

  getSyncPullButton(deviceName: string): Locator {
    return this.syncSection.getByRole('button', { name: `Lesezeichen von ${deviceName} abrufen` });
  }

  getNotification(title: string): Locator {
    return this.page.locator('strong', { hasText: title }).locator('..');
  }

  async openSyncOptions(): Promise<void> {
    await this.syncOptionsButton.click();
    await this.syncOptionsPopover.waitFor();
  }

  async setSyncDeviceName(name: string): Promise<void> {
    await this.syncDeviceNameInput.fill(name);
    await this.syncDeviceNameInput.press('Enter');
  }

  async mockShare(): Promise<() => Promise<string | undefined>> {
    await this.page.addInitScript(() => {
      const target = window as unknown as { sharedUrl?: string };
      navigator.canShare = () => true;
      navigator.share = async (data?: ShareData) => {
        target.sharedUrl = data?.url;
      };
    });
    return () => this.page.evaluate(() => (window as unknown as { sharedUrl?: string }).sharedUrl);
  }

  async mockClipboard(): Promise<() => Promise<string | undefined>> {
    await this.page.addInitScript(() => {
      const target = window as unknown as { clipboardText?: string };
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            target.clipboardText = text;
          },
        },
      });
    });
    return () => this.page.evaluate(() => (window as unknown as { clipboardText?: string }).clipboardText);
  }

  async mockCamera({ hasCamera = true, denyPermission = false }: FakeCameraOptions = {}): Promise<void> {
    await this.page.addInitScript(
      ({ hasCamera, denyPermission }) => {
        const target = window as unknown as FakeCameraWindow;
        target.cameraStreams = [];
        target.cameraConstraints = [];

        navigator.mediaDevices.enumerateDevices = async () =>
          hasCamera ? [{ kind: 'videoinput', deviceId: 'fake', groupId: 'fake', label: '' } as MediaDeviceInfo] : [];

        navigator.mediaDevices.getUserMedia = async (constraints) => {
          target.cameraConstraints.push(constraints);
          if (denyPermission) {
            throw new DOMException('Permission denied', 'NotAllowedError');
          }

          const canvas = document.createElement('canvas');
          canvas.width = 480;
          canvas.height = 480;
          const context = canvas.getContext('2d')!;
          const draw = () => {
            context.fillStyle = '#ffffff';
            context.fillRect(0, 0, canvas.width, canvas.height);
            const qrCode = target.cameraQrCode;
            if (!qrCode) {
              return;
            }
            const moduleSize = Math.floor(canvas.width / qrCode.length);
            context.fillStyle = '#000000';
            for (const [y, row] of qrCode.entries()) {
              for (const [x, dark] of row.entries()) {
                if (dark) {
                  context.fillRect(x * moduleSize, y * moduleSize, moduleSize, moduleSize);
                }
              }
            }
          };
          draw();
          const interval = setInterval(draw, 100);
          const stream = canvas.captureStream(10);
          stream.getVideoTracks()[0].addEventListener('ended', () => clearInterval(interval));
          target.cameraStreams.push(stream);
          return stream;
        };
      },
      { hasCamera, denyPermission },
    );
  }

  async showQrCodeToCamera(value: string): Promise<void> {
    const { data } = encode(value, { ecc: 'M', border: 4 });
    await this.page.evaluate((qrCode) => {
      (window as unknown as FakeCameraWindow).cameraQrCode = qrCode;
    }, data);
  }

  getCameraTrackStates(): Promise<Array<string>> {
    return this.page.evaluate(() =>
      (window as unknown as FakeCameraWindow).cameraStreams.flatMap((stream) =>
        stream.getTracks().map((track) => track.readyState),
      ),
    );
  }

  getCameraConstraints(): Promise<Array<MediaStreamConstraints | undefined>> {
    return this.page.evaluate(() => (window as unknown as FakeCameraWindow).cameraConstraints);
  }

  async getSyncQrCode(): Promise<{ size: number; path: string }> {
    const viewBox = (await this.syncQrCode.getAttribute('viewBox')) ?? '';
    const path = (await this.syncQrCode.locator('path').getAttribute('d')) ?? '';
    return { size: Number(viewBox.split(' ')[2]), path };
  }

  getScrollLock(): Promise<{ html: string; body: string }> {
    return this.page.evaluate(() => ({
      html: document.documentElement.style.overflow,
      body: document.body.style.overflow,
    }));
  }

  getSyncSecret(): Promise<string | undefined> {
    return this.page.evaluate(() => JSON.parse(localStorage.getItem('sync') ?? '{}').secret);
  }

  async setSyncSettings(settings: { secret?: string; deviceName: string }): Promise<void> {
    await this.page.evaluate((value) => localStorage.setItem('sync', JSON.stringify(value)), settings);
  }

  trackRelaySockets(): Array<WebSocket> {
    const sockets: Array<WebSocket> = [];
    this.page.on('websocket', (socket) => {
      if (new URL(socket.url()).pathname.endsWith('/ws')) {
        sockets.push(socket);
      }
    });
    return sockets;
  }

  async seedBookmarks(stories: Array<BookmarkSeed>): Promise<void> {
    await this.waitForBookmarksDb();
    await this.page.evaluate(async (stories) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('bookmarks');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error('Failed to open the bookmarks database', { cause: request.error }));
      });
      const transaction = db.transaction('stories', 'readwrite');
      for (const story of stories) {
        transaction.objectStore('stories').put(story);
      }
      await new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(new Error('Failed to write bookmarks', { cause: transaction.error }));
      });
      db.close();
    }, stories);
  }

  async waitForBookmarksDb(): Promise<void> {
    await this.page.waitForFunction(async () =>
      (await indexedDB.databases()).some((database) => database.name === 'bookmarks'),
    );
  }

  getBookmarkIds(): Promise<Array<string>> {
    return this.page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('bookmarks');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error('Failed to open the bookmarks database', { cause: request.error }));
      });
      const keys = await new Promise<Array<IDBValidKey>>((resolve, reject) => {
        const request = db.transaction('stories').objectStore('stories').getAllKeys();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error('Failed to read bookmark ids', { cause: request.error }));
      });
      db.close();
      return (keys as Array<string>).toSorted((a, b) => a.localeCompare(b));
    });
  }

  async reloadSite(): Promise<void> {
    await this.page.reload();
    await waitForTestReady(this.page);
  }

  getListSection(sectionTitle: string): Locator {
    return this.page
      .locator('main section', { has: this.page.locator(`header > h2:text-is("${sectionTitle}")`) })
      .locator('ul');
  }

  getListSectionItem(sectionTitle: string, index: number): Locator {
    return this.getListSection(sectionTitle).locator('li').nth(index);
  }

  getListSectionInput(sectionTitle: string, label: string): Locator {
    return this.getListSection(sectionTitle).locator('li label', {
      has: this.page.locator(`text="${label}"`),
    });
  }
}
