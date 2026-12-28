import type { CourseClass, TeachingSession } from './types.js';
import {
  DAYS_PER_WEEK,
  DEFAULT_END_WEEK,
  DEFAULT_START_WEEK,
  MAX_SUPPORTED_WEEK,
  PERIODS_PER_DAY,
} from './constants.js';
import { pickFirstNonEmptyString } from './valueParsers.js';

const MAX_SCHEDULE_INPUT_LEN = 1024;
const MAX_WEEK_INPUT_LEN = 256;
const MAX_TEACHER_NAME_TOKENS = 6;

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

const DAY_OF_WEEK_REGEX = /(?:星期|周|礼拜)\s*([一二三四五六日天七1-7])/;
const SECTION_RANGE_REGEX = /(\d+)\s*[-~～—–−至到]\s*(\d+)/;
const WEEK_BIN_REGEX = /^[01]{4,}$/;
const FULLWIDTH_DIGIT_REGEX = /[０-９]/g;
const HTML_BR_REGEX = /<br\s*\/?>/gi;
const HTML_TAG_REGEX = /<\/?[a-z][^>]*>/gi;

// 限定逗号段数与子句数上限，防止超长畸形数字串在复合周次正则中触发二次扫描放大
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

// 节次原子严格拆分为「带连字符的第X节-第Y节」与「无内嵌节字的区间/逗号序列」，保障线性 O(N) 无 ReDoS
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

const OUTER_BRACKET_PAIRS: Record<string, string> = {
  '(': ')',
  '（': '）',
  '[': ']',
  '【': '】',
  '{': '}',
};

const weeksMaskCache = new WeakMap<readonly number[], number>();

export const DAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;

