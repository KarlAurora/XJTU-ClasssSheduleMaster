import type {
  CourseClass,
  CourseNature,
  CourseNatureSource,
  CoursePoolType,
  MajorProgramPlan,
  PlanScopeType,
  ProgramPlanCourse,
} from './types.js';
import { classifyCourseNature, resolveCourseNature } from './courseClassification.js';
import { extractBatchTermCodes, extractTermCodeFromCourses } from './termCode.js';

export interface ParsedTermInfo {
  startYear: number;
  endYear: number;
  termIndex: number; // 1 = 秋(第一学期), 2 = 春(第二学期), 3 = 小学期/暑期
  termCode: string;
}

const GRADE_YEAR_NAMES = ['大一', '大二', '大三', '大四', '大五', '大六'] as const;

const CHINESE_NUM_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

export function parseTermCodeParts(raw?: string): ParsedTermInfo | null {
  const text = (raw || '').trim();
  if (!text) return null;
  const m = text.match(/(\d{4})\s*[-—–]\s*(\d{4})\s*[-—–]\s*([123])/);
  if (m) {
    const startYear = Number(m[1]);
    const endYear = Number(m[2]);
    const termIndex = Number(m[3]);
    if (Number.isInteger(startYear) && Number.isInteger(endYear) && endYear === startYear + 1) {
      return {
        startYear,
        endYear,
        termIndex,
        termCode: `${startYear}-${endYear}-${termIndex}`,
      };
    }
  }
  const yearMatch = text.match(/(\d{4})\s*[-—–]\s*(\d{4})/);
  if (yearMatch) {
    const startYear = Number(yearMatch[1]);
    const endYear = Number(yearMatch[2]);
    if (endYear === startYear + 1) {
      let termIndex = 0;
      if (/第?一学期|秋季|上学期|\b1\b/.test(text)) termIndex = 1;
      else if (/第?二学期|春季|下学期|\b2\b/.test(text)) termIndex = 2;
      else if (/第?三学期|小学期|暑期|\b3\b/.test(text)) termIndex = 3;
      if (termIndex > 0) {
        return {
          startYear,
          endYear,
          termIndex,
          termCode: `${startYear}-${endYear}-${termIndex}`,
        };
      }
    }
  }
  return null;
}

export function parseGradeYear(raw?: string): number | null {
  const m = (raw || '').match(/\b(20\d{2})\b/);
  if (!m) return null;
  const yr = Number(m[1]);
  return yr >= 2000 && yr <= 2099 ? yr : null;
}

function parseRelativeYearNumber(raw?: string): number | null {
  const s = (raw || '').trim();
  if (!s) return null;
  if (/^\d{4}\s*[-—–]\s*\d{4}/.test(s)) return null;
  const dm = s.match(/(?:第?\s*([1-6一二三四五六])\s*学年|大([一二三四五六1-6])|^([1-6])$)/);
  const tok = dm?.[1] || dm?.[2] || dm?.[3];
  if (!tok) return null;
  const val = CHINESE_NUM_MAP[tok] ?? Number(tok);
  return Number.isInteger(val) && val >= 1 && val <= 6 ? val : null;
}

function parseTermNumber(raw?: string): number | null {
  const s = (raw || '').trim();
  if (!s) return null;
  if (/^(?:1|01|第一学期|一|秋|秋季|上|上学期)$/.test(s) || /第一学期|秋季/.test(s)) return 1;
  if (/^(?:2|02|第二学期|二|春|春季|下|下学期)$/.test(s) || /第二学期|春季/.test(s)) return 2;
  if (/^(?:3|03|第三学期|三|夏|暑|暑期|小学期)$/.test(s) || /第三学期|小学期|暑期/.test(s)) return 3;
  return null;
}

/**
 * 将相对学年 (1..6) 与学期 (1..3) 格式化为简洁可读标签（如 "大三下" / "大二上" / "大三小学期"）
 */
