import { it, expect } from 'vitest';
import { createDefaultWorkspace, sanitizeWorkspaceData } from '../src/lib/storage';
it('workspace save/restore should retain imported cross-listed courses',()=>{
  const ws=createDefaultWorkspace();
  const item=ws.catalog.courses[0];
  ws.crossSelectCourses=Array.from({length:5001},(_,i)=>({...item,teachingClassId:'cross-'+i}));
  ws.plans[0].selections.push({teachingClassId:'cross-5000',locked:false,volunteerRank:''});
  const restored=sanitizeWorkspaceData(ws);
  expect({count:restored.crossSelectCourses.length,selection:restored.plans[0].selections.some(s=>s.teachingClassId==='cross-5000'),target:restored.crossSelectCourses.some(c=>c.teachingClassId==='cross-5000')}).toEqual({count:5001,selection:true,target:true});
});
