<script lang="ts">
  import Item from '#lib/components/shared/content/Item.svelte';
  import Button from '#lib/components/shared/controls/Button.svelte';
  import ConicGradientSpinner from '#lib/components/shared/loading/ConicGradientSpinner.svelte';
  import {
    SyncErrorCode,
    SyncStatusType,
    SyncTransportType,
    type SyncPeer,
    type SyncStatus,
  } from '#lib/models/sync.ts';
  import { RELAY_MAX_PEERS_PER_ROOM } from '#common/relay/relay.constants.ts';

  interface Props {
    status: SyncStatus;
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
  const deviceClass = 'flex flex-wrap items-center gap-2 min-w-0';
  const pullButtonClass = 'w-max';

  function getStatusText(status: SyncStatus): string {
    switch (status.type) {
      case SyncStatusType.Connected:
        return 'Verbunden';
      case SyncStatusType.Connecting:
        return 'Verbinde…';
      case SyncStatusType.Offline:
        return 'Offline';
      case SyncStatusType.Disabled:
        return 'Nicht verbunden';
      case SyncStatusType.Error:
        return status.code === SyncErrorCode.RoomFull
          ? `Zu viele Geräte verbunden (maximal ${RELAY_MAX_PEERS_PER_ROOM})`
          : 'Diese Version wird vom Server nicht mehr unterstützt. Bitte die App aktualisieren.';
    }
  }

  function getTransportLabel(peer: SyncPeer): string {
    return peer.transport === SyncTransportType.Direct ? 'Direkt' : 'Relay';
  }
</script>

<Item noColumn>
  <span>Status</span>
  <span class="text-right" role="status">{statusText}</span>
</Item>
<Item>
  <h3>Online-Geräte</h3>
  <p class={hintClass}>Geräte sind nur sichtbar, solange dieser Bereich auf beiden Geräten geöffnet ist.</p>
</Item>
{#each peers as peer (peer.peerId)}
  <Item noColumn>
    <span class={deviceClass}>
      <span class="break-all">{peer.deviceName}</span>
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
  </Item>
{:else}
  <Item>
    <p class={hintClass}>
      Keine anderen Geräte gefunden. Öffne auf deinem anderen Gerät ebenfalls Einstellungen → Synchronisierung.
    </p>
  </Item>
{/each}