export function formatStudyYearTerm(studyYear: number, termIndex?: number): string {
  const gradeLabel = GRADE_YEAR_NAMES[studyYear - 1] ?? `第${studyYear}学年`;
  if (termIndex === 1) return `${gradeLabel}上`;
  if (termIndex === 2) return `${gradeLabel}下`;
  if (termIndex === 3) return `${gradeLabel}小学期`;
  return gradeLabel;
}

/**
 * 推导单门培养方案课程的计划学期码、建议学期序号与人类可读标签。
 */
export function resolvePlanCourseTiming(
  course: Pick<
    ProgramPlanCourse,
    'plannedYear' | 'plannedTerm' | 'plannedTermCode' | 'plannedSemester' | 'plannedTermLabel'
  >,
  studentGrade?: string,
): {
  plannedTermCode?: string;
  plannedSemester?: number;
  studyYear?: number;
  termIndex?: number;
  label: string;
} {
  const gradeYear = parseGradeYear(studentGrade);

  // 1) 显式标准学期码，如 "2026-2027-2"
  let parsed = parseTermCodeParts(course.plannedTermCode);
  if (!parsed && course.plannedYear) {
    const yearPair = course.plannedYear.match(/(20\d{2})\s*[-—–]\s*(20\d{2})/);
    const tNum = parseTermNumber(course.plannedTerm);
    if (yearPair && Number(yearPair[2]) === Number(yearPair[1]) + 1 && tNum) {
      parsed = {
        startYear: Number(yearPair[1]),
        endYear: Number(yearPair[2]),
        termIndex: tNum,
        termCode: `${yearPair[1]}-${yearPair[2]}-${tNum}`,
      };
    }
  }

  let studyYear: number | undefined;
  let termIndex: number | undefined;
  let plannedSemester =
    typeof course.plannedSemester === 'number' &&
    Number.isInteger(course.plannedSemester) &&
    course.plannedSemester >= 1 &&
    course.plannedSemester <= 12
      ? course.plannedSemester
      : undefined;

  if (parsed) {
    termIndex = parsed.termIndex;
    if (gradeYear !== null) {
      const sy = parsed.startYear - gradeYear + 1;
      if (sy >= 1 && sy <= 6) {
        studyYear = sy;
        if (plannedSemester === undefined && (termIndex === 1 || termIndex === 2)) {
          plannedSemester = (sy - 1) * 2 + termIndex;
        }
      }
    }
  } else {
    const relYear = parseRelativeYearNumber(course.plannedYear);
    const tNum = parseTermNumber(course.plannedTerm);
    if (relYear !== null) {
      studyYear = relYear;
      termIndex = tNum ?? undefined;
      if (plannedSemester === undefined && (tNum === 1 || tNum === 2)) {
        plannedSemester = (relYear - 1) * 2 + tNum;
      }
      if (gradeYear !== null && tNum) {
        const sy = gradeYear + relYear - 1;
        parsed = {
          startYear: sy,
          endYear: sy + 1,
          termIndex: tNum,
          termCode: `${sy}-${sy + 1}-${tNum}`,
        };
      }
    } else if (plannedSemester !== undefined) {
      studyYear = Math.ceil(plannedSemester / 2);
      termIndex = plannedSemester % 2 === 1 ? 1 : 2;
      if (gradeYear !== null) {
        const sy = gradeYear + studyYear - 1;
        parsed = {
          startYear: sy,
          endYear: sy + 1,
          termIndex,
          termCode: `${sy}-${sy + 1}-${termIndex}`,
        };
      }
    }
  }

  let label = '';
  if (studyYear !== undefined) {
    const shortGrade = formatStudyYearTerm(studyYear, termIndex);
    label = parsed ? `${shortGrade} · ${parsed.termCode}` : shortGrade;
  } else if (parsed) {
    label = parsed.termCode;
  } else if (plannedSemester !== undefined) {
    label = `第${plannedSemester}学期`;
  } else if (course.plannedTermLabel) {
    label = course.plannedTermLabel;
  } else if (course.plannedYear || course.plannedTerm) {
    label = [course.plannedYear, course.plannedTerm].filter(Boolean).join(' ');
  }

  return {
    plannedTermCode: parsed?.termCode,
    plannedSemester,
    studyYear,
    termIndex,
    label,
  };
}

