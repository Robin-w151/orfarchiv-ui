import type { Locator, Page, WebSocket } from '@playwright/test';
import { waitForTestReady } from '../shared/waitForTestReady';

export const SYNC_SECTION_TITLE = 'Synchronisierung';

export interface BookmarkSeed {
  id: string;
  title: string;
  url: string;
  timestamp: string;
  source: string;
  isBookmarked: number;
  isViewed: number;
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
    return this.getListSectionInput(SYNC_SECTION_TITLE, 'Vorhandener Schlüssel');
  }

  get syncConnectButton(): Locator {
    return this.syncSection.getByRole('button', { name: 'Verbinden', exact: true });
  }

  get syncShareLinkButton(): Locator {
    return this.syncSection.getByRole('button', { name: 'Link teilen' });
  }

  get syncEndButton(): Locator {
    return this.syncSection.getByRole('button', { name: 'Synchronisierung beenden' });
  }

  get syncPullButtons(): Locator {
    return this.syncSection.getByRole('button', { name: /^Lesezeichen von .+ abrufen$/ });
  }

  get dialog(): Locator {
    return this.page.getByRole('dialog');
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

  getSyncPullButton(deviceName: string): Locator {
    return this.syncSection.getByRole('button', { name: `Lesezeichen von ${deviceName} abrufen` });
  }

  getNotification(title: string): Locator {
    return this.page.locator('strong', { hasText: title }).locator('..');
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

  async getSyncSecret(): Promise<string | undefined> {
    return this.page.evaluate(() => JSON.parse(localStorage.getItem('sync') ?? '{}').secret);
  }

  async setSyncSettings(settings: { secret?: string; deviceName: string }): Promise<void> {
    await this.page.evaluate((value) => localStorage.setItem('sync', JSON.stringify(value)), settings);
  }

  trackRelaySockets(): Array<WebSocket> {
    const sockets: Array<WebSocket> = [];
    this.page.on('websocket', (socket) => {
      if (/\/ws$/.test(new URL(socket.url()).pathname)) {
        sockets.push(socket);
      }
    });
    return sockets;
  }

  async seedBookmarks(stories: Array<BookmarkSeed>): Promise<void> {
    await this.waitForBookmarksDb();
    await this.page.evaluate(
      (stories) =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open('bookmarks');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const transaction = db.transaction('stories', 'readwrite');
            for (const story of stories) {
              transaction.objectStore('stories').put(story);
            }
            transaction.oncomplete = () => {
              db.close();
              resolve();
            };
            transaction.onerror = () => reject(transaction.error);
          };
        }),
      stories,
    );
  }

  async waitForBookmarksDb(): Promise<void> {
    await this.page.waitForFunction(async () =>
      (await indexedDB.databases()).some((database) => database.name === 'bookmarks'),
    );
  }

  async getBookmarkIds(): Promise<Array<string>> {
    return this.page.evaluate(
      () =>
        new Promise<Array<string>>((resolve, reject) => {
          const request = indexedDB.open('bookmarks');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const keys = db.transaction('stories').objectStore('stories').getAllKeys();
            keys.onerror = () => reject(keys.error);
            keys.onsuccess = () => {
              db.close();
              resolve((keys.result as Array<string>).sort());
            };
          };
        }),
    );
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
