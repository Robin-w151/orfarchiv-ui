import type { SyncPeer } from '#lib/models/sync.ts';
import syncClient from '#lib/services/sync/syncClient.ts';
import type { Readable } from 'svelte/store';

const syncPeers: Readable<Array<SyncPeer>> = { subscribe: syncClient.peers.subscribe };

export default syncPeers;
