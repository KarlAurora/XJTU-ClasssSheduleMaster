import type { CourseClass, CoursePoolType } from '../../shared/types.js';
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
  extractCourseSchedule,
  type RawTeachingTimeItem,
} from '../../shared/scheduleParser.js';
import {
  asBooleanFlag,
  asFiniteNumber,
  asTrimmedString,
  pickFirstNonEmptyString,
} from '../../shared/valueParsers.js';

const SPORT_NAME_FIELDS = [
  'sportName',
  'sportItemName',
  'sportProjectName',
  'sportTypeName',
  'tyxmmc',
  'TYXMMC',
  'TYXMDM_DISPLAY',
  'tyxm',
  'TYXM',
  'sport',
  'itemName',
  'projectName',
  'subCourseName',
] as const;

const VALID_XKFW_SELECTED_POOLS = new Set<string>(['TJKC', 'FANKC', 'FAWKC', 'XGXK', 'TYKC']);

function lookupDictionaryName(
  dictMaps: Map<string, Map<string, string>> | undefined,
  keys: readonly string[],
  code: string,
): string {
  if (!dictMaps || !code) return '';
  for (const key of keys) {
    const hit = dictMaps.get(key)?.get(code);
    if (hit) return hit;
  }
  return '';
}

function extractSportName(
  primary: Record<string, unknown>,
  fallback?: Record<string, unknown>,
  courseName?: string,
  remark?: string,
  allowTextExtraction = false,
): string {
  for (const field of SPORT_NAME_FIELDS) {
    const fromPrimary = cleanSportNameCandidate(asTrimmedString(primary[field]));
    if (fromPrimary) return fromPrimary;
    if (fallback) {
      const fromFallback = cleanSportNameCandidate(asTrimmedString(fallback[field]));
      if (fromFallback) return fromFallback;
    }
  }

  if (!allowTextExtraction) return '';
  const teachingClassName = pickFirstNonEmptyString(
    primary.teachingClassName,
    primary.teachClassName,
    primary.className,
    primary.jxbmc,
    primary.JXBMC,
    fallback?.teachingClassName,
  );
  return extractSportNameFromText(courseName, teachingClassName, remark);
}

function extractNatureHints(
  primary: Record<string, unknown>,
  fallback?: Record<string, unknown>,
  dictMaps?: Map<string, Map<string, string>>,
) {
  const get = (...fields: string[]) => {
    for (const field of fields) {
      const primaryVal = asTrimmedString(primary[field]);
      if (primaryVal) return primaryVal;
      if (fallback) {
        const fallbackVal = asTrimmedString(fallback[field]);
        if (fallbackVal) return fallbackVal;
      }
    }
    return '';
  };

  const publicCourseTypeCode = get(
    'publicCourseType',
    'xgxklb',
    'XGXKLBDM',
    'xgxklbCode',
    'publicType',
  );
  const publicCourseTypeName =
    get(
      'publicCourseTypeName',
      'xgxklbName',
      'XGXKLBDM_DISPLAY',
      'publicTypeName',
      'generalCategoryName',
    ) ||
    lookupDictionaryName(
      dictMaps,
      ['XGXKLB', 'XGXKLBDM', 'PUBLIC_COURSE_TYPE', 'TSLB'],
      publicCourseTypeCode,
    );

  const courseNatureCode = get(
    'courseNature',
    'nature',
    'kcxz',
    'KCXZDM',
    'courseProperty',
    'courseKind',
    'KCLBDM',
  );
  const courseNatureName =
    get(
      'courseNatureName',
      'natureName',
      'kcxzmc',
      'KCXZDM_DISPLAY',
      'coursePropertyName',
      'propertyName',
      'courseKindName',
      'KCLBDM_DISPLAY',
      'moduleName',
      'programModuleName',
      'electiveTypeName',
    ) ||
    lookupDictionaryName(
      dictMaps,
      ['KCXZ', 'KCXZDM', 'KCLB', 'KCLBDM', 'COURSE_NATURE'],
      courseNatureCode,
    );

  const typeCode = get('courseType', 'type', 'teachingClassType');
  const typeName = get('courseTypeName', 'typeName', 'teachingClassTypeName');

  const isCompulsoryRaw =
    primary.isCompulsory ?? primary.compulsory ?? fallback?.isCompulsory ?? fallback?.compulsory;
  let isCompulsory = asBooleanFlag(isCompulsoryRaw);
  if (isCompulsory === undefined) {
    const sfxx = asBooleanFlag(primary.sfxx ?? fallback?.sfxx);
    if (sfxx !== undefined) isCompulsory = !sfxx;
  }

  return {
    publicCourseTypeCode,
    publicCourseTypeName,
    courseNatureCode,
    courseNatureName,
    typeCode,
    typeName,
    isCompulsory,
  };
}

