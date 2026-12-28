import type { TeachingSession } from './types.js';

const CHINESE_DAY_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  日: 7,
  天: 7,
  七: 7,
  '1': 1,
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
};

// 模块级预编译正则，避免批量解析数千课程时在循环内重复分配
const DAY_OF_WEEK_REGEX = /(?:星期|周|礼拜)\s*([一二三四五六日天七1-7])/;
const SECTION_RANGE_REGEX = /(\d+)\s*[-~～—–−至到]\s*(\d+)/;
const SECTION_SINGLE_REGEX = /(\d+)/;
const WEEK_BIN_REGEX = /^[01]{4,}$/;
const FULLWIDTH_DIGIT_REGEX = /[０-９]/g;
const HTML_BR_REGEX = /<br\s*\/?>/gi;
const HTML_TAG_REGEX = /<\/?[a-z][^>]*>/gi;

// 单条周次子句核心：支持 1-16周、1-8,10-16周、1-15周(单/单周)、1-15周单、1-15(单)周、1-15(单)、第3周、单周/双周
// 上限限定逗号段数与子句数，彻底杜绝超长畸形数字串在 COMPOUND_WEEK 正则中的二次扫描放大
const WEEK_NUM_LIST = String.raw`\d{1,2}(?:\s*-\s*\d{1,2})?(?:\s*[,，、]\s*\d{1,2}(?:\s*-\s*\d{1,2})?){0,24}`;
const PARITY_PAREN = String.raw`[（(\[【]\s*[单双全]周?\s*[)）\]】]`;
const PARITY_BARE = String.raw`(?:[单双全]周|[单双全](?=$|[\s,，、;；/|()（）\[\]【】{}]|星期|周|礼拜|第|\d))`;
const WEEK_CLAUSE_CORE = String.raw`(?:(?:第\s*)?${WEEK_NUM_LIST}\s*(?:[单双全]周|(?:${PARITY_PAREN}\s*)?周(?:\s*(?:${PARITY_PAREN}|${PARITY_BARE}))?|${PARITY_PAREN})|[单双全]周)`;
const WRAPPED_OR_BARE_WEEK_CLAUSE = String.raw`(?:[（(\[【{]\s*${WEEK_CLAUSE_CORE}\s*[)）\]】}]|${WEEK_CLAUSE_CORE})`;
const COMPOUND_WEEK_SOURCE = String.raw`${WRAPPED_OR_BARE_WEEK_CLAUSE}(?:\s*[,，、]\s*${WRAPPED_OR_BARE_WEEK_CLAUSE}){0,16}`;

const WEEK_BOUNDARY_PREFIX = String.raw`(?:^|[\s,，;；/|()（）\[\]【】{}:：]|(?<=[\u4e00-\u9fff]))`;
const COMPOUND_WEEK_FIND_REGEX = new RegExp(`(${COMPOUND_WEEK_SOURCE})`, 'g');
const COMPOUND_WEEK_TRAILING_REGEX = new RegExp(
  `(?:${WEEK_BOUNDARY_PREFIX}|(?=[（(\\[【{]))(${COMPOUND_WEEK_SOURCE})(?:\\s*/\\s*|\\s*)$`,
);
const PURE_WEEK_CHARS_REGEX = /^[\d\s\-~～—–−至到,，、()（）\[\]【】{}单双全第周]+$/;
const LEADING_PARITY_REGEX = new RegExp(
  `^\\s*(?:${PARITY_PAREN}|([单双]周))(?:\\s+|(?=[,，;；]|$))`,
);

const MAX_SCHEDULE_INPUT_LEN = 1024;
const MAX_WEEK_INPUT_LEN = 256;

// 星期 + (可选内联周次) + 节次锚点正则
// 支持：星期一 1-2节、周一 第1节-第2节、星期一、星期三 1-2节、星期一 1-16周 3-4节、星期一(1-2节)、星期一 第1,2,3节、星期一 1-2节,3-4节、星期一 1-2 中2-1200、1-4周/星期三/第5节-第8节/许鹏国,崔琦/测量室
// 注意：PERIOD_ATOM_WITH_JIE 严格拆分为「带连字符的第X节-第Y节」与「无内嵌节字的区间/逗号序列」，
// 彻底消除与外层 PERIOD_MULTI_WITH_JIE 的语法歧义，确保最坏情况保持严格线性 O(N) 无 ReDoS。
const DAY_GROUP_SOURCE = String.raw`(?:(?:星期|礼拜)\s*[一二三四五六日天七1-7]|(?<![\d单双全)）\]】])周\s*[一二三四五六日天七]|(?<![\d单双全)）\]】\u4e00-\u9fff])周[1-7](?![\d-]*周))(?:\s*[,，、/]\s*(?:(?:星期|礼拜|周)\s*)?[一二三四五六日天七])*`;
const PERIOD_ATOM_WITH_JIE = String.raw`第?\s*\d{1,2}(?:\s*小?节\s*-\s*第?\s*\d{1,2}|(?:\s*-\s*第?\s*\d{1,2}|\s*[,，、]\s*\d{1,2})+)?\s*小?节`;
const PERIOD_MULTI_WITH_JIE = String.raw`${PERIOD_ATOM_WITH_JIE}(?:\s*[,，、]\s*${PERIOD_ATOM_WITH_JIE})*`;
const PERIOD_WRAPPED_WITH_JIE = String.raw`[（(\[【]\s*${PERIOD_MULTI_WITH_JIE}\s*[)）\]】]`;
const PERIOD_NO_JIE_RANGE = String.raw`(?:[（(\[【]\s*\d{1,2}\s*-\s*\d{1,2}\s*[)）\]】]|\d{1,2}\s*-\s*\d{1,2}(?!\s*(?:\d|周|[单双全]|[-~～—–−至到])))`;
const PERIOD_GROUP_SOURCE = String.raw`(?:${PERIOD_WRAPPED_WITH_JIE}|${PERIOD_MULTI_WITH_JIE}|${PERIOD_NO_JIE_RANGE})`;

