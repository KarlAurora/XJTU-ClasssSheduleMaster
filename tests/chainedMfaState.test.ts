import { it, expect } from 'vitest';
import { XjtuCasSession } from '../server/auth/casClient';
function response(url: string, body: string, status=200) {
  return {status, finalUrl:url, redirectChain:[], headers:new Headers(), bodyBuffer:Buffer.from(body), bodyText:body};
}
it('MFA chained Safety Verify should initialize the new flow', async()=>{
  const cas=new XjtuCasSession();
  try {
    (cas as any).currentMFA={type:'securephone',state:'normal',gid:'mock-gid',attestServerUrl:'https://login.xjtu.edu.cn/attest',flow:'mfa',trustAgent:'true'};
    (cas as any).pendingMFAState='normal'; (cas as any).setPendingPassword('mock');
    const html='<html><head><title>Safety Verify</title></head><body><form id="fm1" method="post"><input type="hidden" name="secState" value="sec_mock" /><input type="hidden" name="execution" value="e1s2_exec" /><input type="hidden" name="_eventId" value="submit" /><div>选择安全认证</div></form></body></html>';
    let nextFlow='';
    cas.http.request=async(url)=>{
      if(url.includes('/valid'))return response(url,JSON.stringify({code:0,data:{status:2}}));
      if(url.includes('/initByType/')){nextFlow=url.includes('/cas/sec/')?'sec':'mfa';return response(url,JSON.stringify({code:0,data:{gid:'next',attestServerUrl:'https://login.xjtu.edu.cn/attest'}}));}
      return response('https://login.xjtu.edu.cn/cas/login',html);
    };
    expect(await cas.verifyMFACode('mock')).toMatchObject({mfa_required:true,isSafetyVerify:true,state:'sec_mock'});
    await cas.initMFA('securephone');
    expect(nextFlow).toBe('sec');
  } finally {cas.logout()}
});
