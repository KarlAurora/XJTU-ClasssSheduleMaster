import type { CourseClass, PlanSelection } from './types.js';

/** Convert the scheduler result into plan selections. */
export function selectionsForSchedule(classes: CourseClass[], previous: PlanSelection[]): PlanSelection[] {
  const byId = new Map(previous.map((s) => [s.teachingClassId, s]));
  return classes.map((c) => byId.get(c.teachingClassId) ?? {
    teachingClassId: c.teachingClassId,
    locked: false,
    volunteerRank: c.isPreselected ? '' : '1',
  });
}
