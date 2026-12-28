import { Loader2 } from 'lucide-react';
import {
  COURSE_POOL_META,
  type CampusInfo,
  type CoursePoolType,
  type TermOption,
} from '@shared/types';

export type SyncablePoolCode = Exclude<CoursePoolType, 'MANUAL'>;

interface UnifiedSyncConfigStepProps {
  enteredBatchName: string;
  campuses: CampusInfo[];
  selectedCampuses: string[];
  syncPools: readonly SyncablePoolCode[];
  selectedPools: SyncablePoolCode[];
  isJwxtReady: boolean;
  jwxtNeedsSafetyVerify: boolean;
  shouldIncludeJwxt: boolean;
  jwxtTerms: TermOption[];
  jwxtTermCode: string;
  isLoading: boolean;
  onToggleCampus: (code: string) => void;
  onTogglePool: (code: SyncablePoolCode) => void;
  onToggleIncludeJwxt: (checked: boolean) => void;
  onChangeJwxtTermCode: (termCode: string) => void;
  onTriggerJwxtVerify: () => void;
  onBack: () => void;
  onSync: () => void;
}

/**
 * 选课系统 + 教务全校课表双源合并同步配置步骤。
 */
export function UnifiedSyncConfigStep({
  enteredBatchName,
  campuses,
  selectedCampuses,
  syncPools,
  selectedPools,
  isJwxtReady,
  jwxtNeedsSafetyVerify,
  shouldIncludeJwxt,
  jwxtTerms,
  jwxtTermCode,
  isLoading,
  onToggleCampus,
  onTogglePool,
  onToggleIncludeJwxt,
  onChangeJwxtTermCode,
  onTriggerJwxtVerify,
  onBack,
  onSync,
}: UnifiedSyncConfigStepProps) {
  const isDualSyncActive = shouldIncludeJwxt && isJwxtReady;

  return (
    <div className="space-y-4">
      <div className="text-xs font-semibold text-slate-800 bg-slate-50 px-3 py-2 rounded-lg border border-slate-200">
        当前轮次：{enteredBatchName}
      </div>

      <div>
        <div className="text-xs font-semibold text-slate-700 mb-1.5">
          选择同步校区（同时作用于选课池与教务全校跨选）
        </div>
        <div className="flex flex-wrap gap-1.5">
          {campuses.map((campus) => {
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

      <div>
        <div className="text-xs font-semibold text-slate-700 mb-1.5">选课系统课程池</div>
        <div className="grid grid-cols-2 gap-1.5">
          {syncPools.map((code) => {
            const poolMeta = COURSE_POOL_META[code];
            const isChecked = selectedPools.includes(code);
            return (
              <button
                key={code}
                type="button"
                onClick={() => onTogglePool(code)}
                className={`p-2 rounded-lg text-left border transition cursor-pointer ${
                  isChecked
                    ? 'bg-blue-50 border-blue-400'
                    : 'bg-white border-slate-200 opacity-60 hover:opacity-100'
                }`}
              >
                <div className="text-xs font-semibold text-slate-900 flex items-center justify-between">
                  <span>{poolMeta.label}</span>
                  <span className="text-[10px] font-mono text-slate-400">{code}</span>
                </div>
                <div className="text-[10.5px] text-slate-500 truncate mt-0.5">
                  {poolMeta.description}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="p-3 rounded-xl bg-amber-50/80 border border-amber-200 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <label className="flex items-start gap-2 text-xs text-amber-950 cursor-pointer">
            <input
              type="checkbox"
              checked={isDualSyncActive}
              disabled={!isJwxtReady}
              onChange={(e) => onToggleIncludeJwxt(e.target.checked)}
              className="mt-0.5 rounded border-amber-400 text-amber-600"
            />
            <span>
              <strong className="font-semibold">
                同步时自动合并本科教务全校课表与个人培养方案 (jwxt)
              </strong>
              <span className="block text-[11px] text-amber-800 mt-0.5">
                自动拉取本专业完整培养方案（大一~大四）与全校开课表：精准识别跨学年提前修/补修及同课平行班归入「方案内跨选
                (FANKC)」，其余外专业课归入「跨专业跨选 (FAWKC)」，并补全通识分类与未排节次实践课信息
              </span>
            </span>
          </label>
        </div>

        {isJwxtReady ? (
          jwxtTerms.length > 0 &&
          shouldIncludeJwxt && (
            <div className="flex items-center gap-2 pl-6">
              <span className="text-[11px] font-medium text-amber-900 shrink-0">匹配教务学期：</span>
              <select
                value={jwxtTermCode}
                onChange={(e) => onChangeJwxtTermCode(e.target.value)}
                className="flex-1 px-2 py-1 text-xs bg-white border border-amber-300 rounded-lg outline-none text-slate-800"
              >
                <option value="">自动根据选课轮次匹配</option>
                {jwxtTerms.map((term) => (
                  <option key={term.code} value={term.code}>
                    {term.name}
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
              disabled={isLoading}
              onClick={onTriggerJwxtVerify}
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
          onClick={onBack}
          className="px-4 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
        >
          上一步
        </button>
        <button
          type="button"
          disabled={isLoading}
          onClick={onSync}
          className="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-sm font-semibold transition flex items-center justify-center gap-2 cursor-pointer"
        >
          {isLoading ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>
                {isDualSyncActive
                  ? '正在同步选课池并合并全校跨选课（约 8-20 秒）...'
                  : '正在分页拉取选课池（约 5-12 秒）...'}
              </span>
            </>
          ) : (
            <span>{isDualSyncActive ? '一键拉取并合并双源课表' : '拉取选课系统课表'}</span>
          )}
        </button>
      </div>
    </div>
  );
}
