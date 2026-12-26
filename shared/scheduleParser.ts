import type { TeachingSession } from './types.js';

const CHINESE_DAY_MAP: Record<string, number> = {
  '一': 1,
  '二': 2,
  '三': 3,
  '四': 4,
  '五': 5,
  '六': 6,
  '日': 7,
  '天': 7,
  '七': 7,
  '1': 1,
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
};

// 模块级预编译正则，避免批量解析数千课程时在循环内重复分配
const DAY_OF_WEEK_REGEX = /(?:星期|周)([一二三四五六日天七1-7])/;
const SECTION_RANGE_REGEX = /(\d+)\s*[-~至]\s*(\d+)/;
const SECTION_SINGLE_REGEX = /(\d+)/;
const WEEK_BIN_REGEX = /^[01]{4,}$/;
const DAY_PERIOD_REGEX =
  /(?:星期|周)([一二三四五六日天七1-7])\s*第?\s*(\d{1,2})\s*节?(?:\s*[-~至]\s*第?\s*(\d{1,2}))?\s*节/;
const WEEK_TOKEN_REGEX =
  /(?:第\s*)?(?:\d+(?:\s*[-~至]\s*\d+)?(?:\s*[,，、]\s*\d+(?:\s*[-~至]\s*\d+)?)*)\s*(?:[单双]周|周(?:\s*[（(][单双][)）])?)/;
const PURE_WEEK_CHARS_REGEX = /^[\d\s\-~至,，、()（）单双第]+$/;
const DASH_CHAR_SET = new Set(['-', '~', '至']);

// 弱引用缓存：针对不可变 weeks 数组实现 O(1) 位掩码复用，零内存泄漏
const weeksMaskCache = new WeakMap<readonly number[], number>();

export const DAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;

export function dayLabel(dayOfWeek: number): string {
  return DAY_LABELS[dayOfWeek - 1] ?? `周${dayOfWeek}`;
}

/**
 * 解析中文周次字符串为升序去重的周次数组。
 * 支持格式示例：
 * - "1-16周"
 * - "1-15周(单)" / "1-16单周" / "1-15(单)"
 * - "2-16周(双)" / "2-16双周"
 * - "1-8周,10-16周" / "1-4、6-12周"
 * - "第3周" / "3周" / "1,3,5,7周"
 */
export function parseWeekString(raw: string): number[] {
  if (!raw || !raw.trim()) {
    return rangeWeeks(1, 16, 'all');
  }
  const normalized = raw
    .replace(/[（【[]/g, '(')
    .replace(/[）】\]]/g, ')')
    .replace(/[、，]/g, ',')
    .replace(/至|～|~/g, '-')
    .trim();

  const weekSet = new Set<number>();
  const parts = normalized.split(',').map((s) => s.trim()).filter(Boolean);

  for (const part of parts) {
    let parity: 'all' | 'odd' | 'even' = 'all';
    if (part.includes('单')) parity = 'odd';
    else if (part.includes('双')) parity = 'even';

    const rangeMatch = part.match(/(\d+)\s*-\s*(\d+)/);
    if (rangeMatch) {
      const start = Math.max(1, Math.min(30, parseInt(rangeMatch[1], 10)));
      const end = Math.max(start, Math.min(30, parseInt(rangeMatch[2], 10)));
      for (const w of rangeWeeks(start, end, parity)) {
        weekSet.add(w);
      }
      continue;
    }

    const singleMatches = part.match(/\d+/g);
    if (singleMatches) {
      for (const m of singleMatches) {
        const w = parseInt(m, 10);
        if (w >= 1 && w <= 30) {
          if (parity === 'odd' && w % 2 === 0) continue;
          if (parity === 'even' && w % 2 === 1) continue;
          weekSet.add(w);
        }
      }
    }
  }

  if (weekSet.size === 0) {
    return rangeWeeks(1, 16, 'all');
  }
  return Array.from(weekSet).sort((a, b) => a - b);
}

/**
 * 解析二进制周次掩码字符串（金智 xsxkapp 中部分接口返回 weekBin，如 "1111111100000000"）
 */
export function parseWeekBinary(bin: string): number[] {
  const weeks: number[] = [];
  for (let i = 0; i < bin.length && i < 30; i++) {
    if (bin[i] === '1') weeks.push(i + 1);
  }
  return weeks;
}

export function rangeWeeks(start: number, end: number, parity: 'all' | 'odd' | 'even' = 'all'): number[] {
  const res: number[] = [];
  for (let w = start; w <= end; w++) {
    if (parity === 'odd' && w % 2 === 0) continue;
    if (parity === 'even' && w % 2 === 1) continue;
    res.push(w);
  }
  return res;
}

/**
 * 将周次数组压缩为优雅的中文表达，如 "1-16周"、"1-15周(单)"、"1-8,10-16周"
 */
