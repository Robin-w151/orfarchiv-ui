import type { AiModel, AiModelConfigMap } from '#lib/models/ai.ts';

// Context keys
export const CTX_STORE = Symbol('store');

// IndexedDB
export const BOOKMARKS_STORE_NAME = 'bookmarks';

// LocalStorage
export const SETTINGS_STORE_NAME = 'settings';
export const STYLES_STORE_NAME = 'styles';
export const SYNC_STORE_NAME = 'sync';

// DateTime
export const DATETIME_FORMAT = 'dd.MM.yyyy, HH:mm';

// Notifications
export const NOTIFICATION_NEWS_UPDATES_AVAILABLE = Symbol('news-update-available');
export const NOTIFICATION_NETWORK_OFFLINE_WARNING = Symbol('network-offline-warning');
export const NOTIFICATION_NEW_VERSION_AVAILABLE = Symbol('new-version-available');
export const NOTIFICATION_OFFLINE_CACHE_DOWNLOADED = Symbol('offline-cache-downloaded');

// Notification Actions
export const NOTIFICATION_ACCEPT = 'NOTIFICATION_ACCEPT';
export const NOTIFICATION_CLOSE = 'NOTIFICATION_CLOSE';

// Notification Timeouts
export const NOTIFICATION_BOOKMARK_TIMEOUT = 5_000;
export const NOTIFICATION_COPY_LINK_TIMEOUT = 5_000;
export const NOTIFICATION_SYNC_TIMEOUT = 5_000;

// News
export const NEWS_CHECK_UPDATES_INITIAL_INTERVAL_IN_MS = 7_200_000;
export const NEWS_CHECK_UPDATES_INTERVAL_IN_MS = 1_800_000;
export const NEWS_LOADING_OVERLAY_DELAY_IN_MS = 3_000;

// Request
export const DEFAULT_REQUEST_RETRIES = 3;
export const STORY_CONTENT_FETCH_RETRIES = 5;

// StoryContent
export const STORY_CONTENT_IS_VIEWED_TIMEOUT = 3_000;

// StoryImageViewer
export const PAN_DISTANCE = 50;

// StoryAiSummary
export const STORY_SUMMARY_EXTENDED_WORD_LIMIT = 600;

// Sync
export const SYNC_HKDF_INFO = Object.freeze({
  room: 'orfarchiv-sync/room/v1',
  key: 'orfarchiv-sync/key/v1',
} as const);
export const SYNC_DEVICE_NAME_MAX_LENGTH = 40;
export const SYNC_DEVICE_NAME_FALLBACK = 'Gerät';
export const SYNC_FRAME_VERSION = 1;
export const SYNC_PROTOCOL_VERSION = 1;
export const SYNC_ADDITIONAL_DATA_PREFIX = 'orfarchiv-sync/v1';
export const SYNC_CHUNK_BYTES = 16_384;
export const SYNC_REASSEMBLY_TIMEOUT_MS = 30_000;
export const SYNC_REASSEMBLY_MAX_BYTES_PER_PEER = 5 * 1024 * 1024;
export const SYNC_RECONNECT_MIN_DELAY_MS = 1_000;
export const SYNC_RECONNECT_MAX_DELAY_MS = 30_000;
export const SYNC_RELAY_SEND_RATE_PER_SECOND = 40;
export const SYNC_BYE_TIMEOUT_MS = 250;
export const SYNC_WEBRTC_CONNECT_TIMEOUT_MS = 5_000;
export const SYNC_WEBRTC_DISCONNECT_GRACE_MS = 3_000;
export const SYNC_DATACHANNEL_BUFFER_HIGH_BYTES = 1024 * 1024;
export const SYNC_DATACHANNEL_LABEL = 'orfarchiv-sync';
export const SYNC_PULL_TIMEOUT_MS = 20_000;
export const SYNC_PULL_NOTIFICATION_INTERVAL_MS = 10_000;

// AI
export const AI_MODEL_DEFAULT = 'gemini-3.5-flash-lite' satisfies AiModel;
export const AI_MODEL_CONFIG_MAP = Object.freeze({
  'gemini-3.8-flash': {
    name: 'Gemini 3.8 Flash',
    modelCode: 'gemini-3.8-flash',
    ref: 'https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash',
    reasoningEffort: 'low',
  },
  'gemini-3.7-flash': {
    name: 'Gemini 3.7 Flash',
    modelCode: 'gemini-3.7-flash',
    ref: 'https://ai.google.dev/gemini-api/docs/models/gemini-3.7-flash',
    reasoningEffort: 'low',
  },
  'gemini-3.6-flash': {
    name: 'Gemini 3.6 Flash',
    modelCode: 'gemini-3.6-flash',
    ref: 'https://ai.google.dev/gemini-api/docs/models/gemini-3.6-flash',
    reasoningEffort: 'minimal',
  },
  'gemini-3.5-flash': {
    name: 'Gemini 3.5 Flash',
    modelCode: 'gemini-3.5-flash',
    ref: 'https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash',
    reasoningEffort: 'minimal',
  },
  'gemini-3.5-flash-lite': {
    name: 'Gemini 3.5 Flash-Lite',
    modelCode: 'gemini-3.5-flash-lite',
    ref: 'https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite',
    reasoningEffort: 'minimal',
  },
  'gemini-3.1-flash-lite': {
    name: 'Gemini 3.1 Flash-Lite',
    modelCode: 'gemini-3.1-flash-lite',
    ref: 'https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite',
    reasoningEffort: 'low',
  },
  'gemini-2.5-flash': {
    name: 'Gemini 2.5 Flash',
    modelCode: 'gemini-2.5-flash',
    ref: 'https://ai.google.dev/gemini-api/docs/models/gemini-2.5-flash',
    reasoningEffort: 'low',
  },
  'gemini-2.5-flash-lite': {
    name: 'Gemini 2.5 Flash-Lite',
    modelCode: 'gemini-2.5-flash-lite',
    ref: 'https://ai.google.dev/gemini-api/docs/models/gemini-2.5-flash-lite',
    reasoningEffort: 'low',
  },
} as const) satisfies AiModelConfigMap;
