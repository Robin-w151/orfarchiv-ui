import { browser } from '$app/env';
import { SYNC_DEVICE_NAME_FALLBACK, SYNC_DEVICE_NAME_MAX_LENGTH, SYNC_STORE_NAME } from '#lib/configs/client.ts';
import { SyncDeviceName, SyncSecret, type SyncSettings } from '#lib/models/sync.ts';
import { normalizeSecret } from '#lib/services/sync/protocol/syncCrypto.ts';
import { uuid } from '#lib/utils/uuid.ts';
import { Effect, Option, Result, Schema } from 'effect';
import { persisted } from 'svelte-persisted-store';

const DEVICE_PLATFORMS = [
  { pattern: /Android/, label: 'Android' },
  { pattern: /iPhone|iPod/, label: 'iPhone' },
  { pattern: /iPad/, label: 'iPad' },
  { pattern: /CrOS/, label: 'ChromeOS' },
  { pattern: /Windows/, label: 'Windows' },
  { pattern: /Macintosh|Mac OS X/, label: 'macOS' },
  { pattern: /Linux/, label: 'Linux' },
] as const;

const DEVICE_BROWSERS = [
  { pattern: /SamsungBrowser\//, label: 'Samsung Internet' },
  { pattern: /EdgA?\/|EdgiOS\//, label: 'Edge' },
  { pattern: /OPR\/|OPiOS\//, label: 'Opera' },
  { pattern: /Firefox\/|FxiOS\//, label: 'Firefox' },
  { pattern: /Chrome\/|CriOS\//, label: 'Chrome' },
  { pattern: /Version\/.*Safari\//, label: 'Safari' },
] as const;

const SHORT_ID_LENGTH = 4;

const StoredSyncSettings = Schema.fromJsonString(
  Schema.Struct({ secret: Schema.optional(Schema.Unknown), deviceName: Schema.optional(Schema.Unknown) }),
);
const decodeStoredSyncSettings = Schema.decodeUnknownOption(StoredSyncSettings);
const decodeSyncSecret = Schema.decodeUnknownOption(SyncSecret);
const decodeSyncDeviceName = Schema.decodeUnknownOption(SyncDeviceName);

const defaultDeviceName = deriveDeviceName(browser ? navigator.userAgent : '');
const initialState: SyncSettings = { deviceName: defaultDeviceName };

sanitizeLocalStorage();
const syncSettings = createSyncSettingsStore();

export function deriveDeviceName(userAgent: string, createShortId = randomShortId) {
  const platform = DEVICE_PLATFORMS.find(({ pattern }) => pattern.test(userAgent))?.label;
  const browserName = DEVICE_BROWSERS.find(({ pattern }) => pattern.test(userAgent))?.label;
  const name = [platform, browserName].filter(Boolean).join(' · ');
  return name || `${SYNC_DEVICE_NAME_FALLBACK} ${createShortId()}`;
}

export function parseStoredSyncSettings(value: string | null, defaultDeviceName: string): SyncSettings {
  const stored = Option.getOrUndefined(decodeStoredSyncSettings(value));
  const secret = Option.getOrUndefined(decodeSyncSecret(stored?.secret));
  const deviceName = Option.getOrElse(decodeSyncDeviceName(stored?.deviceName), () => defaultDeviceName);
  return secret ? { secret, deviceName } : { deviceName };
}

function randomShortId() {
  return uuid().slice(0, SHORT_ID_LENGTH).toUpperCase();
}

function normalizeDeviceName(name: string) {
  const deviceName = name.trim().slice(0, SYNC_DEVICE_NAME_MAX_LENGTH).trim();
  return deviceName || defaultDeviceName;
}

function sanitizeLocalStorage() {
  if (!browser) {
    return;
  }

  const settings = parseStoredSyncSettings(localStorage.getItem(SYNC_STORE_NAME), defaultDeviceName);
  localStorage.setItem(SYNC_STORE_NAME, JSON.stringify(settings));
}

function createSyncSettingsStore() {
  const { subscribe, update } = persisted<SyncSettings>(SYNC_STORE_NAME, initialState);

  function generateSecret() {
    const secret = uuid();
    update((settings) => ({ ...settings, secret }));
    return secret;
  }

  function setSecret(value: string) {
    const result = Effect.runSync(Effect.result(normalizeSecret(value)));
    if (Result.isSuccess(result)) {
      update((settings) => ({ ...settings, secret: result.success }));
    }
    return result;
  }

  function clearSecret() {
    update(({ deviceName }) => ({ deviceName }));
  }

  function setDeviceName(name: string) {
    update((settings) => ({ ...settings, deviceName: normalizeDeviceName(name) }));
  }

  return {
    subscribe,
    generateSecret,
    setSecret,
    clearSecret,
    setDeviceName,
  };
}

export type SyncSettingsStore = typeof syncSettings;

export default syncSettings;