export interface FastCourseSlot {
  /** 7×11 课表网格扁平索引：`(dayOfWeek - 1) * PERIODS_PER_DAY + (period - 1)` */
  cellIdx: number;
  weekMask: number;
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

interface RawScheduleInput {
  teachingTimeList?: RawTeachingTimeItem[] | null;
  teachingPlace?: string;
  timeText?: string;
  locationText?: string;
  teacherName?: string;
}

interface ExtractedScheduleResult {
  sessions: TeachingSession[];
  classTime: string;
  teachingPlace: string;
  rawSchedule?: string;
}

interface ParsedAnchor {
  start: number;
  end: number;
  days: number[];
  inlineWeek: string;
  periodSpans: Array<[number, number]>;
}

/**
 * 将 1~7 星期序号格式化为中文短标签（如 1 -> "周一"）。
 */
export function formatDayLabel(dayOfWeek: number): string {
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

function buildWeekRange(
  start: number,
  end: number,
  parity: 'all' | 'odd' | 'even' = 'all',
): number[] {
  const weeks: number[] = [];
  for (let week = start; week <= end; week++) {
    if (parity === 'odd' && week % 2 === 0) continue;
    if (parity === 'even' && week % 2 === 1) continue;
    weeks.push(week);
  }
  return weeks;
}

/**
 * 解析二进制周次掩码字符串（金智 xsxkapp 部分接口返回 weekBin，如 "1111111100000000"）。
 */
export function parseWeekBinary(bin: string): number[] {
  const weeks: number[] = [];
  const limit = Math.min(bin.length, MAX_SUPPORTED_WEEK);
  for (let i = 0; i < limit; i++) {
    if (bin[i] === '1') weeks.push(i + 1);
  }
  return weeks;
}

/**
 * 解析中文周次字符串为升序去重的周次数组（支持分段、混合单双周及尾部单双周向前继承）。
 */
export function parseWeekString(raw: string): number[] {
  if (!raw || !raw.trim()) {
    return buildWeekRange(DEFAULT_START_WEEK, DEFAULT_END_WEEK, 'all');
  }
  const trimmed = raw.trim().slice(0, MAX_WEEK_INPUT_LEN);
  if (WEEK_BIN_REGEX.test(trimmed)) {
    const binWeeks = parseWeekBinary(trimmed);
    return binWeeks.length > 0
      ? binWeeks
      : buildWeekRange(DEFAULT_START_WEEK, DEFAULT_END_WEEK, 'all');
  }

  const normalized = normalizeBasicChars(trimmed)
    .replace(/[（【[{]/g, '(')
    .replace(/[）】\]}]/g, ')')
    .replace(/[、，]/g, ',')
    .replace(/(周(?:\s*\([单双全]周?\)|\s*[单双全])?)\s+(?=(?:第\s*)?\d)/g, '$1,')
    .trim();

  const parts = normalized
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

  // 从后向前传播单双周属性，保证 "1-7,9-15周(单)" 向左继承而不污染前面已带 "周" 的全周段
  const effectiveParities: Array<'all' | 'odd' | 'even'> = new Array(parts.length).fill('all');
  let inheritedParity: 'all' | 'odd' | 'even' = 'all';

  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i];
    let explicit: 'all' | 'odd' | 'even' | null = null;
    if (part.includes('单')) explicit = 'odd';
    else if (part.includes('双')) explicit = 'even';
    else if (part.includes('全')) explicit = 'all';

    if (part.includes('周') || explicit !== null) {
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

    for (const match of part.matchAll(/(\d+)\s*-\s*(\d+)/g)) {
      const start = Math.max(1, Math.min(MAX_SUPPORTED_WEEK, parseInt(match[1], 10)));
      const end = Math.max(start, Math.min(MAX_SUPPORTED_WEEK, parseInt(match[2], 10)));
      for (const week of buildWeekRange(start, end, parity)) {
        weekSet.add(week);
      }
      remainder = remainder.replace(match[0], ' ');
    }

    const singleMatches = remainder.match(/\d+/g);
    if (!singleMatches) continue;
    for (const token of singleMatches) {
      const week = parseInt(token, 10);
      if (week < 1 || week > MAX_SUPPORTED_WEEK) continue;
      if (parity === 'odd' && week % 2 === 0) continue;
      if (parity === 'even' && week % 2 === 1) continue;
      weekSet.add(week);
    }
  }

  if (weekSet.size === 0) {
    if (normalized.includes('单')) {
      return buildWeekRange(DEFAULT_START_WEEK, DEFAULT_END_WEEK, 'odd');
    }
    if (normalized.includes('双')) {
      return buildWeekRange(DEFAULT_START_WEEK + 1, DEFAULT_END_WEEK, 'even');
    }
    return buildWeekRange(DEFAULT_START_WEEK, DEFAULT_END_WEEK, 'all');
  }
  return Array.from(weekSet).sort((a, b) => a - b);
}

/**
 * 将周次数组压缩为简洁中文表达（如 "1-16周"、"1-15周(单)"、"1-8,10-16周"）。
 */
export function formatWeeks(weeks: number[]): string {
  if (!weeks || weeks.length === 0) return '待定';
  const sorted = Array.from(new Set(weeks)).sort((a, b) => a - b);
  if (sorted.length === 1) return `第${sorted[0]}周`;

  const isAllOdd = sorted.every((week) => week % 2 === 1);
  const isAllEven = sorted.every((week) => week % 2 === 0);
  if (isAllOdd || isAllEven) {
    let isContiguousBy2 = true;
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] - sorted[i - 1] !== 2) {
        isContiguousBy2 = false;
        break;
      }
    }
    if (isContiguousBy2) {
      return `${sorted[0]}-${sorted[sorted.length - 1]}周(${isAllOdd ? '单' : '双'})`;
    }
  }

  const segments: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i <= sorted.length; i++) {
    const cur = sorted[i];
    if (cur === prev + 1) {
      prev = cur;
    } else {
      segments.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = cur;
      prev = cur;
    }
  }
  return `${segments.join(',')}周`;
}

/**
 * 将 1..30 的周次数组编码为 30 位整数掩码（基于 WeakMap 缓存，针对不可变周次数组零重复计算）。
 */
export function encodeWeeksToMask(weeks: readonly number[]): number {
  const cached = weeksMaskCache.get(weeks);
  if (cached !== undefined) return cached;

  let mask = 0;
  for (let i = 0; i < weeks.length; i++) {
    const week = weeks[i];
    if (week >= 1 && week <= MAX_SUPPORTED_WEEK) {
      mask |= 1 << (week - 1);
    }
  }
  weeksMaskCache.set(weeks, mask);
  return mask;
}

