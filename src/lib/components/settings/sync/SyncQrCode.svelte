<script lang="ts">
  import Modal from '#lib/components/shared/content/Modal.svelte';
  import { createQrCode } from '#lib/utils/qr.ts';

  interface Props {
    link: string;
    onClose?: () => void;
  }

  let { link, onClose }: Props = $props();

  const qrCode = $derived(createQrCode(link));

  const modalClass = 'w-full sm:w-lg';
  const contentClass = 'flex flex-col items-center gap-4 text-gray-800 dark:text-gray-300';
  const headerClass = 'text-xl';
  const qrClass = 'size-64 sm:size-80 rounded-md';
</script>

<Modal class={modalClass} label="QR-Code" {onClose}>
  <div class={contentClass}>
    <h2 class={headerClass}>QR-Code</h2>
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
  </div>
</Modal>
