import { NOTIFICATION_SYNC_TIMEOUT } from '#lib/configs/client.ts';
import type { Story } from '#lib/models/story.ts';
import bookmarks from '#lib/stores/bookmarks.ts';
import notifications from '#lib/stores/notifications.ts';
import { createBookmarkSync } from '#lib/services/sync/bookmarks/bookmarkSync.ts';
import syncClient from '#lib/services/sync/syncClient.ts';

function notifyPull(deviceName: string) {
  void notifications.notify('Lesezeichen abgerufen', `${deviceName} hat deine Lesezeichen abgerufen.`, {
    forceAppNotification: true,
    timeoutInMs: NOTIFICATION_SYNC_TIMEOUT,
  });
}

function readStories() {
  return new Promise<ReadonlyArray<Story>>((resolve) => {
    const unsubscribe = bookmarks.subscribe(({ isLoading, stories }) => {
      if (!isLoading) {
        resolve(stories);
        queueMicrotask(() => unsubscribe());
      }
    });
  });
}

const bookmarkSync = createBookmarkSync({
  client: syncClient,
  readStories,
  mergeStories: bookmarks.mergeFromRemote,
  notify: notifyPull,
});

export default bookmarkSync;
