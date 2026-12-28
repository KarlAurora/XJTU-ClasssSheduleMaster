import type { CourseClass, CourseNature, CoursePoolType, PlanSelection } from './types.js';
import { buildNormalizedCourseKey, resolveCourseNature } from './courseClassification.js';
import { asTrimmedString } from './valueParsers.js';

/**
 * 向模拟方案的选课列表中添加或同门换班教学班。
 * 若同门课已有锁定教学班则拒绝替换并返回 `status: 'locked'`。
 */
export function addCourseSelection(
  selections: PlanSelection[],
  candidate: CourseClass,
  courseMap: Map<string, CourseClass>,
  volunteerRank = '',
): { selections: PlanSelection[]; status: 'selected' | 'locked' | 'replaced' | 'added' } {
  if (selections.some((sel) => sel.teachingClassId === candidate.teachingClassId)) {
    return { selections, status: 'selected' };
  }
  const sameCourse = selections.find(
    (sel) => courseMap.get(sel.teachingClassId)?.courseKey === candidate.courseKey,
  );
  if (sameCourse) {
    if (sameCourse.locked) return { selections, status: 'locked' };
    return {
      selections: selections.map((sel) =>
        sel.teachingClassId === sameCourse.teachingClassId
          ? { ...sel, teachingClassId: candidate.teachingClassId }
          : sel,
      ),
      status: 'replaced',
    };
  }
  return {
    selections: [
      ...selections,
      { teachingClassId: candidate.teachingClassId, locked: false, volunteerRank },
    ],
    status: 'added',
  };
}

/**
 * 将智能排课器生成的教学班组合转换为方案选课列表，保留既有教学班的锁定与志愿元数据。
 */
export function buildSelectionsFromSchedule(
  classes: CourseClass[],
  previousSelections: PlanSelection[],
): PlanSelection[] {
  const previousById = new Map(previousSelections.map((sel) => [sel.teachingClassId, sel]));
  return classes.map(
    (course) =>
      previousById.get(course.teachingClassId) ?? {
        teachingClassId: course.teachingClassId,
        locked: false,
        volunteerRank: course.isPreselected ? '' : '1',
      },
  );
}

/**
 * 将系统已选/预置教学班 ID 列表转换为默认锁定状态的方案选课条目。
 */
export function buildPreselectedSelections(selectedIds: readonly string[]): PlanSelection[] {
  return selectedIds.map((teachingClassId) => ({
    teachingClassId,
    locked: true,
    volunteerRank: '',
  }));
}

/**
 * 将从教务全校课表或同学快照导入的候选课程按目标池归属归一化（统一处理体育/通识/方案内/跨专业映射）。
 */
export function normalizeImportedCrossCourse(
  cls: CourseClass,
  options: {
    inPlanCourseNumbers: ReadonlySet<string>;
    targetPool?: 'FANKC' | 'FAWKC' | 'XGXK' | 'TYKC';
    sourceLabel?: string;
    clearPreselected?: boolean;
  },
): { course: CourseClass; isInPlan: boolean } {
  const isPe = cls.classType === 'TYKC';
  const isGeneral = cls.classType === 'XGXK';
  const normalizedCode = asTrimmedString(cls.courseNumber).toUpperCase();
  const isMatchedInPlan =
    !isPe && !isGeneral && Boolean(normalizedCode && options.inPlanCourseNumbers.has(normalizedCode));

  const resolvedPool: CoursePoolType =
    options.targetPool ?? (isPe ? 'TYKC' : isGeneral ? 'XGXK' : isMatchedInPlan ? 'FANKC' : 'FAWKC');
  const currentNature = resolveCourseNature(cls);

  let resolvedNature: CourseNature;
  if (resolvedPool === 'TYKC') {
    resolvedNature = currentNature === 'general_elective' ? 'general_elective' : 'public_required';
  } else if (resolvedPool === 'XGXK') {
    resolvedNature = currentNature;
  } else if (resolvedPool === 'FANKC') {
    resolvedNature =
      cls.courseNature && cls.courseNature !== 'cross_elective'
        ? cls.courseNature
        : 'major_elective';
  } else {
    resolvedNature = 'cross_elective';
  }

  let courseTypeName = cls.courseTypeName;
  if (options.sourceLabel) {
    if (resolvedPool === 'TYKC') {
      courseTypeName = cls.courseTypeName || `公共体育（${options.sourceLabel}）`;
    } else if (resolvedPool === 'FANKC') {
      courseTypeName = `方案内跨选（${options.sourceLabel}）`;
    } else if (resolvedPool === 'FAWKC') {
      courseTypeName = `跨专业跨选（${options.sourceLabel}）`;
    }
  }

  const course: CourseClass = {
    ...cls,
    classType: resolvedPool,
    courseKey:
      resolvedPool === 'TYKC'
        ? buildNormalizedCourseKey(cls.courseNumber, cls.courseName, 'TYKC', cls.sportName)
        : cls.courseKey,
    courseNature: resolvedNature,
    courseTypeName,
    ...(options.clearPreselected ? { dataSource: cls.dataSource ?? 'jwxt', isPreselected: false } : {}),
  };

  return {
    course,
    isInPlan: resolvedPool === 'TYKC' || resolvedPool === 'FANKC',
  };
}
