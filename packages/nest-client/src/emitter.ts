type AnyListener = (...args: unknown[]) => void;

/** Event emitter nhỏ, đồng bộ, có kiểu — đủ dùng cho NestClient. */
export class Emitter<Events extends { [K in keyof Events]: unknown[] }> {
  readonly #listeners = new Map<keyof Events, Set<AnyListener>>();

  on<K extends keyof Events>(event: K, listener: (...args: Events[K]) => void): () => void {
    let set = this.#listeners.get(event);
    if (!set) {
      set = new Set();
      this.#listeners.set(event, set);
    }
    const anyListener = listener as unknown as AnyListener;
    set.add(anyListener);
    return () => {
      set?.delete(anyListener);
    };
  }

  emit<K extends keyof Events>(event: K, ...args: Events[K]): void {
    const set = this.#listeners.get(event);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        (listener as unknown as (...a: Events[K]) => void)(...args);
      } catch {
        // Một listener lỗi không được làm gãy vòng lặp sự kiện của client.
      }
    }
  }

  removeAll(): void {
    this.#listeners.clear();
  }
}
