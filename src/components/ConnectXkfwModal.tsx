import { useEffect, useRef, useState } from 'react';
import { AlertCircle, ShieldCheck, X } from 'lucide-react';
import type {
  BatchInfo,
  CampusInfo,
  CatalogSnapshot,
  TermOption,
} from '@shared/types';
import { plannerApi, type UnifiedSyncResponse } from '../lib/api';
import { AccountChoiceStep } from './connect/AccountChoiceStep';
import { BatchSelectStep } from './connect/BatchSelectStep';
import { CasLoginStep } from './connect/CasLoginStep';
import { JwxtStandaloneSyncStep } from './connect/JwxtStandaloneSyncStep';
import { MfaVerifyStep } from './connect/MfaVerifyStep';
import {
  UnifiedSyncConfigStep,
  type SyncablePoolCode,
} from './connect/UnifiedSyncConfigStep';

const MFA_RESEND_COUNTDOWN_SEC = 60;
const COUNTDOWN_TICK_MS = 1000;
const SYNC_POOLS: readonly SyncablePoolCode[] = ['TJKC', 'FANKC', 'FAWKC', 'XGXK', 'TYKC'];

type ConnectStep = 'login' | 'mfa' | 'account-choice' | 'round' | 'sync' | 'jwxt-only-sync';

interface ConnectXkfwModalProps {
  shouldPreferJwxtVerify?: boolean;
  onClose: () => void;
  onCatalogSynced: (snapshot: CatalogSnapshot, meta?: UnifiedSyncResponse) => void;
  onJwxtVerified?: () => void;
}