/**
 * 兼容提取金智 xsxkapp 分页响应体中的 dataList 与 totalCount（支持顶层及 data 嵌套结构）。
 */
export function extractXkfwPagePayload(raw: unknown): {
  rawList: unknown[];
  totalCount: number;
} {
  if (!raw || typeof raw !== 'object') {
    return { rawList: [], totalCount: 0 };
  }
  const record = raw as Record<string, unknown>;
  const nested =
    record.data && typeof record.data === 'object' && !Array.isArray(record.data)
      ? (record.data as Record<string, unknown>)
      : undefined;

  const listCandidates = [
    record.dataList,
    nested?.dataList,
    nested?.rows,
    nested?.list,
    record.rows,
    record.list,
  ];
  const rawList = listCandidates.find((cand): cand is unknown[] => Array.isArray(cand)) ?? [];

  const countCandidates = [
    record.totalCount,
    nested?.totalCount,
    record.total,
    nested?.total,
    nested?.totalSize,
    record.totalSize,
  ];
  let totalCount = 0;
  for (const cand of countCandidates) {
    const count = asFiniteNumber(cand);
    if (count !== undefined && count >= 0) {
      totalCount = count;
      break;
    }
  }

  return { rawList, totalCount };
}

/**
 * 将 xkfw.xjtu.edu.cn 五大选课池原始 JSON 归一化为结构化 CourseClass 数组。
 * 自动兼容嵌套 tcList 与扁平教学班列表，并精准识别体育专项 (TYKC) 及 sportName。
 */
