<script lang="ts">
  import Button from '#lib/components/shared/controls/Button.svelte';
  import Input from '#lib/components/shared/controls/Input.svelte';
  import Label from '#lib/components/shared/controls/Label.svelte';
  import { isValidSecret } from '#lib/services/sync/syncSecret.ts';

  interface Props {
    alignSubmitEnd?: boolean;
    secretValue?: string;
    onSubmit?: (value: string) => void;
  }

  let { alignSubmitEnd = false, secretValue = $bindable(''), onSubmit }: Props = $props();

  let isInvalid = $state(false);
  let checkedValue: string | undefined;

  const errorClass = 'text-sm text-red-700 dark:text-red-500';
  const submitClass = $derived(alignSubmitEnd ? 'w-max self-end' : 'w-max');

  function handleSecretValueChange(value?: string) {
    if (value !== checkedValue) {
      isInvalid = false;
    }
  }

  function handleSecretBlur() {
    if (secretValue.trim()) {
      validate();
    }
  }

  function handleSubmit(event: SubmitEvent) {
    event.preventDefault();
    if (validate()) {
      onSubmit?.(secretValue);
    }
  }

  function validate() {
    checkedValue = secretValue;
    isInvalid = !isValidSecret(secretValue);
    return !isInvalid;
  }
</script>

<form class="flex flex-col gap-3" onsubmit={handleSubmit}>
  <Label label="Vorhandener Schlüssel">
    <Input
      id="sync-secret"
      bind:value={secretValue}
      placeholder="xxxxxxxx-xxxx-4xxx-xxxx-xxxxxxxxxxxx"
      onValueChange={handleSecretValueChange}
      onblur={handleSecretBlur}
    />
  </Label>
  {#if isInvalid}
    <p class={errorClass} role="alert">Ungültiger Schlüssel</p>
  {/if}
  <Button class={submitClass} type="submit">Verbinden</Button>
</form>
