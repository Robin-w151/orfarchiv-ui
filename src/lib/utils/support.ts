import { browser } from '$app/env';

export function isMediaSessionAvailable(): boolean {
  return browser && 'MediaSession' in globalThis;
}

export function isTouchDevice(): boolean {
  return browser && 'matchMedia' in globalThis && globalThis.matchMedia?.('(pointer: coarse)')?.matches;
}

export function isCloseWatcherAvailable(): boolean {
  return browser && typeof CloseWatcher === 'function';
}

export function isViewTransitionAvailable(): boolean {
  return browser && 'startViewTransition' in document;
}

export function isWebShareAvailable(data: ShareData): boolean {
  return browser && !!navigator.share && (navigator.canShare?.(data) ?? true);
}

export function isClipboardAvailable(): boolean {
  return browser && !!navigator.clipboard?.writeText;
}
