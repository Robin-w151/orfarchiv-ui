import { browser } from '$app/env';
import { PUBLIC_SYNC_RELAY_URL, PUBLIC_SYNC_STUN_URL } from '$app/env/public';
import { SYNC_PEER_NAMESPACE } from '#lib/configs/client.ts';
import type { Peer } from '#lib/models/peer.ts';
import { SyncDeviceMetadata, type SyncPeer, type SyncSettings } from '#lib/models/sync.ts';
import { createPeerClient, type PeerClientConfig, type PeerClientEnvironment } from '#lib/services/peer/peerClient.ts';
import { comparePeerIds } from '#lib/services/peer/protocol/peerSession.ts';
import { getIceServers } from '#lib/services/peer/transport/webRtcTransport.ts';
import syncSettings from '#lib/stores/syncSettings.ts';
import { Option, Schema } from 'effect';
import { derived, type Readable } from 'svelte/store';

export interface SyncClientEnvironment extends Omit<
  PeerClientEnvironment<SyncDeviceMetadata>,
  'namespace' | 'config' | 'decodeMetadata'
> {
  readonly settings: Readable<SyncSettings>;
}

const decodeDeviceMetadata = Schema.decodeUnknownOption(SyncDeviceMetadata);

export function sortPeers(peers: Iterable<SyncPeer>) {
  return [...peers].toSorted(
    (a, b) => a.deviceName.localeCompare(b.deviceName, 'de') || comparePeerIds(a.peerId, b.peerId),
  );
}

function toSyncPeer({ metadata, ...peer }: Peer<SyncDeviceMetadata>): SyncPeer {
  return { ...peer, deviceName: metadata.deviceName };
}

function toPeerConfig({ secret, deviceName }: SyncSettings): PeerClientConfig<SyncDeviceMetadata> | undefined {
  return secret ? { secret, metadata: { deviceName } } : undefined;
}

export function createSyncClient({ settings, ...environment }: SyncClientEnvironment) {
  const client = createPeerClient<SyncDeviceMetadata>({
    ...environment,
    namespace: SYNC_PEER_NAMESPACE,
    config: derived(settings, toPeerConfig),
    decodeMetadata: (value) => Option.getOrUndefined(decodeDeviceMetadata(value)),
  });
  const peers: Readable<Array<SyncPeer>> = derived(client.peers, (list) => sortPeers(list.map(toSyncPeer)));

  return {
    acquire: client.acquire,
    send: client.send,
    status: client.status,
    peers,
    messages: client.messages,
    activity: client.activity,
  };
}

export type SyncClient = ReturnType<typeof createSyncClient>;

function createBrowserEnvironment(): SyncClientEnvironment {
  return {
    relayUrl: browser ? PUBLIC_SYNC_RELAY_URL : undefined,
    settings: syncSettings,
    createWebSocket: (url) => new WebSocket(url),
    isVisible: () => document.visibilityState === 'visible',
    isOnline: () => navigator.onLine,
    createPeerConnection:
      typeof RTCPeerConnection === 'function' ? (configuration) => new RTCPeerConnection(configuration) : undefined,
    iceServers: getIceServers(browser ? PUBLIC_SYNC_STUN_URL : undefined),
    subscribeConditions: (onChange) => {
      document.addEventListener('visibilitychange', onChange);
      window.addEventListener('online', onChange);
      window.addEventListener('offline', onChange);
      return () => {
        document.removeEventListener('visibilitychange', onChange);
        window.removeEventListener('online', onChange);
        window.removeEventListener('offline', onChange);
      };
    },
  };
}

const syncClient = createSyncClient(createBrowserEnvironment());

export default syncClient;
