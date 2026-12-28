/**
 * 表示同一独占异步任务正在执行中（用于服务端路由统一映射为 HTTP 429）。
 */
export class OperationInProgressError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OperationInProgressError';
  }
}

interface InFlightEntry<T> {
  epoch: number;
  promise: Promise<T>;
}

/**
 * 绑定会话代际号 (epoch) 的单槽并发去重器（Singleflight）。
 * 同一 epoch 内并发调用复用同一个在飞 Promise，避免重复探测或并发 register.do 互顶令牌。
 */
export class EpochSingleflight<T> {
  private current: InFlightEntry<T> | null = null;

  public run(epoch: number, factory: () => Promise<T>): Promise<T> {
    if (this.current && this.current.epoch === epoch) {
      return this.current.promise;
    }
    let entry: InFlightEntry<T> | null = null;
    const promise = (async () => {
      try {
        return await factory();
      } finally {
        if (this.current === entry) {
          this.current = null;
        }
      }
    })();
    entry = { epoch, promise };
    this.current = entry;
    return promise;
  }

  public clear(): void {
    this.current = null;
  }
}

/**
 * 按字符串键隔离且绑定会话代际号 (epoch) 的多槽并发去重器。
 */
export class KeyedEpochSingleflight<T> {
  private readonly entries = new Map<string, InFlightEntry<T>>();

  public run(key: string, epoch: number, factory: () => Promise<T>): Promise<T> {
    const existing = this.entries.get(key);
    if (existing && existing.epoch === epoch) {
      return existing.promise;
    }
    let entry: InFlightEntry<T> | null = null;
    const promise = (async () => {
      try {
        return await factory();
      } finally {
        if (this.entries.get(key) === entry) {
          this.entries.delete(key);
        }
      }
    })();
    entry = { epoch, promise };
    this.entries.set(key, entry);
    return promise;
  }

  public clear(): void {
    this.entries.clear();
  }
}