/**
 * 判定一门专业培养方案课程相对于当前选课学期属于：
 * - current_term: 本学期计划修读
 * - advance: 跨学年提前修（高于当前学年，如大二提前修大三/大四方案课）
 * - retake: 跨学年补修/重修（低于当前学年，如大三补修大一/大二方案课）
 * - cross_term: 同校学年内跨学期（如春季选秋季计划课）
 * - in_plan: 方案内课程（未标明固定修读学年/灵活模块选修）
 */
export function classifyPlanScope(
  course: ProgramPlanCourse,
  currentTermCode?: string,
  studentGrade?: string,
): { planScope: PlanScopeType; planTermLabel: string; plannedSemester?: number } {
  const timing = resolvePlanCourseTiming(course, studentGrade);
  const current = parseTermCodeParts(currentTermCode);

  if (current) {
    const planParsed = parseTermCodeParts(timing.plannedTermCode);
    if (planParsed) {
      if (planParsed.startYear > current.startYear) {
        return {
          planScope: 'advance',
          planTermLabel: timing.label || planParsed.termCode,
          plannedSemester: timing.plannedSemester,
        };
      }
      if (planParsed.startYear < current.startYear) {
        return {
          planScope: 'retake',
          planTermLabel: timing.label || planParsed.termCode,
          plannedSemester: timing.plannedSemester,
        };
      }
      if (planParsed.termIndex !== current.termIndex) {
        return {
          planScope: 'cross_term',
          planTermLabel: timing.label || planParsed.termCode,
          plannedSemester: timing.plannedSemester,
        };
      }
      return {
        planScope: 'current_term',
        planTermLabel: timing.label || planParsed.termCode,
        plannedSemester: timing.plannedSemester,
      };
    }

    const gradeYear = parseGradeYear(studentGrade);
    if (gradeYear !== null && timing.studyYear !== undefined) {
      const currentStudyYear = current.startYear - gradeYear + 1;
      if (timing.studyYear > currentStudyYear) {
        return {
          planScope: 'advance',
          planTermLabel: timing.label,
          plannedSemester: timing.plannedSemester,
        };
      }
      if (timing.studyYear < currentStudyYear) {
        return {
          planScope: 'retake',
          planTermLabel: timing.label,
          plannedSemester: timing.plannedSemester,
        };
      }
      if (timing.termIndex !== undefined && timing.termIndex !== current.termIndex) {
        return {
          planScope: 'cross_term',
          planTermLabel: timing.label,
          plannedSemester: timing.plannedSemester,
        };
      }
      return {
        planScope: 'current_term',
        planTermLabel: timing.label,
        plannedSemester: timing.plannedSemester,
      };
    }
  }

  return {
    planScope: 'in_plan',
    planTermLabel: timing.label,
    plannedSemester: timing.plannedSemester,
  };
}

export const PLAN_SCOPE_META: Record<
  PlanScopeType,
  { label: string; shortLabel: string; description: string }
> = {
  advance: {
    label: '跨学年提前修',
    shortLabel: '跨学年提前修',
    description: '属于本专业培养方案高学年课程，本学期可跨学年提前修读',
  },
  retake: {
    label: '跨学年补修',
    shortLabel: '跨学年补修',
    description: '属于本专业培养方案低学年课程，可用于跨学年补修或重修',
  },
  cross_term: {
    label: '跨学期方案课',
    shortLabel: '跨学期',
    description: '属于本学年另一学期的本专业培养方案课程',
  },
  current_term: {
    label: '本学期方案内',
    shortLabel: '本学期平行班',
    description: '本学期专业培养方案内的推荐课或其他教学班',
  },
  in_plan: {
    label: '培养方案模块',
    shortLabel: '方案模块',
    description: '已纳入本专业完整培养方案的弹性模块/专业选修课程',
  },
};