export function normalizeXkfwRecords(
  rawDataList: unknown,
  classType: Exclude<CoursePoolType, 'MANUAL'>,
  campusMap: Map<string, string>,
  defaultCampus: string,
  dictMaps?: Map<string, Map<string, string>>,
  strictVerifyPe = false,
): CourseClass[] {
  if (!Array.isArray(rawDataList)) return [];
  const isPublicPool = classType === 'XGXK';
  const results: CourseClass[] = [];

  for (const parent of rawDataList as Array<Record<string, unknown>>) {
    const hasNonEmptyTcList = Array.isArray(parent.tcList) && parent.tcList.length > 0;
    const isFlatPublicStyle = isPublicPool && !hasNonEmptyTcList;
    const tcList = hasNonEmptyTcList
      ? (parent.tcList as Array<Record<string, unknown>>)
      : [parent];

    const baseCourseName = asTrimmedString(parent.courseName ?? parent.kcm ?? parent.KCM);
    const parentCourseNumber = asTrimmedString(
      parent.courseNumber ??
        parent.courseNo ??
        parent.courseCode ??
        parent.kch ??
        parent.KCH ??
        parent.kcdm ??
        parent.KCDM,
    );
    const parentCredit = asFiniteNumber(parent.credit ?? parent.xf ?? parent.XF) ?? 0;
    const parentHours = asFiniteNumber(parent.hours ?? parent.courseHour ?? parent.xs ?? parent.XS);
    const parentDept = asTrimmedString(
      parent.departmentName ?? parent.collegeName ?? parent.kkdw ?? parent.KKDWDM_DISPLAY,
    );

    for (const tc of tcList) {
      const teachingClassId = asTrimmedString(
        tc.teachingClassID ?? tc.teachingClassId ?? tc.jxbid ?? tc.JXBID,
      );
      if (!teachingClassId) continue;

      const courseNumber =
        parentCourseNumber ||
        asTrimmedString(
          tc.courseNumber ??
            tc.courseNo ??
            tc.courseCode ??
            tc.kch ??
            tc.KCH ??
            tc.kcdm ??
            tc.KCDM,
        );
      const rawName = baseCourseName || asTrimmedString(tc.courseName ?? tc.kcm ?? tc.KCM);
      if (!rawName) continue;

      const fallbackRecord = tc === parent ? undefined : parent;
      const departmentName =
        asTrimmedString(tc.departmentName ?? tc.collegeName ?? tc.kkdw ?? tc.KKDWDM_DISPLAY) ||
        parentDept ||
        undefined;
      const remarkText =
        asTrimmedString(tc.extInfo ?? tc.remark ?? tc.teachingLanguage ?? parent.remark) ||
        undefined;
      const hints = extractNatureHints(tc, fallbackRecord, dictMaps);
      const explicitSportName = extractSportName(tc, fallbackRecord, rawName, remarkText, false);

      const isPeCourse = isPhysicalEducationCourse({
        classType: strictVerifyPe ? undefined : classType,
        courseNumber,
        courseName: rawName,
        departmentName,
        sportName: explicitSportName,
        courseTypeName: hints.typeName,
        courseNatureName: hints.courseNatureName,
        publicCourseTypeCode: hints.publicCourseTypeCode,
        publicCourseTypeName: hints.publicCourseTypeName,
        isPublicElective: isFlatPublicStyle,
      });

      if (strictVerifyPe && classType === 'TYKC' && !isPeCourse) continue;

      const effectiveClassType: Exclude<CoursePoolType, 'MANUAL'> = isPeCourse ? 'TYKC' : classType;
      const sportName =
        explicitSportName ||
        (effectiveClassType === 'TYKC'
          ? extractSportName(tc, fallbackRecord, rawName, remarkText, true)
          : '');
      const courseName =
        effectiveClassType === 'TYKC' && sportName ? formatPeCourseName(rawName, sportName) : rawName;

      const campus = asTrimmedString(tc.campus ?? parent.campus) || defaultCampus;
      const campusName =
        asTrimmedString(tc.campusName ?? parent.campusName) || campusMap.get(campus) || campus;
      const teacherName = asTrimmedString(tc.teacherName ?? parent.teacherName);

      const schedule = extractCourseSchedule({
        teachingTimeList: (tc.teachingTimeList ?? parent.teachingTimeList) as
          | RawTeachingTimeItem[]
          | undefined,
        teachingPlace: pickFirstNonEmptyString(tc.teachingPlace, parent.teachingPlace),
        timeText: pickFirstNonEmptyString(
          tc.classTime,
          tc.teachingTime,
          tc.sksj,
          tc.ypsjdd,
          tc.timePlace,
          parent.classTime,
          parent.teachingTime,
        ),
        locationText: pickFirstNonEmptyString(
          tc.classroomName,
          tc.classroom,
          tc.jasmc,
          tc.skdd,
          parent.classroomName,
        ),
        teacherName,
      });

      const classified = classifyCourseNature({
        classType: effectiveClassType,
        courseTypeName: hints.typeName,
        courseTypeCode: hints.typeCode,
        courseNatureName: hints.courseNatureName,
        courseNatureCode: hints.courseNatureCode,
        publicCourseTypeName: hints.publicCourseTypeName,
        publicCourseTypeCode: hints.publicCourseTypeCode,
        courseNumber,
        courseName,
        departmentName,
        sportName: sportName || undefined,
        isCompulsory: hints.isCompulsory,
        isPublicElective: effectiveClassType === 'XGXK',
      });

      const resolvedTypeName =
        effectiveClassType === 'XGXK'
          ? pickFirstNonEmptyString(
              hints.publicCourseTypeName,
              hints.courseNatureName,
              hints.typeName,
              classified.displayLabel,
            ) || '基础通识'
          : pickFirstNonEmptyString(
              hints.courseNatureName,
              hints.publicCourseTypeName,
              hints.typeName,
              classified.displayLabel,
            ) || effectiveClassType;
      const resolvedTypeCode = pickFirstNonEmptyString(
        effectiveClassType === 'XGXK' ? hints.publicCourseTypeCode : hints.courseNatureCode,
        effectiveClassType === 'XGXK' ? hints.courseNatureCode : hints.publicCourseTypeCode,
        hints.typeCode,
      );
      const rawNatureLabel =
        Array.from(
          new Set(
            [hints.courseNatureName, hints.publicCourseTypeName, hints.typeName].filter(Boolean),
          ),
        ).join(' · ') || undefined;

      const isPracticeCourse = isPracticeOrInternshipCourse({
        courseName,
        courseTypeName: resolvedTypeName,
        rawNatureLabel,
        remark: remarkText,
      });

      results.push({
        teachingClassId,
        courseNumber,
        courseKey: buildNormalizedCourseKey(
          courseNumber,
          courseName,
          effectiveClassType,
          sportName || undefined,
        ),
        courseName,
        teacherName,
        credit: asFiniteNumber(tc.credit ?? tc.xf) ?? parentCredit,
        hours: asFiniteNumber(tc.hours ?? tc.courseHour ?? tc.xs) ?? parentHours,
        classType: effectiveClassType,
        courseTypeName: resolvedTypeName,
        courseTypeCode: resolvedTypeCode || undefined,
        courseNature: classified.nature,
        courseNatureSource: classified.source,
        rawNatureLabel,
        dataSource: 'xkfw',
        sectionNumber: pickFirstNonEmptyString(tc.sectionNumber, tc.kxh, tc.KXH) || undefined,
        classGroup: pickFirstNonEmptyString(tc.classGroup, tc.skbj, tc.SKBJ, parent.skbj) || undefined,
        departmentName,
        campus,
        campusName,
        sportName: sportName || undefined,
        teachingPlace: schedule.teachingPlace,
        classTime: schedule.classTime,
        rawSchedule: schedule.rawSchedule,
        sessions: schedule.sessions,
        capacity: asFiniteNumber(tc.classCapacity ?? tc.capacity ?? parent.classCapacity),
        selectedCount: asFiniteNumber(
          tc.numberOfSelected ?? tc.selectedCount ?? parent.numberOfSelected,
        ),
        firstVolunteerCount: asFiniteNumber(
          tc.numberOfFirstVolunteer ?? parent.numberOfFirstVolunteer,
        ),
        ...(isPracticeCourse ? { isPracticeCourse: true } : {}),
        conflictDesc: asTrimmedString(tc.conflictDesc ?? parent.conflictDesc) || undefined,
        remark: remarkText,
      });
    }
  }

  return results;
}

