export interface FakeSocketOptions {
  readonly url?: string;
  readonly onSend?: (socket: FakeSocket, data: string) => void;
  readonly onClose?: (socket: FakeSocket, code: number) => void;
}

export class FakeSocket extends EventTarget {
  readonly url: string;
  readonly sent: Array<string> = [];
  readyState = 0;
  closeCode?: number;
  peerId?: string;
  room?: string;

  constructor(private readonly options: FakeSocketOptions = {}) {
    super();
    this.url = options.url ?? '';
  }

  send(data: string) {
    if (this.readyState !== 1) {
      throw new Error('Socket is not open');
    }
    this.sent.push(data);
    this.options.onSend?.(this, data);
  }

  close(code = 1000) {
    if (this.readyState >= 2) {
      return;
    }
    this.closeCode = code;
    if (this.options.onClose) {
      this.readyState = 2;
      this.options.onClose(this, code);
    } else {
      this.readyState = 3;
    }
  }

  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }

  receive(data: string) {
    if (this.readyState === 1) {
      this.dispatchEvent(Object.assign(new Event('message'), { data }));
    }
  }

  serverClose(code: number) {
    this.readyState = 3;
    this.dispatchEvent(Object.assign(new Event('close'), { code }));
  }
}
