import type { CourseClass, TermOption } from './types.js';
import { asTrimmedString } from './valueParsers.js';

const TERM_CODE_REGEX = /^(20\d{2})-(20\d{2})-([1234])$/;
const EMBEDDED_TERM_CODE_REGEX = /(\d{4})\s*[-—–]\s*(\d{4})\s*[-—–]\s*([123])/;
const EMBEDDED_YEAR_PAIR_REGEX = /(\d{4})\s*[-—–]\s*(\d{4})/;
const FULL_BATCH_TERM_REGEX =
  /(20\d{2})\s*[-–—~～]\s*(20\d{2}).*?(?:第?([一二三四1234])学期|[-–—]([1234])|[（(]\s*([一二三四1234秋春夏上下])\s*[)）]|([秋春夏])季?(?:小学期|学期|选课|预选|正选|补选|$)|([上下])学期|小学期|暑期)/;
const SINGLE_YEAR_BATCH_REGEX =
  /(20\d{2})\s*年?\s*(?:([秋春夏])季?|([上下])学期|小学期|暑期)/;
const COMPACT_BATCH_CODE_REGEX = /(20\d{2})(20\d{2})([1234])/;
const DASHED_BATCH_CODE_REGEX = /(20\d{2})-(20\d{2})-([1234])/;
const COMPACT_COURSE_TERM_REGEX = /^(20\d{2})(20\d{2})([123])/;
const DASHED_COURSE_TERM_REGEX = /(20\d{2})-(20\d{2})-([123])/;

const SEMESTER_TOKEN_MAP: Record<string, string> = {
  一: '1',
  二: '2',
  三: '3',
  四: '4',
  秋: '1',
  春: '2',
  夏: '3',
  上: '1',
  下: '2',
};

export interface ParsedTermInfo {
  startYear: number;
  endYear: number;
  /** 1 = 秋(第一学期), 2 = 春(第二学期), 3 = 小学期/暑期 */
  termIndex: number;
  termCode: string;
}

function isValidTermCode(code: string): boolean {
  const match = code.match(TERM_CODE_REGEX);
  return Boolean(match && Number(match[2]) === Number(match[1]) + 1);
}

/**
 * 解析字符串中的标准学年学期结构（如 "2025-2026-2" 或 "2025-2026学年第二学期"）。
 */
export function parseTermCodeParts(raw?: string): ParsedTermInfo | null {
  const text = asTrimmedString(raw);
  if (!text) return null;

  const explicitMatch = text.match(EMBEDDED_TERM_CODE_REGEX);
  if (explicitMatch) {
    const startYear = Number(explicitMatch[1]);
    const endYear = Number(explicitMatch[2]);
    const termIndex = Number(explicitMatch[3]);
    if (Number.isInteger(startYear) && endYear === startYear + 1) {
      return {
        startYear,
        endYear,
        termIndex,
        termCode: `${startYear}-${endYear}-${termIndex}`,
      };
    }
  }

  const yearMatch = text.match(EMBEDDED_YEAR_PAIR_REGEX);
  if (!yearMatch) return null;
  const startYear = Number(yearMatch[1]);
  const endYear = Number(yearMatch[2]);
  if (endYear !== startYear + 1) return null;

  let termIndex = 0;
  if (/第?一学期|秋季|上学期|\b1\b/.test(text)) termIndex = 1;
  else if (/第?二学期|春季|下学期|\b2\b/.test(text)) termIndex = 2;
  else if (/第?三学期|小学期|暑期|\b3\b/.test(text)) termIndex = 3;

  return termIndex > 0
    ? { startYear, endYear, termIndex, termCode: `${startYear}-${endYear}-${termIndex}` }
    : null;
}

/**
 * 从选课轮次名称或批次号提取明确的选课对应学年学期，不使用当前学期作为猜测。
 */
