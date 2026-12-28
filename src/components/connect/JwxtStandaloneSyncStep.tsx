import { CheckCircle2, Loader2, LogOut } from 'lucide-react';
import { XJTU_CAMPUSES } from '@shared/constants';
import type { TermOption } from '@shared/types';

interface JwxtStandaloneSyncStepProps {
  studentCode: string;
  jwxtTerms: TermOption[];
  selectedTermCode: string;
  selectedCampuses: string[];
  isLoading: boolean;
  onChangeTermCode: (termCode: string) => void;
  onToggleCampus: (code: string) => void;
  onLogout: () => void;
  onSync: () => void;
}

/**
 * 选课系统未开放时的纯教务全校课表同步步骤。
 */
export function JwxtStandaloneSyncStep({
  studentCode,
  jwxtTerms,
  selectedTermCode,
  selectedCampuses,
  isLoading,
  onChangeTermCode,
  onToggleCampus,
  onLogout,
  onSync,
}: JwxtStandaloneSyncStepProps) {
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between text-xs">
        <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700">
          <CheckCircle2 className="w-4 h-4" />
          已连接教务全校课表（学号：{studentCode || '已认证'}）
        </span>
        <button
          onClick={onLogout}
          disabled={isLoading}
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
          value={selectedTermCode}
          onChange={(e) => onChangeTermCode(e.target.value)}
          className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl outline-none focus:border-blue-400"
        >
          {jwxtTerms.map((term) => (
            <option key={term.code} value={term.code}>
              {term.name}
            </option>
          ))}
        </select>
      </div>

      <div>
        <div className="text-xs font-semibold text-slate-700 mb-1.5">选择校区</div>
        <div className="flex flex-wrap gap-1.5">
          {XJTU_CAMPUSES.map((campus) => {
            const isChecked = selectedCampuses.includes(campus.code);
            return (
              <button
                key={campus.code}
                type="button"
                onClick={() => onToggleCampus(campus.code)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer ${
                  isChecked
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {campus.name}
              </button>
            );
          })}
        </div>
      </div>

      <button
        type="button"
        disabled={isLoading || selectedCampuses.length === 0}
        onClick={onSync}
        className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-sm font-semibold transition flex items-center justify-center gap-2 cursor-pointer"
      >
        {isLoading ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>正在拉取全校课表...</span>
          </>
        ) : (
          <span>拉取全校课表并导入排课器</span>
        )}
      </button>
    </div>
  );
}
