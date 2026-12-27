import { it, expect } from 'vitest';
import { createDemoSnapshot } from '../shared/demoData';
import { addCourseSelection } from '../shared/planSelections';
const original = createDemoSnapshot().courses[0];
const candidate = {...original, teachingClassId: 'other-class'};
const courseMap = new Map([[original.teachingClassId, original]]);
it('replaces another class of the same course, preserving the volunteer rank', () => {
  const current = [{teachingClassId: original.teachingClassId, locked: false, volunteerRank: '2', note: 'keep'}];
  expect(addCourseSelection(current, candidate, courseMap)).toEqual({
    selections: [{...current[0], teachingClassId: candidate.teachingClassId}], status:'replaced',
  });
});
it('does not add another class of a locked course', () => {
  const current = [{teachingClassId: original.teachingClassId, locked:true, volunteerRank:'2'}];
  expect(addCourseSelection(current, candidate, courseMap)).toEqual({selections:current,status:'locked'});
});
it('does not duplicate the same teaching class', () => {
  const current = [{teachingClassId: original.teachingClassId, locked:false, volunteerRank:'2'}];
  expect(addCourseSelection(current, original, courseMap)).toEqual({selections:current,status:'selected'});
});
