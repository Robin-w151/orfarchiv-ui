<script lang="ts">
  import Button from '#lib/components/shared/controls/Button.svelte';
  import { NOTIFICATION_COPY_LINK_TIMEOUT } from '#lib/configs/client.ts';
  import notifications from '#lib/stores/notifications.ts';
  import { logger } from '#lib/utils/logger.ts';
  import { Camera, ClipboardDocument, Eye, EyeSlash, QrCode, Share } from '@steeze-ui/heroicons';
  import { Icon } from '@steeze-ui/svelte-icon';
  import SyncQrCode from './SyncQrCode.svelte';
  import { syncButtonGridClass, syncPrimaryButtonClass, syncSecondaryButtonClass } from './syncStyles.ts';

  interface Props {
    secret: string;
    link: string;
    canScanQrCode?: boolean;
    onScanQrCode?: () => void;
  }

  let { secret, link, canScanQrCode = false, onScanQrCode }: Props = $props();

  let showSecret = $state(false);
  let showQrCode = $state(false);

  const hintClass = 'text-sm text-gray-600 dark:text-gray-400';
  const secretClass = [
    'flex-1 min-w-0',
    'px-3 py-2',
    'font-mono text-sm break-all',
    'bg-gray-100 dark:bg-gray-800 rounded-md',
  ];

  async function handleShareLinkClick(): Promise<void> {
    const shareData = { title: 'ORF Archiv Synchronisierung', url: link };
    if (navigator.share && (navigator.canShare?.(shareData) ?? true)) {
      try {
        await navigator.share(shareData);
        return;
      } catch (error) {
        if ((error as Error)?.name === 'AbortError') {
          return;
        }
        logger.warn(error);
      }
    }

    await copyToClipboard(link, 'Link kopiert', 'Der Synchronisierungslink wurde in die Zwischenablage kopiert.');
  }

  function handleShowQrCodeClick(): void {
    showQrCode = true;
  }

  function handleQrCodeClose(): void {
    showQrCode = false;
  }

  function handleToggleSecretClick(): void {
    showSecret = !showSecret;
  }

  async function handleCopySecretClick(): Promise<void> {
    await copyToClipboard(secret, 'Schlüssel kopiert', 'Der Schlüssel wurde in die Zwischenablage kopiert.');
  }

  async function copyToClipboard(text: string, title: string, message: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      notifications.notify(title, message, {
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
</script>

<h3>Gerät hinzufügen</h3>
<div class={syncButtonGridClass}>
  <Button class={syncPrimaryButtonClass} onclick={handleShareLinkClick}>
    <Icon src={Share} theme="outlined" class="size-6" />
    <span>Link teilen</span>
  </Button>
  <Button class={syncSecondaryButtonClass} btnType="secondary" onclick={handleShowQrCodeClick}>
    <Icon src={QrCode} theme="outlined" class="size-6" />
    <span>QR-Code anzeigen</span>
  </Button>
  {#if canScanQrCode}
    <Button class={syncSecondaryButtonClass} btnType="secondary" onclick={() => onScanQrCode?.()}>
      <Icon src={Camera} theme="outlined" class="size-6" />
      <span>QR-Code scannen</span>
    </Button>
  {/if}
  <Button class={syncSecondaryButtonClass} btnType="secondary" onclick={handleToggleSecretClick}>
    <Icon src={showSecret ? EyeSlash : Eye} theme="outlined" class="size-6" />
    <span>{showSecret ? 'Schlüssel verbergen' : 'Schlüssel anzeigen'}</span>
  </Button>
</div>
<p class={hintClass}>Auf iPhone/iPad die installierte App verwenden: Link öffnet sonst Safari.</p>
{#if showSecret}
  <div class="flex items-center gap-2">
    <code class={secretClass} data-testid="sync-secret">{secret}</code>
    <Button btnType="secondary" iconOnly round title="Schlüssel kopieren" onclick={handleCopySecretClick}>
      <Icon src={ClipboardDocument} theme="outlined" class="size-6" />
    </Button>
  </div>
{/if}
{#if showQrCode}
  <SyncQrCode {link} onClose={handleQrCodeClose} />
{/if}