export function formatWeeks(weeks: number[]): string {
  if (!weeks || weeks.length === 0) return '待定';
  const sorted = Array.from(new Set(weeks)).sort((a, b) => a - b);
  if (sorted.length === 1) return `第${sorted[0]}周`;

  const allOdd = sorted.every((w) => w % 2 === 1);
  const allEven = sorted.every((w) => w % 2 === 0);

  // 检查是否构成等差步长为2的连续单/双周
  if ((allOdd || allEven) && sorted.length >= 2) {
    let contiguousBy2 = true;
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] - sorted[i - 1] !== 2) {
        contiguousBy2 = false;
        break;
      }
    }
    if (contiguousBy2) {
      return `${sorted[0]}-${sorted[sorted.length - 1]}周(${allOdd ? '单' : '双'})`;
    }
  }

  // 合并连续段
  const segs: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i <= sorted.length; i++) {
    const cur = sorted[i];
    if (cur === prev + 1) {
      prev = cur;
    } else {
      segs.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = cur;
      prev = cur;
    }
  }
  return `${segs.join(',')}周`;
}

export function weeksToMask(weeks: readonly number[]): number {
  const cached = weeksMaskCache.get(weeks);
  if (cached !== undefined) return cached;

  let mask = 0;
  for (let i = 0; i < weeks.length; i++) {
    const w = weeks[i];
    if (w >= 1 && w <= 30) {
      mask |= 1 << (w - 1);
    }
  }
  weeksMaskCache.set(weeks, mask);
  return mask;
}

export function maskToWeeks(mask: number): number[] {
  const weeks: number[] = [];
  for (let w = 1; w <= 30; w++) {
    if ((mask & (1 << (w - 1))) !== 0) {
      weeks.push(w);
    }
  }
  return weeks;
}

export interface RawTeachingTimeItem {
  weekName?: string;
  week?: string;
  weekBin?: string;
  dayOfWeek?: string | number;
  dayOfWeekName?: string;
  beginSection?: string | number;
  endSection?: string | number;
  section?: string;
  teachingPlace?: string;
  classroomName?: string;
}

export function parseDayOfWeek(val: string | number | undefined): number {
  if (val === undefined || val === null) return 0;
  const str = String(val).trim();
  if (CHINESE_DAY_MAP[str]) return CHINESE_DAY_MAP[str];
  const m = str.match(DAY_OF_WEEK_REGEX);
  if (m && CHINESE_DAY_MAP[m[1]]) return CHINESE_DAY_MAP[m[1]];
  const num = parseInt(str, 10);
  if (num >= 1 && num <= 7) return num;
  return 0;
}

/**
 * 解析结构化 teachingTimeList（来自 publicCourse.do 或 programCourse.do 的 tcList）
 */
export function parseTeachingTimeList(list: RawTeachingTimeItem[] | undefined | null): TeachingSession[] {
  if (!Array.isArray(list) || list.length === 0) return [];
  const sessions: TeachingSession[] = [];
  const dedup = new Set<string>();

  for (const item of list) {
    const day = parseDayOfWeek(item.dayOfWeek ?? item.dayOfWeekName);
    if (day < 1 || day > 7) continue;

    let startPeriod = parseInt(String(item.beginSection ?? ''), 10);
    let endPeriod = parseInt(String(item.endSection ?? ''), 10);

    if ((Number.isNaN(startPeriod) || Number.isNaN(endPeriod)) && item.section) {
      const sm = item.section.match(SECTION_RANGE_REGEX);
      if (sm) {
        startPeriod = parseInt(sm[1], 10);
        endPeriod = parseInt(sm[2], 10);
      } else {
        const one = item.section.match(SECTION_SINGLE_REGEX);
        if (one) {
          startPeriod = parseInt(one[1], 10);
          endPeriod = startPeriod;
        }
      }
    }

    if (Number.isNaN(startPeriod) || startPeriod < 1) continue;
    if (Number.isNaN(endPeriod) || endPeriod < startPeriod) endPeriod = startPeriod;
    startPeriod = Math.min(11, Math.max(1, startPeriod));
    endPeriod = Math.min(11, Math.max(startPeriod, endPeriod));

    let weeks: number[] = [];
    if (item.weekBin && WEEK_BIN_REGEX.test(item.weekBin.trim())) {
      weeks = parseWeekBinary(item.weekBin.trim());
    }
    if (weeks.length === 0) {
      weeks = parseWeekString(item.weekName || item.week || '');
    }

    const location = (item.teachingPlace || item.classroomName || '').trim();
    const weekText = formatWeeks(weeks);
    const key = `${day}|${startPeriod}-${endPeriod}|${weeks.join(',')}|${location}`;
    if (dedup.has(key)) continue;
    dedup.add(key);

    sessions.push({
      dayOfWeek: day,
      startPeriod,
      endPeriod,
      weeks,
      weekText,
      location,
    });
  }

  return sortSessions(sessions);
}