/**
 * 将 30 位周次位掩码解码为升序周次数组。
 */
export function decodeMaskToWeeks(mask: number): number[] {
  const weeks: number[] = [];
  for (let week = 1; week <= MAX_SUPPORTED_WEEK; week++) {
    if ((mask & (1 << (week - 1))) !== 0) {
      weeks.push(week);
    }
  }
  return weeks;
}

/**
 * 将教学班全部会话编译为去重排序后的 7×11 紧凑位掩码槽位，供自动排课与前端浏览索引共用。
 */
export function buildCourseGridSlots(
  course: Pick<CourseClass, 'sessions'>,
): FastCourseSlot[] {
  const cellMasks = new Map<number, number>();
  for (const session of course.sessions) {
    if (session.dayOfWeek < 1 || session.dayOfWeek > DAYS_PER_WEEK) continue;
    const weekMask = encodeWeeksToMask(session.weeks);
    if (weekMask === 0) continue;
    const dayOffset = (session.dayOfWeek - 1) * PERIODS_PER_DAY;
    for (let period = session.startPeriod; period <= session.endPeriod; period++) {
      if (period < 1 || period > PERIODS_PER_DAY) continue;
      const cellIdx = dayOffset + (period - 1);
      cellMasks.set(cellIdx, (cellMasks.get(cellIdx) ?? 0) | weekMask);
    }
  }
  return Array.from(cellMasks.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([cellIdx, weekMask]) => ({ cellIdx, weekMask }));
}

function parseDayOfWeek(value: string | number | undefined): number {
  if (value === undefined || value === null) return 0;
  const text = String(value).trim();
  if (CHINESE_DAY_MAP[text]) return CHINESE_DAY_MAP[text];
  const match = text.match(DAY_OF_WEEK_REGEX);
  if (match && CHINESE_DAY_MAP[match[1]]) return CHINESE_DAY_MAP[match[1]];
  const parsed = parseInt(text, 10);
  return parsed >= 1 && parsed <= DAYS_PER_WEEK ? parsed : 0;
}

function parsePeriodSpans(rawSpec: string): Array<[number, number]> {
  const normalized = normalizeBasicChars(rawSpec)
    .replace(/[（(\[【)）\]】]/g, '')
    .replace(/小?节\s*-\s*第?/g, '-')
    .trim();
  if (!normalized) return [];

  const subParts = normalized
    .split(/小?节[\s,，、/]+/)
    .map((part) => part.replace(/小?节$/g, '').replace(/^第\s*/, '').trim())
    .filter(Boolean);

  const spans: Array<[number, number]> = [];
  for (const part of subParts) {
    const rangeMatch = part.match(SECTION_RANGE_REGEX);
    if (rangeMatch) {
      const start = parseInt(rangeMatch[1], 10);
      const end = parseInt(rangeMatch[2], 10);
      if (start >= 1 && start <= PERIODS_PER_DAY && end >= start && end <= PERIODS_PER_DAY) {
        spans.push([start, end]);
        continue;
      }
    }

    const validPeriods = (part.match(/\d+/g) ?? [])
      .map((token) => parseInt(token, 10))
      .filter((period) => period >= 1 && period <= PERIODS_PER_DAY);
    if (validPeriods.length === 0) continue;

    const sorted = Array.from(new Set(validPeriods)).sort((a, b) => a - b);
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

function stripOuterParens(raw: string): string {
  let text = raw.trim();
  while (text.length >= 2) {
    const open = text[0];
    const close = OUTER_BRACKET_PAIRS[open];
    if (!close || text[text.length - 1] !== close) break;

    let depth = 0;
    let wrapsEntire = true;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === open) depth++;
      else if (text[i] === close) {
        depth--;
        if (depth === 0 && i < text.length - 1) {
          wrapsEntire = false;
          break;
        }
      }
    }
    if (!wrapsEntire || depth !== 0) break;
    text = text.slice(1, -1).trim();
  }
  return text;
}

