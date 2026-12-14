<script lang="ts">
  import Modal from '#lib/components/shared/content/Modal.svelte';
  import { parseSyncCode, SyncFragmentType } from '#lib/services/sync/syncLink.ts';
  import { createQrDecoder, type QrDecoder } from '#lib/utils/qr.ts';
  import { onMount } from 'svelte';

  interface Props {
    onScan?: (secret: string) => void;
    onClose?: () => void;
  }

  let { onScan, onClose }: Props = $props();

  const SCAN_INTERVAL_MS = 125;
  const SCAN_MAX_SIZE = 640;

  const ScannerState = {
    Starting: 'Starting',
    Scanning: 'Scanning',
    Denied: 'Denied',
    Unavailable: 'Unavailable',
  } as const;
  type ScannerState = (typeof ScannerState)[keyof typeof ScannerState];

  let videoRef = $state<HTMLVideoElement>();
  let scannerState = $state<ScannerState>(ScannerState.Starting);
  let showInvalidHint = $state(false);

  let stream: MediaStream | undefined;
  let scanTimeout: ReturnType<typeof setTimeout> | undefined;
  let decoder: Promise<QrDecoder> | undefined;
  let session = 0;
  let canvas: HTMLCanvasElement | undefined;

  const modalClass = 'w-full sm:w-lg';
  const headerClass = 'text-xl';
  const contentClass = 'flex flex-col items-center gap-4 text-gray-800 dark:text-gray-300';
  const videoClass = 'w-72 sm:w-96 aspect-square object-cover bg-black rounded-md';
  const hintClass = 'text-sm text-gray-600 dark:text-gray-400 text-center';
  const errorClass = 'text-red-700 dark:text-red-500 text-center';

  onMount(() => {
    void start();
    return stop;
  });

  async function start(): Promise<void> {
    const current = ++session;
    scannerState = ScannerState.Starting;

    let mediaStream: MediaStream;
    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    } catch (error) {
      if (current === session) {
        scannerState = isPermissionError(error) ? ScannerState.Denied : ScannerState.Unavailable;
      }
      return;
    }

    if (current !== session || !videoRef) {
      stopTracks(mediaStream);
      return;
    }

    stream = mediaStream;
    videoRef.srcObject = mediaStream;
    scannerState = ScannerState.Scanning;
    try {
      await videoRef.play();
    } catch {
      if (current !== session) {
        return;
      }
    }
    scheduleScan(current);
  }

  function stop(): void {
    session++;
    clearTimeout(scanTimeout);
    scanTimeout = undefined;
    stopTracks(stream);
    stream = undefined;
    if (videoRef) {
      videoRef.srcObject = null;
    }
  }

  function stopTracks(mediaStream?: MediaStream): void {
    mediaStream?.getTracks().forEach((track) => track.stop());
  }

  function isPermissionError(error: unknown): boolean {
    return error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError');
  }

  function scheduleScan(current: number): void {
    scanTimeout = setTimeout(() => void scan(current), SCAN_INTERVAL_MS);
  }

  async function scan(current: number): Promise<void> {
    if (current !== session) {
      return;
    }

    const value = await decodeFrame().catch(() => undefined);
    if (current !== session) {
      return;
    }

    if (value !== undefined) {
      const code = parseSyncCode(value);
      if (code.type === SyncFragmentType.Secret) {
        stop();
        onScan?.(code.secret);
        return;
      }
      showInvalidHint = true;
    }
    scheduleScan(current);
  }

  async function decodeFrame(): Promise<string | undefined> {
    const video = videoRef;
    if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth) {
      return undefined;
    }

    const scale = Math.min(1, SCAN_MAX_SIZE / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.round(video.videoWidth * scale);
    const height = Math.round(video.videoHeight * scale);
    canvas ??= document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) {
      return undefined;
    }

    context.drawImage(video, 0, 0, width, height);
    decoder ??= createQrDecoder();
    return (await decoder)(context.getImageData(0, 0, width, height));
  }

  function handleVisibilityChange(): void {
    if (document.visibilityState === 'hidden') {
      stop();
    } else if (!stream && scannerState !== ScannerState.Denied) {
      void start();
    }
  }

  function handleClose(): void {
    stop();
    onClose?.();
  }
</script>

<svelte:document onvisibilitychange={handleVisibilityChange} />

<Modal class={modalClass} label="QR-Code scannen" onClose={handleClose}>
  <div class={contentClass}>
    <h2 class={headerClass}>QR-Code scannen</h2>
    {#if scannerState === ScannerState.Denied}
      <p class={errorClass} role="alert">Kamerazugriff verweigert</p>
      <p class={hintClass}>
        Erlaube den Kamerazugriff in den Browsereinstellungen oder verbinde dich über den Link oder die manuelle Eingabe
        des Schlüssels.
      </p>
    {:else if scannerState === ScannerState.Unavailable}
      <p class={errorClass} role="alert">Kamera nicht verfügbar</p>
      <p class={hintClass}>Verbinde dich über den Link oder die manuelle Eingabe des Schlüssels.</p>
    {:else}
      <video class={videoClass} bind:this={videoRef} muted playsinline data-testid="sync-qr-video"></video>
      {#if showInvalidHint}
        <p class={errorClass} role="status">Kein ORF-Archiv-Code</p>
      {/if}
      <p class={hintClass}>Richte die Kamera auf den QR-Code des anderen Geräts.</p>
    {/if}
  </div>
</Modal>