/**
 * 解析 XJTU 组合式时间地点字符串，兼容 xkfw teachingPlace 与 jwxt YPSJDD 格式。
 */
export function parseTeachingPlaceString(raw: string | undefined | null): TeachingSession[] {
  if (!raw || !raw.trim()) return [];

  const normalized = raw.replace(/\r?\n/g, ';').trim();
  const segments = splitScheduleSegments(normalized);

  const sessions: TeachingSession[] = [];
  const dedup = new Set<string>();

  for (const seg of segments) {
    const clean = seg.trim();
    if (!clean) continue;

    const dpMatch = clean.match(DAY_PERIOD_REGEX);
    if (!dpMatch || dpMatch.index === undefined) continue;

    const beforeDay = clean.slice(0, dpMatch.index).trim();
    const afterPeriod = clean
      .slice(dpMatch.index + dpMatch[0].length)
      .replace(/^[\s(（]+|[\s)）]+$/g, '')
      .trim();

    const day = parseDayOfWeek(dpMatch[1]);
    const startPeriod = Math.min(11, Math.max(1, parseInt(dpMatch[2], 10)));
    const endPeriod = Math.min(
      11,
      Math.max(startPeriod, dpMatch[3] ? parseInt(dpMatch[3], 10) : startPeriod),
    );
    if (day < 1 || day > 7) continue;

    const { weekPart, prefixLocation } = extractWeeksAndPrefixLocation(beforeDay);
    const location = [prefixLocation, afterPeriod].filter(Boolean).join(' ').trim();

    const weeks = parseWeekString(weekPart);
    const weekText = formatWeeks(weeks);
    const key = `${day}|${startPeriod}-${endPeriod}|${weeks.join(',')}|${location}`;
    if (dedup.has(key)) continue;
    dedup.add(key);

    sessions.push({
      dayOfWeek: day,
      startPeriod,
      endPeriod,
      weeks,
      weekText,
      location,
    });
  }

  return sortSessions(sessions);
}

function extractWeeksAndPrefixLocation(beforeDay: string): {
  weekPart: string;
  prefixLocation: string;
} {
  if (!beforeDay) return { weekPart: '', prefixLocation: '' };

  const wm = beforeDay.match(WEEK_TOKEN_REGEX);
  if (wm && wm.index !== undefined) {
    const weekPart = wm[0].trim();
    const before = beforeDay.slice(0, wm.index).trim();
    const after = beforeDay.slice(wm.index + wm[0].length).trim();
    return {
      weekPart,
      prefixLocation: [before, after].filter(Boolean).join(' ').trim(),
    };
  }

  if (PURE_WEEK_CHARS_REGEX.test(beforeDay)) {
    return { weekPart: beforeDay, prefixLocation: '' };
  }
  return { weekPart: '', prefixLocation: beforeDay };
}

function nextNonSpaceIsDash(text: string, fromIdx: number): boolean {
  let idx = fromIdx;
  while (idx < text.length && text.charCodeAt(idx) <= 32) {
    idx++;
  }
  return idx < text.length && DASH_CHAR_SET.has(text[idx]);
}

/**
 * 智能切分多段课程时间：避免误切 "1-8,10-16周" 内部的逗号
 */
function splitScheduleSegments(text: string): string[] {
  const semiParts = text.split(/[;；]/).map((s) => s.trim()).filter(Boolean);
  const result: string[] = [];

  for (const part of semiParts) {
    let start = 0;
    let seenPeriodToken = false;
    for (let i = 0; i < part.length; i++) {
      const ch = part[i];
      if (ch === '节' && !nextNonSpaceIsDash(part, i + 1)) {
        seenPeriodToken = true;
      } else if ((ch === ',' || ch === '，') && seenPeriodToken) {
        const seg = part.slice(start, i).trim();
        if (seg) result.push(seg);
        start = i + 1;
        seenPeriodToken = false;
      }
    }
    const tail = part.slice(start).trim();
    if (tail) result.push(tail);
  }

  return result;
}

export function sortSessions(sessions: TeachingSession[]): TeachingSession[] {
  return [...sessions].sort((a, b) => {
    if (a.dayOfWeek !== b.dayOfWeek) return a.dayOfWeek - b.dayOfWeek;
    if (a.startPeriod !== b.startPeriod) return a.startPeriod - b.startPeriod;
    return (a.weeks[0] ?? 0) - (b.weeks[0] ?? 0);
  });
}

export function formatSessionsSummary(sessions: TeachingSession[]): string {
  if (!sessions.length) return '时间待定';
  return sessions
    .map((s) => `${s.weekText} ${dayLabel(s.dayOfWeek)} ${s.startPeriod}-${s.endPeriod}节`)
    .join('；');
}

export function formatLocationsSummary(sessions: TeachingSession[], fallback = ''): string {
  const locs = Array.from(new Set(sessions.map((s) => s.location).filter(Boolean)));
  if (locs.length > 0) return locs.join(', ');
  return fallback;
}