function matchesTeacherNameTokens(segment: string, teacherName?: string): boolean {
  if (!teacherName || !teacherName.trim()) return false;
  const segTokens = segment
    .trim()
    .split(/[,，、\s]+/)
    .map((token) => token.trim())
    .filter(Boolean);
  if (segTokens.length === 0) return false;

  const teacherTokens = new Set(
    teacherName
      .split(/[,，、/\s]+/)
      .map((token) => token.trim())
      .filter(Boolean),
  );
  return teacherTokens.size > 0 && segTokens.every((token) => teacherTokens.has(token));
}

function isLikelyTeacherSegment(
  segment: string,
  teacherName?: string,
  allowHeuristic = true,
): boolean {
  const trimmed = segment.trim();
  if (!trimmed) return false;
  if (matchesTeacherNameTokens(trimmed, teacherName)) return true;
  if (!allowHeuristic || /\d/.test(trimmed) || PLACE_KEYWORD_REGEX.test(trimmed)) return false;

  const segTokens = trimmed
    .split(/[,，、\s]+/)
    .map((token) => token.trim())
    .filter(Boolean);
  return (
    segTokens.length > 0 &&
    segTokens.length <= MAX_TEACHER_NAME_TOKENS &&
    segTokens.every((token) => CHINESE_PERSON_NAME_REGEX.test(token))
  );
}

function cleanLocationText(raw: string, teacherName?: string): string {
  if (!raw) return '';
  let text = raw
    .trim()
    .replace(/^[\s,，;；:：/|、]+|[\s,，;；:：/|、]+$/g, '')
    .trim();
  text = stripOuterParens(text);
  text = text.replace(/^[\s,，;；:：/|、]+|[\s,，;；:：/|、]+$/g, '').trim();

  // 兼容西交实践/工程训练斜杠分隔串（如 "/许鹏国,崔琦/测量室"），自动剥离教师名段并保留末端工坊地点
  if (text.includes('/')) {
    const parts = text
      .split('/')
      .map((part) => part.trim())
      .filter(Boolean);
    const nonTeacherParts = parts.filter(
      (part, idx) => !isLikelyTeacherSegment(part, teacherName, idx < parts.length - 1),
    );
    if (nonTeacherParts.length < parts.length) {
      text = (nonTeacherParts.length > 0 ? nonTeacherParts : [parts[parts.length - 1]]).join(' ');
    }
  }

  if (matchesTeacherNameTokens(text, teacherName)) return '';
  return text.replace(/\s{2,}/g, ' ').trim();
}

function sanitizeStructuredLocation(rawLocation: string, building?: string): string {
  const trimmed = cleanLocationText(rawLocation);
  if (!trimmed) return cleanLocationText(building || '');

  const parsedFromLocation = parseTeachingPlaceString(trimmed);
  if (parsedFromLocation.length > 0) {
    const extracted = Array.from(
      new Set(parsedFromLocation.map((session) => session.location).filter(Boolean)),
    );
    return extracted.length > 0 ? extracted.join(', ') : cleanLocationText(building || '');
  }

  const cleanedBuilding = cleanLocationText(building || '');
  if (cleanedBuilding && !trimmed.includes(cleanedBuilding)) {
    return `${cleanedBuilding} ${trimmed}`.trim();
  }
  return trimmed;
}

