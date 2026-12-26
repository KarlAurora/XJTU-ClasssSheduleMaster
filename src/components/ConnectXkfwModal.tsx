import { useEffect, useState } from 'react';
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
} from '@shared/types';
import { xkfwApi } from '../lib/api';

interface ConnectXkfwModalProps {
  open: boolean;
  initialTarget?: 'xkfw' | 'jwxt';
  onClose: () => void;
  onCatalogSynced: (snapshot: CatalogSnapshot) => void;
  onJwxtLoginSuccess?: () => void;
}

type Step = 'login' | 'mfa' | 'account-choice' | 'round' | 'sync';

const SYNC_POOLS: Array<Exclude<CoursePoolType, 'MANUAL'>> = [
  'TJKC',
  'FANKC',
  'FAWKC',
  'XGXK',
  'TYKC',
];

export function ConnectXkfwModal({
  open,
  initialTarget = 'xkfw',
  onClose,
  onCatalogSynced,
  onJwxtLoginSuccess,
}: ConnectXkfwModalProps) {
  const [step, setStep] = useState<Step>('login');
  const [loginTarget, setLoginTarget] = useState<'xkfw' | 'jwxt'>(initialTarget);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // Login form
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [captchaRequired, setCaptchaRequired] = useState(false);
  const [captchaCode, setCaptchaCode] = useState('');
  const [captchaSrc, setCaptchaSrc] = useState('');

  // MFA
  const [isSafetyVerify, setIsSafetyVerify] = useState(false);
  const [mfaMethod, setMfaMethod] = useState<'securephone' | 'secureemail'>('securephone');
  const [mfaTarget, setMfaTarget] = useState('');
  const [mfaCodeSent, setMfaCodeSent] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [countdown, setCountdown] = useState(0);

  // Account choices
  const [accountChoices, setAccountChoices] = useState<Array<{ name: string; label: string }>>([]);

  // Round & Sync config
  const [studentCode, setStudentCode] = useState('');
  const [batches, setBatches] = useState<BatchInfo[]>([]);
  const [selectedBatch, setSelectedBatch] = useState('');
  const [campuses, setCampuses] = useState<CampusInfo[]>([]);
  const [selectedCampuses, setSelectedCampuses] = useState<string[]>([]);
  const [selectedPools, setSelectedPools] = useState<Array<Exclude<CoursePoolType, 'MANUAL'>>>([
    ...SYNC_POOLS,
  ]);
  const [enteredBatchName, setEnteredBatchName] = useState('');

  useEffect(() => {
    if (countdown <= 0) return;
    const t = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [countdown]);

  // 打开弹窗时检测是否已有活跃后端会话；关闭时立即清空密码框
  useEffect(() => {
    if (!open) {
      setPassword('');
      setCaptchaCode('');
      setMfaCode('');
      return;
    }
    setLoginTarget(initialTarget);
    setError('');
    xkfwApi
      .session()
      .then((st) => {
        if (initialTarget === 'jwxt' && st.jwxtAlive) {
          setStudentCode(st.studentCode);
          onJwxtLoginSuccess?.();
          onClose();
          return;
        }
        if (st.alive && st.loggedIn) {
          setStudentCode(st.studentCode);
          loadBatches();
        }
      })
      .catch(() => {
        // 后端未连上时留在登录界面提示
      });
  }, [open, initialTarget]);

  if (!open) return null;

  const handleLogoutSession = async () => {
    setLoading(true);
    setError('');
    try {
      await xkfwApi.logout();
      setStudentCode('');
      setBatches([]);
      setPassword('');
      setStep('login');
    } catch (err) {
      setError(err instanceof Error ? err.message : '退出登录失败');
    } finally {
      setLoading(false);
    }
  };

  const finishAuthenticated = async (code: string, target?: 'xkfw' | 'jwxt') => {
    setPassword('');
    setCaptchaCode('');
    setMfaCode('');
    setStudentCode(code);
    if ((target ?? loginTarget) === 'jwxt') {
      onJwxtLoginSuccess?.();
      onClose();
      return;
    }
    await loadBatches();
  };

  const refreshCaptcha = () => {
    setCaptchaSrc(xkfwApi.captchaUrl());
    setCaptchaCode('');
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

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!account.trim() || !password) {
      setError('请输入 NetID / 学号和密码');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await xkfwApi.login(
        account.trim(),
        password,
        captchaRequired ? captchaCode.trim() : '',
        loginTarget,
      );

      if (res.captcha_required) {
        setCaptchaRequired(true);
        refreshCaptcha();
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
        await initMfa('securephone');
        return;
      }

      if (res.success) {
        await finishAuthenticated(res.studentCode || account.trim(), res.target);
        return;
      }

      setError(res.error || '登录失败，请检查账号密码或校园网连接');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : '无法连接本地代理服务，请确认已通过 pnpm dev 启动服务端',
      );
    } finally {
      setLoading(false);
    }
  };

  const initMfa = async (method: 'securephone' | 'secureemail') => {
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
      if (res.success) {
        await finishAuthenticated(res.studentCode || account.trim(), res.target);
      } else {
        setError(res.error || '验证未通过');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证失败');
    } finally {
      setLoading(false);
    }
  };

  const handleChooseAccount = async (type: 'undergraduate' | 'postgraduate') => {
    setLoading(true);
    setError('');
    try {
      const res = await xkfwApi.chooseAccount(type);
      if (res.success) {
        await finishAuthenticated(res.studentCode || account.trim(), res.target);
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
      const { snapshot } = await xkfwApi.syncCatalog(selectedCampuses, selectedPools);
      if (snapshot.courses.length === 0) {
        setError('同步完成但未拉取到任何课程（当前轮次可能尚未发布排课数据）');
        return;
      }
      onCatalogSynced(snapshot);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '同步课程池失败');
    } finally {
      setLoading(false);
    }
  };

  const toggleCampus = (code: string) => {
    setSelectedCampuses((prev) =>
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
            <h2 className="text-base font-bold text-slate-900">连接西交选课系统 (xkfw.xjtu.edu.cn)</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              基于 XJTU CAS 统一身份认证 · 同步培养方案与全校跨选课表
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
            本地服务仅调用课程查询与容量接口，<strong>绝不调用选课或退课接口</strong>
            ，密码仅在认证瞬间经学校 CAS RSA 公钥加密传输，登录完成后立即从内存清除、不落盘、不上传第三方。
          </div>
        </div>

        {/* 错误提示 */}
        {error && (
          <div className="mx-5 mt-3 px-3.5 py-2.5 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2 text-xs text-rose-700">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <div className="p-5">
          {/* Step 1: CAS 账号密码登录 */}
          {step === 'login' && (
            <form onSubmit={handleLogin} className="space-y-3.5">
              {/* 登录目标切换：同步选课系统 / 直连教务全校课表 */}
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-100">
                <button
                  type="button"
                  onClick={() => setLoginTarget('xkfw')}
                  className={`py-1.5 px-2.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    loginTarget === 'xkfw'
                      ? 'bg-white text-blue-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  选课系统 + 全校跨选
                </button>
                <button
                  type="button"
                  onClick={() => setLoginTarget('jwxt')}
                  className={`py-1.5 px-2.5 rounded-lg text-xs font-semibold transition cursor-pointer inline-flex items-center justify-center gap-1 ${
                    loginTarget === 'jwxt'
                      ? 'bg-white text-amber-800 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Globe className="w-3.5 h-3.5" />
                  <span>仅登录教务查跨选</span>
                </button>
              </div>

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
                      onClick={refreshCaptcha}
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
                        onClick={refreshCaptcha}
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
                    <span>正在通过 CAS 认证...</span>
                  </>
                ) : (
                  <>
                    <KeyRound className="w-4 h-4" />
                    <span>
                      {loginTarget === 'jwxt'
                        ? '登录本科教务系统检索全校跨选课'
                        : '登录并获取选课轮次'}
                    </span>
                  </>
                )}
              </button>
            </form>
          )}

          {/* Step 2: MFA 二次认证 */}
          {step === 'mfa' && (
            <form onSubmit={handleVerifyMfa} className="space-y-4">
              <div className="text-xs text-slate-600">
                {isSafetyVerify
                  ? 'CAS 触发了二次安全验证（Safety Verify），请完成手机或邮箱验证码校验：'
                  : '西交统一身份认证要求 MFA 动态验证码验证：'}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => initMfa('securephone')}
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
                  onClick={() => initMfa('secureemail')}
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
                  onClick={() => setStep('login')}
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
                      onClick={() => handleChooseAccount(type)}
                      className="w-full p-3 rounded-xl border border-slate-200 hover:border-blue-400 hover:bg-blue-50/50 text-left text-sm font-medium text-slate-800 transition cursor-pointer"
                    >
                      {ch.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Step 3: 选择选课轮次（允许预览未开放轮次） */}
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
                    title="清除本地代理中的西交 Cookie 与 Token"
                  >
                    <LogOut className="w-3 h-3" />
                    退出会话
                  </button>
                </div>
              </div>

              {batches.length === 0 ? (
                <div className="p-6 text-center rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                  <p className="text-sm font-semibold text-slate-700">
                    当前教务系统暂未发布可选或可预览轮次
                  </p>
                  <p className="text-xs text-slate-500">
                    你仍可以使用内置演示数据、导入同学分享的离线快照 JSON，或手动添加培养计划课程提前排课。
                  </p>
                </div>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <label className="block text-xs font-semibold text-slate-700">
                      选择要同步的选课轮次（选课未正式开放前也可尝试进入预览拉取）
                    </label>
                    <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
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
                        <span>进入该轮次并配置同步范围</span>
                      </>
                    )}
                  </button>
                </>
              )}
            </div>
          )}

          {/* Step 4: 选择要同步的校区与课程池 */}
          {step === 'sync' && (
            <div className="space-y-4">
              <div className="text-xs font-semibold text-slate-800 bg-slate-50 px-3 py-2 rounded-lg border border-slate-200">
                当前轮次：{enteredBatchName}
              </div>

              <div>
                <div className="text-xs font-semibold text-slate-700 mb-1.5">
                  选择同步校区（多选可跨校区查询与排课）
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
                  选择同步的选课模块（含培养计划与跨选）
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
                      <span>正在分页拉取全量课表（约 5-15 秒）...</span>
                    </>
                  ) : (
                    <span>立即拉取并导入排课器</span>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
