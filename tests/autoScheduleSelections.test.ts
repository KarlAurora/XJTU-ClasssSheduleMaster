import { it, expect } from 'vitest';
import { createDemoSnapshot } from '../shared/demoData';
import { selectionsForSchedule } from '../shared/scheduleSelections';
it('preserves existing class selections and metadata when applying a schedule', () => {
  const [first, second] = createDemoSnapshot().courses;
  const previous = [{teachingClassId:first.teachingClassId,locked:true,volunteerRank:'2',note:'keep'}];
  expect(selectionsForSchedule([first,second],previous)).toEqual([
    previous[0], {teachingClassId:second.teachingClassId,locked:false,volunteerRank:second.isPreselected?'':'1'},
  ]);
});