const ANCHOR_REGEX = new RegExp(
  `(${DAY_GROUP_SOURCE})(?:[\\s:：/]*(${COMPOUND_WEEK_SOURCE}))?(?:[\\s:：/]*)(${PERIOD_GROUP_SOURCE})`,
  'g',
);

const PLACE_KEYWORD_REGEX =
  /(?:校区|教学|主楼|中[一二三123]|东[一二三123]|西[一二三123]|教[一二三123]|楼|馆|室|场|厅|中心|基地|实验|实训|机房|车间|厂|园|港|工程坊|操场|多媒体|在线|线上|线下|校外|待定|学院|医院|附院|区|所|站|廊|台|池|房|棚|库|亭|桥|路|街|广场|体育)/;
const CHINESE_PERSON_NAME_REGEX = /^[\u4e00-\u9fff·]{2,4}$/;

// 弱引用缓存：针对不可变 weeks 数组实现 O(1) 位掩码复用，零内存泄漏
const weeksMaskCache = new WeakMap<readonly number[], number>();

export const DAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;

export function dayLabel(dayOfWeek: number): string {
  return DAY_LABELS[dayOfWeek - 1] ?? `周${dayOfWeek}`;
}

function normalizeBasicChars(raw: string): string {
  return raw
    .replace(FULLWIDTH_DIGIT_REGEX, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/&nbsp;/gi, ' ')
    .replace(/\u3000/g, ' ')
    .replace(/[～~—–−]/g, '-')
    .replace(/(\d)\s*[至到]\s*(\d)/g, '$1-$2');
}

function normalizeRawScheduleText(raw: string): string {
  return normalizeBasicChars(raw)
    .replace(HTML_BR_REGEX, ';')
    .replace(/\r?\n/g, ';')
    .replace(/\t+/g, ' ')
    .replace(HTML_TAG_REGEX, ' ')
    .replace(/[ \f\v]{2,}/g, ' ')
    .trim();
}

/**
 * 解析中文周次字符串为升序去重的周次数组。
 * 支持格式示例：
 * - "1-16周" / "1～16周" / "第1-16周"
 * - "1-15周(单)" / "1-15周(单周)" / "1-15周单" / "1-15(单)周" / "1-16单周" / "1-15(单)" / "单周"
 * - "2-16周(双)" / "2-16双周" / "双周"
 * - "1-8周,10-16周" / "1-5周,7-9周,11周" / "1-4、6-12周" / "1-8周 10-16周"
 * - "1-7,9-15周(单)"（尾部单双周自动继承至同组前面未标周的区间）
 * - "1-8周(单),9-16周(双)"（分段混合单双周）
 * - "第3周" / "3周" / "1,3,5,7周"
 */
