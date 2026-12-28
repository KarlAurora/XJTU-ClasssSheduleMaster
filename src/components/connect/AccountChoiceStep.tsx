import { UserCheck } from 'lucide-react';

interface AccountChoiceStepProps {
  accountChoices: Array<{ name: string; label: string }>;
  isLoading: boolean;
  onChooseAccount: (type: 'undergraduate' | 'postgraduate', choiceLabel?: string) => void;
}

/**
 * 本科 / 研究生多学籍身份选择步骤。
 */
export function AccountChoiceStep({
  accountChoices,
  isLoading,
  onChooseAccount,
}: AccountChoiceStepProps) {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
        <UserCheck className="w-4 h-4 text-blue-600" />
        <span>检测到多个学籍身份，请选择本次选课规划身份：</span>
      </div>
      <div className="space-y-2">
        {accountChoices.map((choice, idx) => {
          const accountType = choice.name.includes('本科') ? 'undergraduate' : 'postgraduate';
          return (
            <button
              key={idx}
              disabled={isLoading}
              onClick={() => onChooseAccount(accountType, choice.label)}
              className="w-full p-3 rounded-xl border border-slate-200 hover:border-blue-400 hover:bg-blue-50/50 text-left text-sm font-medium text-slate-800 transition cursor-pointer"
            >
              {choice.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}