export function ConnectXkfwModal({
  shouldPreferJwxtVerify = false,
  onClose,
  onCatalogSynced,
  onJwxtVerified,
}: ConnectXkfwModalProps) {
  const [step, setStep] = useState<ConnectStep>('login');
  const [mfaReturnStep, setMfaReturnStep] = useState<ConnectStep | 'reopen-search' | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');

  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [isCaptchaRequired, setIsCaptchaRequired] = useState(false);
  const [captchaCode, setCaptchaCode] = useState('');
  const [captchaSrc, setCaptchaSrc] = useState('');
  const captchaBlobUrlRef = useRef<string | null>(null);

  const [isSafetyVerify, setIsSafetyVerify] = useState(false);
  const [mfaMethod, setMfaMethod] = useState<'securephone' | 'secureemail'>('securephone');
  const [mfaTarget, setMfaTarget] = useState('');
  const [isMfaCodeSent, setIsMfaCodeSent] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [countdown, setCountdown] = useState(0);

  const [accountChoices, setAccountChoices] = useState<Array<{ name: string; label: string }>>([]);

  const [studentCode, setStudentCode] = useState('');
  const [isXkfwReady, setIsXkfwReady] = useState(false);
  const [isJwxtReady, setIsJwxtReady] = useState(false);
  const [jwxtNeedsSafetyVerify, setJwxtNeedsSafetyVerify] = useState(false);

  const [batches, setBatches] = useState<BatchInfo[]>([]);
  const [selectedBatch, setSelectedBatch] = useState('');
  const [campuses, setCampuses] = useState<CampusInfo[]>([]);
  const [selectedCampuses, setSelectedCampuses] = useState<string[]>([]);
  const [selectedPools, setSelectedPools] = useState<SyncablePoolCode[]>([...SYNC_POOLS]);
  const [enteredBatchName, setEnteredBatchName] = useState('');

  const [shouldIncludeJwxt, setShouldIncludeJwxt] = useState(true);
  const [jwxtTerms, setJwxtTerms] = useState<TermOption[]>([]);
  const [jwxtTermCode, setJwxtTermCode] = useState('');
  const [jwxtStandaloneTermCode, setJwxtStandaloneTermCode] = useState('');
  const [jwxtOnlyCampuses, setJwxtOnlyCampuses] = useState<string[]>(['1']);

  const revokeCaptchaBlob = () => {
    if (captchaBlobUrlRef.current) {
      URL.revokeObjectURL(captchaBlobUrlRef.current);
      captchaBlobUrlRef.current = null;
    }
  };

  useEffect(() => () => revokeCaptchaBlob(), []);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setTimeout(() => setCountdown((prev) => prev - 1), COUNTDOWN_TICK_MS);
    return () => clearTimeout(timer);
  }, [countdown]);

  const loadJwxtTerms = async () => {
    try {
      const meta = await plannerApi.fetchJwxtMetadata();
      setJwxtTerms(meta.terms);
      setJwxtStandaloneTermCode((cur) => cur || meta.currentTerm || meta.terms[0]?.code || '');
    } catch {
      // 教务元数据探测失败时保持现有选项，不阻断主流程
    }
  };

  const startMfaMethod = async (method: 'securephone' | 'secureemail') => {
    setMfaMethod(method);
    setIsMfaCodeSent(false);
    setMfaCode('');
    setCountdown(0);
    setError('');
    setIsLoading(true);
    try {
      const res = await plannerApi.initMfa(method);
      setMfaTarget(res.target || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'MFA 初始化失败');
    } finally {
      setIsLoading(false);
    }
  };

  const loadBatches = async () => {
    setIsLoading(true);
    setError('');
    try {
      const { batches: list } = await plannerApi.getBatches();
      setBatches(list);
      if (list.length > 0) {
        const preferred = list.find((batch) => batch.canSelect === '1') ?? list[0];
        setSelectedBatch(preferred.code);
      }
      setStep('round');
    } catch (err) {
      setError(err instanceof Error ? err.message : '获取选课轮次失败');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    setError('');
    let isCancelled = false;
    (async () => {
      try {
        const [sessionStatus, jwxtSsoStatus] = await Promise.all([
          plannerApi.getSessionStatus(),
          plannerApi.ensureJwxtSso().catch(() => ({
            ready: false,
            needsSafetyVerify: false,
            studentCode: '',
          })),
        ]);
        if (isCancelled) return;

        setStudentCode(sessionStatus.studentCode || jwxtSsoStatus.studentCode || '');
        setIsXkfwReady(sessionStatus.alive && sessionStatus.hasToken);
        setIsJwxtReady(jwxtSsoStatus.ready);
        setJwxtNeedsSafetyVerify(jwxtSsoStatus.needsSafetyVerify);

        if (shouldPreferJwxtVerify && jwxtSsoStatus.needsSafetyVerify) {
          setIsSafetyVerify(true);
          setMfaReturnStep('reopen-search');
          setStep('mfa');
          void startMfaMethod('securephone');
          return;
        }

        if (jwxtSsoStatus.ready) {
          void loadJwxtTerms();
        }

        if (sessionStatus.alive && sessionStatus.hasToken) {
          await loadBatches();
          return;
        }

        setStep(jwxtSsoStatus.ready ? 'jwxt-only-sync' : 'login');
      } catch {
        if (!isCancelled) setStep('login');
      }
    })();

    return () => {
      isCancelled = true;
    };
  }, [shouldPreferJwxtVerify]);

  const triggerJwxtSafetyVerify = async (returnTo: ConnectStep | 'reopen-search') => {
    setIsLoading(true);
    setError('');
    try {
      const ssoStatus = await plannerApi.ensureJwxtSso();
      if (ssoStatus.ready) {
        setIsJwxtReady(true);
        setJwxtNeedsSafetyVerify(false);
        await loadJwxtTerms();
        if (returnTo === 'reopen-search') {
          onJwxtVerified?.();
          onClose();
        }
        return;
      }
      if (ssoStatus.needsSafetyVerify) {
        setIsSafetyVerify(true);
        setMfaReturnStep(returnTo);
        setStep('mfa');
        await startMfaMethod('securephone');
        return;
      }
      setError('教务单点会话尚未建立，请重新登录统一身份认证');
    } catch (err) {
      setError(err instanceof Error ? err.message : '触发教务二次认证失败');
    } finally {
      setIsLoading(false);
    }
  };

  const handleLogoutSession = async () => {
    setIsLoading(true);
    setError('');
    try {
      await plannerApi.logout();
      setStudentCode('');
      setIsXkfwReady(false);
      setIsJwxtReady(false);
      setJwxtNeedsSafetyVerify(false);
      setBatches([]);
      setPassword('');
      setStep('login');
    } catch (err) {
      setError(err instanceof Error ? err.message : '退出登录失败');
    } finally {
      setIsLoading(false);
    }
  };

  const finishAuthenticated = async (res: {
    studentCode?: string;
    target?: 'xkfw' | 'jwxt';
    jwxtLoggedIn?: boolean;
    jwxtNeedsSafetyVerify?: boolean;
  }) => {
    setPassword('');
    setCaptchaCode('');
    setMfaCode('');
    if (res.studentCode) setStudentCode(res.studentCode);

    if (res.jwxtLoggedIn) {
      setIsJwxtReady(true);
      setJwxtNeedsSafetyVerify(false);
      void loadJwxtTerms();
    } else if (res.jwxtNeedsSafetyVerify) {
      setJwxtNeedsSafetyVerify(true);
    }

    if (mfaReturnStep === 'reopen-search') {
      setMfaReturnStep(null);
      onJwxtVerified?.();
      onClose();
      return;
    }
    if (
      mfaReturnStep === 'sync' ||
      mfaReturnStep === 'round' ||
      mfaReturnStep === 'jwxt-only-sync'
    ) {
      const nextStep = mfaReturnStep;
      setMfaReturnStep(null);
      setStep(nextStep);
      return;
    }

    if (res.target === 'jwxt' && !isXkfwReady) {
      await loadJwxtTerms();
      setStep('jwxt-only-sync');
      return;
    }

    setIsXkfwReady(true);
    await loadBatches();
  };

  const refreshCaptcha = async () => {
    setCaptchaCode('');
    try {
      const nextUrl = await plannerApi.fetchCaptchaBlobUrl();
      revokeCaptchaBlob();
      captchaBlobUrlRef.current = nextUrl;
      setCaptchaSrc(nextUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : '获取图形验证码失败');
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!account.trim() || !password) {
      setError('请输入 NetID / 学号和密码');
      return;
    }
    setIsLoading(true);
    setError('');
    try {
      const res = await plannerApi.login(
        account.trim(),
        password,
        isCaptchaRequired ? captchaCode.trim() : '',
        'xkfw',
      );

      if (res.captcha_required) {
        setIsCaptchaRequired(true);
        await refreshCaptcha();
        setError(res.error || '请输入图形验证码后继续登录');
        return;
      }

      if (res.account_choice_required && res.choices) {
        setAccountChoices(res.choices);
        setStep('account-choice');
        return;
      }

      if (res.mfa_required) {
        setIsSafetyVerify(Boolean(res.isSafetyVerify));
        setStep('mfa');
        setIsMfaCodeSent(false);
        setMfaCode('');
        await startMfaMethod('securephone');
        return;
      }

      if (res.success) {
        await finishAuthenticated({
          studentCode: res.studentCode || account.trim(),
          target: res.target,
          jwxtLoggedIn: res.jwxtLoggedIn,
          jwxtNeedsSafetyVerify: res.jwxtNeedsSafetyVerify,
        });
        return;
      }

      setError(res.error || '登录失败，请检查账号密码或校园网连接');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : '无法连接本地代理服务，请确认已启动本地服务端',
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleSendMfa = async () => {
    setIsLoading(true);
    setError('');
    try {
      await plannerApi.sendMfaCode();
      setIsMfaCodeSent(true);
      setCountdown(MFA_RESEND_COUNTDOWN_SEC);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送验证码失败');
    } finally {
      setIsLoading(false);
    }
  };

  const handleVerifyMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaCode.trim()) {
      setError('请输入收到的动态验证码');
      return;
    }
    setIsLoading(true);
    setError('');
    try {
      const res = await plannerApi.verifyMfaCode(mfaCode.trim());
      if (res.account_choice_required && res.choices) {
        setAccountChoices(res.choices);
        setStep('account-choice');
        return;
      }
      if (res.mfa_required) {
        setIsSafetyVerify(Boolean(res.isSafetyVerify));
        await startMfaMethod('securephone');
        return;
      }
      if (res.success) {
        await finishAuthenticated(res);
      } else {
        setError(res.error || '验证未通过');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证失败');
    } finally {
      setIsLoading(false);
    }
  };

  const handleChooseAccount = async (
    accountType: 'undergraduate' | 'postgraduate',
    choiceLabel?: string,
  ) => {
    setIsLoading(true);
    setError('');
    try {
      const res = await plannerApi.chooseAccount(accountType, choiceLabel);
      if (res.mfa_required) {
        setIsSafetyVerify(Boolean(res.isSafetyVerify));
        setStep('mfa');
        await startMfaMethod('securephone');
        return;
      }
      if (res.success) {
        await finishAuthenticated(res);
      } else {
        setError(res.error || '身份选择失败');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '身份选择失败');
    } finally {
      setIsLoading(false);
    }
  };

  const handleEnterRound = async () => {
    if (!selectedBatch) return;
    setIsLoading(true);
    setError('');
    try {
      const res = await plannerApi.enterRound(selectedBatch);
      setCampuses(res.campuses);
      setEnteredBatchName(res.batchName);
      setSelectedCampuses(
        res.campus ? [res.campus] : res.campuses.length > 0 ? [res.campuses[0].code] : ['1'],
      );
      const jwxtSsoStatus = await plannerApi.ensureJwxtSso().catch(() => ({
        ready: isJwxtReady,
        needsSafetyVerify: jwxtNeedsSafetyVerify,
        studentCode: '',
      }));
      setIsJwxtReady(jwxtSsoStatus.ready);
      setJwxtNeedsSafetyVerify(jwxtSsoStatus.needsSafetyVerify);
      if (jwxtSsoStatus.ready) {
        await loadJwxtTerms();
      }
      setStep('sync');
    } catch (err) {
      setError(err instanceof Error ? err.message : '进入选课轮次失败');
    } finally {
      setIsLoading(false);
    }
  };

  const handleSyncCatalog = async () => {
    if (selectedCampuses.length === 0 || selectedPools.length === 0) {
      setError('请至少选择一个校区和一个课程分类');
      return;
    }
    setIsLoading(true);
    setError('');
    try {
      const res = await plannerApi.syncCatalog(selectedCampuses, selectedPools, {
        includeJwxt: shouldIncludeJwxt && isJwxtReady,
        jwxtTermCode: jwxtTermCode || undefined,
      });
      if (res.snapshot.courses.length === 0) {
        if (res.syncWarnings?.length) {
          setError(
            `同步未获取到课程，以下课程池查询失败：${res.syncWarnings.join('、')}${res.jwxtWarning ? `；${res.jwxtWarning}` : ''}`,
          );
        } else {
          setError(
            res.jwxtWarning
              ? `同步完成但未拉取到任何课程；${res.jwxtWarning}`
              : '同步完成但未拉取到任何课程（当前轮次可能尚未发布排课数据）',
          );
        }
        return;
      }
      onCatalogSynced(res.snapshot, res);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '同步课程池失败');
    } finally {
      setIsLoading(false);
    }
  };

  const handleSyncJwxtStandalone = async () => {
    setIsLoading(true);
    setError('');
    try {
      const { snapshot } = await plannerApi.syncJwxtStandalone({
        termCode: jwxtStandaloneTermCode || undefined,
        campuses: jwxtOnlyCampuses,
      });
      if (snapshot.courses.length === 0) {
        setError('所选学期和校区暂未查到已发布的全校课表');
        return;
      }
      onCatalogSynced(snapshot);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '同步教务全校课表失败');
    } finally {
      setIsLoading(false);
    }
  };

  const toggleCode = (list: string[], code: string) =>
    list.includes(code) ? list.filter((item) => item !== code) : [...list, code];

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900">连接西交选课与教务系统</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              一次统一身份认证 (CAS) · 自动合并选课系统与全校跨选课表
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="mx-5 mt-4 px-3.5 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 flex items-start gap-2.5 text-xs text-emerald-800">
          <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-semibold">严格只读安全模式：</span>
            本地服务底层硬拦截一切选课/退课接口，密码仅在认证瞬间经学校 CAS RSA
            公钥加密传输，完成后立即从内存清除、不落盘。
          </div>
        </div>

        {error && (
          <div className="mx-5 mt-3 px-3.5 py-2.5 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2 text-xs text-rose-700">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <div className="p-5 max-h-[75vh] overflow-y-auto">
          {step === 'login' && (
            <CasLoginStep
              account={account}
              password={password}
              isCaptchaRequired={isCaptchaRequired}
              captchaCode={captchaCode}
              captchaSrc={captchaSrc}
              isLoading={isLoading}
              onAccountChange={(value) => {
                setAccount(value);
                if (isCaptchaRequired) setIsCaptchaRequired(false);
              }}
              onPasswordChange={setPassword}
              onCaptchaCodeChange={setCaptchaCode}
              onRefreshCaptcha={() => void refreshCaptcha()}
              onSubmit={handleLogin}
            />
          )}

          {step === 'mfa' && (
            <MfaVerifyStep
              isSafetyVerify={isSafetyVerify}
              mfaMethod={mfaMethod}
              mfaTarget={mfaTarget}
              mfaCode={mfaCode}
              isMfaCodeSent={isMfaCodeSent}
              countdown={countdown}
              isLoading={isLoading}
              onSelectMethod={(method) => void startMfaMethod(method)}
              onMfaCodeChange={setMfaCode}
              onSendCode={() => void handleSendMfa()}
              onBack={() => {
                if (mfaReturnStep === 'sync' || mfaReturnStep === 'round') {
                  setStep(mfaReturnStep);
                  setMfaReturnStep(null);
                } else {
                  setStep('login');
                }
              }}
              onSubmit={handleVerifyMfa}
            />
          )}

          {step === 'account-choice' && (
            <AccountChoiceStep
              accountChoices={accountChoices}
              isLoading={isLoading}
              onChooseAccount={(type, label) => void handleChooseAccount(type, label)}
            />
          )}

          {step === 'round' && (
            <BatchSelectStep
              studentCode={studentCode}
              isJwxtReady={isJwxtReady}
              jwxtNeedsSafetyVerify={jwxtNeedsSafetyVerify}
              batches={batches}
              selectedBatch={selectedBatch}
              isLoading={isLoading}
              onRefreshBatches={() => void loadBatches()}
              onLogout={() => void handleLogoutSession()}
              onTriggerJwxtVerify={() => void triggerJwxtSafetyVerify('round')}
              onSwitchToJwxtStandalone={() => {
                void (async () => {
                  if (isJwxtReady) {
                    await loadJwxtTerms();
                    setStep('jwxt-only-sync');
                  } else {
                    await triggerJwxtSafetyVerify('jwxt-only-sync');
                  }
                })();
              }}
              onSelectBatch={setSelectedBatch}
              onEnterRound={() => void handleEnterRound()}
            />
          )}

          {step === 'sync' && (
            <UnifiedSyncConfigStep
              enteredBatchName={enteredBatchName}
              campuses={campuses}
              selectedCampuses={selectedCampuses}
              syncPools={SYNC_POOLS}
              selectedPools={selectedPools}
              isJwxtReady={isJwxtReady}
              jwxtNeedsSafetyVerify={jwxtNeedsSafetyVerify}
              shouldIncludeJwxt={shouldIncludeJwxt}
              jwxtTerms={jwxtTerms}
              jwxtTermCode={jwxtTermCode}
              isLoading={isLoading}
              onToggleCampus={(code) => setSelectedCampuses((prev) => toggleCode(prev, code))}
              onTogglePool={(code) =>
                setSelectedPools((prev) =>
                  prev.includes(code) ? prev.filter((item) => item !== code) : [...prev, code],
                )
              }
              onToggleIncludeJwxt={setShouldIncludeJwxt}
              onChangeJwxtTermCode={setJwxtTermCode}
              onTriggerJwxtVerify={() => void triggerJwxtSafetyVerify('sync')}
              onBack={() => setStep('round')}
              onSync={() => void handleSyncCatalog()}
            />
          )}

          {step === 'jwxt-only-sync' && (
            <JwxtStandaloneSyncStep
              studentCode={studentCode}
              jwxtTerms={jwxtTerms}
              selectedTermCode={jwxtStandaloneTermCode}
              selectedCampuses={jwxtOnlyCampuses}
              isLoading={isLoading}
              onChangeTermCode={setJwxtStandaloneTermCode}
              onToggleCampus={(code) => setJwxtOnlyCampuses((prev) => toggleCode(prev, code))}
              onLogout={() => void handleLogoutSession()}
              onSync={() => void handleSyncJwxtStandalone()}
            />
          )}
        </div>
      </div>
    </div>
  );
}
