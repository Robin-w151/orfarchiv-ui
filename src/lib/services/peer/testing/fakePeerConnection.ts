export class FakeDataChannel extends EventTarget {
  readyState: RTCDataChannelState = 'connecting';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  maxBufferedAmount = 0;
  autoDrain = true;
  remote?: FakeDataChannel;
  readonly sent: Array<string> = [];
  private readonly outbox: Array<string> = [];

  constructor(
    readonly label: string,
    readonly options: RTCDataChannelInit = {},
  ) {
    super();
  }

  send(data: string) {
    if (this.readyState !== 'open') {
      throw new Error('Data channel is not open');
    }
    this.sent.push(data);
    this.outbox.push(data);
    this.bufferedAmount += data.length;
    this.maxBufferedAmount = Math.max(this.maxBufferedAmount, this.bufferedAmount);
    if (this.autoDrain) {
      queueMicrotask(() => this.drain());
    }
  }

  drain(count = Infinity) {
    let delivered = 0;
    while (this.outbox.length > 0 && delivered < count) {
      const data = this.outbox.shift()!;
      delivered++;
      const before = this.bufferedAmount;
      this.bufferedAmount -= data.length;
      this.remote?.receive(data);
      if (before > this.bufferedAmountLowThreshold && this.bufferedAmount <= this.bufferedAmountLowThreshold) {
        this.dispatchEvent(new Event('bufferedamountlow'));
      }
    }
  }

  receive(data: string) {
    if (this.readyState === 'open') {
      this.dispatchEvent(Object.assign(new Event('message'), { data }));
    }
  }

  open() {
    this.readyState = 'open';
    this.dispatchEvent(new Event('open'));
  }

  close() {
    if (this.readyState === 'closed' || this.readyState === 'closing') {
      return;
    }
    this.readyState = 'closing';
    this.outbox.length = 0;
    queueMicrotask(() => {
      this.readyState = 'closed';
      this.dispatchEvent(new Event('close'));
      this.remote?.close();
    });
  }
}

export interface FakeNetworkOptions {
  readonly connects?: boolean;
}

export class FakePeerConnection extends EventTarget {
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  connectionState: RTCPeerConnectionState = 'new';
  readonly channels: Array<FakeDataChannel> = [];
  readonly addedCandidates: Array<RTCIceCandidateInit> = [];
  closed = false;

  constructor(
    private readonly network: FakeNetwork,
    readonly id: string,
    readonly configuration: RTCConfiguration,
  ) {
    super();
  }

  createDataChannel(label: string, options?: RTCDataChannelInit) {
    const channel = new FakeDataChannel(label, options);
    this.channels.push(channel);
    return channel as unknown as RTCDataChannel;
  }

  setLocalDescription() {
    const type = this.remoteDescription?.type === 'offer' ? 'answer' : 'offer';
    this.localDescription = { type, sdp: `v=0 ${type} ${this.id} a=candidate:192.168.1.23` };
    setTimeout(() => {
      if (this.closed) {
        return;
      }
      const candidate = { candidate: `candidate:1 1 udp 1 192.168.1.23 9 typ host ${this.id}`, sdpMid: '0' };
      this.dispatchEvent(Object.assign(new Event('icecandidate'), { candidate: { toJSON: () => candidate } }));
      this.dispatchEvent(Object.assign(new Event('icecandidate'), { candidate: null }));
    });
    return Promise.resolve();
  }

  setRemoteDescription(description: RTCSessionDescriptionInit) {
    this.remoteDescription = description;
    return Promise.resolve();
  }

  addIceCandidate(candidate: RTCIceCandidateInit) {
    if (!this.remoteDescription) {
      return Promise.reject(new Error('Remote description is missing'));
    }
    this.addedCandidates.push(candidate);
    this.network.maybeConnect();
    return Promise.resolve();
  }

  setConnectionState(state: RTCPeerConnectionState) {
    this.connectionState = state;
    this.dispatchEvent(new Event('connectionstatechange'));
  }

  close() {
    this.closed = true;
    this.connectionState = 'closed';
    for (const channel of this.channels) {
      channel.close();
    }
  }
}

export class FakeNetwork {
  readonly connections: Array<FakePeerConnection> = [];
  connects: boolean;

  constructor({ connects = true }: FakeNetworkOptions = {}) {
    this.connects = connects;
  }

  factory(id: string) {
    return (configuration: RTCConfiguration) => {
      const connection = new FakePeerConnection(this, id, configuration);
      this.connections.push(connection);
      return connection as unknown as RTCPeerConnection;
    };
  }

  maybeConnect() {
    if (!this.connects) {
      return;
    }
    const ready = this.connections.filter(
      (connection) => !connection.closed && connection.connectionState === 'new' && connection.addedCandidates.length,
    );
    const offerer = ready.find((connection) => connection.localDescription?.type === 'offer');
    const answerer = ready.find(
      (connection) => connection.localDescription?.type === 'answer' && connection.id !== offerer?.id,
    );
    if (!offerer || !answerer) {
      return;
    }
    offerer.setConnectionState('connected');
    answerer.setConnectionState('connected');
    for (const channel of offerer.channels) {
      const remote = new FakeDataChannel(channel.label, channel.options);
      answerer.channels.push(remote);
      channel.remote = remote;
      remote.remote = channel;
      answerer.dispatchEvent(Object.assign(new Event('datachannel'), { channel: remote }));
      channel.open();
      remote.open();
    }
  }
}
