import cspScriptHashes from './csp-script-hashes.js';

export function getOrigin(url) {
  if (!url || !URL.canParse(url)) {
    return undefined;
  }
  return new URL(url).origin;
}

export function createCspConfig(env = {}) {
  const syncRelayOrigin = getOrigin(env.PUBLIC_SYNC_RELAY_URL);

  return {
    directives: {
      'default-src': ['none'],
      'connect-src': [
        'self',
        'https://generativelanguage.googleapis.com',
        ...(syncRelayOrigin ? [syncRelayOrigin] : []),
      ],
      'font-src': ['self', 'data:'],
      'img-src': ['*', 'data:'],
      'script-src': ['self', ...cspScriptHashes],
      'style-src': ['self', 'unsafe-inline'],
      'manifest-src': ['self'],
    },
  };
}
