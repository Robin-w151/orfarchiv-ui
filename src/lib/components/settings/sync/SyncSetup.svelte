<script lang="ts">
  import Item from '#lib/components/shared/content/Item.svelte';
  import Button from '#lib/components/shared/controls/Button.svelte';
  import { Camera } from '@steeze-ui/heroicons';
  import { Icon } from '@steeze-ui/svelte-icon';
  import SyncJoinForm from './SyncJoinForm.svelte';
  import { syncButtonGridClass, syncButtonClass } from './syncStyles.ts';

  interface Props {
    canScanQrCode?: boolean;
    onCreateSecret?: () => void;
    onJoinSecret?: (value: string) => void;
    onScanQrCode?: () => void;
  }

  let { canScanQrCode = false, onCreateSecret, onJoinSecret, onScanQrCode }: Props = $props();

  let showJoinForm = $state(false);
  let joinSecretValue = $state('');

  function handleCreateClick(): void {
    onCreateSecret?.();
  }

  function handleShowJoinFormClick(): void {
    showJoinForm = !showJoinForm;
  }

  function handleJoinSubmit(value: string) {
    onJoinSecret?.(value);
  }
</script>

<Item>
  <p>Synchronisiere Lesezeichen zwischen deinen Geräten – ohne Konto, Ende-zu-Ende-verschlüsselt.</p>
  <div class={syncButtonGridClass}>
    <Button class={syncButtonClass} onclick={handleCreateClick}>Neuen Schlüssel erstellen</Button>
    <Button class={syncButtonClass} btnType="secondary" onclick={handleShowJoinFormClick}>
      Mit vorhandenem Schlüssel verbinden
    </Button>
    {#if canScanQrCode}
      <Button class={syncButtonClass} btnType="secondary" onclick={() => onScanQrCode?.()}>
        <Icon src={Camera} theme="outlined" class="size-6" />
        <span>QR-Code scannen</span>
      </Button>
    {/if}
  </div>
</Item>
{#if showJoinForm}
  <Item>
    <SyncJoinForm bind:secretValue={joinSecretValue} onSubmit={handleJoinSubmit} />
  </Item>
{/if}
