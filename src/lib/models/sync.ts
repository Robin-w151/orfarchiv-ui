import { SYNC_DEVICE_NAME_MAX_LENGTH } from '#lib/configs/client.ts';
import { Schema } from 'effect';

export const SyncSecret = Schema.String.check(Schema.isUUID(4), Schema.isLowercased());
export type SyncSecret = typeof SyncSecret.Type;

export const SyncDeviceName = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(SYNC_DEVICE_NAME_MAX_LENGTH),
);
export type SyncDeviceName = typeof SyncDeviceName.Type;

export const SyncSettings = Schema.Struct({
  secret: Schema.optional(SyncSecret),
  deviceName: SyncDeviceName,
});
export type SyncSettings = typeof SyncSettings.Type;

export interface SyncKeys {
  readonly roomId: string;
  readonly key: CryptoKey;
}

export const SyncTransportType = {
  Relay: 'relay',
  Direct: 'direct',
} as const;
export type SyncTransportType = (typeof SyncTransportType)[keyof typeof SyncTransportType];

export interface SyncPeer {
  readonly peerId: string;
  readonly deviceName: string;
  readonly transport: SyncTransportType;
  readonly connectedSince: number;
}

export const SyncStatusType = {
  Disabled: 'Disabled',
  Connecting: 'Connecting',
  Connected: 'Connected',
  Offline: 'Offline',
  Error: 'Error',
} as const;
export type SyncStatusType = (typeof SyncStatusType)[keyof typeof SyncStatusType];

export const SyncErrorCode = {
  RoomFull: 'RoomFull',
  UnsupportedVersion: 'UnsupportedVersion',
} as const;
export type SyncErrorCode = (typeof SyncErrorCode)[keyof typeof SyncErrorCode];

export type SyncStatus =
  | { readonly type: typeof SyncStatusType.Disabled }
  | { readonly type: typeof SyncStatusType.Connecting }
  | { readonly type: typeof SyncStatusType.Connected }
  | { readonly type: typeof SyncStatusType.Offline }
  | { readonly type: typeof SyncStatusType.Error; readonly code: SyncErrorCode };
