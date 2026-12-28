import type { TermOption } from './types.js';

/** 从选课轮次名称或批次号提取明确的学期，不使用当前学期作为猜测。 */
export function extractBatchTermCodes(batchName: string, batchCode: string): string[] {
  const candidates: string[] = [];

  // 1) 从名称提取如 "2025-2026学年第二学期"、"2025-2026学年春季学期" 或 "2026-2027-1"
  const mFull = batchName.match(
    /(20\d{2})\s*[-–]\s*(20\d{2}).*?(?:第?([一二三四1234])学期|-([1234])|([秋春夏])季?(?:小学期|学期)|小学期)/,
  );
  if (mFull) {
    const semMap: Record<string, string> = {
      一: '1',
      二: '2',
      三: '3',
      四: '4',
      秋: '1',
      春: '2',
      夏: '3',
    };
    const rawSem = mFull[3] || mFull[4] || mFull[5] || (mFull[0].includes('小学期') ? '3' : '');
    const sem = semMap[rawSem] || rawSem;
    if (sem) candidates.push(`${mFull[1]}-${mFull[2]}-${sem}`);
  }

  // 2) 从批次号前缀提取如 "202520262..."
  const mCode = batchCode.match(/(20\d{2})(20\d{2})([1234])/);
  if (mCode) {
    candidates.push(`${mCode[1]}-${mCode[2]}-${mCode[3]}`);
  }
  const jwxt = batchCode.match(/^JWXT-(20\d{2}-20\d{2}-[1234])$/);
  if (jwxt) candidates.push(jwxt[1]);
  return candidates;
}

export function inferTermCodeFromBatch(
  batchName: string,
  batchCode: string,
  terms: TermOption[],
  currentTerm = '',
): string {
  const candidates = extractBatchTermCodes(batchName, batchCode);

  const termCodeSet = new Set(terms.map((t) => t.code));
  for (const c of candidates) {
    if (termCodeSet.size === 0 || termCodeSet.has(c)) {
      return c;
    }
  }
  if (candidates.length) return ''; // 已知轮次学期未列出，不能误用当前学期
  if (currentTerm) return currentTerm;
  return terms[0]?.code || candidates[0] || '';
}