/**
 * 解析结构化 teachingTimeList（来自 publicCourse.do / programCourse.do / recommendedCourse.do）。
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
    if (day < 1 || day > DAYS_PER_WEEK) continue;

    const rawStart = item.beginSection ?? item.startSection ?? item.beginSec ?? item.ksjc ?? item.KSJC;
    const rawEnd = item.endSection ?? item.endSec ?? item.jsjc ?? item.JSJC;
    let spans: Array<[number, number]> = [];

    const startPeriod = parseInt(String(rawStart ?? ''), 10);
    const endPeriod = parseInt(String(rawEnd ?? ''), 10);
    if (!Number.isNaN(startPeriod) && startPeriod >= 1 && startPeriod <= PERIODS_PER_DAY) {
      const safeEnd =
        !Number.isNaN(endPeriod) && endPeriod >= startPeriod
          ? Math.min(PERIODS_PER_DAY, endPeriod)
          : startPeriod;
      spans.push([startPeriod, safeEnd]);
    } else {
      const sectionStr = pickFirstNonEmptyString(item.section, item.sectionName, item.jc, item.skjc);
      if (sectionStr) {
        spans = parsePeriodSpans(sectionStr);
      }
    }
    if (spans.length === 0) continue;

    let weeks: number[] = [];
    const binCandidate = pickFirstNonEmptyString(item.weekBin, item.skzc, item.SKZC);
    if (binCandidate && WEEK_BIN_REGEX.test(binCandidate)) {
      weeks = parseWeekBinary(binCandidate);
    }
    if (weeks.length === 0) {
      const weekStr = pickFirstNonEmptyString(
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

    const rawLocation = pickFirstNonEmptyString(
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
    const location = sanitizeStructuredLocation(rawLocation, item.teachingBuildingName);
    const weekText = formatWeeks(weeks);

    for (const [start, end] of spans) {
      sessions.push({ dayOfWeek: day, startPeriod: start, endPeriod: end, weeks, weekText, location });
    }
  }

  return mergeAndSortSessions(sessions);
}

function parseDaysFromGroup(dayGroup: string): number[] {
  const days: number[] = [];
  const seen = new Set<number>();

  const firstMatch = dayGroup.match(DAY_OF_WEEK_REGEX);
  if (!firstMatch) return days;

  const firstDay = CHINESE_DAY_MAP[firstMatch[1]];
  if (firstDay) {
    seen.add(firstDay);
    days.push(firstDay);
  }
  const rest = dayGroup.slice((firstMatch.index ?? 0) + firstMatch[0].length);
  for (const match of rest.matchAll(/(?:(?:星期|周|礼拜)\s*)?([一二三四五六日天七])/g)) {
    const extra = CHINESE_DAY_MAP[match[1]];
    if (extra && !seen.has(extra)) {
      seen.add(extra);
      days.push(extra);
    }
  }
  return days;
}

function peelTrailingWeek(text: string): { rest: string; weekPart: string } {
  const trimmed = text.trim();
  if (!trimmed) return { rest: '', weekPart: '' };

  const match = trimmed.match(COMPOUND_WEEK_TRAILING_REGEX);
  if (match?.[1]) {
    const startIdx = trimmed.lastIndexOf(match[1]);
    if (startIdx >= 0) {
      return { rest: trimmed.slice(0, startIdx).trim(), weekPart: match[1].trim() };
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

  COMPOUND_WEEK_FIND_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = COMPOUND_WEEK_FIND_REGEX.exec(trimmed)) !== null) {
    const idx = match.index;
    const prevChar = idx > 0 ? trimmed[idx - 1] : '';
    const isValidBoundary =
      idx === 0 ||
      /^[（(\[【{]/.test(match[1]) ||
      /[\s,，;；/|()（）\[\]【】{}:：\u4e00-\u9fff]/.test(prevChar);
    if (!isValidBoundary) continue;

    const weekPart = match[1].trim();
    const before = trimmed.slice(0, idx).trim();
    const after = trimmed.slice(idx + match[0].length).trim();
    const location = cleanLocationText(
      [cleanLocationText(before, teacherName), cleanLocationText(after, teacherName)]
        .filter(Boolean)
        .join(' '),
      teacherName,
    );
    return { weekPart, location };
  }

  if (PURE_WEEK_CHARS_REGEX.test(trimmed) && /\d/.test(trimmed)) {
    return { weekPart: trimmed, location: '' };
  }
  return { weekPart: '', location: cleanLocationText(trimmed, teacherName) };
}

function findDayPeriodAnchors(chunk: string): ParsedAnchor[] {
  const anchors: ParsedAnchor[] = [];
  ANCHOR_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = ANCHOR_REGEX.exec(chunk)) !== null) {
    const days = parseDaysFromGroup(match[1]);
    const periodSpans = parsePeriodSpans(match[3]);
    if (days.length === 0 || periodSpans.length === 0) continue;

    anchors.push({
      start: match.index,
      end: match.index + match[0].length,
      days,
      inlineWeek: (match[2] || '').trim(),
      periodSpans,
    });
  }
  return anchors;
}

/**
 * 将两个相邻「星期+节次」锚点之间的夹层文本切分归属至前锚点后缀与后锚点前缀。
 */
