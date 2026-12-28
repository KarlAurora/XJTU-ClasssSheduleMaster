import { Building2, Filter, Search, Sparkles, X } from 'lucide-react';
import { COURSE_NATURE_META, type CampusInfo } from '@shared/types';
import { formatDayLabel } from '@shared/scheduleParser';
import type {
  NatureFilter,
  PlanScopeFilter,
  PoolFilter,
  SlotFilter,
} from './useCourseExplorerGroups';

const POOL_TABS: ReadonlyArray<{ key: PoolFilter; label: string }> = [
  { key: 'IN_PLAN', label: '主修与方案内' },
  { key: 'TJKC', label: '主修推荐' },
  { key: 'FANKC', label: '方案内跨选' },
  { key: 'FAWKC', label: '跨专业跨选' },
  { key: 'XGXK', label: '基础通识' },
  { key: 'TYKC', label: '体育' },
  { key: 'MANUAL', label: '自定义' },
  { key: 'PRESELECTED', label: '系统已选' },
  { key: 'ALL', label: '全部' },
];

const NATURE_TABS: ReadonlyArray<{ key: NatureFilter; label: string }> = [
  { key: 'ALL', label: '全部性质' },
  { key: 'major_required', label: '专业必修' },
  { key: 'major_elective', label: '专业选修' },
  { key: 'general_core', label: '通识核心' },
  { key: 'general_elective', label: '通识选修' },
  { key: 'public_required', label: '公共必修' },
  { key: 'cross_elective', label: '跨专业选修' },
  { key: 'unknown', label: '待细分' },
];

const FANKC_SCOPE_TABS: ReadonlyArray<{ key: PlanScopeFilter; label: string }> = [
  { key: 'ALL', label: '全部方案内' },
  { key: 'cross_year', label: '跨学年/跨学期' },
  { key: 'advance', label: '跨学年提前修' },
  { key: 'retake', label: '跨学年补修' },
  { key: 'in_plan', label: '方案模块选修' },
  { key: 'current_term', label: '本学期平行班' },
];

interface ExplorerFilterBarProps {
  searchKeyword: string;
  onSearchChange: (keyword: string) => void;
  poolFilter: PoolFilter;
  poolCounts: Record<PoolFilter, number>;
  onSelectPool: (pool: PoolFilter) => void;
  planScopeFilter: PlanScopeFilter;
  fankcScopeCounts: Record<PlanScopeFilter, number>;
  onSelectPlanScope: (scope: PlanScopeFilter) => void;
  sportFilter: string;
  sportCounts: Array<{ name: string; count: number }>;
  onSelectSport: (sport: string) => void;
  natureFilter: NatureFilter;
  natureCounts: Record<NatureFilter, number>;
  onSelectNature: (nature: NatureFilter) => void;
  campuses: CampusInfo[];
  campusFilter: string;
  onSelectCampus: (campus: string) => void;
  isConflictFreeOnly: boolean;
  onToggleConflictFree: () => void;
  slotFilter: SlotFilter | null;
  onClearSlotFilter: () => void;
}

/**
 * 选课目录顶部搜索与多维筛选栏（选课池、跨学年子维度、体育专项、课程性质、校区、无冲突与空位反查）。
 */
