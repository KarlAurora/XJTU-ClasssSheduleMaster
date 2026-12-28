import type {
  CourseClass,
  CourseNature,
  CourseNatureSource,
  CoursePoolType,
  MajorProgramPlan,
  PlanScopeType,
  ProgramPlanCourse,
  TrainingPlanEntry,
} from './types.js';
import {
  classifyCourseNature,
  collectInPlanPeCourseKeys,
  formatPeGroupName,
  resolveCourseNature,
} from './courseClassification.js';
import {
  extractBatchTermCodes,
  extractTermCodeFromCourses,
  parseTermCodeParts,
} from './termCode.js';
import { asTrimmedString } from './valueParsers.js';

const MIN_GRADE_YEAR = 2000;
const MAX_GRADE_YEAR = 2099;
const MIN_STUDY_YEAR = 1;
const MAX_STUDY_YEAR = 6;
const MIN_PLAN_SEMESTER = 1;
const MAX_PLAN_SEMESTER = 12;
const MIN_TJKC_TERM_MATCHES = 2;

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

/**
 * 从年级字符串（如 "2023" / "2023级"）提取入学年份数字。
 */
export function parseGradeYear(raw?: string): number | null {
  const match = asTrimmedString(raw).match(/\b(20\d{2})\b/);
  if (!match) return null;
  const year = Number(match[1]);
  return year >= MIN_GRADE_YEAR && year <= MAX_GRADE_YEAR ? year : null;
}

function parseRelativeYearNumber(raw?: string): number | null {
  const text = asTrimmedString(raw);
  if (!text || /^\d{4}\s*[-—–]\s*\d{4}/.test(text)) return null;
  const match = text.match(/(?:第?\s*([1-6一二三四五六])\s*学年|大([一二三四五六1-6])|^([1-6])$)/);
  const token = match?.[1] || match?.[2] || match?.[3];
  if (!token) return null;
  const value = CHINESE_NUM_MAP[token] ?? Number(token);
  return Number.isInteger(value) && value >= MIN_STUDY_YEAR && value <= MAX_STUDY_YEAR
    ? value
    : null;
}

function parseTermNumber(raw?: string): number | null {
  const text = asTrimmedString(raw);
  if (!text) return null;
  if (/^(?:1|01|第一学期|一|秋|秋季|上|上学期)$/.test(text) || /第一学期|秋季/.test(text)) return 1;
  if (/^(?:2|02|第二学期|二|春|春季|下|下学期)$/.test(text) || /第二学期|春季/.test(text)) return 2;
  if (/^(?:3|03|第三学期|三|夏|暑|暑期|小学期)$/.test(text) || /第三学期|小学期|暑期/.test(text)) {
    return 3;
  }
  return null;
}

function formatStudyYearTerm(studyYear: number, termIndex?: number): string {
  const gradeLabel = GRADE_YEAR_NAMES[studyYear - 1] ?? `第${studyYear}学年`;
  if (termIndex === 1) return `${gradeLabel}上`;
  if (termIndex === 2) return `${gradeLabel}下`;
  if (termIndex === 3) return `${gradeLabel}小学期`;
  return gradeLabel;
}

function compareAcademicYearAndTerm(
  plannedYear: number,
  currentYear: number,
  plannedTerm: number | undefined,
  currentTerm: number,
): PlanScopeType {
  if (plannedYear > currentYear) return 'advance';
  if (plannedYear < currentYear) return 'retake';
  if (plannedTerm !== undefined && plannedTerm !== currentTerm) return 'cross_term';
  return 'current_term';
}

/**
 * 判断计划跨度是否属于跨学年或跨学期方案内课程。
 */
