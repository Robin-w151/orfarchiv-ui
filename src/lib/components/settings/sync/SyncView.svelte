<script lang="ts">
  import Section from '#lib/components/shared/content/Section.svelte';
  import SectionList from '#lib/components/shared/content/SectionList.svelte';
  import type { SyncPeer, SyncSettings } from '#lib/models/sync.ts';
  import type { PeerConnectionStatus } from '#lib/models/peer.ts';
  import SyncActive from './SyncActive.svelte';
  import SyncSetup from './SyncSetup.svelte';

  interface Props {
    settings: SyncSettings;
    status: PeerConnectionStatus;
    peers: ReadonlyArray<SyncPeer>;
    link?: string;
    pullingPeerId?: string;
    canScanQrCode?: boolean;
    onCreateSecret?: () => void;
    onJoinSecret?: (value: string) => void;
    onSwitchSecret?: (value: string) => void;
    onDeviceNameChange?: (name: string) => void;
    onPull?: (peer: SyncPeer) => void;
    onRenewSecret?: () => void;
    onEndSync?: () => void;
    onScanQrCode?: () => void;
  }

  let {
    settings,
    status,
    peers,
    link,
    pullingPeerId,
    canScanQrCode = false,
    onCreateSecret,
    onJoinSecret,
    onSwitchSecret,
    onDeviceNameChange,
    onPull,
    onRenewSecret,
    onEndSync,
    onScanQrCode,
  }: Props = $props();
</script>

<Section title="Synchronisierung">
  <SectionList>
    {#if settings.secret}
      <SyncActive
        secret={settings.secret}
        deviceName={settings.deviceName}
        {status}
        {peers}
        {link}
        {pullingPeerId}
        {canScanQrCode}
        {onDeviceNameChange}
        {onPull}
        onJoinSecret={onSwitchSecret}
        {onRenewSecret}
        {onEndSync}
        {onScanQrCode}
      />
    {:else}
      <SyncSetup {canScanQrCode} {onCreateSecret} {onJoinSecret} {onScanQrCode} />
    {/if}
  </SectionList>
</Section>
