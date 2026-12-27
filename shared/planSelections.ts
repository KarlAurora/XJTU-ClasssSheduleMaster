import type { CourseClass, PlanSelection } from './types.js';

export function addCourseSelection(
  selections: PlanSelection[],
  cls: CourseClass,
  courseMap: Map<string, CourseClass>,
  volunteerRank = '',
): { selections: PlanSelection[]; status: 'selected' | 'locked' | 'replaced' | 'added' } {
  if (selections.some((s) => s.teachingClassId === cls.teachingClassId)) {
    return { selections, status: 'selected' };
  }
  const sameCourse = selections.find((s) => courseMap.get(s.teachingClassId)?.courseKey === cls.courseKey);
  if (sameCourse) {
    if (sameCourse.locked) return { selections, status: 'locked' };
    return {
      selections: selections.map((s) => s.teachingClassId === sameCourse.teachingClassId
        ? { ...s, teachingClassId: cls.teachingClassId } : s),
      status: 'replaced',
    };
  }
  return {
    selections: [...selections, { teachingClassId: cls.teachingClassId, locked: false, volunteerRank }],
    status: 'added',
  };
}