export function inferPlanCourseNature(course: ProgramPlanCourse): CourseNature {
  if (course.courseNature && course.courseNature !== 'unknown') {
    return course.courseNature;
  }
  const combined = [
    course.natureName,
    course.categoryName,
    course.groupPath,
    course.groupName,
  ]
    .filter(Boolean)
    .join(' ');
  const res = classifyCourseNature({
    classType: 'FANKC',
    courseNatureName: combined,
    courseNumber: course.courseNumber,
    courseName: course.courseName,
    departmentName: course.departmentName,
    isCompulsory: course.required,
    fromJwxt: true,
  });
  return res.nature === 'cross_elective' ? 'major_elective' : res.nature;
}

export function buildProgramPlanCourseIndex(
  programPlan?: MajorProgramPlan | null,
): Map<string, ProgramPlanCourse> {
  const index = new Map<string, ProgramPlanCourse>();
  if (!programPlan?.courses?.length) return index;

  for (const item of programPlan.courses) {
    const key = (item.courseNumber || '').trim().toUpperCase();
    if (!key) continue;
    const prev = index.get(key);
    if (!prev) {
      index.set(key, item);
      continue;
    }
    // 优先保留带明确修读学期或更明确必修标识的条目
    const prevScore =
      (prev.plannedTermCode || prev.plannedSemester ? 2 : 0) + (prev.required ? 1 : 0);
    const curScore =
      (item.plannedTermCode || item.plannedSemester ? 2 : 0) + (item.required ? 1 : 0);
    if (curScore > prevScore) {
      index.set(key, item);
    }
  }

  return index;
}

export function formatPlanScopeCourseTypeName(
  planScope: PlanScopeType,
  groupName?: string,
): string {
  const scopeLabel = PLAN_SCOPE_META[planScope].label;
  if (groupName) {
    return `方案内跨选 · ${scopeLabel}（${groupName}）`;
  }
  return `方案内跨选 · ${scopeLabel}`;
}

/**
 * 通过选课系统返回的本轮「主修推荐 (TJKC)」课程在完整培养方案中的建议修读学期众数，
 * 反推本轮选课对应的目标学期（当轮次名称和教学班号均不含年份时的可靠兜底，避免误用教务当前学期）。
 */
export function inferTargetTermCodeFromTjkc(
  courses: ReadonlyArray<Pick<CourseClass, 'classType' | 'courseNumber'>>,
  programPlan?: MajorProgramPlan | null,
): string {
  if (!programPlan?.courses?.length || courses.length === 0) return '';
  const planIndex = buildProgramPlanCourseIndex(programPlan);
  if (planIndex.size === 0) return '';

  const counts = new Map<string, number>();
  const seenCourseNos = new Set<string>();
  let matchedTotal = 0;

  for (const c of courses) {
    if (c.classType !== 'TJKC') continue;
    const cno = (c.courseNumber || '').trim().toUpperCase();
    if (!cno || seenCourseNos.has(cno)) continue;
    seenCourseNos.add(cno);

    const pc = planIndex.get(cno);
    if (!pc) continue;
    const timing = resolvePlanCourseTiming(pc, programPlan.grade);
    if (!timing.plannedTermCode) continue;
    matchedTotal++;
    counts.set(timing.plannedTermCode, (counts.get(timing.plannedTermCode) ?? 0) + 1);
  }

  if (matchedTotal < 2) return '';
  let bestTerm = '';
  let bestCount = 0;
  for (const [term, cnt] of counts.entries()) {
    if (cnt > bestCount) {
      bestTerm = term;
      bestCount = cnt;
    }
  }
  return bestCount >= 2 && bestCount * 2 >= matchedTotal ? bestTerm : '';
}

/**
 * 统一推导「选课对应的目标学年学期」：
 * 优先级：显式指定学期码 > 轮次名称/批次号 > 课程教学班号前缀 > TJKC 主修推荐在培养方案中的众数学期。
 * 绝不用教务「当前在读学期」替代选课目标学期，避免本选课学期的课程被误标为「跨学期」。
 */
