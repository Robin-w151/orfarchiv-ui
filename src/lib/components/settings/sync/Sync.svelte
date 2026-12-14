<script lang="ts">
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { NOTIFICATION_SYNC_TIMEOUT } from '#lib/configs/client.ts';
  import { BookmarkPullErrorReason } from '#lib/errors/errors.ts';
  import type { SyncPeer } from '#lib/models/sync.ts';
  import bookmarkSync from '#lib/services/sync/bookmarks/bookmarkSyncService.ts';
  import type { BookmarkPullResult } from '#lib/services/sync/bookmarks/bookmarkSync.ts';
  import syncClient from '#lib/services/sync/syncClient.ts';
  import { createSyncLink, parseSyncFragment, SyncFragmentType } from '#lib/services/sync/syncLink.ts';
  import notifications from '#lib/stores/notifications.ts';
  import syncPeers from '#lib/stores/syncPeers.ts';
  import syncSettings from '#lib/stores/syncSettings.ts';
  import syncStatus from '#lib/stores/syncStatus.ts';
  import { Cause, Effect, Exit, Option } from 'effect';
  import { onMount } from 'svelte';
  import SyncConfirmModal from './SyncConfirmModal.svelte';
  import SyncQrScanner from './SyncQrScanner.svelte';
  import SyncView from './SyncView.svelte';

  type Confirmation =
    { readonly type: 'Join'; readonly secret: string } | { readonly type: 'Renew' } | { readonly type: 'End' };

  const notificationOptions = { forceAppNotification: true, timeoutInMs: NOTIFICATION_SYNC_TIMEOUT };

  let origin = $state('');
  let pullingPeerId = $state<string>();
  let confirmation = $state<Confirmation>();
  let canScanQrCode = $state(false);
  let showQrScanner = $state(false);

  const syncEnabled = $derived(!!$syncSettings.secret);
  const link = $derived($syncSettings.secret && origin ? createSyncLink(origin, $syncSettings.secret) : undefined);

  $effect(() => {
    if (!syncEnabled) {
      return;
    }
    return syncClient.acquire();
  });

  onMount(() => {
    origin = location.origin;
    handleFragment();
    void detectCamera();
  });

  async function detectCamera(): Promise<void> {
    try {
      const devices = (await navigator.mediaDevices?.enumerateDevices?.()) ?? [];
      canScanQrCode =
        typeof navigator.mediaDevices?.getUserMedia === 'function' &&
        devices.some((device) => device.kind === 'videoinput');
    } catch {
      canScanQrCode = false;
    }
  }

  function handleFragment(): void {
    const fragment = parseSyncFragment(location.hash);
    if (fragment.type === SyncFragmentType.None) {
      return;
    }
    void removeFragment();

    if (fragment.type === SyncFragmentType.Invalid) {
      notifications.notify(
        'Ungültiger Link',
        'Der Synchronisierungslink enthält keinen gültigen Schlüssel.',
        notificationOptions,
      );
    } else {
      requestJoin(fragment.secret);
    }
  }

  function requestJoin(secret: string): void {
    if (secret === $syncSettings.secret) {
      notifications.notify(
        'Bereits verbunden',
        'Dieses Gerät verwendet diesen Schlüssel bereits.',
        notificationOptions,
      );
    } else {
      confirmation = { type: 'Join', secret };
    }
  }

  function handleScanQrCode(): void {
    showQrScanner = true;
  }

  function handleQrScan(secret: string): void {
    showQrScanner = false;
    requestJoin(secret);
  }

  function handleQrScannerClose(): void {
    showQrScanner = false;
  }

  async function removeFragment(): Promise<void> {
    await goto(resolve('/settings'), { replace: true, shallow: true });
  }

  function handleCreateSecret(): void {
    syncSettings.generateSecret();
  }

  function handleJoinSecret(value: string): void {
    syncSettings.setSecret(value);
  }

  function handleSwitchSecret(value: string) {
    requestJoin(value.trim().toLowerCase());
  }

  function handleDeviceNameChange(name: string): void {
    syncSettings.setDeviceName(name);
  }

  async function handlePull(peer: SyncPeer): Promise<void> {
    if (pullingPeerId) {
      return;
    }

    pullingPeerId = peer.peerId;
    const exit = await Effect.runPromiseExit(bookmarkSync.pullBookmarks(peer.peerId));
    pullingPeerId = undefined;

    if (Exit.isSuccess(exit)) {
      notifications.notify('Lesezeichen abgerufen', getPullResultText(exit.value), notificationOptions);
    } else {
      const reason = Option.getOrUndefined(Cause.findErrorOption(exit.cause))?.reason;
      notifications.notify('Abrufen fehlgeschlagen', getPullErrorText(peer, reason), notificationOptions);
    }
  }

  function getPullResultText({ added, markedViewed, skippedInvalid }: BookmarkPullResult): string {
    const parts = [
      added > 0 && `${added} hinzugefügt`,
      markedViewed > 0 && `${markedViewed} als gelesen markiert`,
      skippedInvalid > 0 && `${skippedInvalid} ungültig übersprungen`,
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(', ') : 'Bereits aktuell';
  }

  function getPullErrorText(peer: SyncPeer, reason?: BookmarkPullErrorReason): string {
    switch (reason) {
      case BookmarkPullErrorReason.Timeout:
        return `${peer.deviceName} hat nicht rechtzeitig geantwortet.`;
      case BookmarkPullErrorReason.PeerLeft:
        return `${peer.deviceName} ist nicht mehr verbunden.`;
      case BookmarkPullErrorReason.MergeFailed:
        return 'Die Lesezeichen konnten nicht gespeichert werden.';
      default:
        return 'Die Übertragung ist fehlgeschlagen.';
    }
  }

  function handleRenewSecret(): void {
    confirmation = { type: 'Renew' };
  }

  function handleEndSync(): void {
    confirmation = { type: 'End' };
  }

  function handleConfirmJoin(secret: string): void {
    confirmation = undefined;
    syncSettings.setSecret(secret);
  }

  function handleConfirmRenew(): void {
    confirmation = undefined;
    syncSettings.generateSecret();
  }

  function handleConfirmEnd(): void {
    confirmation = undefined;
    syncSettings.clearSecret();
  }

  function handleCancel(): void {
    confirmation = undefined;
  }
</script>

<svelte:window onhashchange={handleFragment} />

<SyncView
  settings={$syncSettings}
  status={$syncStatus}
  peers={$syncPeers}
  {link}
  {pullingPeerId}
  {canScanQrCode}
  onCreateSecret={handleCreateSecret}
  onJoinSecret={handleJoinSecret}
  onSwitchSecret={handleSwitchSecret}
  onDeviceNameChange={handleDeviceNameChange}
  onPull={handlePull}
  onRenewSecret={handleRenewSecret}
  onEndSync={handleEndSync}
  onScanQrCode={handleScanQrCode}
/>

{#if showQrScanner}
  <SyncQrScanner onScan={handleQrScan} onClose={handleQrScannerClose} />
{/if}

{#if confirmation?.type === 'Join'}
  {@const secret = confirmation.secret}
  <SyncConfirmModal
    title="Mit diesem Schlüssel synchronisieren?"
    message={$syncSettings.secret
      ? 'Dieses Gerät verlässt dabei seine aktuelle Synchronisierungsgruppe. Deine Lesezeichen bleiben erhalten.'
      : 'Dieses Gerät wird mit den Geräten verbunden, die diesen Schlüssel verwenden. Deine Lesezeichen bleiben erhalten.'}
    onConfirm={() => handleConfirmJoin(secret)}
    onCancel={handleCancel}
  />
{:else if confirmation?.type === 'Renew'}
  <SyncConfirmModal
    title="Neuen Schlüssel erstellen?"
    message="Andere Geräte müssen neu verbunden werden."
    onConfirm={handleConfirmRenew}
    onCancel={handleCancel}
  />
{:else if confirmation?.type === 'End'}
  <SyncConfirmModal
    title="Synchronisierung beenden?"
    message="Der Schlüssel wird von diesem Gerät entfernt. Deine Lesezeichen bleiben erhalten."
    onConfirm={handleConfirmEnd}
    onCancel={handleCancel}
  />
{/if}
