import { it, expect } from 'vitest';
import { createDemoSnapshot } from '../shared/demoData';
import { exportToCourseGeniusConfig } from '../shared/exporters';
it('export must not mark a locked and explicitly retained class for deletion',()=>{
  const original={...createDemoSnapshot().courses.find(c=>c.sessions.length>0)!,teachingClassId:'retained',dataSource:'xkfw' as const,isPreselected:true};
  const candidate={...original,teachingClassId:'candidate',courseKey:'other::NO',isPreselected:false};
  const selections=[{teachingClassId:original.teachingClassId,locked:true,volunteerRank:''},{teachingClassId:candidate.teachingClassId,locked:false,volunteerRank:'1'}];
  const map=new Map([[original.teachingClassId,original],[candidate.teachingClassId,candidate]]);
  expect(() => exportToCourseGeniusConfig(selections,map,[original])).toThrow(/保留/);
});