export function resolveSelectionTermCode(opts: {
  explicitTermCode?: string;
  batchName?: string;
  batchCode?: string;
  courses?: ReadonlyArray<Pick<CourseClass, 'teachingClassId' | 'dataSource' | 'classType' | 'courseNumber'>>;
  programPlan?: MajorProgramPlan | null;
}): string {
  const explicit = (opts.explicitTermCode || '').trim();
  if (parseTermCodeParts(explicit)) return parseTermCodeParts(explicit)!.termCode;

  const fromBatch = extractBatchTermCodes(opts.batchName || '', opts.batchCode || '')[0];
  if (fromBatch) return fromBatch;

  const fromCourses = extractTermCodeFromCourses(opts.courses);
  if (fromCourses) return fromCourses;

  if (opts.courses && opts.programPlan) {
    const fromTjkc = inferTargetTermCodeFromTjkc(opts.courses, opts.programPlan);
    if (fromTjkc) return fromTjkc;
  }

  return '';
}

export interface ApplyProgramPlanResult {
  courses: CourseClass[];
  promotedCount: number;
  crossYearCount: number;
  enrichedCount: number;
}

/**
 * 将个人完整专业培养方案（覆盖大一~大四全部学年）应用到课程目录：
 * - 以「选课对应目标学期」为基准判定 跨学年提前修 / 跨学年补修 / 跨学期 / 本学期，绝不以当前在读学期误标本轮主修课；
 * - TJKC（本轮主修推荐）及其同课程号 FANKC 平行班始终视为本选课学期课程 (`current_term`)；
 * - 自动将原被归入「跨专业跨选 (FAWKC)」但实属本专业培养方案的课程晋升为「方案内跨选 (FANKC)」；
 * - 绝不改动 TYKC（体育）、XGXK（基础通识）与 MANUAL（自定义）的池归属。
 */