/**
 * 将 courseResult.do 返回的已选/预置教学班原始行归一化为结构化 CourseClass 数组。
 */
export function normalizeSelectedRecords(
  rawDataList: unknown,
  campusMap: Map<string, string>,
  dictMaps?: Map<string, Map<string, string>>,
): CourseClass[] {
  if (!Array.isArray(rawDataList)) return [];
  const results: CourseClass[] = [];

  for (const raw of rawDataList as Array<Record<string, unknown>>) {
    const teachingClassId = asTrimmedString(
      raw.teachingClassID ?? raw.teachingClassId ?? raw.jxbid ?? raw.JXBID,
    );
    const rawCourseName = asTrimmedString(raw.courseName ?? raw.kcm ?? raw.KCM);
    if (!teachingClassId || !rawCourseName) continue;

    const courseNumber = asTrimmedString(
      raw.courseNumber ??
        raw.courseNo ??
        raw.courseCode ??
        raw.kch ??
        raw.KCH ??
        raw.kcdm ??
        raw.KCDM,
    );
    const departmentName =
      asTrimmedString(raw.departmentName ?? raw.collegeName ?? raw.kkdw ?? raw.KKDWDM_DISPLAY) ||
      undefined;
    const remarkText =
      asTrimmedString(raw.extInfo ?? raw.remark ?? raw.bz ?? raw.BZ) || undefined;
    const campus = asTrimmedString(raw.campus ?? raw.xq ?? raw.XQ) || '1';
    const campusName = asTrimmedString(raw.campusName ?? raw.xqmc) || campusMap.get(campus) || campus;
    const teacherName = asTrimmedString(raw.teacherName ?? raw.skjs ?? raw.SKJS);
    const rawWeekHint = pickFirstNonEmptyString(
      raw.weekName,
      raw.weeks,
      raw.skzc,
      raw.SKZC,
      raw.zcmc,
      raw.ZCMC,
    );

    const schedule = extractCourseSchedule({
      teachingTimeList: raw.teachingTimeList as RawTeachingTimeItem[] | undefined,
      teachingPlace: pickFirstNonEmptyString(raw.teachingPlace, raw.skdd, raw.SKDD),
      timeText: pickFirstNonEmptyString(
        raw.classTime,
        raw.teachingTime,
        raw.sksj,
        raw.SKSJ,
        raw.ypsjdd,
        raw.YPSJDD,
        raw.timePlace,
      ),
      locationText: pickFirstNonEmptyString(
        raw.classroomName,
        raw.classroom,
        raw.jasmc,
        raw.JASMC,
        raw.skdd,
        raw.SKDD,
      ),
      teacherName,
    });

    const rawType = asTrimmedString(raw.teachingClassType || raw.courseType).toUpperCase();
    const baseClassType: CoursePoolType = VALID_XKFW_SELECTED_POOLS.has(rawType)
      ? (rawType as CoursePoolType)
      : 'TJKC';

    const hints = extractNatureHints(raw, undefined, dictMaps);
    const explicitSportName = extractSportName(raw, undefined, rawCourseName, remarkText, false);
    const isPeCourse = isPhysicalEducationCourse({
      classType: baseClassType,
      courseNumber,
      courseName: rawCourseName,
      departmentName,
      sportName: explicitSportName,
      courseTypeName: hints.typeName,
      courseNatureName: hints.courseNatureName,
      publicCourseTypeCode: hints.publicCourseTypeCode,
      publicCourseTypeName: hints.publicCourseTypeName,
      isPublicElective: baseClassType === 'XGXK',
    });

    const classType: CoursePoolType = isPeCourse ? 'TYKC' : baseClassType;
    const sportName =
      explicitSportName ||
      (classType === 'TYKC' ? extractSportName(raw, undefined, rawCourseName, remarkText, true) : '');
    const courseName =
      classType === 'TYKC' && sportName ? formatPeCourseName(rawCourseName, sportName) : rawCourseName;

    const classified = classifyCourseNature({
      classType,
      courseTypeName: hints.typeName,
      courseTypeCode: hints.typeCode,
      courseNatureName: hints.courseNatureName,
      courseNatureCode: hints.courseNatureCode,
      publicCourseTypeName: hints.publicCourseTypeName,
      publicCourseTypeCode: hints.publicCourseTypeCode,
      courseNumber,
      courseName,
      departmentName,
      sportName: sportName || undefined,
      isCompulsory: hints.isCompulsory,
      isPublicElective: classType === 'XGXK',
    });

    const rawNatureLabel =
      pickFirstNonEmptyString(hints.courseNatureName, hints.publicCourseTypeName, hints.typeName) ||
      undefined;
    const resolvedTypeName = rawNatureLabel || classified.displayLabel || '已预置/已选课程';
    const isPracticeCourse = isPracticeOrInternshipCourse({
      courseName,
      courseTypeName: resolvedTypeName,
      rawNatureLabel,
      remark: remarkText,
    });
    const resolvedClassTime =
      schedule.sessions.length === 0 && schedule.classTime === '时间待定' && rawWeekHint
        ? rawWeekHint
        : schedule.classTime;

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
      credit: asFiniteNumber(raw.credit ?? raw.xf ?? raw.XF) ?? 0,
      classType,
      courseTypeName: resolvedTypeName,
      courseNature: classified.nature,
      courseNatureSource: classified.source,
      rawNatureLabel,
      dataSource: 'xkfw',
      departmentName,
      campus,
      campusName,
      sportName: sportName || undefined,
      teachingPlace: schedule.teachingPlace,
      classTime: resolvedClassTime,
      rawSchedule: schedule.rawSchedule,
      sessions: schedule.sessions,
      isPreselected: true,
      ...(isPracticeCourse ? { isPracticeCourse: true } : {}),
      remark: remarkText,
    });
  }

  return results;
}
