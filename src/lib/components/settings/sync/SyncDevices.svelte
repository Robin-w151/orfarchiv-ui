<script lang="ts">
  import Item from '#lib/components/shared/content/Item.svelte';
  import Button from '#lib/components/shared/controls/Button.svelte';
  import ConicGradientSpinner from '#lib/components/shared/loading/ConicGradientSpinner.svelte';
  import { type SyncPeer } from '#lib/models/sync.ts';
  import {
    PeerConnectionErrorCode,
    PeerConnectionStatusType,
    PeerTransportType,
    type PeerConnectionStatus,
  } from '#lib/models/peer.ts';
  import { RELAY_MAX_PEERS_PER_ROOM } from '#common/relay/relay.constants.ts';

  interface Props {
    status: PeerConnectionStatus;
    peers: ReadonlyArray<SyncPeer>;
    pullingPeerId?: string;
    onPull?: (peer: SyncPeer) => void;
  }

  let { status, peers, pullingPeerId, onPull }: Props = $props();

  const statusText = $derived(getStatusText(status));
  const isPulling = $derived(pullingPeerId !== undefined);

  const hintClass = 'text-sm text-gray-600 dark:text-gray-400';
  const badgeClass = [
    'px-2 py-0.5',
    'text-xs text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-gray-800',
    'border border-blue-200 dark:border-gray-700 rounded-full',
  ];
  const statusClass = 'flex items-start gap-2 text-right';
  const dotWrapperClass = 'flex items-center shrink-0 h-lh';
  const dotClass = 'size-2.5 rounded-full';
  const deviceListClass = 'flex flex-col divide-y divide-gray-200 dark:divide-gray-700';
  const deviceItemClass = 'flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0';
  const deviceClass = 'flex flex-wrap items-center gap-2 min-w-0';
  const pullButtonClass = 'w-max';

  function getStatusText(status: PeerConnectionStatus): string {
    switch (status.type) {
      case PeerConnectionStatusType.Connected:
        return 'Verbunden';
      case PeerConnectionStatusType.Connecting:
        return 'Verbinde…';
      case PeerConnectionStatusType.Offline:
        return 'Offline';
      case PeerConnectionStatusType.Disabled:
        return 'Nicht verbunden';
      case PeerConnectionStatusType.Error:
        return status.code === PeerConnectionErrorCode.RoomFull
          ? `Zu viele Geräte verbunden (maximal ${RELAY_MAX_PEERS_PER_ROOM})`
          : 'Diese Version wird vom Server nicht mehr unterstützt. Bitte die App aktualisieren.';
    }
  }

  function getStatusDotClass(status: PeerConnectionStatus): string {
    switch (status.type) {
      case PeerConnectionStatusType.Connected:
        return 'bg-green-600 dark:bg-green-500';
      case PeerConnectionStatusType.Connecting:
        return 'bg-amber-500 dark:bg-amber-400';
      case PeerConnectionStatusType.Offline:
      case PeerConnectionStatusType.Disabled:
        return 'bg-gray-400 dark:bg-gray-500';
      case PeerConnectionStatusType.Error:
        return 'bg-red-600 dark:bg-red-500';
    }
  }

  function getTransportLabel(peer: SyncPeer): string {
    return peer.transport === PeerTransportType.Direct ? 'Direkt' : 'Relay';
  }
</script>

<Item noColumn>
  <span>Status</span>
  <span class={statusClass}>
    <span class={dotWrapperClass} aria-hidden="true">
      <span class={[dotClass, getStatusDotClass(status)]}></span>
    </span>
    <span role="status">{statusText}</span>
  </span>
</Item>
<Item>
  <h3>Online-Geräte</h3>
  <p class={hintClass}>Geräte sind nur sichtbar, solange dieser Bereich auf beiden Geräten geöffnet ist.</p>
  {#if peers.length > 0}
    <ul class={deviceListClass}>
      {#each peers as peer (peer.peerId)}
        <li class={deviceItemClass}>
          <span class={deviceClass}>
            <span class="wrap-anywhere">{peer.deviceName}</span>
            <span class={badgeClass}>{getTransportLabel(peer)}</span>
          </span>
          <Button
            class={pullButtonClass}
            size="small"
            btnType="secondary"
            ariaLabel="Lesezeichen von {peer.deviceName} abrufen"
            disabled={isPulling}
            onclick={() => onPull?.(peer)}
          >
            {#if pullingPeerId === peer.peerId}
              <ConicGradientSpinner class="size-5!" />
            {/if}
            <span>Lesezeichen abrufen</span>
          </Button>
        </li>
      {/each}
    </ul>
  {:else}
    <p class={hintClass}>
      Keine anderen Geräte gefunden. Öffne auf deinem anderen Gerät ebenfalls Einstellungen → Synchronisierung.
    </p>
  {/if}
</Item>
