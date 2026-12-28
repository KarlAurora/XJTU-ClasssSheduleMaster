import type { CourseClass, TermOption } from './types.js';

const TERM_CODE_REGEX = /^(20\d{2})-(20\d{2})-([1234])$/;

function isValidTermCode(code: string): boolean {
  const m = code.match(TERM_CODE_REGEX);
  if (!m) return false;
  return Number(m[2]) === Number(m[1]) + 1;
}

/** 从选课轮次名称或批次号提取明确的选课对应学期，不使用当前学期作为猜测。 */
export function extractBatchTermCodes(batchName: string, batchCode: string): string[] {
  const candidates: string[] = [];
  const pushUnique = (code: string) => {
    if (isValidTermCode(code) && !candidates.includes(code)) {
      candidates.push(code);
    }
  };

  const name = (batchName || '').trim();
  const code = (batchCode || '').trim();

  // 1) 从名称提取显式学年区间，如 "2025-2026学年第二学期"、"2025-2026春季选课"、"2025-2026(2)"、"2025-2026下学期"、"2026-2027-1"
  const mFull = name.match(
    /(20\d{2})\s*[-–—~～]\s*(20\d{2}).*?(?:第?([一二三四1234])学期|[-–—]([1234])|[（(]\s*([一二三四1234秋春夏上下])\s*[)）]|([秋春夏])季?(?:小学期|学期|选课|预选|正选|补选|$)|([上下])学期|小学期|暑期)/,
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
      上: '1',
      下: '2',
    };
    const rawSem =
      mFull[3] ||
      mFull[4] ||
      mFull[5] ||
      mFull[6] ||
      mFull[7] ||
      (mFull[0].includes('小学期') || mFull[0].includes('暑期') ? '3' : '');
    const sem = semMap[rawSem] || rawSem;
    if (sem) pushUnique(`${mFull[1]}-${mFull[2]}-${sem}`);
  } else if (name) {
    // 1b) 兼容单年份表述，如 "2026年春季选课" / "2026春本科生选课" -> 2025-2026-2，"2026秋选课" -> 2026-2027-1
    const mSingle = name.match(
      /(20\d{2})\s*年?\s*(?:([秋春夏])季?|([上下])学期|小学期|暑期)/,
    );
    if (mSingle) {
      const yr = Number(mSingle[1]);
      const tok =
        mSingle[2] ||
        mSingle[3] ||
        (mSingle[0].includes('小学期') || mSingle[0].includes('暑期') ? '夏' : '');
      if (tok === '秋' || tok === '上') {
        pushUnique(`${yr}-${yr + 1}-1`);
      } else if (tok === '春' || tok === '下') {
        pushUnique(`${yr - 1}-${yr}-2`);
      } else if (tok === '夏') {
        pushUnique(`${yr - 1}-${yr}-3`);
      }
    }
  }

  // 2) 从批次号提取，如 "202520262..."、"JWXT-2025-2026-2"、"2025-2026-2"
  const mCode = code.match(/(20\d{2})(20\d{2})([1234])/);
  if (mCode) {
    pushUnique(`${mCode[1]}-${mCode[2]}-${mCode[3]}`);
  }
  const mDashCode = code.match(/(20\d{2})-(20\d{2})-([1234])/);
  if (mDashCode) {
    pushUnique(`${mDashCode[1]}-${mDashCode[2]}-${mDashCode[3]}`);
  }
  return candidates;
}

/**
 * 从教学班号前缀推导选课对应的目标学年学期（西交 xkfw/jwxt 教学班号通常以 "202520262..." 开头）。
 * 优先统计选课系统 (xkfw) 课程，确保选课轮次名不含年份或批次号为 UUID 时依然能准确识别目标选课学期。
 */
export function extractTermCodeFromCourses(
  courses?: ReadonlyArray<Pick<CourseClass, 'teachingClassId' | 'dataSource'>>,
): string {
  if (!courses || courses.length === 0) return '';

  const tally = (list: ReadonlyArray<Pick<CourseClass, 'teachingClassId'>>): string => {
    const counts = new Map<string, number>();
    for (const c of list) {
      const id = (c.teachingClassId || '').trim();
      if (!id) continue;
      let candidate = '';
      const compact = id.match(/^(20\d{2})(20\d{2})([123])/);
      if (compact) {
        candidate = `${compact[1]}-${compact[2]}-${compact[3]}`;
      } else {
        const dashed = id.match(/(20\d{2})-(20\d{2})-([123])/);
        if (dashed) {
          candidate = `${dashed[1]}-${dashed[2]}-${dashed[3]}`;
        }
      }
      if (candidate && isValidTermCode(candidate)) {
        counts.set(candidate, (counts.get(candidate) ?? 0) + 1);
      }
    }
    let best = '';
    let bestCount = 0;
    for (const [term, cnt] of counts.entries()) {
      if (cnt > bestCount) {
        best = term;
        bestCount = cnt;
      }
    }
    return best;
  };

  const xkfwOnly = courses.filter((c) => c.dataSource === 'xkfw');
  if (xkfwOnly.length > 0) {
    const hit = tally(xkfwOnly);
    if (hit) return hit;
  }
  return tally(courses);
}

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