export function parseWeekString(raw: string): number[] {
  if (!raw || !raw.trim()) {
    return rangeWeeks(1, 16, 'all');
  }
  const trimmed = raw.trim().slice(0, MAX_WEEK_INPUT_LEN);
  if (WEEK_BIN_REGEX.test(trimmed)) {
    const binWeeks = parseWeekBinary(trimmed);
    return binWeeks.length > 0 ? binWeeks : rangeWeeks(1, 16, 'all');
  }

  const normalized = normalizeBasicChars(trimmed)
    .replace(/[（【[{]/g, '(')
    .replace(/[）】\]}]/g, ')')
    .replace(/[、，]/g, ',')
    // 兼容空格分隔的多段周次，如 "1-8周 10-16周" / "1-8周(单) 10-16周(双)"
    .replace(/(周(?:\s*\([单双全]周?\)|\s*[单双全])?)\s+(?=(?:第\s*)?\d)/g, '$1,')
    .trim();

  const parts = normalized
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  // 从后向前传播单双周属性，确保 "1-7,9-15周(单)" 将单周正确应用到 1-7，
  // 同时 "1-8周,9-15周(单)" 中已带 "周" 的 1-8周 保持全周不受影响。
  const effectiveParities: Array<'all' | 'odd' | 'even'> = new Array(parts.length).fill('all');
  let inheritedParity: 'all' | 'odd' | 'even' = 'all';

  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i];
    let explicit: 'all' | 'odd' | 'even' | null = null;
    if (part.includes('单')) explicit = 'odd';
    else if (part.includes('双')) explicit = 'even';
    else if (part.includes('全')) explicit = 'all';

    const closesGroup = part.includes('周') || explicit !== null;
    if (closesGroup) {
      effectiveParities[i] = explicit ?? 'all';
      inheritedParity = effectiveParities[i];
    } else {
      effectiveParities[i] = inheritedParity;
    }
  }

  const weekSet = new Set<number>();

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const parity = effectiveParities[i];
    let remainder = part;

    for (const m of part.matchAll(/(\d+)\s*-\s*(\d+)/g)) {
      const start = Math.max(1, Math.min(30, parseInt(m[1], 10)));
      const end = Math.max(start, Math.min(30, parseInt(m[2], 10)));
      for (const w of rangeWeeks(start, end, parity)) {
        weekSet.add(w);
      }
      remainder = remainder.replace(m[0], ' ');
    }

    const singleMatches = remainder.match(/\d+/g);
    if (singleMatches) {
      for (const sm of singleMatches) {
        const w = parseInt(sm, 10);
        if (w >= 1 && w <= 30) {
          if (parity === 'odd' && w % 2 === 0) continue;
          if (parity === 'even' && w % 2 === 1) continue;
          weekSet.add(w);
        }
      }
    }
  }

  if (weekSet.size === 0) {
    if (normalized.includes('单')) return rangeWeeks(1, 16, 'odd');
    if (normalized.includes('双')) return rangeWeeks(2, 16, 'even');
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

export function rangeWeeks(
  start: number,
  end: number,
  parity: 'all' | 'odd' | 'even' = 'all',
): number[] {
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
  weeks?: string;
  weekBin?: string;
  weekDescription?: string;
  skzc?: string;
  SKZC?: string;
  zcmc?: string;
  ZCMC?: string;
  dayOfWeek?: string | number;
  dayOfWeekName?: string;
  weekDay?: string | number;
  skxq?: string | number;
  SKXQ?: string | number;
  day?: string | number;
  beginSection?: string | number;
  startSection?: string | number;
  beginSec?: string | number;
  ksjc?: string | number;
  KSJC?: string | number;
  endSection?: string | number;
  endSec?: string | number;
  jsjc?: string | number;
  JSJC?: string | number;
  section?: string;
  sectionName?: string;
  jc?: string;
  skjc?: string;
  teachingPlace?: string;
  classroomName?: string;
  classroom?: string;
  place?: string;
  placeName?: string;
  jasmc?: string;
  JASMC?: string;
  skdd?: string;
  SKDD?: string;
  teachingBuildingName?: string;
  campusName?: string;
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

function parsePeriodSpans(rawSpec: string): Array<[number, number]> {
  const normalized = normalizeBasicChars(rawSpec)
    .replace(/[（(\[【)）\]】]/g, '')
    .replace(/小?节\s*-\s*第?/g, '-')
    .trim();

  if (!normalized) return [];

  // 若包含多个以 "节" 结尾的分段（如 "1-2节,3-4节" 或 "1-2节、5-6节"），拆成独立段
  const subParts = normalized
    .split(/小?节[\s,，、/]+/)
    .map((s) => s.replace(/小?节$/g, '').replace(/^第\s*/, '').trim())
    .filter(Boolean);

  const spans: Array<[number, number]> = [];
  for (const part of subParts) {
    const rm = part.match(SECTION_RANGE_REGEX);
    if (rm) {
      const a = parseInt(rm[1], 10);
      const b = parseInt(rm[2], 10);
      if (a >= 1 && a <= 11 && b >= a && b <= 11) {
        spans.push([a, b]);
      }
      continue;
    }

    const nums = (part.match(/\d+/g) ?? [])
      .map((n) => parseInt(n, 10))
      .filter((n) => n >= 1 && n <= 11);

    if (nums.length === 0) continue;
    const sorted = Array.from(new Set(nums)).sort((a, b) => a - b);
    let start = sorted[0];
    let prev = sorted[0];
    for (let i = 1; i <= sorted.length; i++) {
      const cur = sorted[i];
      if (cur === prev + 1) {
        prev = cur;
      } else {
        spans.push([start, prev]);
        start = cur;
        prev = cur;
      }
    }
  }

  return spans;
}

function firstNonEmptyStr(...values: Array<string | number | undefined | null>): string {
  for (const v of values) {
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (s) return s;
  }
  return '';
}

/**
 * 若某结构化对象的地点字段本身塞进了 "1-16周 星期一 1-2节 中2-1200" 这样的复合串，
 * 仅提取其中干净的教室部分；若是纯教室名则原样清理后返回。
 */
function sanitizeStructuredLocation(rawLoc: string, building?: string): string {
  const trimmed = cleanLocationText(rawLoc);
  if (!trimmed) return cleanLocationText(building || '');

  const parsedFromLoc = parseTeachingPlaceString(trimmed);
  if (parsedFromLoc.length > 0) {
    const extracted = Array.from(new Set(parsedFromLoc.map((s) => s.location).filter(Boolean)));
    if (extracted.length > 0) return extracted.join(', ');
    return cleanLocationText(building || '');
  }

  const b = cleanLocationText(building || '');
  if (b && !trimmed.includes(b)) {
    return `${b} ${trimmed}`.trim();
  }
  return trimmed;
}

/**
 * 解析结构化 teachingTimeList（来自 publicCourse.do / programCourse.do / recommendedCourse.do）
 */
export function parseTeachingTimeList(
  list: RawTeachingTimeItem[] | undefined | null,
): TeachingSession[] {
  if (!Array.isArray(list) || list.length === 0) return [];
  const sessions: TeachingSession[] = [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const day = parseDayOfWeek(
      item.dayOfWeek ?? item.dayOfWeekName ?? item.weekDay ?? item.skxq ?? item.SKXQ ?? item.day,
    );
    if (day < 1 || day > 7) continue;

    const rawStart = item.beginSection ?? item.startSection ?? item.beginSec ?? item.ksjc ?? item.KSJC;
    const rawEnd = item.endSection ?? item.endSec ?? item.jsjc ?? item.JSJC;
    let spans: Array<[number, number]> = [];

    const startPeriod = parseInt(String(rawStart ?? ''), 10);
    const endPeriod = parseInt(String(rawEnd ?? ''), 10);
    if (!Number.isNaN(startPeriod) && startPeriod >= 1 && startPeriod <= 11) {
      const safeEnd =
        !Number.isNaN(endPeriod) && endPeriod >= startPeriod
          ? Math.min(11, endPeriod)
          : startPeriod;
      spans.push([startPeriod, safeEnd]);
    } else {
      const sectionStr = firstNonEmptyStr(item.section, item.sectionName, item.jc, item.skjc);
      if (sectionStr) {
        spans = parsePeriodSpans(sectionStr);
        if (spans.length === 0) {
          const one = sectionStr.match(SECTION_SINGLE_REGEX);
          if (one) {
            const p = parseInt(one[1], 10);
            if (p >= 1 && p <= 11) spans.push([p, p]);
          }
        }
      }
    }

    if (spans.length === 0) continue;

    let weeks: number[] = [];
    const binCandidate = firstNonEmptyStr(item.weekBin, item.skzc, item.SKZC);
    if (binCandidate && WEEK_BIN_REGEX.test(binCandidate)) {
      weeks = parseWeekBinary(binCandidate);
    }
    if (weeks.length === 0) {
      const weekStr = firstNonEmptyStr(
        item.weekName,
        item.zcmc,
        item.ZCMC,
        item.weekDescription,
        item.week,
        item.weeks,
        item.skzc,
        item.SKZC,
      );
      weeks = parseWeekString(weekStr);
    }

    const rawLoc = firstNonEmptyStr(
      item.teachingPlace,
      item.classroomName,
      item.classroom,
      item.jasmc,
      item.JASMC,
      item.placeName,
      item.place,
      item.skdd,
      item.SKDD,
    );
    const location = sanitizeStructuredLocation(rawLoc, item.teachingBuildingName);
    const weekText = formatWeeks(weeks);

    for (const [sp, ep] of spans) {
      sessions.push({
        dayOfWeek: day,
        startPeriod: sp,
        endPeriod: ep,
        weeks,
        weekText,
        location,
      });
    }
  }

  return mergeAndSortSessions(sessions);
}

/**
 * 仅在整段文本由一对匹配的括号整体包裹时剥离外层括号，
 * 避免误伤 "中2-1200(多媒体)" 或 "(兴庆) (中2-1200)" 的内部括号。
 */
function stripOuterParens(raw: string): string {
  let s = raw.trim();
  const pairs: Record<string, string> = {
    '(': ')',
    '（': '）',
    '[': ']',
    '【': '】',
    '{': '}',
  };

  while (s.length >= 2) {
    const open = s[0];
    const close = pairs[open];
    if (!close || s[s.length - 1] !== close) break;

    let depth = 0;
    let wrapsEntire = true;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === open) depth++;
      else if (s[i] === close) {
        depth--;
        if (depth === 0 && i < s.length - 1) {
          wrapsEntire = false;
          break;
        }
      }
    }
    if (!wrapsEntire || depth !== 0) break;
    s = s.slice(1, -1).trim();
  }

  return s;
}

