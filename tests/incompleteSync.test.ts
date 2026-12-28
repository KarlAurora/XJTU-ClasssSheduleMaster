import { it, expect } from 'vitest';
import { XjtuCasSession } from '../server/auth/casClient';
import { XkfwReadOnlyClient } from '../server/course/xkfwClient';
import { createDemoSnapshot } from '../shared/demoData';
function fakeSession() {
  const cas=new XjtuCasSession();
  cas.token='mock'; cas.studentCode='student-a'; cas.campus='1'; cas.batchCode='old-round';
  cas.isSessionAlive=async()=>true;
  return cas;
}
it('selected course query failure must not mean no preselected courses',async()=>{
  const cas=fakeSession(); const client=new XkfwReadOnlyClient(cas);
  client.querySelected=async()=>{throw new Error('mock upstream timeout')};
  const item={...createDemoSnapshot().courses[0],isPreselected:true};
  client.queryPool=async()=>[item];
  try { await expect(client.syncCatalog(['1'],['TJKC'])).rejects.toThrow();
  } finally {cas.logout()}
});
it('enter round must reject when both upstream requests fail',async()=>{
  const cas=fakeSession(); const client=new XkfwReadOnlyClient(cas);
  cas.http.request=async()=>{throw new Error('mock upstream timeout')};
  try{await expect(client.enterRound('new-round')).rejects.toThrow();expect(cas.batchCode).toBe('old-round')}
  finally{cas.logout()}
});

it('reports a failed course pool without discarding successful pools', async () => {
  const cas = fakeSession();
  const client = new XkfwReadOnlyClient(cas);
  const item = createDemoSnapshot().courses[0];
  client.querySelected = async () => [];
  client.queryPool = async (pool) => {
    if (pool === 'FAWKC') throw new Error('mock unavailable');
    return [item];
  };
  const warnings: string[] = [];
  try {
    const snap = await client.syncCatalog(['1'], ['TJKC', 'FAWKC'], warnings);
    expect(snap.courses).toHaveLength(1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('FAWKC');
  } finally { cas.logout(); }
});
