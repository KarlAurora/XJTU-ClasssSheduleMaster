import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Globe,
  KeyRound,
  Layers,
  Loader2,
  LogOut,
  Mail,
  Phone,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import {
  COURSE_POOL_META,
  type BatchInfo,
  type CampusInfo,
  type CatalogSnapshot,
  type CoursePoolType,
  type TermOption,
} from '@shared/types';
import { xkfwApi, type UnifiedSyncResponse } from '../lib/api';

interface ConnectXkfwModalProps {
  open: boolean;
  preferJwxtVerify?: boolean;
  onClose: () => void;
  onCatalogSynced: (snapshot: CatalogSnapshot, meta?: UnifiedSyncResponse) => void;
  onJwxtVerified?: () => void;
}

type Step = 'login' | 'mfa' | 'account-choice' | 'round' | 'sync' | 'jwxt-only-sync';

const SYNC_POOLS: Array<Exclude<CoursePoolType, 'MANUAL'>> = [
  'TJKC',
  'FANKC',
  'FAWKC',
  'XGXK',
  'TYKC',
];

const FALLBACK_JWXT_CAMPUSES: CampusInfo[] = [
  { code: '1', name: '兴庆校区' },
  { code: '2', name: '雁塔校区' },
  { code: '3', name: '曲江校区' },
  { code: '4', name: '苏州校区' },
  { code: '5', name: '创新港校区' },
];

