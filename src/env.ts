import { isUrl } from '#lib/models/checks.ts';
import { defineEnvVars } from '@sveltejs/kit/env';
import { Schema, SchemaTransformation } from 'effect';

const isWebSocketUrl = Schema.makeFilter<string>(
  (value) => (/^wss?:\/\//.test(value) && URL.canParse(value)) || 'must be a ws:// or wss:// URL',
);

const isStunUrl = Schema.makeFilter<string>(
  (value) => (/^stuns?:/.test(value) && URL.canParse(value)) || 'must be a stun: or stuns: URL',
);

function optionalNonEmptyString(check: typeof isWebSocketUrl) {
  return Schema.UndefinedOr(Schema.String).pipe(
    Schema.decodeTo(
      Schema.UndefinedOr(Schema.String.check(check)),
      SchemaTransformation.transform({ decode: (value) => value || undefined, encode: (value) => value }),
    ),
  );
}

export const variables = defineEnvVars({
  ORFARCHIV_DB_URL: {
    description: 'URL of the ORF Archiv database, used when ORFARCHIV_DB_URLS is unset',
    schema: Schema.toStandardSchemaV1(Schema.optional(Schema.String.check(isUrl))),
  },
  ORFARCHIV_DB_URLS: {
    description: 'Database URLs in priority order, separated by newline or ";"',
    schema: Schema.toStandardSchemaV1(Schema.optional(Schema.String)),
  },
  ORFARCHIV_CONTENT_EMBEDDING_EXCLUDED_TARGETS: {
    description: 'Labels of database targets without content embeddings (title-only search), separated by ";"',
    schema: Schema.toStandardSchemaV1(Schema.optional(Schema.String)),
  },
  ORFARCHIV_SEMANTIC_CONTENT_ENABLED: {
    description: 'Enables fused title and content semantic search on targets with content embeddings',
    schema: Schema.toStandardSchemaV1(Schema.optional(Schema.Literals(['true', 'false']))),
  },
  ORFARCHIV_EMBEDDING_URL: {
    description: 'OpenAI-compatible base URL of the embedding server ("/embeddings" is appended)',
    schema: Schema.toStandardSchemaV1(Schema.optional(Schema.String.check(isUrl))),
  },
  ORFARCHIV_EMBEDDING_TOKEN: {
    description: 'Bearer token for the embedding server. Mandatory once the endpoint is public',
    schema: Schema.toStandardSchemaV1(Schema.optional(Schema.String)),
  },
  ORFARCHIV_EMBEDDING_RATE_LIMIT: {
    description: 'Query embeddings allowed per client per window',
    schema: Schema.toStandardSchemaV1(Schema.optional(Schema.String)),
  },
  ORFARCHIV_EMBEDDING_RATE_WINDOW: {
    description: 'Rate limit window for query embeddings, e.g. "1 minute"',
    schema: Schema.toStandardSchemaV1(Schema.optional(Schema.String)),
  },
  PUBLIC_APP_MODE: {
    description: 'Controls the app mode',
    static: true,
    public: true,
    schema: Schema.toStandardSchemaV1(Schema.Literals(['dev', 'prod'])),
  },
  PUBLIC_ENABLE_ANALYTICS: {
    description: 'Controls whether vercel analytics are enabled',
    static: true,
    public: true,
    schema: Schema.toStandardSchemaV1(Schema.Literals(['true', 'false'])),
  },
  PUBLIC_SYNC_RELAY_URL: {
    description:
      'WebSocket URL of the bookmark sync relay, e.g. "wss://relay.orfarchiv.news/ws". Sync is hidden if unset',
    static: true,
    public: true,
    schema: Schema.toStandardSchemaV1(optionalNonEmptyString(isWebSocketUrl)),
  },
  PUBLIC_SYNC_STUN_URL: {
    description: 'STUN server URL for direct sync connections, e.g. "stun:relay.orfarchiv.news:3478"',
    static: true,
    public: true,
    schema: Schema.toStandardSchemaV1(optionalNonEmptyString(isStunUrl)),
  },
});
