import { NOTIFICATION_BOOKMARK_TIMEOUT } from '#lib/configs/client.ts';
import bookmarks from '#lib/stores/bookmarks.ts';
import notifications from '#lib/stores/notifications.ts';
import { createBookmarkSync } from '#lib/services/sync/bookmarks/bookmarkSync.ts';
import syncClient from '#lib/services/sync/syncClient.ts';

function notifyPull(deviceName: string) {
  void notifications.notify('Lesezeichen abgerufen', `${deviceName} hat deine Lesezeichen abgerufen.`, {
    forceAppNotification: true,
    timeoutInMs: NOTIFICATION_BOOKMARK_TIMEOUT,
  });
}

const bookmarkSync = createBookmarkSync({
  client: syncClient,
  readStories: bookmarks.getAll,
  mergeStories: bookmarks.mergeFromRemote,
  notify: notifyPull,
});

export default bookmarkSync;