export function applyProgramPlanToCourses(
  courses: CourseClass[],
  programPlan: MajorProgramPlan,
  targetTermCode?: string,
  options?: { promoteCurrentTermToTjkc?: boolean },
): ApplyProgramPlanResult {
  const planIndex = buildProgramPlanCourseIndex(programPlan);
  if (planIndex.size === 0) {
    return { courses, promotedCount: 0, crossYearCount: 0, enrichedCount: 0 };
  }

  const effectiveTermCode =
    resolveSelectionTermCode({
      explicitTermCode: targetTermCode,
      courses,
      programPlan,
    }) || undefined;

  const tjkcCourseNos = new Set<string>();
  for (const c of courses) {
    if (c.classType === 'TJKC' && c.courseNumber) {
      tjkcCourseNos.add(c.courseNumber.trim().toUpperCase());
    }
  }

  let promotedCount = 0;
  let crossYearCount = 0;
  let enrichedCount = 0;
  const promoteCurrentTermToTjkc = Boolean(options?.promoteCurrentTermToTjkc);

  const nextCourses = courses.map((cls) => {
    const cno = (cls.courseNumber || '').trim().toUpperCase();
    if (!cno) return cls;
    const planCourse = planIndex.get(cno);
    if (!planCourse) return cls;

    const rawScopeInfo = classifyPlanScope(planCourse, effectiveTermCode, programPlan.grade);
    const isCurrentRoundRecommended = cls.classType === 'TJKC' || tjkcCourseNos.has(cno);
    const planScope: PlanScopeType = isCurrentRoundRecommended
      ? 'current_term'
      : rawScopeInfo.planScope;
    const planTermLabel = rawScopeInfo.planTermLabel;
    const plannedSemester = rawScopeInfo.plannedSemester;
    const planGroupName = planCourse.groupName || planCourse.groupPath || undefined;
    const planNature = inferPlanCourseNature(planCourse);

    // 体育 / 通识 / 自定义保持原有池归属，仅补充方案标签供参考
    if (cls.classType === 'TYKC' || cls.classType === 'XGXK' || cls.classType === 'MANUAL') {
      if (cls.planTermLabel || cls.planGroupName) return cls;
      enrichedCount++;
      return {
        ...cls,
        planTermLabel: planTermLabel || cls.planTermLabel,
        planGroupName: planGroupName || cls.planGroupName,
        plannedSemester: plannedSemester ?? cls.plannedSemester,
      };
    }

    // 主修推荐 (TJKC) 始终属于本选课学期，补强方案模块、计划修读标签与未知课程性质，绝不标成跨学期/跨学年
    if (cls.classType === 'TJKC') {
      const curNature = resolveCourseNature(cls);
      const upgradeNature = curNature === 'unknown' && planNature !== 'unknown';
      enrichedCount++;
      return {
        ...cls,
        planScope: 'current_term' as const,
        planTermLabel: planTermLabel || cls.planTermLabel,
        planGroupName: planGroupName || cls.planGroupName,
        plannedSemester: plannedSemester ?? cls.plannedSemester,
        ...(upgradeNature ? { courseNature: planNature, courseNatureSource: 'jwxt' as const } : {}),
      };
    }

    // 方案外跨选 (FAWKC) 命中个人完整培养方案 -> 自动晋升为「方案内跨选 (FANKC)」
    // （纯教务独立同步模式下，若恰为本学期计划课且开启 promoteCurrentTermToTjkc，可归为 TJKC）
    if (cls.classType === 'FAWKC') {
      const targetPool: CoursePoolType =
        promoteCurrentTermToTjkc && planScope === 'current_term' ? 'TJKC' : 'FANKC';
      promotedCount++;
      if (planScope === 'advance' || planScope === 'retake' || planScope === 'cross_term') {
        crossYearCount++;
      }

      const resolvedNature =
        planNature !== 'unknown'
          ? planNature
          : resolveCourseNature(cls) === 'cross_elective'
            ? 'major_elective'
            : resolveCourseNature(cls);
      const nextNatureSource: CourseNatureSource =
        planNature !== 'unknown' ? 'jwxt' : 'inferred';
      const nextTypeName =
        targetPool === 'TJKC'
          ? planGroupName
            ? `培养方案本学期 · ${planGroupName}`
            : '培养方案本学期课程'
          : formatPlanScopeCourseTypeName(planScope, planGroupName);
      const planHint = [
        `命中培养方案「${programPlan.planName}」`,
        planTermLabel ? `计划修读：${planTermLabel}` : '',
        planGroupName ? `模块：${planGroupName}` : '',
      ]
        .filter(Boolean)
        .join(' · ');

      return {
        ...cls,
        classType: targetPool,
        courseNature: resolvedNature,
        courseNatureSource: nextNatureSource,
        courseTypeName: nextTypeName,
        planScope,
        planTermLabel: planTermLabel || undefined,
        planGroupName,
        plannedSemester,
        remark: cls.remark
          ? cls.remark.includes('命中培养方案')
            ? cls.remark
            : `${cls.remark} · ${planHint}`
          : planHint,
      };
    }

    // 已在 FANKC 中：按最新选课目标学期重算跨学年/跨学期标识、模块名与课程性质（覆盖旧缓存中的错误标注）
    const curNature = resolveCourseNature(cls);
    const nextNature =
      (curNature === 'unknown' || curNature === 'cross_elective') && planNature !== 'unknown'
        ? planNature
        : cls.courseNature;
    const fankcNatureSource: CourseNatureSource | undefined =
      nextNature !== cls.courseNature ? 'jwxt' : cls.courseNatureSource;
    if (planScope === 'advance' || planScope === 'retake' || planScope === 'cross_term') {
      crossYearCount++;
    }
    enrichedCount++;
    return {
      ...cls,
      planScope,
      planTermLabel: planTermLabel || cls.planTermLabel,
      planGroupName: planGroupName || cls.planGroupName,
      plannedSemester: plannedSemester ?? cls.plannedSemester,
      courseNature: nextNature,
      courseNatureSource: fankcNatureSource,
    };
  });

  return {
    courses: nextCourses,
    promotedCount,
    crossYearCount,
    enrichedCount,
  };
}