export function isCrossYearOrTermPlanScope(scope?: PlanScopeType): boolean {
  return scope === 'advance' || scope === 'retake' || scope === 'cross_term';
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

  let parsed = parseTermCodeParts(course.plannedTermCode);
  if (!parsed && course.plannedYear) {
    const yearPair = course.plannedYear.match(/(20\d{2})\s*[-—–]\s*(20\d{2})/);
    const termNumber = parseTermNumber(course.plannedTerm);
    if (yearPair && Number(yearPair[2]) === Number(yearPair[1]) + 1 && termNumber) {
      parsed = {
        startYear: Number(yearPair[1]),
        endYear: Number(yearPair[2]),
        termIndex: termNumber,
        termCode: `${yearPair[1]}-${yearPair[2]}-${termNumber}`,
      };
    }
  }

  let studyYear: number | undefined;
  let termIndex: number | undefined;
  let plannedSemester =
    typeof course.plannedSemester === 'number' &&
    Number.isInteger(course.plannedSemester) &&
    course.plannedSemester >= MIN_PLAN_SEMESTER &&
    course.plannedSemester <= MAX_PLAN_SEMESTER
      ? course.plannedSemester
      : undefined;

  if (parsed) {
    termIndex = parsed.termIndex;
    if (gradeYear !== null) {
      const relativeYear = parsed.startYear - gradeYear + 1;
      if (relativeYear >= MIN_STUDY_YEAR && relativeYear <= MAX_STUDY_YEAR) {
        studyYear = relativeYear;
        if (plannedSemester === undefined && (termIndex === 1 || termIndex === 2)) {
          plannedSemester = (relativeYear - 1) * 2 + termIndex;
        }
      }
    }
  } else {
    const relYear = parseRelativeYearNumber(course.plannedYear);
    const termNumber = parseTermNumber(course.plannedTerm);
    if (relYear !== null) {
      studyYear = relYear;
      termIndex = termNumber ?? undefined;
      if (plannedSemester === undefined && (termNumber === 1 || termNumber === 2)) {
        plannedSemester = (relYear - 1) * 2 + termNumber;
      }
      if (gradeYear !== null && termNumber) {
        const startYear = gradeYear + relYear - 1;
        parsed = {
          startYear,
          endYear: startYear + 1,
          termIndex: termNumber,
          termCode: `${startYear}-${startYear + 1}-${termNumber}`,
        };
      }
    } else if (plannedSemester !== undefined) {
      studyYear = Math.ceil(plannedSemester / 2);
      termIndex = plannedSemester % 2 === 1 ? 1 : 2;
      if (gradeYear !== null) {
        const startYear = gradeYear + studyYear - 1;
        parsed = {
          startYear,
          endYear: startYear + 1,
          termIndex,
          termCode: `${startYear}-${startYear + 1}-${termIndex}`,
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
 * 判定一门专业培养方案课程相对于当前选课学期属于本学期、跨学年提前修、跨学年补修、跨学期还是弹性模块。
 */
export function classifyPlanScope(
  course: ProgramPlanCourse,
  currentTermCode?: string,
  studentGrade?: string,
): { planScope: PlanScopeType; planTermLabel: string; plannedSemester?: number } {
  const timing = resolvePlanCourseTiming(course, studentGrade);
  const current = parseTermCodeParts(currentTermCode);
  if (!current) {
    return {
      planScope: 'in_plan',
      planTermLabel: timing.label,
      plannedSemester: timing.plannedSemester,
    };
  }

  const planParsed = parseTermCodeParts(timing.plannedTermCode);
  if (planParsed) {
    return {
      planScope: compareAcademicYearAndTerm(
        planParsed.startYear,
        current.startYear,
        planParsed.termIndex,
        current.termIndex,
      ),
      planTermLabel: timing.label || planParsed.termCode,
      plannedSemester: timing.plannedSemester,
    };
  }

  const gradeYear = parseGradeYear(studentGrade);
  if (gradeYear !== null && timing.studyYear !== undefined) {
    const currentStudyYear = current.startYear - gradeYear + 1;
    return {
      planScope: compareAcademicYearAndTerm(
        timing.studyYear,
        currentStudyYear,
        timing.termIndex,
        current.termIndex,
      ),
      planTermLabel: timing.label,
      plannedSemester: timing.plannedSemester,
    };
  }

  return {
    planScope: 'in_plan',
    planTermLabel: timing.label,
    plannedSemester: timing.plannedSemester,
  };
}

/**
 * 推断单门培养方案课程的细分性质，避免将方案内课程误标为方案外跨专业选修。
 */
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
  const result = classifyCourseNature({
    classType: 'FANKC',
    courseNatureName: combined,
    courseNumber: course.courseNumber,
    courseName: course.courseName,
    departmentName: course.departmentName,
    isCompulsory: course.required,
    fromJwxt: true,
  });
  return result.nature === 'cross_elective' ? 'major_elective' : result.nature;
}

/**
 * 按归一化大写课程号构建专业培养方案索引表（冲突时优先保留含明确修读学期或必修标记的条目）。
 */
export function buildProgramPlanCourseIndex(
  programPlan?: MajorProgramPlan | null,
): Map<string, ProgramPlanCourse> {
  const index = new Map<string, ProgramPlanCourse>();
  if (!programPlan?.courses?.length) return index;

  for (const item of programPlan.courses) {
    const key = asTrimmedString(item.courseNumber).toUpperCase();
    if (!key) continue;
    const prev = index.get(key);
    if (!prev) {
      index.set(key, item);
      continue;
    }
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

/**
 * 格式化命中培养方案后的方案内跨选类别描述文本。
 */
function formatPlanScopeCourseTypeName(
  planScope: PlanScopeType,
  groupName?: string,
): string {
  const scopeLabel = PLAN_SCOPE_META[planScope].label;
  return groupName ? `方案内跨选 · ${scopeLabel}（${groupName}）` : `方案内跨选 · ${scopeLabel}`;
}

/**
 * 构造单门由方案外晋升为方案内（FANKC / TJKC）的课程对象，供前端培养方案重应用与后端双源合并复用。
 */
export function buildPromotedProgramPlanCourse(
  cls: CourseClass,
  programPlan: MajorProgramPlan,
  planCourse: ProgramPlanCourse,
  scopeInfo: { planScope: PlanScopeType; planTermLabel: string; plannedSemester?: number },
  options?: { promoteCurrentTermToTjkc?: boolean; includeClassGroupPrefix?: boolean },
): CourseClass {
  const planGroupName = planCourse.groupName || planCourse.groupPath || undefined;
  const planNature = inferPlanCourseNature(planCourse);
  const currentNature = resolveCourseNature(cls);
  const targetPool: CoursePoolType =
    options?.promoteCurrentTermToTjkc && scopeInfo.planScope === 'current_term' ? 'TJKC' : 'FANKC';

  const resolvedNature: CourseNature =
    planNature !== 'unknown'
      ? planNature
      : currentNature === 'cross_elective'
        ? 'major_elective'
        : currentNature;
  const natureSource: CourseNatureSource = planNature !== 'unknown' ? 'jwxt' : 'inferred';
  const courseTypeName =
    targetPool === 'TJKC'
      ? planGroupName
        ? `培养方案本学期 · ${planGroupName}`
        : '培养方案本学期课程'
      : formatPlanScopeCourseTypeName(scopeInfo.planScope, planGroupName);

  const planHint = [
    `命中培养方案「${programPlan.planName}」`,
    scopeInfo.planTermLabel ? `计划修读：${scopeInfo.planTermLabel}` : '',
    planGroupName ? `模块：${planGroupName}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const remark = options?.includeClassGroupPrefix
    ? [cls.classGroup ? `面向班级：${cls.classGroup}` : '', planHint].filter(Boolean).join(' · ')
    : cls.remark
      ? cls.remark.includes('命中培养方案')
        ? cls.remark
        : `${cls.remark} · ${planHint}`
      : planHint;

  return {
    ...cls,
    classType: targetPool,
    courseNature: resolvedNature,
    courseNatureSource: natureSource,
    courseTypeName,
    planScope: scopeInfo.planScope,
    planTermLabel: scopeInfo.planTermLabel || undefined,
    planGroupName,
    plannedSemester: scopeInfo.plannedSemester,
    remark: remark || undefined,
  };
}

/**
 * 通过本轮「主修推荐 (TJKC)」课程在完整培养方案中的建议修读学期众数反推本轮选课目标学期。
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

  for (const course of courses) {
    if (course.classType !== 'TJKC') continue;
    const courseNumber = asTrimmedString(course.courseNumber).toUpperCase();
    if (!courseNumber || seenCourseNos.has(courseNumber)) continue;
    seenCourseNos.add(courseNumber);

    const planCourse = planIndex.get(courseNumber);
    if (!planCourse) continue;
    const timing = resolvePlanCourseTiming(planCourse, programPlan.grade);
    if (!timing.plannedTermCode) continue;
    matchedTotal++;
    counts.set(timing.plannedTermCode, (counts.get(timing.plannedTermCode) ?? 0) + 1);
  }

  if (matchedTotal < MIN_TJKC_TERM_MATCHES) return '';
  let bestTerm = '';
  let bestCount = 0;
  for (const [term, count] of counts.entries()) {
    if (count > bestCount) {
      bestTerm = term;
      bestCount = count;
    }
  }
  return bestCount >= MIN_TJKC_TERM_MATCHES && bestCount * 2 >= matchedTotal ? bestTerm : '';
}

/**
 * 统一推导「选课对应的目标学年学期」：
 * 优先级：显式指定学期码 > 轮次名称/批次号 > 课程教学班号前缀 > TJKC 主修推荐在培养方案中的众数学期。
 */
export function resolveSelectionTermCode(opts: {
  explicitTermCode?: string;
  batchName?: string;
  batchCode?: string;
  courses?: ReadonlyArray<
    Pick<CourseClass, 'teachingClassId' | 'dataSource' | 'classType' | 'courseNumber'>
  >;
  programPlan?: MajorProgramPlan | null;
}): string {
  const parsedExplicit = parseTermCodeParts(opts.explicitTermCode);
  if (parsedExplicit) return parsedExplicit.termCode;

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

interface ApplyProgramPlanResult {
  courses: CourseClass[];
  promotedCount: number;
  crossYearCount: number;
  enrichedCount: number;
}

/**
 * 将个人完整专业培养方案（覆盖大一~大四全部学年）应用到课程目录：
 * - 以「选课目标学期」为基准判定跨学年/跨学期，TJKC 及其同号 FANKC 平行班始终为 current_term；
 * - 将命中培养方案的 FAWKC 课程自动晋升为 FANKC（或独立教务模式下的 TJKC）；
 * - 保持 TYKC、XGXK 与 MANUAL 的原有池归属不变。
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
  for (const course of courses) {
    if (course.classType === 'TJKC' && course.courseNumber) {
      tjkcCourseNos.add(asTrimmedString(course.courseNumber).toUpperCase());
    }
  }

  let promotedCount = 0;
  let crossYearCount = 0;
  let enrichedCount = 0;
  const promoteCurrentTermToTjkc = Boolean(options?.promoteCurrentTermToTjkc);

  const nextCourses = courses.map((cls) => {
    const courseNumber = asTrimmedString(cls.courseNumber).toUpperCase();
    const planCourse = courseNumber ? planIndex.get(courseNumber) : undefined;
    if (!planCourse) return cls;

    const rawScopeInfo = classifyPlanScope(planCourse, effectiveTermCode, programPlan.grade);
    const isCurrentRoundRecommended = cls.classType === 'TJKC' || tjkcCourseNos.has(courseNumber);
    const planScope: PlanScopeType = isCurrentRoundRecommended
      ? 'current_term'
      : rawScopeInfo.planScope;
    const planTermLabel = rawScopeInfo.planTermLabel;
    const plannedSemester = rawScopeInfo.plannedSemester;
    const planGroupName = planCourse.groupName || planCourse.groupPath || undefined;
    const planNature = inferPlanCourseNature(planCourse);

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

    if (cls.classType === 'TJKC') {
      const shouldUpgradeNature = resolveCourseNature(cls) === 'unknown' && planNature !== 'unknown';
      enrichedCount++;
      return {
        ...cls,
        planScope: 'current_term' as const,
        planTermLabel: planTermLabel || cls.planTermLabel,
        planGroupName: planGroupName || cls.planGroupName,
        plannedSemester: plannedSemester ?? cls.plannedSemester,
        ...(shouldUpgradeNature ? { courseNature: planNature, courseNatureSource: 'jwxt' as const } : {}),
      };
    }

    if (cls.classType === 'FAWKC') {
      promotedCount++;
      if (isCrossYearOrTermPlanScope(planScope)) {
        crossYearCount++;
      }
      return buildPromotedProgramPlanCourse(
        cls,
        programPlan,
        planCourse,
        { planScope, planTermLabel, plannedSemester },
        { promoteCurrentTermToTjkc },
      );
    }

    const currentNature = resolveCourseNature(cls);
    const nextNature =
      (currentNature === 'unknown' || currentNature === 'cross_elective') &&
      planNature !== 'unknown'
        ? planNature
        : cls.courseNature;
    const nextNatureSource: CourseNatureSource | undefined =
      nextNature !== cls.courseNature ? 'jwxt' : cls.courseNatureSource;
    if (isCrossYearOrTermPlanScope(planScope)) {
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
      courseNatureSource: nextNatureSource,
    };
  });

  return {
    courses: nextCourses,
    promotedCount,
    crossYearCount,
    enrichedCount,
  };
}

/**
 * 根据课程目录自动推导本学期默认培养计划清单（主修推荐 + 本学期方案内 + 学生本人选课池体育）。
 * 跨学年/跨学期从全校课表匹配进来的方案课与纯教务跨年级体育课不自动塞入本学期必排清单。
 */
export function deriveTrainingPlanFromCatalog(courses: CourseClass[]): TrainingPlanEntry[] {
  const inPlanPeKeys = collectInPlanPeCourseKeys(courses);
  const entriesByKey = new Map<string, TrainingPlanEntry>();

  for (const course of courses) {
    if (
      course.classType !== 'TJKC' &&
      course.classType !== 'FANKC' &&
      course.classType !== 'TYKC'
    ) {
      continue;
    }
    if (course.classType === 'TYKC' && !inPlanPeKeys.has(course.courseKey)) {
      continue;
    }
    if (
      course.classType === 'FANKC' &&
      course.dataSource === 'jwxt' &&
      !course.isPreselected &&
      (isCrossYearOrTermPlanScope(course.planScope) || course.planScope === 'in_plan')
    ) {
      continue;
    }
    if (entriesByKey.has(course.courseKey)) continue;

    const nature = resolveCourseNature(course);
    const isRequired =
      nature === 'major_required' ||
      nature === 'public_required' ||
      (nature === 'unknown' && (course.classType === 'TJKC' || course.classType === 'TYKC'));

    entriesByKey.set(course.courseKey, {
      courseKey: course.courseKey,
      courseNumber: course.courseNumber,
      courseName:
        course.classType === 'TYKC'
          ? formatPeGroupName(course.courseNumber, course.courseName, course.sportName) ||
            course.courseName
          : course.courseName,
      credit: course.credit,
      category: course.classType,
      courseNature: nature,
      required: isRequired,
    });
  }

  return Array.from(entriesByKey.values());
}
