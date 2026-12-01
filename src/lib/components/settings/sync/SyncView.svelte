<script lang="ts">
  import Item from '#lib/components/shared/content/Item.svelte';
  import Section from '#lib/components/shared/content/Section.svelte';
  import SectionList from '#lib/components/shared/content/SectionList.svelte';
  import Button from '#lib/components/shared/controls/Button.svelte';
  import Input from '#lib/components/shared/controls/Input.svelte';
  import Label from '#lib/components/shared/controls/Label.svelte';
  import { SYNC_DEVICE_NAME_MAX_LENGTH } from '#lib/configs/client.ts';
  import type { SyncPeer, SyncSettings, SyncStatus } from '#lib/models/sync.ts';
  import { tick } from 'svelte';
  import SyncDevices from './SyncDevices.svelte';
  import SyncPairing from './SyncPairing.svelte';
  import SyncSetup from './SyncSetup.svelte';
  import { syncButtonGridClass, syncPrimaryButtonClass } from './syncStyles.ts';

  interface Props {
    settings: SyncSettings;
    status: SyncStatus;
    peers: ReadonlyArray<SyncPeer>;
    link?: string;
    pullingPeerId?: string;
    canScanQrCode?: boolean;
    onCreateSecret?: () => void;
    onJoinSecret?: (value: string) => boolean;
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
    onDeviceNameChange,
    onPull,
    onRenewSecret,
    onEndSync,
    onScanQrCode,
  }: Props = $props();

  let deviceName = $derived(settings.deviceName);

  const hintClass = 'text-sm text-gray-600 dark:text-gray-400';
  const dangerButtonClass = [
    'flex justify-center gap-1',
    'px-3 py-2 w-full',
    'border border-transparent',
    'text-white bg-red-700 hover:bg-red-600',
    'rounded-md hover:shadow-lg focus:shadow-lg transition',
    'focus:outline-(length:--oa-outline-width) outline-offset-2 outline-(--oa-outline-color-light)',
  ];

  async function commitDeviceName(): Promise<void> {
    if (deviceName !== settings.deviceName) {
      onDeviceNameChange?.(deviceName);
    }
    await tick();
    deviceName = settings.deviceName;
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

<Section title="Synchronisierung">
  <SectionList>
    {#if settings.secret}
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
        <SyncPairing secret={settings.secret} link={link ?? ''} {canScanQrCode} {onScanQrCode} />
      </Item>
      <Item>
        <h3>Schlüssel verwalten</h3>
        <div class={syncButtonGridClass}>
          <Button class={syncPrimaryButtonClass} onclick={() => onRenewSecret?.()}>Neuen Schlüssel erstellen</Button>
          <Button class={dangerButtonClass} customStyle onclick={() => onEndSync?.()}>Synchronisierung beenden</Button>
        </div>
      </Item>
      <Item>
        <p class={hintClass}>Der Server sieht nur verschlüsselte Daten, IP-Adressen und Zeitpunkte.</p>
      </Item>
    {:else}
      <SyncSetup {canScanQrCode} {onCreateSecret} {onJoinSecret} {onScanQrCode} />
    {/if}
  </SectionList>
</Section>
