<script lang="ts">
  import Item from '#lib/components/shared/content/Item.svelte';
  import Input from '#lib/components/shared/controls/Input.svelte';
  import Label from '#lib/components/shared/controls/Label.svelte';
  import { SYNC_DEVICE_NAME_MAX_LENGTH } from '#lib/configs/client.ts';
  import type { SyncPeer } from '#lib/models/sync.ts';
  import type { PeerConnectionStatus } from '#lib/models/peer.ts';
  import { tick } from 'svelte';
  import SyncDevices from './SyncDevices.svelte';
  import SyncOptions from './SyncOptions.svelte';

  interface Props {
    secret: string;
    deviceName: string;
    status: PeerConnectionStatus;
    peers: ReadonlyArray<SyncPeer>;
    link?: string;
    pullingPeerId?: string;
    canScanQrCode?: boolean;
    onDeviceNameChange?: (name: string) => void;
    onPull?: (peer: SyncPeer) => void;
    onJoinSecret?: (value: string) => void;
    onRenewSecret?: () => void;
    onEndSync?: () => void;
    onScanQrCode?: () => void;
  }

  let {
    secret,
    deviceName: storedDeviceName,
    status,
    peers,
    link,
    pullingPeerId,
    canScanQrCode = false,
    onDeviceNameChange,
    onPull,
    onJoinSecret,
    onRenewSecret,
    onEndSync,
    onScanQrCode,
  }: Props = $props();

  let deviceName = $derived(storedDeviceName);

  const hintClass = 'text-sm text-gray-600 dark:text-gray-400';

  async function commitDeviceName(): Promise<void> {
    if (deviceName !== storedDeviceName) {
      onDeviceNameChange?.(deviceName);
    }
    await tick();
    deviceName = storedDeviceName;
  }

  function handleDeviceNameKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      void commitDeviceName();
    }
  }

  function handleDeviceNameBlur(): void {
    void commitDeviceName();
  }
</script>

<Item>
  <Label label="Gerätename">
    <Input
      id="sync-device-name"
      bind:value={deviceName}
      maxlength={SYNC_DEVICE_NAME_MAX_LENGTH}
      onblur={handleDeviceNameBlur}
      onkeydown={handleDeviceNameKeydown}
    />
  </Label>
</Item>
<SyncDevices {status} {peers} {pullingPeerId} {onPull} />
<SyncOptions {secret} link={link ?? ''} {canScanQrCode} {onScanQrCode} {onJoinSecret} {onRenewSecret} {onEndSync} />
<Item>
  <p class={hintClass}>Auf iPhone/iPad die installierte App verwenden: Link öffnet sonst Safari.</p>
  <p class={hintClass}>Der Server sieht nur verschlüsselte Daten, IP-Adressen und Zeitpunkte.</p>
</Item>
