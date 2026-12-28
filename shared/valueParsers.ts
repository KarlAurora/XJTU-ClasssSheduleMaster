/**
 * 将任意未知值安全归一化为去首尾空白的字符串；null/undefined 返回空串。
 */
export function asTrimmedString(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

/**
 * 将字符串清洗掉控制字符与换行符，去首尾空白并截断至最大长度。
 */
export function asSafeText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n|\r/g, ' ')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .trim()
    .slice(0, maxLength);
}

/**
 * 将未知输入转换为有限数值；空值或非有限数返回 undefined。
 */
export function asFiniteNumber(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * 校验并提取位于 `[min, max]` 区间内的有限数值，不合法时返回 undefined。
 */
export function asBoundedNumber(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    return undefined;
  }
  return value;
}

/**
 * 校验并提取位于 `[min, max]` 区间内的整数（兼容数字与数字字符串），不合法时返回 undefined。
 */
export function asBoundedInt(value: unknown, min: number, max: number): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return undefined;
  return parsed;
}

/**
 * 将上游接口常见的布尔/数字/中英文标志位（1/0, true/false, y/n, 是/否）解析为布尔值。
 */
export function asBooleanFlag(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  const normalized = asTrimmedString(value).toLowerCase();
  if (!normalized) return undefined;
  if (
    normalized === '1' ||
    normalized === 'true' ||
    normalized === 'y' ||
    normalized === 'yes' ||
    normalized === '是'
  ) {
    return true;
  }
  if (
    normalized === '0' ||
    normalized === 'false' ||
    normalized === 'n' ||
    normalized === 'no' ||
    normalized === '否'
  ) {
    return false;
  }
  return undefined;
}

/**
 * 从候选值列表中返回第一个去空白后非空的字符串，全部为空时返回空串。
 */
export function pickFirstNonEmptyString(...values: unknown[]): string {
  for (const value of values) {
    const text = asTrimmedString(value);
    if (text) return text;
  }
  return '';
}

/**
 * 以受控并发上限执行异步映射任务，按原输入顺序返回结果数组。
 * 若任意 worker 抛错，将停止派发未开始任务并向调用方透传首个异常。
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrencyLimit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  const workerCount = Math.min(Math.max(1, concurrencyLimit), items.length);
  let nextIndex = 0;
  let fatalError: unknown = null;
  let hasError = false;

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length && !hasError) {
        const currentIndex = nextIndex++;
        try {
          results[currentIndex] = await worker(items[currentIndex], currentIndex);
        } catch (err) {
          if (!hasError) {
            hasError = true;
            fatalError = err;
          }
          return;
        }
      }
    }),
  );

  if (hasError) throw fatalError;
  return results;
}
