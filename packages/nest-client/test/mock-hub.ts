import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  createEnvelope,
  decodeNestToHub,
  encodeHubToNest,
  type HubToNestMessage,
  type NestToHubMessage,
  type NestToHubType,
} from '@nesty/protocol';

type MessageOf<T extends NestToHubType> = Extract<NestToHubMessage, { type: T }>;

interface Waiter {
  type: NestToHubType;
  predicate: (message: NestToHubMessage) => boolean;
  resolve: (message: NestToHubMessage) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Hub giả lập tối thiểu cho test: WS /nest/ws + HTTP file presign giả. */
export class MockHub {
  readonly received: NestToHubMessage[] = [];
  readonly files = new Map<string, Uint8Array>();
  readonly sockets: WebSocket[] = [];
  autoWelcome = true;
  autoPong = true;
  sessionId = 's_test';
  welcomeExtra: Record<string, unknown> = {};
  failPutTimes = 0;
  failPutStatus = 503;
  putAttempts = 0;
  onMessage?: (hub: MockHub, socket: WebSocket, message: NestToHubMessage) => void;

  #server!: Server;
  #wss!: WebSocketServer;
  #port = 0;
  #waiters: Waiter[] = [];
  #consumed = new Set<NestToHubMessage>();

  async start(): Promise<void> {
    this.#server = createServer((req, res) => {
      void this.#handleHttp(req, res);
    });
    this.#wss = new WebSocketServer({ server: this.#server, path: '/nest/ws' });
    this.#wss.on('connection', (socket) => {
      this.sockets.push(socket);
      socket.on('message', (data) => {
        try {
          const message = decodeNestToHub(data.toString());
          this.#onMessage(socket, message);
        } catch (error) {
          console.error('[mock-hub] message không hợp lệ:', error);
        }
      });
    });
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', resolve));
    this.#port = (this.#server.address() as AddressInfo).port;
  }

  get wsUrl(): string {
    return `ws://127.0.0.1:${this.#port}/nest/ws`;
  }

  fileUrl(id: string): string {
    return `http://127.0.0.1:${this.#port}/files/${id}`;
  }

  send<T extends HubToNestMessage['type']>(
    socket: WebSocket,
    type: T,
    payload: Extract<HubToNestMessage, { type: T }>['payload'],
  ): void {
    const message = createEnvelope(type, payload) as HubToNestMessage;
    socket.send(encodeHubToNest(message));
  }

  broadcast<T extends HubToNestMessage['type']>(
    type: T,
    payload: Extract<HubToNestMessage, { type: T }>['payload'],
  ): void {
    for (const socket of this.sockets) {
      if (socket.readyState === socket.OPEN) this.send(socket, type, payload);
    }
  }

  waitFor<T extends NestToHubType>(
    type: T,
    predicate: (message: MessageOf<T>) => boolean = () => true,
    // Margin 30s (was 5s): a busy 4-core host caused flakes (3/6 runs) — only
    // the message wait is widened; the predicate (contract) is unchanged.
    timeoutMs = 30_000,
  ): Promise<MessageOf<T>> {
    const wrapped = (message: NestToHubMessage) => predicate(message as MessageOf<T>);
    for (const message of this.received) {
      if (message.type === type && !this.#consumed.has(message) && wrapped(message)) {
        this.#consumed.add(message);
        return Promise.resolve(message as MessageOf<T>);
      }
    }
    return new Promise<MessageOf<T>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiters = this.#waiters.filter((w) => w !== waiter);
        reject(new Error(`mock-hub: không nhận được "${type}" sau ${timeoutMs}ms`));
      }, timeoutMs);
      const waiter: Waiter = {
        type,
        predicate: (message) => message.type === type && wrapped(message),
        resolve: (message) => resolve(message as MessageOf<T>),
        reject,
        timer,
      };
      this.#waiters.push(waiter);
    });
  }

  async close(): Promise<void> {
    for (const waiter of this.#waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('mock-hub closed'));
    }
    this.#waiters = [];
    for (const socket of this.sockets) {
      try {
        socket.terminate();
      } catch {
        // ignore
      }
    }
    await new Promise<void>((resolve) => this.#wss.close(() => resolve()));
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  #onMessage(socket: WebSocket, message: NestToHubMessage): void {
    this.received.push(message);
    if (message.type === 'hello' && this.autoWelcome) {
      this.send(socket, 'welcome', {
        session_id: this.sessionId,
        contract_version: '1.0',
        ...this.welcomeExtra,
      });
    }
    if (message.type === 'ping' && this.autoPong) {
      this.send(socket, 'pong', { server_time_ms: Date.now() });
    }
    this.onMessage?.(this, socket, message);
    for (const waiter of [...this.#waiters]) {
      if (this.#consumed.has(message)) continue;
      if (waiter.predicate(message)) {
        clearTimeout(waiter.timer);
        this.#consumed.add(message);
        this.#waiters = this.#waiters.filter((w) => w !== waiter);
        waiter.resolve(message);
      }
    }
  }

  async #handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const id = (req.url ?? '').split('?')[0]?.split('/').pop() ?? '';
    if (req.method === 'PUT') {
      this.putAttempts += 1;
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      if (this.failPutTimes > 0) {
        this.failPutTimes -= 1;
        res.writeHead(this.failPutStatus).end('tạm thời lỗi');
        return;
      }
      this.files.set(id, new Uint8Array(Buffer.concat(chunks)));
      res.writeHead(200).end('ok');
      return;
    }
    if (req.method === 'GET') {
      const data = this.files.get(id);
      if (!data) {
        res.writeHead(404).end('không tìm thấy');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(Buffer.from(data));
      return;
    }
    res.writeHead(405).end();
  }
}
