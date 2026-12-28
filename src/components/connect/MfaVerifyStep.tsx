import { Loader2, Mail, Phone } from 'lucide-react';

interface MfaVerifyStepProps {
  isSafetyVerify: boolean;
  mfaMethod: 'securephone' | 'secureemail';
  mfaTarget: string;
  mfaCode: string;
  isMfaCodeSent: boolean;
  countdown: number;
  isLoading: boolean;
  onSelectMethod: (method: 'securephone' | 'secureemail') => void;
  onMfaCodeChange: (value: string) => void;
  onSendCode: () => void;
  onBack: () => void;
  onSubmit: (e: React.FormEvent) => void;
}

/**
 * CAS MFA / Safety Verify 动态验证码二次验证步骤。
 */
export function MfaVerifyStep({
  isSafetyVerify,
  mfaMethod,
  mfaTarget,
  mfaCode,
  isMfaCodeSent,
  countdown,
  isLoading,
  onSelectMethod,
  onMfaCodeChange,
  onSendCode,
  onBack,
  onSubmit,
}: MfaVerifyStepProps) {
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="text-xs text-slate-600 leading-relaxed">
        {isSafetyVerify
          ? 'CAS 触发了二次安全验证（Safety Verify，教务系统高敏感接口常触发此校验），完成一次手机/邮箱验证即可免密打通，无需重输密码：'
          : '西交统一身份认证要求 MFA 动态验证码验证：'}
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={() => onSelectMethod('securephone')}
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
          onClick={() => onSelectMethod('secureemail')}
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
          onChange={(e) => onMfaCodeChange(e.target.value)}
          placeholder={mfaTarget ? `发送至 ${mfaTarget}` : '输入动态验证码'}
          className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-xl outline-none focus:border-blue-500"
        />
        <button
          type="button"
          disabled={isLoading || countdown > 0}
          onClick={onSendCode}
          className="px-3.5 py-2 rounded-xl text-xs font-semibold border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 disabled:opacity-50 cursor-pointer shrink-0 tabular-nums"
        >
          {countdown > 0 ? `${countdown}s 后重发` : isMfaCodeSent ? '重新发送' : '发送验证码'}
        </button>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
        >
          返回
        </button>
        <button
          type="submit"
          disabled={isLoading || !isMfaCodeSent}
          className="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-sm font-semibold transition flex items-center justify-center gap-2 cursor-pointer"
        >
          {isLoading && <Loader2 className="w-4 h-4 animate-spin" />}
          <span>提交验证并继续</span>
        </button>
      </div>
    </form>
  );
}