export function ConnectXkfwModal({
  open,
  preferJwxtVerify = false,
  onClose,
  onCatalogSynced,
  onJwxtVerified,
}: ConnectXkfwModalProps) {
  const [step, setStep] = useState<Step>('login');
  const [mfaReturnStep, setMfaReturnStep] = useState<Step | 'reopen-search' | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // Login form（单入口统一身份认证）
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [captchaRequired, setCaptchaRequired] = useState(false);
  const [captchaCode, setCaptchaCode] = useState('');
  const [captchaSrc, setCaptchaSrc] = useState('');
  const captchaBlobUrlRef = useRef<string | null>(null);

  const revokeCaptchaBlob = () => {
    if (captchaBlobUrlRef.current) {
      URL.revokeObjectURL(captchaBlobUrlRef.current);
      captchaBlobUrlRef.current = null;
    }
  };

  useEffect(() => {
    return () => revokeCaptchaBlob();
  }, []);

  // MFA / Safety Verify
  const [isSafetyVerify, setIsSafetyVerify] = useState(false);
  const [mfaMethod, setMfaMethod] = useState<'securephone' | 'secureemail'>('securephone');
  const [mfaTarget, setMfaTarget] = useState('');
  const [mfaCodeSent, setMfaCodeSent] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [countdown, setCountdown] = useState(0);

  // Account choices
  const [accountChoices, setAccountChoices] = useState<Array<{ name: string; label: string }>>([]);

  // Session & dual-source status
  const [studentCode, setStudentCode] = useState('');
  const [xkfwReady, setXkfwReady] = useState(false);
  const [jwxtReady, setJwxtReady] = useState(false);
  const [jwxtNeedsSafetyVerify, setJwxtNeedsSafetyVerify] = useState(false);

  // Round & unified sync config
  const [batches, setBatches] = useState<BatchInfo[]>([]);
  const [selectedBatch, setSelectedBatch] = useState('');
  const [campuses, setCampuses] = useState<CampusInfo[]>([]);
  const [selectedCampuses, setSelectedCampuses] = useState<string[]>([]);
  const [selectedPools, setSelectedPools] = useState<Array<Exclude<CoursePoolType, 'MANUAL'>>>([
    ...SYNC_POOLS,
  ]);
  const [enteredBatchName, setEnteredBatchName] = useState('');

  // 合并教务全校课表配置
  const [includeJwxt, setIncludeJwxt] = useState(true);
  const [jwxtTerms, setJwxtTerms] = useState<TermOption[]>([]);
  const [jwxtTermCode, setJwxtTermCode] = useState('');
  const [jwxtStandaloneTermCode, setJwxtStandaloneTermCode] = useState('');
  const [jwxtOnlyCampuses, setJwxtOnlyCampuses] = useState<string[]>(['1']);

  useEffect(() => {
    if (countdown <= 0) return;
    const t = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [countdown]);

  // 打开弹窗时检测是否已有活跃后端会话；关闭时立即清空敏感输入框并释放验证码 Blob URL
  useEffect(() => {
    if (!open) {
      setPassword('');
      setCaptchaCode('');
      setMfaCode('');
      setMfaReturnStep(null);
      revokeCaptchaBlob();
      setCaptchaSrc('');
      return;
    }
    setError('');
    let cancelled = false;
    (async () => {
      try {
        const [st, jw] = await Promise.all([
          xkfwApi.session(),
          xkfwApi.jwxtEnsureSso().catch(() => ({
            ready: false,
            needsSafetyVerify: false,
            studentCode: '',
          })),
        ]);
        if (cancelled) return;

        setStudentCode(st.studentCode || jw.studentCode || '');
        setXkfwReady(st.alive && st.hasToken);
        setJwxtReady(jw.ready);
        setJwxtNeedsSafetyVerify(jw.needsSafetyVerify);

        // 若从全校跨选弹窗跳转且仅差一步教务免密二验，直接进入二验界面
        if (preferJwxtVerify && jw.needsSafetyVerify) {
          setIsSafetyVerify(true);
          setMfaReturnStep('reopen-search');
          setStep('mfa');
          void startMfaMethod('securephone');
          return;
        }

        if (jw.ready) {
          void loadJwxtTerms();
        }

        if (st.alive && st.hasToken) {
          await loadBatches();
          return;
        }

        if (jw.ready) {
          setStep('jwxt-only-sync');
          return;
        }

        setStep('login');
      } catch {
        if (!cancelled) setStep('login');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, preferJwxtVerify]);

  if (!open) return null;

  const loadJwxtTerms = async () => {
    try {
      const meta = await xkfwApi.jwxtMeta();
      setJwxtTerms(meta.terms);
      setJwxtStandaloneTermCode((cur) => cur || meta.currentTerm || meta.terms[0]?.code || '');
    } catch {
      // ignore
    }
  };

  const startMfaMethod = async (method: 'securephone' | 'secureemail') => {
    setMfaMethod(method);
    setMfaCodeSent(false);
    setMfaCode('');
    setCountdown(0);
    setError('');
    setLoading(true);
    try {
      const res = await xkfwApi.mfaInit(method);
      setMfaTarget(res.target || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'MFA 初始化失败');
    } finally {
      setLoading(false);
    }
  };

  const triggerJwxtSafetyVerify = async (returnTo: Step | 'reopen-search') => {
    setLoading(true);
    setError('');
    try {
      const st = await xkfwApi.jwxtEnsureSso();
      if (st.ready) {
        setJwxtReady(true);
        setJwxtNeedsSafetyVerify(false);
        await loadJwxtTerms();
        if (returnTo === 'reopen-search') {
          onJwxtVerified?.();
          onClose();
        }
        return;
      }
      if (st.needsSafetyVerify) {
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
      setLoading(false);
    }
  };

  const handleLogoutSession = async () => {
    setLoading(true);
    setError('');
    try {
      await xkfwApi.logout();
      setStudentCode('');
      setXkfwReady(false);
      setJwxtReady(false);
      setJwxtNeedsSafetyVerify(false);
      setBatches([]);
      setPassword('');
      setStep('login');
    } catch (err) {
      setError(err instanceof Error ? err.message : '退出登录失败');
    } finally {
      setLoading(false);
    }
  };

  const loadBatches = async () => {
    setLoading(true);
    setError('');
    try {
      const { batches: list } = await xkfwApi.getBatches();
      setBatches(list);
      if (list.length > 0) {
        const preferred = list.find((b) => b.canSelect === '1') ?? list[0];
        setSelectedBatch(preferred.code);
      }
      setStep('round');
    } catch (e) {
      setError(e instanceof Error ? e.message : '获取选课轮次失败');
    } finally {
      setLoading(false);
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
      setJwxtReady(true);
      setJwxtNeedsSafetyVerify(false);
      void loadJwxtTerms();
    } else if (res.jwxtNeedsSafetyVerify) {
      setJwxtNeedsSafetyVerify(true);
    }

    // 若是在选课配置中途顺手完成了教务二验，直接返回原步骤或回到全校跨选弹窗
    if (mfaReturnStep === 'reopen-search') {
      setMfaReturnStep(null);
      onJwxtVerified?.();
      onClose();
      return;
    }
    if (mfaReturnStep === 'sync' || mfaReturnStep === 'round' || mfaReturnStep === 'jwxt-only-sync') {
      const back = mfaReturnStep;
      setMfaReturnStep(null);
      setStep(back);
      return;
    }

    if (res.target === 'jwxt' && !xkfwReady) {
      await loadJwxtTerms();
      setStep('jwxt-only-sync');
      return;
    }

    setXkfwReady(true);
    await loadBatches();
  };

  const refreshCaptcha = async () => {
    setCaptchaCode('');
    try {
      const nextUrl = await xkfwApi.fetchCaptchaBlobUrl();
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
    setLoading(true);
    setError('');
    try {
      // 单入口统一登录：一次认证自动同时打通 xkfw 选课系统 + jwxt 教务全校课表
      const res = await xkfwApi.login(
        account.trim(),
        password,
        captchaRequired ? captchaCode.trim() : '',
        'xkfw',
      );

      if (res.captcha_required) {
        setCaptchaRequired(true);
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
        setMfaCodeSent(false);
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
        err instanceof Error
          ? err.message
          : '无法连接本地代理服务，请确认已启动本地服务端',
      );
    } finally {
      setLoading(false);
    }
  };

  const handleSendMfa = async () => {
    setLoading(true);
    setError('');
    try {
      await xkfwApi.mfaSend();
      setMfaCodeSent(true);
      setCountdown(60);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送验证码失败');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaCode.trim()) {
      setError('请输入收到的动态验证码');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await xkfwApi.mfaVerify(mfaCode.trim());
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
      setLoading(false);
    }
  };

  const handleChooseAccount = async (
    type: 'undergraduate' | 'postgraduate',
    choiceLabel?: string,
  ) => {
    setLoading(true);
    setError('');
    try {
      const res = await xkfwApi.chooseAccount(type, choiceLabel);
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
      setLoading(false);
    }
  };

  const handleEnterRound = async () => {
    if (!selectedBatch) return;
    setLoading(true);
    setError('');
    try {
      const res = await xkfwApi.enterRound(selectedBatch);
      setCampuses(res.campuses);
      setEnteredBatchName(res.batchName);
      setSelectedCampuses(
        res.campus
          ? [res.campus]
          : res.campuses.length > 0
            ? [res.campuses[0].code]
            : ['1'],
      );
      // 顺便刷新 jwxt 状态与学期列表，确保合并同步选项开箱即用
      const jw = await xkfwApi.jwxtEnsureSso().catch(() => ({
        ready: jwxtReady,
        needsSafetyVerify: jwxtNeedsSafetyVerify,
        studentCode: '',
      }));
      setJwxtReady(jw.ready);
      setJwxtNeedsSafetyVerify(jw.needsSafetyVerify);
      if (jw.ready) {
        await loadJwxtTerms();
      }
      setStep('sync');
    } catch (err) {
      setError(err instanceof Error ? err.message : '进入选课轮次失败');
    } finally {
      setLoading(false);
    }
  };

  const handleSyncCatalog = async () => {
    if (selectedCampuses.length === 0 || selectedPools.length === 0) {
      setError('请至少选择一个校区和一个课程分类');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await xkfwApi.syncCatalog(selectedCampuses, selectedPools, {
        includeJwxt: includeJwxt && jwxtReady,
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
      setLoading(false);
    }
  };

  const handleSyncJwxtStandalone = async () => {
    setLoading(true);
    setError('');
    try {
      const { snapshot } = await xkfwApi.jwxtSyncStandalone({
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
      setLoading(false);
    }
  };

  const toggleCampus = (code: string) => {
    setSelectedCampuses((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    );
  };

  const toggleJwxtOnlyCampus = (code: string) => {
    setJwxtOnlyCampuses((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    );
  };

  const togglePool = (code: Exclude<CoursePoolType, 'MANUAL'>) => {
    setSelectedPools((prev) =>
      prev.includes(code) ? prev.filter((p) => p !== code) : [...prev, code],
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏 */}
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

        {/* 安全只读声明 */}
        <div className="mx-5 mt-4 px-3.5 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 flex items-start gap-2.5 text-xs text-emerald-800">
          <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-semibold">严格只读安全模式：</span>
            本地服务底层硬拦截一切选课/退课接口，密码仅在认证瞬间经学校 CAS RSA 公钥加密传输，完成后立即从内存清除、不落盘。
          </div>
        </div>

        {/* 错误提示 */}
        {error && (
          <div className="mx-5 mt-3 px-3.5 py-2.5 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2 text-xs text-rose-700">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <div className="p-5 max-h-[75vh] overflow-y-auto">
          {/* Step 1: 统一 CAS 登录 */}
          {step === 'login' && (
            <form onSubmit={handleLogin} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  西交统一身份认证账号 (NetID / 学号)
                </label>
                <input
                  type="text"
                  value={account}
                  onChange={(e) => {
                    setAccount(e.target.value);
                    if (captchaRequired) setCaptchaRequired(false);
                  }}
                  placeholder="请输入 NetID 或学号"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:border-blue-500 focus:ring-2 focus:ring-blue-100 outline-none"
                  autoFocus
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">密码</label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="请输入统一身份认证密码"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:border-blue-500 focus:ring-2 focus:ring-blue-100 outline-none"
                />
              </div>

              {captchaRequired && (
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-700">图形验证码</span>
                    <button
                      type="button"
                      onClick={() => void refreshCaptcha()}
                      className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      换一张
                    </button>
                  </div>
                  <div className="flex items-center gap-3">
                    {captchaSrc && (
                      <img
                        src={captchaSrc}
                        alt="CAS 验证码"
                        onClick={() => void refreshCaptcha()}
                        className="h-10 rounded-lg border border-slate-200 cursor-pointer bg-white"
                      />
                    )}
                    <input
                      type="text"
                      value={captchaCode}
                      onChange={(e) => setCaptchaCode(e.target.value)}
                      placeholder="输入验证码"
                      className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white outline-none focus:border-blue-500"
                    />
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-sm font-semibold shadow-sm transition flex items-center justify-center gap-2 cursor-pointer"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>正在通过统一身份认证并接通选课/教务系统...</span>
                  </>
                ) : (
                  <>
                    <KeyRound className="w-4 h-4" />
                    <span>统一身份认证登录</span>
                  </>
                )}
              </button>
            </form>
          )}

          {/* Step 2: MFA / Safety Verify 二次认证 */}
          {step === 'mfa' && (
            <form onSubmit={handleVerifyMfa} className="space-y-4">
              <div className="text-xs text-slate-600 leading-relaxed">
                {isSafetyVerify
                  ? 'CAS 触发了二次安全验证（Safety Verify，教务系统高敏感接口常触发此校验），完成一次手机/邮箱验证即可免密打通，无需重输密码：'
                  : '西交统一身份认证要求 MFA 动态验证码验证：'}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => void startMfaMethod('securephone')}
                  className={`p-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-2 transition cursor-pointer ${
                    mfaMethod === 'securephone'
                      ? 'bg-blue-50 border-blue-400 text-blue-700'
                      : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <Phone className="w-4 h-4" />
                  <span>手机短信</span>
                </button>
                <button
                  type="button"
                  onClick={() => void startMfaMethod('secureemail')}
                  className={`p-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-2 transition cursor-pointer ${
                    mfaMethod === 'secureemail'
                      ? 'bg-blue-50 border-blue-400 text-blue-700'
                      : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <Mail className="w-4 h-4" />
                  <span>邮箱验证</span>
                </button>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder={mfaTarget ? `发送至 ${mfaTarget}` : '输入动态验证码'}
                  className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-xl outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  disabled={loading || countdown > 0}
                  onClick={handleSendMfa}
                  className="px-3.5 py-2 rounded-xl text-xs font-semibold border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 disabled:opacity-50 cursor-pointer shrink-0 tabular-nums"
                >
                  {countdown > 0 ? `${countdown}s 后重发` : mfaCodeSent ? '重新发送' : '发送验证码'}
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (mfaReturnStep === 'sync' || mfaReturnStep === 'round') {
                      setStep(mfaReturnStep);
                      setMfaReturnStep(null);
                    } else {
                      setStep('login');
                    }
                  }}
                  className="px-4 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  返回
                </button>
                <button
                  type="submit"
                  disabled={loading || !mfaCodeSent}
                  className="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-sm font-semibold transition flex items-center justify-center gap-2 cursor-pointer"
                >
                  {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>提交验证并继续</span>
                </button>
              </div>
            </form>
          )}

          {/* Step 2b: 本研账户身份选择 */}
          {step === 'account-choice' && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                <UserCheck className="w-4 h-4 text-blue-600" />
                <span>检测到多个学籍身份，请选择本次选课规划身份：</span>
              </div>
              <div className="space-y-2">
                {accountChoices.map((ch, idx) => {
                  const type = ch.name.includes('本科') ? 'undergraduate' : 'postgraduate';
                  return (
                    <button
                      key={idx}
                      disabled={loading}
                      onClick={() => handleChooseAccount(type, ch.label)}
                      className="w-full p-3 rounded-xl border border-slate-200 hover:border-blue-400 hover:bg-blue-50/50 text-left text-sm font-medium text-slate-800 transition cursor-pointer"
                    >
                      {ch.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Step 3: 选择选课轮次（展示双数据源状态） */}
          {step === 'round' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between text-xs gap-2 flex-wrap">
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700">
                  <CheckCircle2 className="w-4 h-4" />
                  已登录学号：{studentCode}
                </span>
                <div className="flex items-center gap-3">
                  <button
                    onClick={loadBatches}
                    className="text-blue-600 hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    刷新轮次
                  </button>
                  <button
                    onClick={handleLogoutSession}
                    disabled={loading}
                    className="text-rose-600 hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    <LogOut className="w-3 h-3" />
                    退出会话
                  </button>
                </div>
              </div>

              {/* 双数据源实时状态指示 */}
              <div className="flex items-center gap-2 flex-wrap text-[11px]">
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  选课系统 (xkfw) 已接通
                </span>
                {jwxtReady ? (
                  <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
                    <Globe className="w-3.5 h-3.5" />
                    教务全校课表 (jwxt) 已免密打通
                  </span>
                ) : jwxtNeedsSafetyVerify ? (
                  <button
                    type="button"
                    onClick={() => void triggerJwxtSafetyVerify('round')}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 font-semibold cursor-pointer"
                  >
                    <ShieldAlert className="w-3.5 h-3.5" />
                    教务全校课表需一次二验 · 点此免密接通
                  </button>
                ) : null}
              </div>

              {batches.length === 0 ? (
                <div className="p-5 text-center rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                  <p className="text-sm font-semibold text-slate-700">
                    当前选课系统暂未开放可选轮次
                  </p>
                  <p className="text-xs text-slate-500">
                    你仍可直接拉取教务系统下学期全校开课表提前排课！
                  </p>
                  <button
                    type="button"
                    onClick={async () => {
                      if (jwxtReady) {
                        await loadJwxtTerms();
                        setStep('jwxt-only-sync');
                      } else {
                        await triggerJwxtSafetyVerify('jwxt-only-sync');
                      }
                    }}
                    className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer"
                  >
                    直接同步教务全校课表
                  </button>
                </div>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <label className="block text-xs font-semibold text-slate-700">
                      选择要同步的选课轮次（未正式开放也可尝试预览拉取）
                    </label>
                    <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
                      {batches.map((b) => {
                        const active = selectedBatch === b.code;
                        return (
                          <div
                            key={b.code}
                            onClick={() => setSelectedBatch(b.code)}
                            className={`p-3 rounded-xl border cursor-pointer transition flex items-center justify-between gap-2 ${
                              active
                                ? 'bg-blue-50 border-blue-400'
                                : 'bg-white border-slate-200 hover:border-slate-300'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-slate-900">
                                {b.name}
                              </div>
                              <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                                批次号：{b.code}
                              </div>
                            </div>
                            <span
                              className={`text-[10.5px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${
                                b.canSelect === '1'
                                  ? 'bg-emerald-100 text-emerald-700'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {b.canSelect === '1' ? '开放中' : '未开放 · 尝试预览'}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <button
                    disabled={loading || !selectedBatch}
                    onClick={handleEnterRound}
                    className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-sm font-semibold transition flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>正在加载校区与选课池信息...</span>
                      </>
                    ) : (
                      <>
                        <Layers className="w-4 h-4" />
                        <span>进入该轮次并配置统一同步</span>
                      </>
                    )}
                  </button>
                </>
              )}
            </div>
          )}

          {/* Step 4: 选课系统 + 教务全校课表统一合并同步 */}
          {step === 'sync' && (
            <div className="space-y-4">
              <div className="text-xs font-semibold text-slate-800 bg-slate-50 px-3 py-2 rounded-lg border border-slate-200">
                当前轮次：{enteredBatchName}
              </div>

              <div>
                <div className="text-xs font-semibold text-slate-700 mb-1.5">
                  选择同步校区（同时作用于选课池与教务全校跨选）
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {campuses.map((cp) => {
                    const checked = selectedCampuses.includes(cp.code);
                    return (
                      <button
                        key={cp.code}
                        type="button"
                        onClick={() => toggleCampus(cp.code)}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer ${
                          checked
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {cp.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold text-slate-700 mb-1.5">
                  选课系统课程池
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {SYNC_POOLS.map((code) => {
                    const meta = COURSE_POOL_META[code];
                    const checked = selectedPools.includes(code);
                    return (
                      <button
                        key={code}
                        type="button"
                        onClick={() => togglePool(code)}
                        className={`p-2 rounded-lg text-left border transition cursor-pointer ${
                          checked
                            ? 'bg-blue-50 border-blue-400'
                            : 'bg-white border-slate-200 opacity-60 hover:opacity-100'
                        }`}
                      >
                        <div className="text-xs font-semibold text-slate-900 flex items-center justify-between">
                          <span>{meta.label}</span>
                          <span className="text-[10px] font-mono text-slate-400">{code}</span>
                        </div>
                        <div className="text-[10.5px] text-slate-500 truncate mt-0.5">
                          {meta.description}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 统一合并教务全校课表选项 */}
              <div className="p-3 rounded-xl bg-amber-50/80 border border-amber-200 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <label className="flex items-start gap-2 text-xs text-amber-950 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includeJwxt && jwxtReady}
                      disabled={!jwxtReady}
                      onChange={(e) => setIncludeJwxt(e.target.checked)}
                      className="mt-0.5 rounded border-amber-400 text-amber-600"
                    />
                    <span>
                      <strong className="font-semibold">
                        同步时自动合并本科教务全校课表与个人培养方案 (jwxt)
                      </strong>
                      <span className="block text-[11px] text-amber-800 mt-0.5">
                        自动拉取本专业完整培养方案（大一~大四）与全校开课表：精准识别跨学年提前修/补修及同课平行班归入「方案内跨选 (FANKC)」，其余外专业课归入「跨专业跨选 (FAWKC)」，并补全通识分类与未排节次实践课信息
                      </span>
                    </span>
                  </label>
                </div>

                {jwxtReady ? (
                  jwxtTerms.length > 0 && includeJwxt && (
                    <div className="flex items-center gap-2 pl-6">
                      <span className="text-[11px] font-medium text-amber-900 shrink-0">
                        匹配教务学期：
                      </span>
                      <select
                        value={jwxtTermCode}
                        onChange={(e) => setJwxtTermCode(e.target.value)}
                        className="flex-1 px-2 py-1 text-xs bg-white border border-amber-300 rounded-lg outline-none text-slate-800"
                      >
                        <option value="">自动根据选课轮次匹配</option>
                        {jwxtTerms.map((t) => (
                          <option key={t.code} value={t.code}>
                            {t.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )
                ) : (
                  <div className="pl-6 flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[11px] text-amber-800">
                      {jwxtNeedsSafetyVerify
                        ? '教务全校课表需要一次短信/邮箱二次认证（无需重输密码）即可开启合并。'
                        : '教务单点登录暂未就绪，可点击验证接通，或先仅同步选课系统。'}
                    </span>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => void triggerJwxtSafetyVerify('sync')}
                      className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold cursor-pointer shrink-0"
                    >
                      免密验证并开启合并
                    </button>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setStep('round')}
                  className="px-4 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  上一步
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleSyncCatalog}
                  className="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-sm font-semibold transition flex items-center justify-center gap-2 cursor-pointer"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>
                        {includeJwxt && jwxtReady
                          ? '正在同步选课池并合并全校跨选课（约 8-20 秒）...'
                          : '正在分页拉取选课池（约 5-12 秒）...'}
                      </span>
                    </>
                  ) : (
                    <span>
                      {includeJwxt && jwxtReady
                        ? '一键拉取并合并双源课表'
                        : '拉取选课系统课表'}
                    </span>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* 兜底：选课系统未开放时的纯教务全校课表同步 */}
          {step === 'jwxt-only-sync' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700">
                  <CheckCircle2 className="w-4 h-4" />
                  已连接教务全校课表（学号：{studentCode || '已认证'}）
                </span>
                <button
                  onClick={handleLogoutSession}
                  disabled={loading}
                  className="text-rose-600 hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <LogOut className="w-3 h-3" />
                  退出会话
                </button>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  选择要导入的学年学期
                </label>
                <select
                  value={jwxtStandaloneTermCode}
                  onChange={(e) => setJwxtStandaloneTermCode(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl outline-none focus:border-blue-400"
                >
                  {jwxtTerms.map((t) => (
                    <option key={t.code} value={t.code}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="text-xs font-semibold text-slate-700 mb-1.5">选择校区</div>
                <div className="flex flex-wrap gap-1.5">
                  {FALLBACK_JWXT_CAMPUSES.map((cp) => {
                    const checked = jwxtOnlyCampuses.includes(cp.code);
                    return (
                      <button
                        key={cp.code}
                        type="button"
                        onClick={() => toggleJwxtOnlyCampus(cp.code)}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer ${
                          checked
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {cp.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="button"
                disabled={loading || jwxtOnlyCampuses.length === 0}
                onClick={handleSyncJwxtStandalone}
                className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-sm font-semibold transition flex items-center justify-center gap-2 cursor-pointer"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>正在拉取全校课表...</span>
                  </>
                ) : (
                  <span>拉取全校课表并导入排课器</span>
                )}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
