export interface PeerKeys {
  readonly namespace: string;
  readonly roomId: string;
  readonly key: CryptoKey;
}

export const PeerTransportType = {
  Relay: 'Relay',
  Direct: 'Direct',
} as const;
export type PeerTransportType = (typeof PeerTransportType)[keyof typeof PeerTransportType];

export interface Peer<TMetadata> {
  readonly peerId: string;
  readonly metadata: TMetadata;
  readonly transport: PeerTransportType;
  readonly connectedSince: number;
}

export const PeerConnectionStatusType = {
  Disabled: 'Disabled',
  Connecting: 'Connecting',
  Connected: 'Connected',
  Offline: 'Offline',
  Error: 'Error',
} as const;
export type PeerConnectionStatusType = (typeof PeerConnectionStatusType)[keyof typeof PeerConnectionStatusType];

export const PeerConnectionErrorCode = {
  RoomFull: 'RoomFull',
  UnsupportedVersion: 'UnsupportedVersion',
} as const;
export type PeerConnectionErrorCode = (typeof PeerConnectionErrorCode)[keyof typeof PeerConnectionErrorCode];

export type PeerConnectionStatus =
  | { readonly type: typeof PeerConnectionStatusType.Disabled }
  | { readonly type: typeof PeerConnectionStatusType.Connecting }
  | { readonly type: typeof PeerConnectionStatusType.Connected }
  | { readonly type: typeof PeerConnectionStatusType.Offline }
  | { readonly type: typeof PeerConnectionStatusType.Error; readonly code: PeerConnectionErrorCode };
