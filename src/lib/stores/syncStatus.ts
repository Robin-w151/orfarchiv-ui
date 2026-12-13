import type { PeerConnectionStatus } from '#lib/models/peer.ts';
import syncClient from '#lib/services/sync/syncClient.ts';
import type { Readable } from 'svelte/store';

const syncStatus: Readable<PeerConnectionStatus> = { subscribe: syncClient.status.subscribe };

export default syncStatus;
