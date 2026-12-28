import { KeyRound, Loader2, RefreshCw } from 'lucide-react';

interface CasLoginStepProps {
  account: string;
  password: string;
  isCaptchaRequired: boolean;
  captchaCode: string;
  captchaSrc: string;
  isLoading: boolean;
  onAccountChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onCaptchaCodeChange: (value: string) => void;
  onRefreshCaptcha: () => void;
  onSubmit: (e: React.FormEvent) => void;
}

/**
 * CAS 统一身份认证登录步骤表单。
 */
export function CasLoginStep({
  account,
  password,
  isCaptchaRequired,
  captchaCode,
  captchaSrc,
  isLoading,
  onAccountChange,
  onPasswordChange,
  onCaptchaCodeChange,
  onRefreshCaptcha,
  onSubmit,
}: CasLoginStepProps) {
  return (
    <form onSubmit={onSubmit} className="space-y-3.5">
      <div>
        <label className="block text-xs font-semibold text-slate-700 mb-1">
          西交统一身份认证账号 (NetID / 学号)
        </label>
        <input
          type="text"
          value={account}
          onChange={(e) => onAccountChange(e.target.value)}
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
          onChange={(e) => onPasswordChange(e.target.value)}
          placeholder="请输入统一身份认证密码"
          className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:border-blue-500 focus:ring-2 focus:ring-blue-100 outline-none"
        />
      </div>

      {isCaptchaRequired && (
        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700">图形验证码</span>
            <button
              type="button"
              onClick={onRefreshCaptcha}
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
                onClick={onRefreshCaptcha}
                className="h-10 rounded-lg border border-slate-200 cursor-pointer bg-white"
              />
            )}
            <input
              type="text"
              value={captchaCode}
              onChange={(e) => onCaptchaCodeChange(e.target.value)}
              placeholder="输入验证码"
              className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white outline-none focus:border-blue-500"
            />
          </div>
        </div>
      )}

      <button
        type="submit"
        disabled={isLoading}
        className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-sm font-semibold shadow-sm transition flex items-center justify-center gap-2 cursor-pointer"
      >
        {isLoading ? (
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
  );
}