function partitionAnchorAffixes(
  chunk: string,
  anchors: readonly ParsedAnchor[],
  teacherName?: string,
): { prefixTexts: string[]; suffixTexts: string[] } {
  const rawPrefix0 = chunk.slice(0, anchors[0].start).trim();
  const rawSuffixLast = chunk.slice(anchors[anchors.length - 1].end).trim();
  const isPrefixLocationStyle =
    Boolean(extractWeeksAndLocation(rawPrefix0, teacherName).location) && !rawSuffixLast;

  const prefixTexts = new Array<string>(anchors.length).fill('');
  const suffixTexts = new Array<string>(anchors.length).fill('');
  prefixTexts[0] = rawPrefix0;
  suffixTexts[anchors.length - 1] = rawSuffixLast;

  for (let i = 0; i < anchors.length - 1; i++) {
    const trimmedBetween = chunk.slice(anchors[i].end, anchors[i + 1].start).trim();
    if (!trimmedBetween) continue;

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

    const curHasWeek =
      Boolean(anchors[i].inlineWeek) ||
      Boolean(extractWeeksAndLocation(prefixTexts[i], teacherName).weekPart);
    const nextHasWeek =
      Boolean(anchors[i + 1].inlineWeek) ||
      (i + 1 === anchors.length - 1 &&
        Boolean(extractWeeksAndLocation(rawSuffixLast, teacherName).weekPart));

    const { rest, weekPart } = peelTrailingWeek(trimmedBetween);
    const canAssignTrailingWeekToNext =
      Boolean(weekPart) && (!nextHasWeek || curHasWeek || /[,，/]\s*$/.test(rest));

    if (canAssignTrailingWeekToNext) {
      if (isPrefixLocationStyle) {
        prefixTexts[i + 1] = trimmedBetween;
      } else if (/[,，/]\s*$/.test(rest)) {
        suffixTexts[i] = rest.replace(/[,，/]+\s*$/, '').trim();
        prefixTexts[i + 1] = weekPart;
      } else {
        // 仅当最后一个逗号位于最后一个斜杠之后才切分，避免切进 "/许鹏国,崔琦/测量室"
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

  return { prefixTexts, suffixTexts };
}

function buildSessionsForAnchor(
  anchor: ParsedAnchor,
  prefixText: string,
  suffixText: string,
  lastExplicitWeeks: number[] | null,
  teacherName?: string,
): { sessions: TeachingSession[]; nextExplicitWeeks: number[] | null } {
  const parsedPrefix = extractWeeksAndLocation(prefixText, teacherName);

  // 兼容紧跟节次后的独立单双周标注（如 "1-15周 星期一 1-2节(单) 中2-1200"）
  let remainingSuffix = suffixText;
  let trailingParityHint = '';
  const leadingParity = remainingSuffix.match(LEADING_PARITY_REGEX);
  if (leadingParity) {
    trailingParityHint = leadingParity[0].trim();
    remainingSuffix = remainingSuffix.slice(leadingParity[0].length).trim();
  }

  const parsedSuffix = extractWeeksAndLocation(remainingSuffix, teacherName);
  let weekPart = anchor.inlineWeek || parsedPrefix.weekPart || parsedSuffix.weekPart;
  if (weekPart && trailingParityHint && !/[单双]/.test(weekPart)) {
    weekPart = `${weekPart}${trailingParityHint}`;
  } else if (!weekPart && trailingParityHint) {
    weekPart = trailingParityHint;
  }

  let weeks: number[];
  let nextExplicitWeeks = lastExplicitWeeks;
  if (weekPart) {
    weeks = parseWeekString(weekPart);
    nextExplicitWeeks = weeks;
  } else if (lastExplicitWeeks && lastExplicitWeeks.length > 0) {
    weeks = [...lastExplicitWeeks];
  } else {
    weeks = buildWeekRange(DEFAULT_START_WEEK, DEFAULT_END_WEEK, 'all');
  }

  const location = cleanLocationText(
    [parsedPrefix.location, parsedSuffix.location].filter(Boolean).join(' '),
    teacherName,
  );
  const weekText = formatWeeks(weeks);
  const sessions: TeachingSession[] = [];
  for (const day of anchor.days) {
    for (const [startPeriod, endPeriod] of anchor.periodSpans) {
      sessions.push({ dayOfWeek: day, startPeriod, endPeriod, weeks, weekText, location });
    }
  }
  return { sessions, nextExplicitWeeks };
}

/**
 * 解析 XJTU 组合式时间地点字符串，全面兼容 xkfw teachingPlace 与 jwxt YPSJDD 的各类变体格式。
 */
export function parseTeachingPlaceString(
  raw: string | undefined | null,
  teacherName?: string,
): TeachingSession[] {
  if (!raw || !raw.trim()) return [];

  const bounded = raw.length > MAX_SCHEDULE_INPUT_LEN ? raw.slice(0, MAX_SCHEDULE_INPUT_LEN) : raw;
  const chunks = normalizeRawScheduleText(bounded)
    .split(/[;；|]+/)
    .map((chunk) => chunk.trim())
    .filter(Boolean);

  const sessions: TeachingSession[] = [];
  let lastExplicitWeeks: number[] | null = null;

  for (const chunk of chunks) {
    const anchors = findDayPeriodAnchors(chunk);
    if (anchors.length === 0) continue;

    const { prefixTexts, suffixTexts } = partitionAnchorAffixes(chunk, anchors, teacherName);
    for (let i = 0; i < anchors.length; i++) {
      const built = buildSessionsForAnchor(
        anchors[i],
        prefixTexts[i],
        suffixTexts[i],
        lastExplicitWeeks,
        teacherName,
      );
      lastExplicitWeeks = built.nextExplicitWeeks;
      sessions.push(...built.sessions);
    }
  }

  return mergeAndSortSessions(sessions);
}

function sortSessions(sessions: TeachingSession[]): TeachingSession[] {
  return [...sessions].sort((a, b) => {
    if (a.dayOfWeek !== b.dayOfWeek) return a.dayOfWeek - b.dayOfWeek;
    if (a.startPeriod !== b.startPeriod) return a.startPeriod - b.startPeriod;
    return (a.weeks[0] ?? 0) - (b.weeks[0] ?? 0);
  });
}

/**
 * 合并同一教学班在相同星期、节次、教室下的分段周次并排序，消除同格重复卡片。
 */
export function mergeAndSortSessions(sessions: TeachingSession[]): TeachingSession[] {
  if (sessions.length <= 1) return sortSessions(sessions);

  const grouped = new Map<string, TeachingSession>();
  for (const session of sessions) {
    const key = `${session.dayOfWeek}|${session.startPeriod}-${session.endPeriod}|${session.location}`;
    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, {
        ...session,
        weeks: Array.from(new Set(session.weeks)).sort((a, b) => a - b),
      });
    } else {
      const mergedWeeks = Array.from(new Set([...existing.weeks, ...session.weeks])).sort(
        (a, b) => a - b,
      );
      existing.weeks = mergedWeeks;
      existing.weekText = formatWeeks(mergedWeeks);
    }
  }
  return sortSessions(Array.from(grouped.values()));
}

/**
 * 将结构化会话数组格式化为人类可读的上课时间摘要字符串。
 */
export function formatSessionsSummary(sessions: TeachingSession[]): string {
  if (!sessions.length) return '时间待定';
  return sessions
    .map(
      (session) =>
        `${session.weekText} ${formatDayLabel(session.dayOfWeek)} ${session.startPeriod}-${session.endPeriod}节`,
    )
    .join('；');
}

/**
 * 提取会话数组的去重地点摘要；若已解析出节次但教室缺失，避免把原始时间串当成教室显示。
 */
export function formatLocationsSummary(sessions: TeachingSession[], fallback = ''): string {
  const locations = Array.from(new Set(sessions.map((session) => session.location).filter(Boolean)));
  if (locations.length > 0) return locations.join(', ');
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
): { sessions: TeachingSession[]; hasFilledLocations: boolean } {
  if (
    targetSessions.length === 0 ||
    sourceSessions.length === 0 ||
    !targetSessions.some((session) => !session.location)
  ) {
    return { sessions: targetSessions, hasFilledLocations: false };
  }

  const uniqueSourceLocations = Array.from(
    new Set(sourceSessions.map((cand) => cand.location).filter(Boolean)),
  );
  let hasFilledLocations = false;

  const nextSessions = targetSessions.map((session) => {
    if (session.location) return session;
    const sessionMask = encodeWeeksToMask(session.weeks);

    const exact = sourceSessions.find(
      (cand) =>
        cand.location &&
        cand.dayOfWeek === session.dayOfWeek &&
        cand.startPeriod === session.startPeriod &&
        cand.endPeriod === session.endPeriod &&
        (sessionMask & encodeWeeksToMask(cand.weeks)) !== 0,
    );
    if (exact) {
      hasFilledLocations = true;
      return { ...session, location: exact.location };
    }

    const overlap = sourceSessions.find(
      (cand) =>
        cand.location &&
        cand.dayOfWeek === session.dayOfWeek &&
        cand.startPeriod <= session.endPeriod &&
        cand.endPeriod >= session.startPeriod &&
        (sessionMask & encodeWeeksToMask(cand.weeks)) !== 0,
    );
    if (overlap) {
      hasFilledLocations = true;
      return { ...session, location: overlap.location };
    }

    if (uniqueSourceLocations.length === 1) {
      hasFilledLocations = true;
      return { ...session, location: uniqueSourceLocations[0] };
    }
    return session;
  });

  return {
    sessions: hasFilledLocations ? mergeAndSortSessions(nextSessions) : targetSessions,
    hasFilledLocations,
  };
}

function fillMissingSessionLocations(
  sessions: TeachingSession[],
  fallbackLocation: string,
): TeachingSession[] {
  if (!fallbackLocation || !sessions.some((session) => !session.location)) {
    return sessions;
  }
  return mergeAndSortSessions(
    sessions.map((session) =>
      session.location ? session : { ...session, location: fallbackLocation },
    ),
  );
}

/**
 * 统一的课程时间地点抽取入口：综合处理结构化 teachingTimeList、复合时间地点串与分离字段。
 */
export function extractCourseSchedule(input: RawScheduleInput): ExtractedScheduleResult {
  const rawPlace = (input.teachingPlace || '').trim();
  const rawTimeText = (input.timeText || '').trim();
  const rawLocationText = (input.locationText || '').trim();
  const teacherName = (input.teacherName || '').trim() || undefined;

  const structuredSessions = parseTeachingTimeList(input.teachingTimeList);
  const parsedFromPlace = rawPlace ? parseTeachingPlaceString(rawPlace, teacherName) : [];
  const parsedFromTime =
    rawTimeText && rawTimeText !== rawPlace
      ? parseTeachingPlaceString(rawTimeText, teacherName)
      : [];

  const pureLocationText =
    rawLocationText && parseTeachingPlaceString(rawLocationText, teacherName).length === 0
      ? cleanLocationText(rawLocationText, teacherName)
      : '';
  const purePlaceLocation =
    rawPlace && parsedFromPlace.length === 0 ? cleanLocationText(rawPlace, teacherName) : '';
  const pureLocationFallback = pureLocationText || purePlaceLocation;

  let sessions: TeachingSession[] = [];
  if (structuredSessions.length > 0) {
    sessions = structuredSessions;
    if (parsedFromPlace.length > 0) {
      sessions = backfillSessionLocations(sessions, parsedFromPlace).sessions;
    }
    if (parsedFromTime.length > 0) {
      sessions = backfillSessionLocations(sessions, parsedFromTime).sessions;
    }
    sessions = fillMissingSessionLocations(sessions, pureLocationFallback);
  } else if (parsedFromPlace.length > 0) {
    sessions = fillMissingSessionLocations(parsedFromPlace, pureLocationText);
  } else if (parsedFromTime.length > 0) {
    sessions = fillMissingSessionLocations(parsedFromTime, pureLocationFallback);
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
  return { sessions: [], classTime: fallbackClassTime, teachingPlace: fallbackPlace, rawSchedule };
}
