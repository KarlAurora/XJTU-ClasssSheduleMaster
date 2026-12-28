import {
  CheckCircle2,
  Globe,
  Layers,
  Loader2,
  LogOut,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import type { BatchInfo } from '@shared/types';

interface BatchSelectStepProps {
  studentCode: string;
  isJwxtReady: boolean;
  jwxtNeedsSafetyVerify: boolean;
  batches: BatchInfo[];
  selectedBatch: string;
  isLoading: boolean;
  onRefreshBatches: () => void;
  onLogout: () => void;
  onTriggerJwxtVerify: () => void;
  onSwitchToJwxtStandalone: () => void;
  onSelectBatch: (batchCode: string) => void;
  onEnterRound: () => void;
}

/**
 * 选课轮次选择步骤（含双数据源状态指示与无轮次时的纯教务兜底入口）。
 */
export function BatchSelectStep({
  studentCode,
  isJwxtReady,
  jwxtNeedsSafetyVerify,
  batches,
  selectedBatch,
  isLoading,
  onRefreshBatches,
  onLogout,
  onTriggerJwxtVerify,
  onSwitchToJwxtStandalone,
  onSelectBatch,
  onEnterRound,
}: BatchSelectStepProps) {
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between text-xs gap-2 flex-wrap">
        <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700">
          <CheckCircle2 className="w-4 h-4" />
          已登录学号：{studentCode}
        </span>
        <div className="flex items-center gap-3">
          <button
            onClick={onRefreshBatches}
            className="text-blue-600 hover:underline inline-flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            刷新轮次
          </button>
          <button
            onClick={onLogout}
            disabled={isLoading}
            className="text-rose-600 hover:underline inline-flex items-center gap-1 cursor-pointer"
          >
            <LogOut className="w-3 h-3" />
            退出会话
          </button>
        </div>
      </div>

      <div className="flex items-center gap-2 flex-wrap text-[11px]">
        <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
          <CheckCircle2 className="w-3.5 h-3.5" />
          选课系统 (xkfw) 已接通
        </span>
        {isJwxtReady ? (
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
            <Globe className="w-3.5 h-3.5" />
            教务全校课表 (jwxt) 已免密打通
          </span>
        ) : jwxtNeedsSafetyVerify ? (
          <button
            type="button"
            onClick={onTriggerJwxtVerify}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 font-semibold cursor-pointer"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            教务全校课表需一次二验 · 点此免密接通
          </button>
        ) : null}
      </div>

      {batches.length === 0 ? (
        <div className="p-5 text-center rounded-xl bg-slate-50 border border-slate-200 space-y-3">
          <p className="text-sm font-semibold text-slate-700">当前选课系统暂未开放可选轮次</p>
          <p className="text-xs text-slate-500">
            你仍可直接拉取教务系统下学期全校开课表提前排课！
          </p>
          <button
            type="button"
            onClick={onSwitchToJwxtStandalone}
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
              {batches.map((batch) => {
                const isActive = selectedBatch === batch.code;
                return (
                  <div
                    key={batch.code}
                    onClick={() => onSelectBatch(batch.code)}
                    className={`p-3 rounded-xl border cursor-pointer transition flex items-center justify-between gap-2 ${
                      isActive
                        ? 'bg-blue-50 border-blue-400'
                        : 'bg-white border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900">{batch.name}</div>
                      <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                        批次号：{batch.code}
                      </div>
                    </div>
                    <span
                      className={`text-[10.5px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${
                        batch.canSelect === '1'
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {batch.canSelect === '1' ? '开放中' : '未开放 · 尝试预览'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          <button
            disabled={isLoading || !selectedBatch}
            onClick={onEnterRound}
            className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-sm font-semibold transition flex items-center justify-center gap-2 cursor-pointer"
          >
            {isLoading ? (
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
  );
}