export function ExplorerFilterBar({
  searchKeyword,
  onSearchChange,
  poolFilter,
  poolCounts,
  onSelectPool,
  planScopeFilter,
  fankcScopeCounts,
  onSelectPlanScope,
  sportFilter,
  sportCounts,
  onSelectSport,
  natureFilter,
  natureCounts,
  onSelectNature,
  campuses,
  campusFilter,
  onSelectCampus,
  isConflictFreeOnly,
  onToggleConflictFree,
  slotFilter,
  onClearSlotFilter,
}: ExplorerFilterBarProps) {
  return (
    <div className="p-3 pb-2 space-y-2 border-b border-slate-100 bg-white shrink-0">
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={searchKeyword}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="搜索课程名、教师、课程号、院系或教室..."
          className="w-full pl-9 pr-8 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:border-blue-400 focus:ring-2 focus:ring-blue-100 outline-none transition"
        />
        {searchKeyword && (
          <button
            onClick={() => onSearchChange('')}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-1">
        {POOL_TABS.filter(
          (tab) =>
            tab.key === poolFilter ||
            tab.key === 'ALL' ||
            tab.key === 'FANKC' ||
            tab.key === 'FAWKC' ||
            tab.key === 'TYKC' ||
            poolCounts[tab.key] > 0,
        ).map((tab) => {
          const isActive = poolFilter === tab.key;
          const activeStyle =
            tab.key === 'FANKC'
              ? 'bg-emerald-600 text-white shadow-2xs'
              : tab.key === 'FAWKC'
                ? 'bg-amber-600 text-white shadow-2xs'
                : tab.key === 'TYKC'
                  ? 'bg-cyan-600 text-white shadow-2xs'
                  : 'bg-blue-600 text-white shadow-2xs';
          return (
            <button
              key={tab.key}
              onClick={() => onSelectPool(tab.key)}
              className={`px-2 py-1 rounded-md text-[11px] font-medium transition cursor-pointer flex items-center gap-1 ${
                isActive ? activeStyle : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`text-[10px] tabular-nums ${
                  isActive ? 'text-white/85' : 'text-slate-400'
                }`}
              >
                {poolCounts[tab.key]}
              </span>
            </button>
          );
        })}
      </div>

      {poolFilter === 'FANKC' && fankcScopeCounts.ALL > 0 && (
        <div className="flex flex-wrap gap-1 pt-0.5">
          {FANKC_SCOPE_TABS.filter(
            (tab) => tab.key === 'ALL' || fankcScopeCounts[tab.key] > 0,
          ).map((tab) => {
            const isActive = planScopeFilter === tab.key;
            return (
              <button
                key={tab.key}
                onClick={() => onSelectPlanScope(isActive && tab.key !== 'ALL' ? 'ALL' : tab.key)}
                className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold border transition cursor-pointer flex items-center gap-1 ${
                  isActive
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-emerald-50/70 text-emerald-800 border-emerald-200 hover:bg-emerald-100/70'
                }`}
              >
                <span>{tab.label}</span>
                <span className="text-[9.5px] opacity-80 tabular-nums">
                  {fankcScopeCounts[tab.key]}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {poolFilter === 'TYKC' && sportCounts.length > 1 && (
        <div className="flex flex-wrap gap-1 pt-0.5">
          <button
            onClick={() => onSelectSport('ALL')}
            className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold border transition cursor-pointer ${
              sportFilter === 'ALL'
                ? 'bg-cyan-700 text-white border-cyan-700'
                : 'bg-white text-cyan-800 border-cyan-200 hover:bg-cyan-50'
            }`}
          >
            全部专项
          </button>
          {sportCounts.map((sport) => {
            const isActive = sportFilter === sport.name;
            return (
              <button
                key={sport.name}
                onClick={() => onSelectSport(isActive ? 'ALL' : sport.name)}
                className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium border transition cursor-pointer flex items-center gap-1 ${
                  isActive
                    ? 'bg-cyan-600 text-white border-cyan-600'
                    : 'bg-cyan-50/70 text-cyan-800 border-cyan-200/80 hover:bg-cyan-100/70'
                }`}
              >
                <span>{sport.name}</span>
                <span className="text-[9.5px] opacity-75 tabular-nums">{sport.count}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap gap-1 pt-0.5">
        {NATURE_TABS.filter((tab) => tab.key === 'ALL' || natureCounts[tab.key] > 0).map((tab) => {
          const isActive = natureFilter === tab.key;
          const natureMeta = tab.key === 'ALL' ? null : COURSE_NATURE_META[tab.key];
          return (
            <button
              key={tab.key}
              onClick={() => onSelectNature(tab.key)}
              style={
                isActive && natureMeta
                  ? {
                      backgroundColor: natureMeta.color,
                      color: '#FFFFFF',
                      borderColor: natureMeta.color,
                    }
                  : natureMeta
                    ? {
                        backgroundColor: natureMeta.bgLight,
                        color: natureMeta.textDark,
                        borderColor: natureMeta.borderLight,
                      }
                    : undefined
              }
              className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold border transition cursor-pointer flex items-center gap-1 ${
                !natureMeta
                  ? isActive
                    ? 'bg-slate-800 text-white border-slate-800'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  : 'hover:brightness-95'
              }`}
            >
              <span>{tab.label}</span>
              <span className="text-[9.5px] opacity-80 tabular-nums">{natureCounts[tab.key]}</span>
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-2 flex-wrap pt-0.5">
        <div className="relative flex items-center">
          <Building2 className="w-3.5 h-3.5 text-slate-400 absolute left-2 pointer-events-none" />
          <select
            value={campusFilter}
            onChange={(e) => onSelectCampus(e.target.value)}
            className="pl-7 pr-6 py-1 text-[11px] font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-md outline-none focus:border-blue-400 cursor-pointer"
          >
            <option value="ALL">全部校区（支持跨校区）</option>
            {campuses.map((campus) => (
              <option key={campus.code} value={campus.code}>
                {campus.name}
              </option>
            ))}
          </select>
        </div>

        <button
          onClick={onToggleConflictFree}
          className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border transition cursor-pointer ${
            isConflictFreeOnly
              ? 'bg-emerald-50 text-emerald-700 border-emerald-300'
              : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
          }`}
        >
          <Filter className="w-3 h-3" />
          <span>仅无冲突</span>
        </button>

        {slotFilter && (
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
            <Sparkles className="w-3 h-3" />
            <span>
              空位反查：{formatDayLabel(slotFilter.dayOfWeek)} 第{slotFilter.period}节
            </span>
            <button
              onClick={onClearSlotFilter}
              className="ml-0.5 hover:bg-indigo-100 rounded p-0.5 cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </span>
        )}
      </div>
    </div>
  );
}
