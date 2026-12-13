import type { Observable } from 'rxjs';

export interface PeerTransportFrame {
  readonly from: string;
  readonly payload: string;
}

export interface PeerTransport {
  send: (peerId: string, payload: string) => boolean;
  readonly onFrame: Observable<PeerTransportFrame>;
}
