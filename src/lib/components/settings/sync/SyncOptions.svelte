<script lang="ts">
  import Item from '#lib/components/shared/content/Item.svelte';
  import Popover from '#lib/components/shared/content/Popover.svelte';
  import PopoverContent from '#lib/components/shared/content/PopoverContent.svelte';
  import Button from '#lib/components/shared/controls/Button.svelte';
  import { NOTIFICATION_COPY_LINK_TIMEOUT } from '#lib/configs/client.ts';
  import notifications from '#lib/stores/notifications.ts';
  import { logger } from '#lib/utils/logger.ts';
  import { defaultMenuClass, defaultMenuItemClass } from '#lib/utils/styles.ts';
  import { isClipboardAvailable, isWebShareAvailable } from '#lib/utils/support.ts';
  import {
    ArrowPath,
    Camera,
    ClipboardDocument,
    EllipsisVertical,
    Key,
    QrCode,
    Share,
    XCircle,
  } from '@steeze-ui/heroicons';
  import { Icon } from '@steeze-ui/svelte-icon';
  import SyncJoinModal from './SyncJoinModal.svelte';
  import SyncQrCode from './SyncQrCode.svelte';

  interface Props {
    secret: string;
    link: string;
    canScanQrCode?: boolean;
    onScanQrCode?: () => void;
    onJoinSecret?: (value: string) => void;
    onRenewSecret?: () => void;
    onEndSync?: () => void;
  }

  let { secret, link, canScanQrCode = false, onScanQrCode, onJoinSecret, onRenewSecret, onEndSync }: Props = $props();

  let showQrCode = $state(false);
  let showJoinModal = $state(false);

  let shareData = $derived({ title: 'ORF Archiv Synchronisierung', url: link });
  let showShareButton = $derived(isWebShareAvailable(shareData));
  let showCopyButton = $derived(isClipboardAvailable());

  const dangerMenuItemClass = `
    flex gap-2
    p-2
    text-red-700 hover:text-red-600 focus:text-red-600 hover:bg-gray-100 focus:bg-gray-100
    dark:text-red-500 dark:hover:text-red-400 dark:focus:text-red-400 dark:hover:bg-gray-800 dark:focus:bg-gray-800
    focus:outline-hidden
    rounded-lg cursor-pointer
    transition
  `;

  async function handleShareLinkClick(onClose: () => void) {
    onClose();
    try {
      await navigator.share(shareData);
    } catch (error) {
      if ((error as Error)?.name !== 'AbortError') {
        logger.warn(error);
      }
    }
  }

  async function handleCopyLinkClick(onClose: () => void) {
    onClose();
    try {
      await navigator.clipboard.writeText(link);
      notifications.notify('Link kopiert', 'Der Synchronisierungslink wurde in die Zwischenablage kopiert.', {
        forceAppNotification: true,
        timeoutInMs: NOTIFICATION_COPY_LINK_TIMEOUT,
      });
    } catch (error) {
      logger.warn(error);
      notifications.notify('Kopieren fehlgeschlagen', 'Die Zwischenablage ist nicht verfügbar.', {
        forceAppNotification: true,
        timeoutInMs: NOTIFICATION_COPY_LINK_TIMEOUT,
      });
    }
  }

  function handleConnectDeviceClick(onClose: () => void) {
    onClose();
    showQrCode = true;
  }

  function handleQrCodeClose() {
    showQrCode = false;
  }

  function handleScanQrCodeClick(onClose: () => void) {
    onClose();
    onScanQrCode?.();
  }

  function handleEnterSecretClick(onClose: () => void) {
    onClose();
    showJoinModal = true;
  }

  function handleJoinSubmit(value: string) {
    showJoinModal = false;
    onJoinSecret?.(value);
  }

  function handleJoinModalClose() {
    showJoinModal = false;
  }

  function handleRenewSecretClick(onClose: () => void) {
    onClose();
    onRenewSecret?.();
  }

  function handleEndSyncClick(onClose: () => void) {
    onClose();
    onEndSync?.();
  }
</script>

<Item noColumn>
  <span>Geräte & Schlüssel</span>
  <Popover btnType="secondary" iconOnly title="Synchronisierungsoptionen" placement="bottom-end" appendTo="body">
    {#snippet buttonContent()}
      <Icon src={EllipsisVertical} theme="outlined" class="size-6" />
    {/snippet}
    {#snippet popoverContent({ onClose, transformOrigin })}
      <PopoverContent class={defaultMenuClass} {transformOrigin}>
        {#if showShareButton}
          <Button class={defaultMenuItemClass} customStyle onclick={() => handleShareLinkClick(onClose)}>
            <Icon src={Share} theme="outlined" class="size-6" />
            <span>Link teilen</span>
          </Button>
        {/if}
        {#if showCopyButton}
          <Button class={defaultMenuItemClass} customStyle onclick={() => handleCopyLinkClick(onClose)}>
            <Icon src={ClipboardDocument} theme="outlined" class="size-6" />
            <span>Link kopieren</span>
          </Button>
        {/if}
        <Button class={defaultMenuItemClass} customStyle onclick={() => handleConnectDeviceClick(onClose)}>
          <Icon src={QrCode} theme="outlined" class="size-6" />
          <span>Gerät verbinden</span>
        </Button>
        {#if canScanQrCode}
          <Button class={defaultMenuItemClass} customStyle onclick={() => handleScanQrCodeClick(onClose)}>
            <Icon src={Camera} theme="outlined" class="size-6" />
            <span>QR-Code scannen</span>
          </Button>
        {/if}
        <Button class={defaultMenuItemClass} customStyle onclick={() => handleEnterSecretClick(onClose)}>
          <Icon src={Key} theme="outlined" class="size-6" />
          <span>Anderen Schlüssel eingeben</span>
        </Button>
        <Button class={defaultMenuItemClass} customStyle onclick={() => handleRenewSecretClick(onClose)}>
          <Icon src={ArrowPath} theme="outlined" class="size-6" />
          <span>Neuen Schlüssel erstellen</span>
        </Button>
        <Button class={dangerMenuItemClass} customStyle onclick={() => handleEndSyncClick(onClose)}>
          <Icon src={XCircle} theme="outlined" class="size-6" />
          <span>Synchronisierung beenden</span>
        </Button>
      </PopoverContent>
    {/snippet}
  </Popover>
  {#if showQrCode}
    <SyncQrCode {link} {secret} onClose={handleQrCodeClose} />
  {/if}
  {#if showJoinModal}
    <SyncJoinModal onSubmit={handleJoinSubmit} onClose={handleJoinModalClose} />
  {/if}
</Item>
