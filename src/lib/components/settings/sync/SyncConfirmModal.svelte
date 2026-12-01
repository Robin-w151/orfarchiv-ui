<script lang="ts">
  import Modal from '#lib/components/shared/content/Modal.svelte';
  import Button from '#lib/components/shared/controls/Button.svelte';

  interface Props {
    title: string;
    message: string;
    confirmLabel?: string;
    onConfirm?: () => void;
    onCancel?: () => void;
  }

  let { title, message, confirmLabel = 'Ja', onConfirm, onCancel }: Props = $props();

  const modalClass = 'w-full sm:w-lg';
  const contentClass = 'flex flex-col gap-4 text-gray-800 dark:text-gray-300';
  const actionsClass = 'flex flex-wrap justify-end gap-2';
</script>

<Modal class={modalClass} label={title} onClose={onCancel}>
  <div class={contentClass}>
    <h2 class="text-xl">{title}</h2>
    <p>{message}</p>
    <div class={actionsClass}>
      <Button btnType="secondary" onclick={() => onCancel?.()}>Abbrechen</Button>
      <Button onclick={() => onConfirm?.()}>{confirmLabel}</Button>
    </div>
  </div>
</Modal>