function matchesTeacherNameTokens(seg: string, teacherName?: string): boolean {
  if (!teacherName || !teacherName.trim()) return false;
  const segTokens = seg
    .trim()
    .split(/[,，、\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (segTokens.length === 0) return false;

  const teacherTokens = new Set(
    teacherName
      .split(/[,，、/\s]+/)
      .map((t) => t.trim())
      .filter(Boolean),
  );
  return teacherTokens.size > 0 && segTokens.every((t) => teacherTokens.has(t));
}

function isLikelyTeacherSegment(
  seg: string,
  teacherName?: string,
  allowHeuristic = true,
): boolean {
  const trimmed = seg.trim();
  if (!trimmed) return false;
  if (matchesTeacherNameTokens(trimmed, teacherName)) return true;
  if (!allowHeuristic) return false;

  const segTokens = trimmed
    .split(/[,，、\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (segTokens.length === 0) return false;

  if (/\d/.test(trimmed) || PLACE_KEYWORD_REGEX.test(trimmed)) {
    return false;
  }

  return segTokens.length <= 6 && segTokens.every((t) => CHINESE_PERSON_NAME_REGEX.test(t));
}

function cleanLocationText(raw: string, teacherName?: string): string {
  if (!raw) return '';
  let s = raw
    .trim()
    .replace(/^[\s,，;；:：/|、]+|[\s,，;；:：/|、]+$/g, '')
    .trim();
  s = stripOuterParens(s);
  s = s.replace(/^[\s,，;；:：/|、]+|[\s,，;；:：/|、]+$/g, '').trim();

  // 兼容西交实践/工程训练等斜杠分隔串（如 "/许鹏国,崔琦/测量室"），自动剥离其中的教师名段，保留干净地点
  // 注意：最后一段仅在显式命中 teacherName 时才剥离，避免把 "热加工"/"钳工" 等短工坊名误判为人名
  if (s.includes('/')) {
    const parts = s
      .split('/')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length >= 2) {
      const nonTeacherParts = parts.filter(
        (p, idx) => !isLikelyTeacherSegment(p, teacherName, idx < parts.length - 1),
      );
      if (nonTeacherParts.length < parts.length) {
        s = (nonTeacherParts.length > 0 ? nonTeacherParts : [parts[parts.length - 1]]).join(' ');
      }
    } else if (parts.length === 1) {
      s = parts[0];
    }
  }

  if (matchesTeacherNameTokens(s, teacherName)) {
    return '';
  }

  s = s.replace(/\s{2,}/g, ' ').trim();
  return s;
}

function parseDaysFromGroup(dayGroup: string): number[] {
  const days: number[] = [];
  const seen = new Set<number>();

  // 首个必须带 星期/周/礼拜 前缀
  const firstMatch = dayGroup.match(/(?:星期|周|礼拜)\s*([一二三四五六日天七1-7])/);
  if (firstMatch) {
    const d = CHINESE_DAY_MAP[firstMatch[1]];
    if (d && !seen.has(d)) {
      seen.add(d);
      days.push(d);
    }
    const rest = dayGroup.slice((firstMatch.index ?? 0) + firstMatch[0].length);
    for (const m of rest.matchAll(/(?:(?:星期|周|礼拜)\s*)?([一二三四五六日天七])/g)) {
      const extra = CHINESE_DAY_MAP[m[1]];
      if (extra && !seen.has(extra)) {
        seen.add(extra);
        days.push(extra);
      }
    }
  }

  return days;
}

function peelTrailingWeek(text: string): { rest: string; weekPart: string } {
  const trimmed = text.trim();
  if (!trimmed) return { rest: '', weekPart: '' };

  const m = trimmed.match(COMPOUND_WEEK_TRAILING_REGEX);
  if (m && m[1]) {
    const startIdx = trimmed.lastIndexOf(m[1]);
    if (startIdx >= 0) {
      return {
        rest: trimmed.slice(0, startIdx).trim(),
        weekPart: m[1].trim(),
      };
    }
  }
  return { rest: trimmed, weekPart: '' };
}

function extractWeeksAndLocation(
  raw: string,
  teacherName?: string,
): { weekPart: string; location: string } {
  const trimmed = stripOuterParens(raw).trim();
  if (!trimmed) return { weekPart: '', location: '' };

  // 先检查所有匹配到的复合周次串（要求前边界合法，避免切进 "教2-100" 等教室号）
  COMPOUND_WEEK_FIND_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = COMPOUND_WEEK_FIND_REGEX.exec(trimmed)) !== null) {
    const idx = match.index;
    const prevChar = idx > 0 ? trimmed[idx - 1] : '';
    const startsWithBracket = /^[（(\[【{]/.test(match[1]);
    const validBoundary =
      idx === 0 ||
      startsWithBracket ||
      /[\s,，;；/|()（）\[\]【】{}:：\u4e00-\u9fff]/.test(prevChar);
    if (!validBoundary) continue;

    const weekPart = match[1].trim();
    const before = trimmed.slice(0, idx).trim();
    const after = trimmed.slice(idx + match[0].length).trim();
    const combinedLoc = cleanLocationText(
      [cleanLocationText(before, teacherName), cleanLocationText(after, teacherName)]
        .filter(Boolean)
        .join(' '),
      teacherName,
    );
    return { weekPart, location: combinedLoc };
  }

  if (PURE_WEEK_CHARS_REGEX.test(trimmed) && /\d/.test(trimmed)) {
    return { weekPart: trimmed, location: '' };
  }

  return { weekPart: '', location: cleanLocationText(trimmed, teacherName) };
}

interface ParsedAnchor {
  start: number;
  end: number;
  days: number[];
  inlineWeek: string;
  periodSpans: Array<[number, number]>;
}

function findDayPeriodAnchors(chunk: string): ParsedAnchor[] {
  const anchors: ParsedAnchor[] = [];
  ANCHOR_REGEX.lastIndex = 0;

  let m: RegExpExecArray | null;
  while ((m = ANCHOR_REGEX.exec(chunk)) !== null) {
    const days = parseDaysFromGroup(m[1]);
    const periodSpans = parsePeriodSpans(m[3]);
    if (days.length === 0 || periodSpans.length === 0) continue;

    anchors.push({
      start: m.index,
      end: m.index + m[0].length,
      days,
      inlineWeek: (m[2] || '').trim(),
      periodSpans,
    });
  }

  return anchors;
}

function splitHardChunks(normalized: string): string[] {
  return normalized
    .split(/[;；|]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 解析 XJTU 组合式时间地点字符串，全面兼容 xkfw teachingPlace 与 jwxt YPSJDD 的各种变体格式：
 * - 标准格式：1-16周 星期一 1-2节 中2-1200
 * - 多段复数周次：1-5周,7-9周,11周 星期二 1-2节 A-214 / 1-8周(单),9-16周(双) 星期三 3-4节 教二-100
 * - 单双周变体：1-15周(单) / 1-15周(单周) / 1-15周单 / 1-15(单)周 / 1-15单周 / 1-15(单) / 单周
 * - 任意语序：地点+周次+星期+节次 / 星期+周次+节次+地点 / 星期+节次+周次+地点 / 星期+节次+地点(周次)
 * - 多段分隔：逗号、分号、空格、<br>、换行符、竖线、斜杠
 * - 节次变体：第1节-第2节 / 第1-2小节 / 1～2节 / 第1,2,3节 / 1-2节,3-4节 / (1-2节) / 1-2
 * - 共享简写：1-16周 星期一、星期三 1-2节 中2-1200 / 同串内后续缺省周次继承
 * - 括号保护：保留 "中2-1200(多媒体)" 完整括号，同时剥离外层包裹 "(中2-1200)"
 */
export function parseTeachingPlaceString(
  raw: string | undefined | null,
  teacherName?: string,
): TeachingSession[] {
  if (!raw || !raw.trim()) return [];

  const bounded = raw.length > MAX_SCHEDULE_INPUT_LEN ? raw.slice(0, MAX_SCHEDULE_INPUT_LEN) : raw;
  const normalized = normalizeRawScheduleText(bounded);
  const chunks = splitHardChunks(normalized);
  const sessions: TeachingSession[] = [];
  let lastExplicitWeeks: number[] | null = null;

  for (const chunk of chunks) {
    const anchors = findDayPeriodAnchors(chunk);
    if (anchors.length === 0) continue;

    // 预分析首段前缀与末段后缀，判断整段是否采用 "地点前置 (地点 [周次] 星期 节次)" 语序
    const rawPrefix0 = chunk.slice(0, anchors[0].start).trim();
    const rawSuffixLast = chunk.slice(anchors[anchors.length - 1].end).trim();
    const parsedPrefix0 = extractWeeksAndLocation(rawPrefix0, teacherName);
    const isPrefixLocationStyle = Boolean(parsedPrefix0.location) && !rawSuffixLast;

    // 为每个锚点准备专属的 prefixText 与 suffixText
    const prefixTexts: string[] = new Array(anchors.length).fill('');
    const suffixTexts: string[] = new Array(anchors.length).fill('');
    prefixTexts[0] = rawPrefix0;
    suffixTexts[anchors.length - 1] = rawSuffixLast;

    for (let i = 0; i < anchors.length - 1; i++) {
      const between = chunk.slice(anchors[i].end, anchors[i + 1].start);
      const trimmedBetween = between.trim();
      if (!trimmedBetween) continue;

      // 情况 1：锚点 i 后紧跟逗号分隔符，或斜杠后仅剩纯周次（说明锚点 i 无后缀文本，整段归属锚点 i+1 的前缀）
      if (/^[,，]/.test(trimmedBetween)) {
        prefixTexts[i + 1] = trimmedBetween.replace(/^[,，]+/, '').trim();
        continue;
      }
      if (/^\/+/.test(trimmedBetween)) {
        const afterSlash = trimmedBetween.replace(/^\/+/, '').replace(/\/+$/, '').trim();
        const parsedSlash = extractWeeksAndLocation(afterSlash, teacherName);
        if (parsedSlash.weekPart && !parsedSlash.location) {
          prefixTexts[i + 1] = afterSlash;
          continue;
        }
      }

      // 检查当前锚点 i 是否已拥有周次（前缀或内联），以及下一个锚点 i+1 是否已有内联或后缀周次
      const curHasWeek =
        Boolean(anchors[i].inlineWeek) ||
        Boolean(extractWeeksAndLocation(prefixTexts[i], teacherName).weekPart);
      const nextSuffixLooksWeek =
        i + 1 === anchors.length - 1 &&
        Boolean(extractWeeksAndLocation(rawSuffixLast, teacherName).weekPart);
      const nextHasInlineWeek = Boolean(anchors[i + 1].inlineWeek) || nextSuffixLooksWeek;

      // 尝试剥离末尾属于锚点 i+1 的周次前缀（例如 "中2-1200 1-16周" 或 "/许鹏国,崔琦/测量室,5-8周/"）
      const { rest, weekPart } = peelTrailingWeek(trimmedBetween);
      const canAssignTrailingWeekToNext =
        Boolean(weekPart) &&
        (!nextHasInlineWeek || curHasWeek || /[,，/]\s*$/.test(rest));

      if (canAssignTrailingWeekToNext) {
        if (isPrefixLocationStyle) {
          prefixTexts[i + 1] = trimmedBetween;
        } else if (/[,，/]\s*$/.test(rest)) {
          // 例如 "兴庆校区,中2-1200, 1-16周" 或 "/许鹏国,崔琦/测量室,5-8周/" -> 分隔符前的整段归属锚点 i
          suffixTexts[i] = rest.replace(/[,，/]+\s*$/, '').trim();
          prefixTexts[i + 1] = weekPart;
        } else {
          // 例如 "中2-1200, 兴庆校区 主楼B202 1-16周" -> 仅当最后一个逗号位于最后一个斜杠之后才切分，避免切进 "/许鹏国,崔琦/测量室"
          const lastComma = Math.max(rest.lastIndexOf(','), rest.lastIndexOf('，'));
          const lastSlash = rest.lastIndexOf('/');
          if (lastComma > 0 && lastComma > lastSlash) {
            suffixTexts[i] = rest.slice(0, lastComma).trim();
            prefixTexts[i + 1] = `${rest.slice(lastComma + 1).trim()} ${weekPart}`.trim();
          } else {
            suffixTexts[i] = rest.trim();
            prefixTexts[i + 1] = weekPart;
          }
        }
      } else if (/[,，/]$/.test(trimmedBetween)) {
        suffixTexts[i] = trimmedBetween.replace(/[,，/]+$/, '').trim();
      } else if (isPrefixLocationStyle) {
        prefixTexts[i + 1] = trimmedBetween;
      } else {
        suffixTexts[i] = trimmedBetween;
      }
    }

    for (let i = 0; i < anchors.length; i++) {
      const anchor = anchors[i];
      const pref = extractWeeksAndLocation(prefixTexts[i], teacherName);

      // 处理紧跟节次后的独立单双周标注（如 "1-15周 星期一 1-2节(单) 中2-1200"）
      let rawSuff = suffixTexts[i];
      let trailingParityHint = '';
      const leadingParity = rawSuff.match(LEADING_PARITY_REGEX);
      if (leadingParity) {
        trailingParityHint = leadingParity[0].trim();
        rawSuff = rawSuff.slice(leadingParity[0].length).trim();
      }

      const suff = extractWeeksAndLocation(rawSuff, teacherName);

      let weekPart = anchor.inlineWeek || pref.weekPart || suff.weekPart;
      if (weekPart && trailingParityHint && !/[单双]/.test(weekPart)) {
        weekPart = `${weekPart}${trailingParityHint}`;
      } else if (!weekPart && trailingParityHint) {
        weekPart = trailingParityHint;
      }

      let weeks: number[];
      if (weekPart) {
        weeks = parseWeekString(weekPart);
        lastExplicitWeeks = weeks;
      } else if (lastExplicitWeeks && lastExplicitWeeks.length > 0) {
        weeks = [...lastExplicitWeeks];
      } else {
        weeks = rangeWeeks(1, 16, 'all');
      }

      const location = cleanLocationText(
        [pref.location, suff.location].filter(Boolean).join(' '),
        teacherName,
      );
      const weekText = formatWeeks(weeks);

      for (const day of anchor.days) {
        for (const [startPeriod, endPeriod] of anchor.periodSpans) {
          sessions.push({
            dayOfWeek: day,
            startPeriod,
            endPeriod,
            weeks,
            weekText,
            location,
          });
        }
      }
    }
  }

  return mergeAndSortSessions(sessions);
}

/**
 * 合并同一教学班在相同星期、节次、教室下的分段周次（例如多教师分前后半学期授课），
 * 彻底消除课表上同门课同格出现重复半宽卡片的问题。
 */
export function mergeAndSortSessions(sessions: TeachingSession[]): TeachingSession[] {
  if (sessions.length <= 1) return sortSessions(sessions);

  const grouped = new Map<string, TeachingSession>();
  for (const s of sessions) {
    const key = `${s.dayOfWeek}|${s.startPeriod}-${s.endPeriod}|${s.location}`;
    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, {
        ...s,
        weeks: Array.from(new Set(s.weeks)).sort((a, b) => a - b),
      });
    } else {
      const mergedWeeks = Array.from(new Set([...existing.weeks, ...s.weeks])).sort(
        (a, b) => a - b,
      );
      existing.weeks = mergedWeeks;
      existing.weekText = formatWeeks(mergedWeeks);
    }
  }

  return sortSessions(Array.from(grouped.values()));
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
  // 若已成功解析出上课节次但教室确实待定，禁止把原始时间串当成教室回填显示
  if (sessions.length > 0 && fallback && parseTeachingPlaceString(fallback).length > 0) {
    return '';
  }
  return cleanLocationText(fallback);
}

/**
 * 利用备选会话列表（如教务系统全校课表或解析后的 teachingPlace）为缺少教室的会话精准回填上课地点。
 */
export function backfillSessionLocations(
  targetSessions: TeachingSession[],
  sourceSessions: TeachingSession[],
): { sessions: TeachingSession[]; filled: boolean } {
  if (targetSessions.length === 0 || sourceSessions.length === 0) {
    return { sessions: targetSessions, filled: false };
  }
  const hasMissing = targetSessions.some((s) => !s.location);
  if (!hasMissing) return { sessions: targetSessions, filled: false };

  let filled = false;
  const next = targetSessions.map((s) => {
    if (s.location) return s;

    // 1) 优先精确匹配：同星期 + 同节次 + 周次有交集
    const sMask = weeksToMask(s.weeks);
    const exact = sourceSessions.find(
      (cand) =>
        cand.location &&
        cand.dayOfWeek === s.dayOfWeek &&
        cand.startPeriod === s.startPeriod &&
        cand.endPeriod === s.endPeriod &&
        (sMask & weeksToMask(cand.weeks)) !== 0,
    );
    if (exact) {
      filled = true;
      return { ...s, location: exact.location };
    }

    // 2) 次优匹配：同星期 + 节次重叠 + 周次有交集
    const overlap = sourceSessions.find(
      (cand) =>
        cand.location &&
        cand.dayOfWeek === s.dayOfWeek &&
        cand.startPeriod <= s.endPeriod &&
        cand.endPeriod >= s.startPeriod &&
        (sMask & weeksToMask(cand.weeks)) !== 0,
    );
    if (overlap) {
      filled = true;
      return { ...s, location: overlap.location };
    }

    // 3) 兜底：若来源全部时段共享同一个教室
    const uniqueSourceLocs = Array.from(
      new Set(sourceSessions.map((cand) => cand.location).filter(Boolean)),
    );
    if (uniqueSourceLocs.length === 1) {
      filled = true;
      return { ...s, location: uniqueSourceLocs[0] };
    }

    return s;
  });

  return {
    sessions: filled ? mergeAndSortSessions(next) : targetSessions,
    filled,
  };
}

export interface RawScheduleInput {
  teachingTimeList?: RawTeachingTimeItem[] | null;
  teachingPlace?: string;
  timeText?: string;
  locationText?: string;
  teacherName?: string;
}

export interface ExtractedScheduleResult {
  sessions: TeachingSession[];
  classTime: string;
  teachingPlace: string;
  rawSchedule?: string;
}

/**
 * 统一的课程时间地点抽取入口：综合处理结构化 teachingTimeList、复合时间地点串 (teachingPlace / YPSJDD)
 * 与分离的时间/教室字段，自动补全缺失教室并避免把时间串误显示为地点。
 */
export function extractCourseSchedule(input: RawScheduleInput): ExtractedScheduleResult {
  const rawPlace = (input.teachingPlace || '').trim();
  const rawTimeText = (input.timeText || '').trim();
  const rawLocText = (input.locationText || '').trim();
  const teacherName = (input.teacherName || '').trim() || undefined;

  const structuredSessions = parseTeachingTimeList(input.teachingTimeList);
  const parsedFromPlace = rawPlace ? parseTeachingPlaceString(rawPlace, teacherName) : [];
  const parsedFromTime =
    rawTimeText && rawTimeText !== rawPlace
      ? parseTeachingPlaceString(rawTimeText, teacherName)
      : [];

  const pureLocationText =
    rawLocText && parseTeachingPlaceString(rawLocText, teacherName).length === 0
      ? cleanLocationText(rawLocText, teacherName)
      : '';
  const purePlaceLocation =
    rawPlace && parsedFromPlace.length === 0 ? cleanLocationText(rawPlace, teacherName) : '';
  const pureLocationFallback = pureLocationText || purePlaceLocation;

  let sessions: TeachingSession[] = [];

  if (structuredSessions.length > 0) {
    sessions = structuredSessions;
    if (sessions.some((s) => !s.location)) {
      if (parsedFromPlace.length > 0) {
        sessions = backfillSessionLocations(sessions, parsedFromPlace).sessions;
      }
      if (sessions.some((s) => !s.location) && parsedFromTime.length > 0) {
        sessions = backfillSessionLocations(sessions, parsedFromTime).sessions;
      }
      if (sessions.some((s) => !s.location) && pureLocationFallback) {
        sessions = mergeAndSortSessions(
          sessions.map((s) => (s.location ? s : { ...s, location: pureLocationFallback })),
        );
      }
    }
  } else if (parsedFromPlace.length > 0) {
    sessions = parsedFromPlace;
    if (sessions.some((s) => !s.location) && pureLocationText) {
      sessions = mergeAndSortSessions(
        sessions.map((s) => (s.location ? s : { ...s, location: pureLocationText })),
      );
    }
  } else if (parsedFromTime.length > 0) {
    sessions = parsedFromTime;
    if (sessions.some((s) => !s.location) && pureLocationFallback) {
      sessions = mergeAndSortSessions(
        sessions.map((s) => (s.location ? s : { ...s, location: pureLocationFallback })),
      );
    }
  }

  const rawSchedule =
    [rawTimeText, rawPlace && rawPlace !== rawTimeText ? rawPlace : '']
      .filter(Boolean)
      .join(' | ') || undefined;

  if (sessions.length > 0) {
    return {
      sessions,
      classTime: formatSessionsSummary(sessions),
      teachingPlace: formatLocationsSummary(sessions, pureLocationFallback),
      rawSchedule,
    };
  }

  const fallbackClassTime = rawTimeText || rawPlace || '时间待定';
  const fallbackPlace =
    pureLocationFallback && pureLocationFallback !== fallbackClassTime ? pureLocationFallback : '';

  return {
    sessions: [],
    classTime: fallbackClassTime,
    teachingPlace: fallbackPlace,
    rawSchedule,
  };
}
