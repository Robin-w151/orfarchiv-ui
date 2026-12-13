import type { Observable } from 'rxjs';

export interface SyncTransportFrame {
  readonly from: string;
  readonly payload: string;
}

export interface SyncTransport {
  send: (peerId: string, payload: string) => boolean;
  readonly onFrame: Observable<SyncTransportFrame>;
}
