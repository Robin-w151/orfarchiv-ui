import type { SyncStatus } from '#lib/models/sync.ts';
import syncClient from '#lib/services/sync/syncClient.ts';
import type { Readable } from 'svelte/store';

const syncStatus: Readable<SyncStatus> = { subscribe: syncClient.status.subscribe };

export default syncStatus;
