/**
 * Transport tối thiểu mà NestClient cần. Tương thích cả WebSocket chuẩn
 * (browser / Node >= 22 / Electron) lẫn `ws` (dùng trong test).
 */
export interface SocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export type SocketFactory = (url: string) => SocketLike;

/** Mặc định: WebSocket toàn cầu (Node 22+, Electron, trình duyệt). */
export const defaultSocketFactory: SocketFactory = (url) => {
  const Ctor = (globalThis as { WebSocket?: new (u: string) => unknown }).WebSocket;
  if (!Ctor) {
    throw new Error('Không có WebSocket toàn cầu — cần Node >= 22 hoặc truyền createSocket');
  }
  return new Ctor(url) as SocketLike;
};
