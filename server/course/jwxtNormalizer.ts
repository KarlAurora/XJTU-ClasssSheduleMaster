import type {
  CourseClass,
  CoursePoolType,
  MajorProgramPlan,
  ProgramPlanCourse,
  SchoolCourseSearchParams,
} from '../../shared/types.js';
import { XJTU_CAMPUSES } from '../../shared/constants.js';
import {
  buildNormalizedCourseKey,
  classifyCourseNature,
  cleanSportNameCandidate,
  extractSportNameFromText,
  formatPeCourseName,
  isPhysicalEducationCourse,
  isPracticeOrInternshipCourse,
} from '../../shared/courseClassification.js';
import {
  inferPlanCourseNature,
  parseGradeYear,
  resolvePlanCourseTiming,
} from '../../shared/programPlan.js';
import {
  extractCourseSchedule,
  type RawTeachingTimeItem,
} from '../../shared/scheduleParser.js';
import { asFiniteNumber, asTrimmedString } from '../../shared/valueParsers.js';

const JWXT_SPORT_FIELDS = [
  'TYXMDM_DISPLAY',
  'TYXMMC',
  'TYXMMC_DISPLAY',
  'TYXM',
  'sportName',
  'XMMC',
  'FXMC',
] as const;

const VALID_JWXT_CAMPUS_CODES = new Set(XJTU_CAMPUSES.map((campus) => campus.code));
const MAX_PLAN_SEMESTER = 12;

export interface TrainingPlanSummaryOption {
  planCode: string;
  planName: string;
  routeCode?: string;
  routeName?: string;
  grade?: string;
  majorName?: string;
  departmentName?: string;
  requiredCredits?: number;
}

export interface UnscheduledCourseHint {
  teachingClassId: string;
  courseNumber: string;
  courseName: string;
  teacherName: string;
  weekText: string;
  credit?: number;
}

function extractJwxtSportName(
  raw: Record<string, unknown>,
  courseName: string,
  remarkRaw: string,
  allowTextExtraction: boolean,
): string {
  for (const field of JWXT_SPORT_FIELDS) {
    const cleaned = cleanSportNameCandidate(asTrimmedString(raw[field]));
    if (cleaned) return cleaned;
  }
  return allowTextExtraction
    ? extractSportNameFromText(courseName, asTrimmedString(raw.JXBMC), remarkRaw)
    : '';
}

/**
 * 将选课系统 (xkfw) 校区代码或名称映射为教务系统 (jwxt) 的校区代码 (1兴庆/2雁塔/3曲江/4苏州/5创新港)。
 */
export function mapCampusToJwxtCode(campusCode: string, campusName = ''): string {
  const name = campusName.trim();
  if (name.includes('兴庆')) return '1';
  if (name.includes('雁塔')) return '2';
  if (name.includes('曲江')) return '3';
  if (name.includes('苏州')) return '4';
  if (name.includes('创新港')) return '5';
  const trimmedCode = campusCode.trim();
  return VALID_JWXT_CAMPUS_CODES.has(trimmedCode) ? trimmedCode : '';
}

/**
 * 将本科教务系统 (jwxt.xjtu.edu.cn) qxfbkccx.do 返回的全校开课行归一化为标准 CourseClass。
 */
