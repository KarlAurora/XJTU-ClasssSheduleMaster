import {
  ChevronLeft,
  ChevronRight,
  ImageDown,
  Snowflake,
  Sun,
} from 'lucide-react';
import { MAX_TIMETABLE_VIEW_WEEK } from '@shared/constants';
import type { CreditSummary, SeasonSchedule } from '@shared/types';

const QUICK_WEEK_BUTTON_COUNT = 16;

interface TimetableToolbarProps {
  planName: string;
  selectedWeek: number | 'all';
  onSelectWeek: (week: number | 'all') => void;
  weekActivity: number[];
  season: SeasonSchedule;
  onChangeSeason: (season: SeasonSchedule) => void;
  showWeekend: boolean;
  hasWeekendCourses: boolean;
  onToggleWeekend: () => void;
  creditSummary: CreditSummary;
  unscheduledCount: number;
  onExportPng: () => void;
}

/**
 * 周课表顶部工具栏：周次切换、冬夏作息切换、周末列开关与学分/存图入口。
 */
export function TimetableToolbar({
  planName,
  selectedWeek,
  onSelectWeek,
  weekActivity,
  season,
  onChangeSeason,
  showWeekend,
  hasWeekendCourses,
  onToggleWeekend,
  creditSummary,
  unscheduledCount,
  onExportPng,
}: TimetableToolbarProps) {
  return (
    <div className="px-4 py-2.5 bg-white border-b border-slate-200/80 flex items-center justify-between gap-3 flex-wrap shrink-0">
      <div className="flex items-center gap-1.5 flex-wrap">
        <button
          onClick={() => onSelectWeek('all')}
          className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
            selectedWeek === 'all'
              ? 'bg-slate-900 text-white shadow-2xs'
              : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
          }`}
        >
          全学期总览
        </button>

        <div className="flex items-center bg-slate-100 rounded-lg p-0.5">
          <button
            onClick={() =>
              onSelectWeek(selectedWeek === 'all' ? 1 : Math.max(1, selectedWeek - 1))
            }
            className="p-1 text-slate-500 hover:text-slate-900 rounded cursor-pointer"
            title="上一周"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <select
            value={selectedWeek === 'all' ? '' : selectedWeek}
            onChange={(e) => onSelectWeek(e.target.value ? Number(e.target.value) : 'all')}
            className="bg-transparent text-xs font-semibold text-slate-700 px-1.5 py-0.5 outline-none cursor-pointer tabular-nums"
          >
            <option value="">单周查看...</option>
            {Array.from({ length: MAX_TIMETABLE_VIEW_WEEK }, (_, i) => i + 1).map((week) => (
              <option key={week} value={week}>
                第 {week} 周 ({weekActivity[week]}节次)
              </option>
            ))}
          </select>
          <button
            onClick={() =>
              onSelectWeek(
                selectedWeek === 'all' ? 1 : Math.min(MAX_TIMETABLE_VIEW_WEEK, selectedWeek + 1),
              )
            }
            className="p-1 text-slate-500 hover:text-slate-900 rounded cursor-pointer"
            title="下一周"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="hidden xl:flex items-center gap-0.5 ml-1">
          {Array.from({ length: QUICK_WEEK_BUTTON_COUNT }, (_, i) => i + 1).map((week) => {
            const isActive = selectedWeek === week;
            const hasClass = weekActivity[week] > 0;
            return (
              <button
                key={week}
                onClick={() => onSelectWeek(isActive ? 'all' : week)}
                className={`w-6 h-6 rounded-md text-[11px] font-medium tabular-nums transition cursor-pointer ${
                  isActive
                    ? 'bg-blue-600 text-white font-bold shadow-2xs'
                    : hasClass
                      ? 'bg-blue-50/80 text-blue-700 hover:bg-blue-100'
                      : 'text-slate-400 hover:bg-slate-100'
                }`}
                title={`第 ${week} 周`}
              >
                {week}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex items-center gap-2">
        <div className="inline-flex items-center rounded-lg bg-slate-100 p-0.5 text-[11px]">
          <button
            onClick={() => onChangeSeason('winter')}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md font-medium transition cursor-pointer ${
              season === 'winter'
                ? 'bg-white text-blue-700 shadow-2xs'
                : 'text-slate-500 hover:text-slate-800'
            }`}
            title="10月1日-4月30日，下午 14:00 起"
          >
            <Snowflake className="w-3 h-3" />
            <span>冬春</span>
          </button>
          <button
            onClick={() => onChangeSeason('summer')}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md font-medium transition cursor-pointer ${
              season === 'summer'
                ? 'bg-white text-amber-700 shadow-2xs'
                : 'text-slate-500 hover:text-slate-800'
            }`}
            title="5月1日-9月30日，下午 14:30 起"
          >
            <Sun className="w-3 h-3" />
            <span>夏秋</span>
          </button>
        </div>

        <button
          onClick={onToggleWeekend}
          className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
            showWeekend
              ? 'bg-blue-50 text-blue-700 border-blue-200'
              : hasWeekendCourses
                ? 'bg-amber-50 text-amber-800 border-amber-300'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
          }`}
        >
          {showWeekend ? '含周末 (7天)' : hasWeekendCourses ? '周末有课 · 展开' : '周一至周五'}
        </button>

        <div
          className="hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 text-xs font-semibold text-slate-700 tabular-nums"
          title={
            unscheduledCount > 0
              ? `共 ${creditSummary.courseCount} 门已排课（含 ${unscheduledCount} 门未排固定节次/实践实习课，已在课表上方列出）`
              : undefined
          }
        >
          <span>{creditSummary.courseCount} 门</span>
          {unscheduledCount > 0 && (
            <span className="text-[10.5px] font-medium text-teal-700 bg-teal-50 border border-teal-200 px-1.5 py-0.2 rounded">
              含{unscheduledCount}门未排节次
            </span>
          )}
          <span className="text-slate-300">|</span>
          <span className="text-blue-700">{creditSummary.total} 学分</span>
        </div>

        <button
          onClick={onExportPng}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 transition cursor-pointer"
          title={`导出「${planName}」高清课表 PNG 图片`}
        >
          <ImageDown className="w-3.5 h-3.5 text-slate-600" />
          <span className="hidden sm:inline">存图</span>
        </button>
      </div>
    </div>
  );
}
