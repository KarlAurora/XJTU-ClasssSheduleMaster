import { it, expect } from 'vitest';
import { XjtuCasSession } from '../server/auth/casClient';
import { XkfwReadOnlyClient } from '../server/course/xkfwClient';
import { createDemoSnapshot } from '../shared/demoData';
function response(url: string, body: string, status=200) {
  return {status, finalUrl:url, redirectChain:[], headers:new Headers(), bodyBuffer:Buffer.from(body), bodyText:body};
}
function fakeSession() {
  const cas=new XjtuCasSession();
  cas.token='mock'; cas.studentCode='student-a'; cas.campus='1'; cas.batchCode='old-round';
  cas.isSessionAlive=async()=>true;
  return cas;
}
it('new JWXT login should identify the second user rather than cached old user', async()=>{
  const cas=fakeSession();
  try {
    cas.http.request=async(url)=>response(url,url.includes('currentUser.do')?JSON.stringify({code:0,datas:{userId:'student-b'}}):'ok');
    const result=await cas.login('student-b','mock','','jwxt');
    expect(result).toMatchObject({success:true,studentCode:'student-b'});
  } finally {cas.logout()}
});
it('pool cache should not survive a non-logout account switch', async()=>{
  const cas=fakeSession();
  const client=new XkfwReadOnlyClient(cas);
  try {
    let fetches=0;
    (client as any).fetchAllPages=async()=>{fetches++;return [{...createDemoSnapshot().courses[0],teachingClassId:cas.studentCode}]};
    expect((await client.queryPool('TJKC'))[0].teachingClassId).toBe('student-a');
    cas.ensureJwxtSso=async()=>({ready:false,needsSafetyVerify:false});
    cas.http.request=async(url)=>response(url,url.includes('register.do')?JSON.stringify({code:0,data:{token:'mock-b',number:'student-b'}}):'ok');
    expect(await cas.login('student-b','mock')).toMatchObject({success:true,studentCode:'student-b'});
    const next=await client.queryPool('TJKC');
    expect({id:next[0].teachingClassId,fetches}).toEqual({id:'student-b',fetches:2});
  } finally {cas.logout()}
});