export function normalizeJwxtSchoolCourseRows(
  rows: unknown,
  fallbackTermCode = '',
): CourseClass[] {
  if (!Array.isArray(rows)) return [];
  const results: CourseClass[] = [];

  for (const raw of rows as Array<Record<string, unknown>>) {
    const courseNumber = asTrimmedString(raw.KCH);
    const rawCourseName = asTrimmedString(raw.KCM);
    if (!rawCourseName) continue;

    const sectionNumber = asTrimmedString(raw.KXH);
    const termCode = asTrimmedString(raw.XNXQDM) || fallbackTermCode;
    const teachingClassId =
      asTrimmedString(raw.JXBID) ||
      `JWXT-${termCode || 'TERM'}-${courseNumber || rawCourseName}-${sectionNumber || results.length + 1}`;

    const isPublicElective = asTrimmedString(raw.SFXGXK) === '1';
    const electiveCode = asTrimmedString(raw.XGXKLBDM);
    const electiveDisplay = asTrimmedString(raw.XGXKLBDM_DISPLAY);
    const natureDisplay = asTrimmedString(raw.KCXZDM_DISPLAY ?? raw.KCLBDM_DISPLAY);
    const natureCode = asTrimmedString(raw.KCXZDM ?? raw.KCLBDM);
    const departmentName = asTrimmedString(raw.KKDWDM_DISPLAY) || undefined;
    const remarkRaw = asTrimmedString(raw.BZ ?? raw.KCBZ ?? raw.JXBBZ ?? raw.SKSM);

    const isGeneral = isPublicElective || Boolean(electiveCode) || Boolean(electiveDisplay);
    const explicitSportName = extractJwxtSportName(raw, rawCourseName, remarkRaw, false);
    const isPe = isPhysicalEducationCourse({
      courseNumber,
      courseName: rawCourseName,
      departmentName,
      sportName: explicitSportName,
      courseNatureName: natureDisplay,
      publicCourseTypeCode: electiveCode,
      publicCourseTypeName: electiveDisplay,
      isPublicElective: isGeneral,
    });

    const classType: CoursePoolType = isPe ? 'TYKC' : isGeneral ? 'XGXK' : 'FAWKC';
    const sportName =
      explicitSportName ||
      (classType === 'TYKC' ? extractJwxtSportName(raw, rawCourseName, remarkRaw, true) : '');
    const courseName =
      classType === 'TYKC' && sportName ? formatPeCourseName(rawCourseName, sportName) : rawCourseName;

    const classified = classifyCourseNature({
      classType,
      courseTypeName:
        classType === 'TYKC'
          ? natureDisplay || '公共体育'
          : electiveDisplay || natureDisplay || (isGeneral ? '基础通识' : '跨专业跨选（全校课表）'),
      courseTypeCode: electiveCode || natureCode,
      courseNatureName: natureDisplay,
      courseNatureCode: natureCode,
      publicCourseTypeName: electiveDisplay,
      publicCourseTypeCode: electiveCode,
      courseNumber,
      courseName,
      departmentName,
      sportName: sportName || undefined,
      isPublicElective: classType === 'XGXK',
      fromJwxt: true,
    });

    const campusCode = asTrimmedString(raw.XXXQDM) || '1';
    const campusName =
      asTrimmedString(raw.XXXQDM_DISPLAY) ||
      XJTU_CAMPUSES.find((campus) => campus.code === campusCode)?.name ||
      campusCode;

    const rawTimePlace = asTrimmedString(raw.YPSJDD);
    const rawTimeFallback = asTrimmedString(raw.SKSJ ?? raw.SKSJDD);
    const rawLocFallback = asTrimmedString(raw.SKDD ?? raw.JASMC);
    const syntheticTimeList: RawTeachingTimeItem[] | undefined =
      !rawTimePlace && !rawTimeFallback && raw.SKXQ && raw.KSJC
        ? [
            {
              dayOfWeek: asTrimmedString(raw.SKXQ),
              beginSection: asTrimmedString(raw.KSJC),
              endSection: asTrimmedString(raw.JSJC) || asTrimmedString(raw.KSJC),
              weekBin: asTrimmedString(raw.SKZC),
              weekName: asTrimmedString(raw.ZCMC),
              classroomName: rawLocFallback,
            },
          ]
        : undefined;

    const teacherName = asTrimmedString(raw.SKJS);
    const schedule = extractCourseSchedule({
      teachingTimeList: syntheticTimeList,
      teachingPlace: rawTimePlace,
      timeText: rawTimeFallback,
      locationText: rawLocFallback,
      teacherName,
    });

    const compactRemark = remarkRaw || undefined;
    const rawNatureLabel = [electiveDisplay, natureDisplay].filter(Boolean).join(' / ') || undefined;
    const isPracticeCourse = isPracticeOrInternshipCourse({
      courseName,
      courseTypeName: classified.displayLabel || natureDisplay,
      rawNatureLabel,
      remark: compactRemark,
    });

    results.push({
      teachingClassId,
      courseNumber,
      courseKey: buildNormalizedCourseKey(
        courseNumber,
        courseName,
        classType,
        sportName || undefined,
      ),
      courseName,
      teacherName,
      credit: asFiniteNumber(raw.XF) ?? 0,
      hours: asFiniteNumber(raw.XS),
      classType,
      courseTypeName:
        classified.displayLabel ||
        electiveDisplay ||
        natureDisplay ||
        (classType === 'TYKC' ? '公共体育' : isGeneral ? '基础通识' : '跨专业跨选（全校课表）'),
      courseTypeCode: electiveCode || natureCode || undefined,
      courseNature: classified.nature,
      courseNatureSource: classified.source,
      rawNatureLabel,
      dataSource: 'jwxt',
      sectionNumber: sectionNumber || undefined,
      classGroup: asTrimmedString(raw.SKBJ) || undefined,
      departmentName,
      campus: campusCode,
      campusName,
      sportName: sportName || undefined,
      teachingPlace: schedule.teachingPlace,
      classTime: schedule.classTime,
      rawSchedule:
        schedule.rawSchedule &&
        schedule.rawSchedule !== schedule.classTime &&
        schedule.rawSchedule !== schedule.teachingPlace
          ? schedule.rawSchedule
          : undefined,
      sessions: schedule.sessions,
      capacity: asFiniteNumber(raw.KRL),
      selectedCount: asFiniteNumber(raw.XKZRS ?? raw.NSXKRS),
      ...(isPracticeCourse ? { isPracticeCourse: true } : {}),
      remark: compactRemark,
    });
  }

  return results;
}

