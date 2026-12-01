<script lang="ts">
  import Item from '#lib/components/shared/content/Item.svelte';
  import Button from '#lib/components/shared/controls/Button.svelte';
  import Input from '#lib/components/shared/controls/Input.svelte';
  import Label from '#lib/components/shared/controls/Label.svelte';
  import { Camera } from '@steeze-ui/heroicons';
  import { Icon } from '@steeze-ui/svelte-icon';
  import { syncButtonGridClass, syncPrimaryButtonClass, syncSecondaryButtonClass } from './syncStyles.ts';

  interface Props {
    canScanQrCode?: boolean;
    onCreateSecret?: () => void;
    onJoinSecret?: (value: string) => boolean;
    onScanQrCode?: () => void;
  }

  let { canScanQrCode = false, onCreateSecret, onJoinSecret, onScanQrCode }: Props = $props();

  let showJoinForm = $state(false);
  let secretValue = $state('');
  let isInvalid = $state(false);

  const errorClass = 'text-sm text-red-700 dark:text-red-500';

  function handleCreateClick(): void {
    onCreateSecret?.();
  }

  function handleShowJoinFormClick(): void {
    showJoinForm = !showJoinForm;
    isInvalid = false;
  }

  function handleSecretValueChange(): void {
    isInvalid = false;
  }

  function handleJoinSubmit(event: SubmitEvent): void {
    event.preventDefault();
    isInvalid = !(onJoinSecret?.(secretValue) ?? false);
  }
</script>

<Item>
  <p>Synchronisiere Lesezeichen zwischen deinen Geräten – ohne Konto, Ende-zu-Ende-verschlüsselt.</p>
  <div class={syncButtonGridClass}>
    <Button class={syncPrimaryButtonClass} onclick={handleCreateClick}>Neuen Schlüssel erstellen</Button>
    <Button class={syncSecondaryButtonClass} btnType="secondary" onclick={handleShowJoinFormClick}>
      Mit vorhandenem Schlüssel verbinden
    </Button>
    {#if canScanQrCode}
      <Button class={syncSecondaryButtonClass} btnType="secondary" onclick={() => onScanQrCode?.()}>
        <Icon src={Camera} theme="outlined" class="size-6" />
        <span>QR-Code scannen</span>
      </Button>
    {/if}
  </div>
</Item>
{#if showJoinForm}
  <Item>
    <form class="flex flex-col gap-3" onsubmit={handleJoinSubmit}>
      <Label label="Vorhandener Schlüssel">
        <Input
          id="sync-secret"
          bind:value={secretValue}
          placeholder="xxxxxxxx-xxxx-4xxx-xxxx-xxxxxxxxxxxx"
          onValueChange={handleSecretValueChange}
        />
      </Label>
      {#if isInvalid}
        <p class={errorClass} role="alert">Ungültiger Schlüssel</p>
      {/if}
      <Button class="w-max" type="submit">Verbinden</Button>
    </form>
  </Item>
{/if}
