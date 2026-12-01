import { Data } from 'effect';

// Error Tags
export type Tags = Array<Tag>;
export type Tag = [string, string];

export function formatTags(tags: Tags): string {
  return tags.map(([key, value]) => `${key}='${value}'`).join(', ');
}

// News API
export class NewsApiError extends Data.TaggedError('NewsApiError')<{
  message: string;
  type: NewsApiErrorType;
  cause?: unknown;
}> {}
export type NewsApiErrorType = 'error' | 'cancelled';

// Story content
export type FetchStoryContentError =
  | FetchError
  | FetchTimeoutError
  | ParseError
  | MetaDataNotFoundError
  | ContentNotFoundError
  | OptimizedContentIsEmptyError;
export class FetchError extends Data.TaggedError('FetchError')<{ url: string; tags: Tags; cause?: unknown }> {}
export class FetchTimeoutError extends Data.TaggedError('FetchTimeoutError')<{
  url: string;
  tags: Tags;
  cause: unknown;
}> {}
export class ParseError extends Data.TaggedError('ParseError')<{ url: string; tags: Tags; cause?: unknown }> {}
export class MetaDataNotFoundError extends Data.TaggedError('MetaDataNotFoundError')<{
  url: string;
  tags: Tags;
  cause?: unknown;
}> {}
export class ContentNotFoundError extends Data.TaggedError('ContentNotFoundError')<{
  url: string;
  tags: Tags;
  message: string;
}> {}
export class OptimizedContentIsEmptyError extends Data.TaggedError('OptimizedContentIsEmptyError')<{
  url: string;
  tags: Tags;
  message: string;
}> {}

// AI
export const AiServiceErrorTypes = [
  'INVALID_REQUEST',
  'TIMEOUT',
  'RATE_LIMIT',
  'API_KEY_INVALID',
  'MODEL_OVERLOADED',
] as const;
export type AiServiceErrorType = (typeof AiServiceErrorTypes)[number];
export class AiServiceError extends Data.TaggedError('AiServiceError')<{
  message: string;
  type?: AiServiceErrorType;
  cause?: unknown;
}> {}

// Database
export class DatabaseConfigError extends Data.TaggedError('DatabaseConfigError')<{
  message: string;
}> {}

// Search
export class SearchError extends Data.TaggedError('SearchError')<{
  message: string;
  cause?: unknown;
  targets?: ReadonlyArray<string>;
}> {}
export const EmbeddingErrorTypes = ['unreachable', 'timeout', 'rejected', 'malformed'] as const;
export type EmbeddingErrorType = (typeof EmbeddingErrorTypes)[number];
export class EmbeddingError extends Data.TaggedError('EmbeddingError')<{
  message: string;
  type: EmbeddingErrorType;
  cause?: unknown;
}> {}

// Sync
export class InvalidSyncSecretError extends Data.TaggedError('InvalidSyncSecretError')<{
  message: string;
}> {}
export const SyncDecryptErrorReasons = Object.freeze({
  invalidEncoding: 'invalid-encoding',
  tooShort: 'too-short',
  authenticationFailed: 'authentication-failed',
} as const);
export type SyncDecryptErrorReason = (typeof SyncDecryptErrorReasons)[keyof typeof SyncDecryptErrorReasons];
export class SyncDecryptError extends Data.TaggedError('SyncDecryptError')<{
  reason: SyncDecryptErrorReason;
  cause?: unknown;
}> {}
export class SyncFrameDecodeError extends Data.TaggedError('SyncFrameDecodeError')<{
  cause?: unknown;
}> {}
export const BookmarkPullErrorReasons = Object.freeze({
  timeout: 'Timeout',
  peerLeft: 'PeerLeft',
  transferFailed: 'TransferFailed',
  mergeFailed: 'MergeFailed',
} as const);
export type BookmarkPullErrorReason = (typeof BookmarkPullErrorReasons)[keyof typeof BookmarkPullErrorReasons];
export class BookmarkPullError extends Data.TaggedError('BookmarkPullError')<{
  reason: BookmarkPullErrorReason;
  cause?: unknown;
}> {}
