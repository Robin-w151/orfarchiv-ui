<script lang="ts">
  import Item from '#lib/components/shared/content/Item.svelte';
  import Button from '#lib/components/shared/controls/Button.svelte';
  import Input from '#lib/components/shared/controls/Input.svelte';
  import Label from '#lib/components/shared/controls/Label.svelte';
  import { SYNC_DEVICE_NAME_MAX_LENGTH } from '#lib/configs/client.ts';
  import type { SyncPeer } from '#lib/models/sync.ts';
  import type { PeerConnectionStatus } from '#lib/models/peer.ts';
  import { tick } from 'svelte';
  import SyncDevices from './SyncDevices.svelte';
  import SyncPairing from './SyncPairing.svelte';
  import { syncButtonClass, syncButtonGridClass } from './syncStyles.ts';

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
    onRenewSecret,
    onEndSync,
    onScanQrCode,
  }: Props = $props();

  let deviceName = $derived(storedDeviceName);

  const hintClass = 'text-sm text-gray-600 dark:text-gray-400';
  const dangerButtonClass = [
    'flex justify-center gap-1',
    'px-3 py-2 w-full',
    'text-white bg-red-700 hover:bg-red-600',
    'rounded-md hover:shadow-lg focus:shadow-lg transition',
    'focus:outline-(length:--oa-outline-width) outline-offset-2 outline-(--oa-outline-color-light)',
  ];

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
<Item>
  <SyncPairing {secret} link={link ?? ''} {canScanQrCode} {onScanQrCode} />
</Item>
<Item>
  <h3>Schlüssel verwalten</h3>
  <div class={syncButtonGridClass}>
    <Button class={syncButtonClass} onclick={() => onRenewSecret?.()}>Neuen Schlüssel erstellen</Button>
    <Button class={dangerButtonClass} customStyle onclick={() => onEndSync?.()}>Synchronisierung beenden</Button>
  </div>
</Item>
<Item>
  <p class={hintClass}>Der Server sieht nur verschlüsselte Daten, IP-Adressen und Zeitpunkte.</p>
</Item>
