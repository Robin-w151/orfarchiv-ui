<script lang="ts">
  import Modal from '#lib/components/shared/content/Modal.svelte';
  import Button from '#lib/components/shared/controls/Button.svelte';
  import { NOTIFICATION_COPY_LINK_TIMEOUT } from '#lib/configs/client.ts';
  import { logger } from '#lib/utils/logger.ts';
  import { createQrCode } from '#lib/utils/qr.ts';
  import { ClipboardDocument } from '@steeze-ui/heroicons';
  import { Icon } from '@steeze-ui/svelte-icon';
  import { onDestroy } from 'svelte';

  interface Props {
    link: string;
    secret: string;
    onClose?: () => void;
  }

  let { link, secret, onClose }: Props = $props();

  const qrCode = $derived(createQrCode(link));

  let copyStatus = $state('');
  let copyStatusTimeout: ReturnType<typeof setTimeout> | undefined;

  const title = 'Gerät verbinden';
  const modalClass = 'w-full sm:w-lg';
  const contentClass = 'flex flex-col items-center gap-4 text-gray-800 dark:text-gray-300';
  const headerClass = 'text-xl';
  const qrClass = 'size-64 sm:size-80 rounded-md';
  const dividerClass = 'flex items-center gap-3 w-full text-sm text-gray-600 dark:text-gray-400';
  const dividerLineClass = 'flex-1 h-0.5 bg-gray-200 dark:bg-gray-700';
  const secretWrapperClass = 'flex flex-col gap-1 w-full';
  const secretClass = [
    'flex items-center flex-1 min-w-0 min-h-10',
    'px-3 py-2',
    'font-mono text-sm break-all',
    'bg-gray-100 dark:bg-gray-800 rounded-md',
  ];
  const copyStatusClass = 'min-h-5 text-sm text-gray-600 dark:text-gray-400';

  onDestroy(() => {
    clearTimeout(copyStatusTimeout);
  });

  async function handleCopySecretClick() {
    try {
      await navigator.clipboard.writeText(secret);
      showCopyStatus('Schlüssel kopiert');
    } catch (error) {
      logger.warn(error);
      showCopyStatus('Kopieren fehlgeschlagen');
    }
  }

  function showCopyStatus(message: string) {
    clearTimeout(copyStatusTimeout);
    copyStatus = message;
    copyStatusTimeout = setTimeout(() => {
      copyStatus = '';
    }, NOTIFICATION_COPY_LINK_TIMEOUT);
  }
</script>

<Modal class={modalClass} label={title} {onClose}>
  <div class={contentClass}>
    <h2 class={headerClass}>{title}</h2>
    <svg
      class={qrClass}
      viewBox="0 0 {qrCode.size} {qrCode.size}"
      shape-rendering="crispEdges"
      role="img"
      aria-label="QR-Code mit dem Synchronisierungslink"
      data-testid="sync-qr-code"
    >
      <rect width={qrCode.size} height={qrCode.size} fill="#ffffff" />
      <path d={qrCode.path} fill="#000000" />
    </svg>
    <p>Mit dem anderen Gerät scannen</p>
    <div class={dividerClass}>
      <span class={dividerLineClass}></span>
      <span>oder</span>
      <span class={dividerLineClass}></span>
    </div>
    <div class={secretWrapperClass}>
      <span>Schlüssel manuell eingeben</span>
      <div class="flex items-center gap-2">
        <code class={secretClass} data-testid="sync-secret">{secret}</code>
        <Button btnType="secondary" iconOnly title="Schlüssel kopieren" onclick={handleCopySecretClick}>
          <Icon src={ClipboardDocument} theme="outlined" class="size-6" />
        </Button>
      </div>
      <p class={copyStatusClass} role="status">{copyStatus}</p>
    </div>
  </div>
</Modal>