/**
 * 序列化教务全校开课检索接口 qxfbkccx.do 所需的 querySetting JSON 数组。
 */
export function buildJwxtQuerySetting(params: SchoolCourseSearchParams): string {
  const parts: unknown[] = [];
  const pushStringCondition = (
    name: string,
    caption: string,
    builder: 'include' | 'equal',
    value: string | undefined,
  ) => {
    const trimmed = (value || '').trim();
    if (!trimmed) return;
    parts.push({ name, caption, linkOpt: 'AND', builderList: 'cbl_String', builder, value: trimmed });
  };

  pushStringCondition('KCM', '课程名', 'include', params.courseName);
  pushStringCondition('KCH', '课程号', 'include', params.courseCode);
  pushStringCondition('SKJS', '上课教师', 'include', params.teacher);
  pushStringCondition('KKDWDM', '开课单位', 'equal', params.departmentCode);
  pushStringCondition('SKBJ', '上课班级', 'include', params.className);
  pushStringCondition('XXXQDM', '学校校区', 'equal', params.campusCode);

  if (typeof params.isPublicElective === 'boolean') {
    pushStringCondition('SFXGXK', '是否校公选课', 'equal', params.isPublicElective ? '1' : '0');
  }

  const electiveCategory = (params.electiveCategoryCode || '').trim();
  if (electiveCategory) {
    parts.push({
      name: 'XGXKLBDM',
      caption: '校公选课类别',
      linkOpt: 'AND',
      builderList: 'cbl_m_List',
      builder: 'm_value_equal',
      value: electiveCategory,
    });
  }

  parts.push([
    { name: 'XNXQDM', value: params.termCode.trim(), linkOpt: 'and', builder: 'equal' },
    [
      { name: 'RWZTDM', value: '1', linkOpt: 'and', builder: 'equal' },
      { name: 'RWZTDM', linkOpt: 'or', builder: 'isNull' },
    ],
  ]);
  parts.push({
    name: '*order',
    value: '+KKDWDM,+KCH,+KXH',
    linkOpt: 'AND',
    builder: 'm_value_equal',
  });

  return JSON.stringify(parts);
}

/**
 * 将本科教务系统 xswpkc.do 返回的未排固定节次课程（实习/科研训练等）归一化为辅助元数据。
 */
export function normalizeJwxtUnscheduledRows(rows: unknown): UnscheduledCourseHint[] {
  if (!Array.isArray(rows)) return [];
  const results: UnscheduledCourseHint[] = [];

  for (const raw of rows as Array<Record<string, unknown>>) {
    const courseName = asTrimmedString(raw.KCM);
    if (!courseName) continue;
    const courseNumber = asTrimmedString(raw.KCH).toUpperCase();
    const teachingClassId =
      asTrimmedString(raw.JXBID) || (courseNumber ? `${courseNumber}-${asTrimmedString(raw.KXH)}` : '');
    results.push({
      teachingClassId,
      courseNumber,
      courseName,
      teacherName: asTrimmedString(raw.SKJS),
      weekText: asTrimmedString(raw.SKZC ?? raw.ZCMC),
      credit: asFiniteNumber(raw.XF),
    });
  }
  return results;
}

/**
 * 将本科教务系统个人培养方案接口 (grpyfacx.do + kzcx.do + kzkccx.do) 原始行归一化为标准 MajorProgramPlan。
 */
