<script lang="ts">
  import Modal from '#lib/components/shared/content/Modal.svelte';
  import SyncJoinForm from './SyncJoinForm.svelte';

  interface Props {
    onSubmit?: (value: string) => void;
    onClose?: () => void;
  }

  let { onSubmit, onClose }: Props = $props();

  const title = 'Anderen Schlüssel eingeben';
  const modalClass = 'w-full sm:w-lg';
  const contentClass = 'flex flex-col gap-4 text-gray-800 dark:text-gray-300';
</script>

<Modal class={modalClass} label={title} {onClose}>
  <div class={contentClass}>
    <h2 class="text-xl">{title}</h2>
    <SyncJoinForm alignSubmitEnd {onSubmit} />
  </div>
</Modal>