export function extractBatchTermCodes(batchName: string, batchCode: string): string[] {
  const candidates: string[] = [];
  const pushUnique = (code: string) => {
    if (isValidTermCode(code) && !candidates.includes(code)) {
      candidates.push(code);
    }
  };

  const name = asTrimmedString(batchName);
  const code = asTrimmedString(batchCode);

  const fullMatch = name.match(FULL_BATCH_TERM_REGEX);
  if (fullMatch) {
    const rawSem =
      fullMatch[3] ||
      fullMatch[4] ||
      fullMatch[5] ||
      fullMatch[6] ||
      fullMatch[7] ||
      (fullMatch[0].includes('小学期') || fullMatch[0].includes('暑期') ? '3' : '');
    const sem = SEMESTER_TOKEN_MAP[rawSem] || rawSem;
    if (sem) pushUnique(`${fullMatch[1]}-${fullMatch[2]}-${sem}`);
  } else if (name) {
    const singleYearMatch = name.match(SINGLE_YEAR_BATCH_REGEX);
    if (singleYearMatch) {
      const year = Number(singleYearMatch[1]);
      const token =
        singleYearMatch[2] ||
        singleYearMatch[3] ||
        (singleYearMatch[0].includes('小学期') || singleYearMatch[0].includes('暑期') ? '夏' : '');
      if (token === '秋' || token === '上') {
        pushUnique(`${year}-${year + 1}-1`);
      } else if (token === '春' || token === '下') {
        pushUnique(`${year - 1}-${year}-2`);
      } else if (token === '夏') {
        pushUnique(`${year - 1}-${year}-3`);
      }
    }
  }

  const compactMatch = code.match(COMPACT_BATCH_CODE_REGEX);
  if (compactMatch) {
    pushUnique(`${compactMatch[1]}-${compactMatch[2]}-${compactMatch[3]}`);
  }
  const dashedMatch = code.match(DASHED_BATCH_CODE_REGEX);
  if (dashedMatch) {
    pushUnique(`${dashedMatch[1]}-${dashedMatch[2]}-${dashedMatch[3]}`);
  }
  return candidates;
}

function tallyMostFrequentTerm(
  list: ReadonlyArray<Pick<CourseClass, 'teachingClassId'>>,
): string {
  const counts = new Map<string, number>();
  for (const course of list) {
    const id = asTrimmedString(course.teachingClassId);
    if (!id) continue;
    const compact = id.match(COMPACT_COURSE_TERM_REGEX);
    const dashed = compact ? null : id.match(DASHED_COURSE_TERM_REGEX);
    const matched = compact ?? dashed;
    if (!matched) continue;
    const candidate = `${matched[1]}-${matched[2]}-${matched[3]}`;
    if (isValidTermCode(candidate)) {
      counts.set(candidate, (counts.get(candidate) ?? 0) + 1);
    }
  }

  let bestTerm = '';
  let bestCount = 0;
  for (const [term, count] of counts.entries()) {
    if (count > bestCount) {
      bestTerm = term;
      bestCount = count;
    }
  }
  return bestTerm;
}

/**
 * 从教学班号前缀推导选课对应的目标学年学期（西交 xkfw/jwxt 教学班号通常以 "202520262..." 开头）。
 * 优先统计选课系统 (xkfw) 课程，确保轮次名不含年份或批次号为 UUID 时依然能准确识别目标选课学期。
 */
export function extractTermCodeFromCourses(
  courses?: ReadonlyArray<Pick<CourseClass, 'teachingClassId' | 'dataSource'>>,
): string {
  if (!courses || courses.length === 0) return '';
  const xkfwCourses = courses.filter((course) => course.dataSource === 'xkfw');
  if (xkfwCourses.length > 0) {
    const xkfwTerm = tallyMostFrequentTerm(xkfwCourses);
    if (xkfwTerm) return xkfwTerm;
  }
  return tallyMostFrequentTerm(courses);
}

/**
 * 根据选课轮次名称、批次号与已拉取教学班号匹配教务系统可用的学年学期代码。
 * 若已知轮次目标学期但教务学期列表中尚未开放该学期，则返回空字符串而非误退回当前在读学期。
 */
export function inferTermCodeFromBatch(
  batchName: string,
  batchCode: string,
  terms: TermOption[],
  currentTerm = '',
  courses?: ReadonlyArray<Pick<CourseClass, 'teachingClassId' | 'dataSource'>>,
): string {
  const candidates = extractBatchTermCodes(batchName, batchCode);
  const fromCourses = extractTermCodeFromCourses(courses);
  if (fromCourses && !candidates.includes(fromCourses)) {
    candidates.push(fromCourses);
  }

  const availableTermCodes = new Set(terms.map((term) => term.code));
  for (const candidate of candidates) {
    if (availableTermCodes.size === 0 || availableTermCodes.has(candidate)) {
      return candidate;
    }
  }

  if (candidates.length > 0) return '';
  return currentTerm || terms[0]?.code || '';
}