export function normalizeJwxtTrainingPlan(
  planRow: Record<string, unknown>,
  groupRows: unknown,
  courseRows: unknown,
): MajorProgramPlan {
  const planCode = asTrimmedString(planRow.PYFADM);
  const planName = asTrimmedString(planRow.PYFAMC) || planCode;
  const rawGrade = asTrimmedString(
    planRow.XZNJ ?? planRow.NJDM ?? planRow.XZNJ_DISPLAY ?? planRow.NJDM_DISPLAY,
  );
  const parsedGrade = parseGradeYear(rawGrade) ?? parseGradeYear(planName);
  const grade = parsedGrade ? String(parsedGrade) : rawGrade.replace(/级$/, '') || undefined;

  const groupMetaById = new Map<
    string,
    { id: string; parentId: string; name: string; natureName: string; categoryName: string }
  >();
  if (Array.isArray(groupRows)) {
    for (const raw of groupRows as Array<Record<string, unknown>>) {
      const id = asTrimmedString(raw.KZH);
      if (!id) continue;
      const parentRaw = asTrimmedString(raw.FKZH);
      const parentId =
        parentRaw && parentRaw !== '-1' && parentRaw !== 'null' && parentRaw !== planCode
          ? parentRaw
          : '';
      groupMetaById.set(id, {
        id,
        parentId,
        name: asTrimmedString(raw.KZM),
        natureName: asTrimmedString(raw.KCXZDM_DISPLAY),
        categoryName: asTrimmedString(raw.KCLBDM_DISPLAY),
      });
    }
  }

  const groupPathCache = new Map<string, string>();
  const resolveGroupPath = (id: string): string => {
    if (!id) return '';
    const cached = groupPathCache.get(id);
    if (cached !== undefined) return cached;
    const parts: string[] = [];
    const visited = new Set<string>();
    let cur = id;
    while (cur && !visited.has(cur)) {
      visited.add(cur);
      const node = groupMetaById.get(cur);
      if (!node) break;
      if (node.name) parts.unshift(node.name);
      cur = node.parentId;
    }
    const joined = parts.join(' / ');
    groupPathCache.set(id, joined);
    return joined;
  };

  const courses: ProgramPlanCourse[] = [];
  if (Array.isArray(courseRows)) {
    for (const raw of courseRows as Array<Record<string, unknown>>) {
      const courseNumber = asTrimmedString(raw.KCH).toUpperCase();
      const courseName = asTrimmedString(raw.KCM);
      if (!courseNumber && !courseName) continue;

      const groupId = asTrimmedString(raw.KZH);
      const groupMeta = groupId ? groupMetaById.get(groupId) : undefined;
      const groupName = groupMeta?.name || asTrimmedString(raw.KZM) || undefined;
      const groupPath = (groupId ? resolveGroupPath(groupId) : '') || groupName;
      const natureName = asTrimmedString(raw.KCXZDM_DISPLAY) || groupMeta?.natureName || undefined;
      const categoryName =
        asTrimmedString(raw.KCLBDM_DISPLAY) || groupMeta?.categoryName || undefined;

      const plannedYear = asTrimmedString(raw.JHXNDM_DISPLAY ?? raw.JHXNDM) || undefined;
      const plannedTerm = asTrimmedString(raw.JHXQDM_DISPLAY ?? raw.JHXQDM) || undefined;
      const xnxqRaw = asTrimmedString(raw.XNXQ_DISPLAY ?? raw.XNXQ) || undefined;
      const semNum = asFiniteNumber(raw.XDXNXQ ?? raw.JYXDXQ);
      const plannedSemester =
        semNum !== undefined && Number.isInteger(semNum) && semNum >= 1 && semNum <= MAX_PLAN_SEMESTER
          ? semNum
          : undefined;

      const timing = resolvePlanCourseTiming(
        {
          plannedYear,
          plannedTerm,
          plannedTermCode: xnxqRaw,
          plannedSemester,
          plannedTermLabel: xnxqRaw,
        },
        grade,
      );

      const combinedNatureText = [natureName, categoryName, groupPath].filter(Boolean).join(' ');
      const isRequiredFlag =
        (/必修|主干/.test(combinedNatureText) || asTrimmedString(raw.SFZGKC_DISPLAY) === '是') &&
        !/选修|限选|任选/.test(combinedNatureText);

      const draft: ProgramPlanCourse = {
        courseNumber,
        courseName,
        credit: asFiniteNumber(raw.XF),
        groupId: groupId || undefined,
        groupName,
        groupPath,
        natureName,
        categoryName,
        plannedYear,
        plannedTerm,
        plannedTermCode: timing.plannedTermCode,
        plannedSemester: timing.plannedSemester,
        plannedTermLabel: timing.label || undefined,
        departmentName: asTrimmedString(raw.KKDWDM_DISPLAY) || undefined,
        required: isRequiredFlag,
      };
      draft.courseNature = inferPlanCourseNature(draft);
      courses.push(draft);
    }
  }

  return {
    planCode: planCode || planName,
    planName,
    grade,
    majorName: asTrimmedString(planRow.ZYDM_DISPLAY ?? planRow.ZYMC) || undefined,
    departmentName: asTrimmedString(planRow.YXDM_DISPLAY ?? planRow.DWDM_DISPLAY) || undefined,
    routeName: asTrimmedString(planRow.XDLXDM_DISPLAY) || undefined,
    requiredCredits: asFiniteNumber(planRow.ZSYQXF),
    fetchedAt: new Date().toISOString(),
    courses,
  };
}
