import { Globe, GraduationCap, Loader2, RefreshCw } from 'lucide-react';
import type { MajorProgramPlan } from '@shared/types';
import type { PoolFilter } from './useCourseExplorerGroups';

interface ExplorerPoolBannersProps {
  poolFilter: PoolFilter;
  poolCounts: Record<PoolFilter, number>;
  otherPoolMatchCount: number;
  deferredKeyword: string;
  programPlan?: MajorProgramPlan;
  isLiveConnected: boolean;
  isSyncingProgramPlan: boolean;
  onShowAllPools: () => void;
  onOpenSchoolCourseSearch: () => void;
  onSyncTrainingPlan?: () => Promise<void>;
}

/**
 * 选课目录上下文提示条：跨池搜索命中提示、培养方案同步引导与跨选/体育池空态入口。
 */
export function ExplorerPoolBanners({
  poolFilter,
  poolCounts,
  otherPoolMatchCount,
  deferredKeyword,
  programPlan,
  isLiveConnected,
  isSyncingProgramPlan,
  onShowAllPools,
  onOpenSchoolCourseSearch,
  onSyncTrainingPlan,
}: ExplorerPoolBannersProps) {
  const trimmedKeyword = deferredKeyword.trim();

  return (
    <>
      {otherPoolMatchCount > 0 && trimmedKeyword && (
        <div className="px-3 py-2 rounded-xl bg-blue-50/90 border border-blue-200 flex items-center justify-between gap-2 text-[11.5px] text-blue-900">
          <span className="min-w-0 truncate">
            其他分类中还有 <strong>{otherPoolMatchCount}</strong> 个教学班匹配「{trimmedKeyword}」
          </span>
          <button
            type="button"
            onClick={onShowAllPools}
            className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-semibold shrink-0 cursor-pointer transition"
          >
            查看全部
          </button>
        </div>
      )}

      {poolFilter === 'IN_PLAN' && !programPlan && isLiveConnected && onSyncTrainingPlan && (
        <div className="px-3 py-2 rounded-xl bg-emerald-50/80 border border-emerald-200/90 flex items-center justify-between gap-2 text-[11px] text-emerald-900">
          <span className="leading-snug">
            当前展示本学期主修、方案内与体育课；同步个人培养方案可自动补全跨学年方案内跨选
          </span>
          <button
            type="button"
            disabled={isSyncingProgramPlan}
            onClick={() => void onSyncTrainingPlan()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white hover:bg-emerald-100/80 text-emerald-800 border border-emerald-300 font-semibold shrink-0 cursor-pointer transition disabled:opacity-60"
          >
            {isSyncingProgramPlan ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <RefreshCw className="w-3 h-3" />
            )}
            <span>同步方案</span>
          </button>
        </div>
      )}

      {poolFilter === 'TYKC' && poolCounts.TYKC === 0 && (
        <div className="p-2.5 rounded-xl border bg-cyan-50/90 border-cyan-200 text-cyan-950 text-[11.5px] space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold flex items-center gap-1.5">
              <Globe className="w-3.5 h-3.5 shrink-0 text-cyan-600" />
              当前目录暂无体育课程
            </span>
            <button
              onClick={onOpenSchoolCourseSearch}
              className="px-2.5 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-700 text-white text-[11px] font-semibold cursor-pointer shrink-0 transition"
            >
              查全校体育课
            </button>
          </div>
          <p className="text-[11px] opacity-90 leading-relaxed">
            若当前选课轮次尚未开放体育专项选课或高年级无需必修体育，可在「同步」时勾选合并教务全校课表，或点击右侧直接检索体育中心/体育学院全校开课。
          </p>
        </div>
      )}

      {(poolFilter === 'FANKC' || poolFilter === 'FAWKC' || poolCounts.FAWKC === 0) && (
        <div
          className={`p-2.5 rounded-xl border text-[11.5px] space-y-1.5 ${
            poolFilter === 'FANKC'
              ? 'bg-emerald-50/90 border-emerald-200 text-emerald-950'
              : 'bg-amber-50/90 border-amber-200 text-amber-900'
          }`}
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="font-semibold flex items-center gap-1.5 min-w-0">
              {poolFilter === 'FANKC' ? (
                <GraduationCap className="w-3.5 h-3.5 shrink-0 text-emerald-600" />
              ) : (
                <Globe className="w-3.5 h-3.5 shrink-0 text-amber-600" />
              )}
              <span className="truncate">
                {poolFilter === 'FANKC'
                  ? programPlan
                    ? `已关联培养方案：${programPlan.planName}`
                    : '方案内跨选（支持读取专业培养方案解锁跨学年）'
                  : '跨专业跨选（方案外 / 其他学院专业课）'}
              </span>
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              {poolFilter === 'FANKC' && onSyncTrainingPlan && (
                <button
                  type="button"
                  disabled={isSyncingProgramPlan}
                  onClick={() => void onSyncTrainingPlan()}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white hover:bg-emerald-100/80 text-emerald-800 border border-emerald-300 text-[11px] font-semibold cursor-pointer transition disabled:opacity-60"
                  title="从教务系统读取个人完整 4 年培养方案，自动识别跨学年/跨学期方案内跨选课"
                >
                  {isSyncingProgramPlan ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3 h-3" />
                  )}
                  <span>{programPlan ? '刷新培养方案' : '同步培养方案'}</span>
                </button>
              )}
              <button
                onClick={onOpenSchoolCourseSearch}
                className={`px-2.5 py-1 rounded-lg text-white text-[11px] font-semibold cursor-pointer shrink-0 transition ${
                  poolFilter === 'FANKC'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-amber-600 hover:bg-amber-700'
                }`}
              >
                查全校开课
              </button>
            </div>
          </div>
          <p className="text-[11px] opacity-90 leading-relaxed">
            {poolFilter === 'FANKC'
              ? programPlan
                ? `已按本专业完整培养方案（共 ${programPlan.courses.length} 门）自动匹配本学期开设的跨学年提前修、跨学年补修、跨学期及模块选修课程；上方可按跨学年类型快捷筛选。`
                : '当前仅识别了本学期主修同课号与本班平行班。点击「同步培养方案」或在重新同步时勾选合并教务全校课表，即可跟着个人完整专业培养方案自动识别跨学年方案内跨选！'
              : '这里展示非本专业培养方案的跨专业/跨学院课程。点进任意课程详情均可一键在「方案内跨选」与「跨专业跨选」之间调整归属。'}
          </p>
        </div>
      )}
    </>
  );
}
