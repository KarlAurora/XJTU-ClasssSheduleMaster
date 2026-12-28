import { memo, useMemo, useState } from 'react';
import { AlertTriangle, Bus, Lock, Sparkles } from 'lucide-react';
import { DAYS_PER_WEEK, PERIODS_PER_DAY, WORKDAYS_COUNT } from '@shared/constants';
import {
  COURSE_NATURE_META,
  COURSE_POOL_META,
  XJTU_BELL_SCHEDULE,
  type CourseClass,
  type PlanAnalysis,
  type PlanSelection,
  type SeasonSchedule,
} from '@shared/types';
import { isUnscheduledCourse, resolveCourseNature } from '@shared/courseClassification';
import { DAY_LABELS, formatDayLabel, formatWeeks } from '@shared/scheduleParser';
import type { SlotFilter } from './CourseExplorer';
import { TimetableToolbar } from './timetable/TimetableToolbar';
import { UnscheduledCoursesBar } from './timetable/UnscheduledCoursesBar';
import { useTimetableLayout } from './timetable/useTimetableLayout';

const ROW_HEIGHT_PX = 56;
const MIN_DETAIL_BLOCK_HEIGHT_PX = 72;
const MORNING_BREAK_ROW_INDEX = 3;
const AFTERNOON_BREAK_ROW_INDEX = 7;

interface TimetableGridProps {
  planName: string;
  classes: CourseClass[];
  selections: PlanSelection[];
  analysis: PlanAnalysis;
  hoveredClass: CourseClass | null;
  selectedWeek: number | 'all';
  onSelectWeek: (week: number | 'all') => void;
  season: SeasonSchedule;
  onChangeSeason: (season: SeasonSchedule) => void;
  showWeekend: boolean;
  onToggleWeekend: () => void;
  activeSlotFilter: SlotFilter | null;
  onClickEmptySlot: (dayOfWeek: number, period: number) => void;
  onClickCourseBlock: (cls: CourseClass) => void;
  onEditCourseSchedule?: (cls: CourseClass) => void;
  onExportPng: () => void;
}

export const TimetableGrid = memo(function TimetableGrid({
  planName,
  classes,
  selections,
  analysis,
  hoveredClass,
  selectedWeek,
  onSelectWeek,
  season,
  onChangeSeason,
  showWeekend,
  onToggleWeekend,
  activeSlotFilter,
  onClickEmptySlot,
  onClickCourseBlock,
  onEditCourseSchedule,
  onExportPng,
}: TimetableGridProps) {
  const [isAlertExpanded, setIsAlertExpanded] = useState(false);

  const bell = XJTU_BELL_SCHEDULE[season];
  const dayCount = showWeekend ? DAYS_PER_WEEK : WORKDAYS_COUNT;

  const selectionMetaMap = useMemo(() => {
    const map = new Map<string, PlanSelection>();
    for (const sel of selections) map.set(sel.teachingClassId, sel);
    return map;
  }, [selections]);

  const hasWeekendCourses = useMemo(
    () => classes.some((course) => course.sessions.some((session) => session.dayOfWeek > WORKDAYS_COUNT)),
    [classes],
  );

  const unscheduledClasses = useMemo(
    () => classes.filter((course) => isUnscheduledCourse(course)),
    [classes],
  );

  const { weekActivity, blocksByDay } = useTimetableLayout(
    classes,
    analysis.conflicts,
    hoveredClass,
    dayCount,
    selectedWeek,
  );

  const conflictCount = analysis.conflicts.length;
  const crossCampusCount = analysis.crossCampusWarnings.length;

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#F6F8FB]">
      <TimetableToolbar
        planName={planName}
        selectedWeek={selectedWeek}
        onSelectWeek={onSelectWeek}
        weekActivity={weekActivity}
        season={season}
        onChangeSeason={onChangeSeason}
        showWeekend={showWeekend}
        hasWeekendCourses={hasWeekendCourses}
        onToggleWeekend={onToggleWeekend}
        creditSummary={analysis.creditSummary}
        unscheduledCount={unscheduledClasses.length}
        onExportPng={onExportPng}
      />

      {(conflictCount > 0 || crossCampusCount > 0) && (
        <div
          className={`px-4 py-2 border-b text-xs shrink-0 ${
            conflictCount > 0
              ? 'bg-rose-50/90 border-rose-200 text-rose-800'
              : 'bg-amber-50/90 border-amber-200 text-amber-900'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-3 flex-wrap">
              {conflictCount > 0 && (
                <span className="inline-flex items-center gap-1 font-semibold text-rose-700">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  发现 {conflictCount} 处上课时间冲突
                </span>
              )}
              {crossCampusCount > 0 && (
                <span className="inline-flex items-center gap-1 font-semibold text-amber-800">
                  <Bus className="w-3.5 h-3.5" />
                  发现 {crossCampusCount} 处同日跨校区紧邻提醒
                </span>
              )}
            </div>
            <button
              onClick={() => setIsAlertExpanded((prev) => !prev)}
              className="text-[11px] font-semibold underline underline-offset-2 cursor-pointer"
            >
              {isAlertExpanded ? '收起详情' : '查看详情'}
            </button>
          </div>

          {isAlertExpanded && (
            <div className="mt-2 space-y-1 text-[11px]">
              {analysis.conflicts.map((conflict, idx) => (
                <div key={`cf-${idx}`} className="flex items-center gap-1.5 text-rose-700">
                  <span className="font-semibold">[时间冲突]</span>
                  <span>
                    《{conflict.classAName}》与《{conflict.classBName}》在{' '}
                    {formatDayLabel(conflict.dayOfWeek)} 第{conflict.overlapPeriods[0]}-
                    {conflict.overlapPeriods[conflict.overlapPeriods.length - 1]}节（
                    {formatWeeks(conflict.overlapWeeks)}）重叠
                  </span>
                </div>
              ))}
              {analysis.crossCampusWarnings.map((warning, idx) => (
                <div key={`cw-${idx}`} className="flex items-center gap-1.5 text-amber-800">
                  <span className="font-semibold">
                    [{warning.severity === 'high' ? '高危赶课' : '跨校区提醒'}]
                  </span>
                  <span>
                    {formatDayLabel(warning.dayOfWeek)}（{formatWeeks(warning.overlapWeeks)}）：《
                    {warning.classAName}》({warning.campusA}) 与《{warning.classBName}》(
                    {warning.campusB}) 节次紧邻
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <UnscheduledCoursesBar
        unscheduledClasses={unscheduledClasses}
        selectionMetaMap={selectionMetaMap}
        onClickCourseBlock={onClickCourseBlock}
        onEditCourseSchedule={onEditCourseSchedule}
      />

      <div className="flex-1 overflow-auto p-3">
        <div className="min-w-[640px] bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
          <div
            className="grid border-b border-slate-200 bg-slate-50/90 sticky top-0 z-10"
            style={{ gridTemplateColumns: `72px repeat(${dayCount}, minmax(0, 1fr))` }}
          >
            <div className="h-10 flex items-center justify-center text-[11px] font-semibold text-slate-500 border-r border-slate-200/80">
              节次/时间
            </div>
            {Array.from({ length: dayCount }, (_, i) => i + 1).map((day) => (
              <div
                key={day}
                className="h-10 flex items-center justify-center gap-1.5 text-xs font-bold text-slate-700 border-r last:border-r-0 border-slate-200/80"
              >
                <span>{DAY_LABELS[day - 1]}</span>
                {selectedWeek !== 'all' && (
                  <span className="text-[10px] font-normal text-slate-400">W{selectedWeek}</span>
                )}
              </div>
            ))}
          </div>

          <div
            className="grid relative"
            style={{
              gridTemplateColumns: `72px repeat(${dayCount}, minmax(0, 1fr))`,
              height: `${PERIODS_PER_DAY * ROW_HEIGHT_PX}px`,
            }}
          >
            <div className="border-r border-slate-200/80 bg-slate-50/40">
              {bell.map((periodSlot, idx) => (
                <div
                  key={periodSlot.period}
                  style={{ height: `${ROW_HEIGHT_PX}px` }}
                  className={`flex flex-col items-center justify-center px-1 border-b last:border-b-0 ${
                    idx === MORNING_BREAK_ROW_INDEX || idx === AFTERNOON_BREAK_ROW_INDEX
                      ? 'border-b-2 border-slate-300/80'
                      : 'border-slate-100'
                  }`}
                >
                  <span className="text-xs font-bold text-slate-700 tabular-nums">
                    {periodSlot.period}
                  </span>
                  <span className="text-[10px] text-slate-400 tabular-nums leading-tight">
                    {periodSlot.start}
                  </span>
                  <span className="text-[10px] text-slate-300 tabular-nums leading-tight">
                    {periodSlot.end}
                  </span>
                </div>
              ))}
            </div>

            {Array.from({ length: dayCount }, (_, i) => i + 1).map((day) => {
              const dayBlocks = blocksByDay.get(day) ?? [];

              return (
                <div key={day} className="relative border-r last:border-r-0 border-slate-200/70">
                  {bell.map((periodSlot, idx) => {
                    const isActiveSlot =
                      activeSlotFilter?.dayOfWeek === day &&
                      activeSlotFilter?.period === periodSlot.period;
                    return (
                      <div
                        key={periodSlot.period}
                        style={{ height: `${ROW_HEIGHT_PX}px` }}
                        onClick={() => onClickEmptySlot(day, periodSlot.period)}
                        className={`group border-b last:border-b-0 transition cursor-pointer relative ${
                          idx === MORNING_BREAK_ROW_INDEX || idx === AFTERNOON_BREAK_ROW_INDEX
                            ? 'border-b-2 border-slate-200/90'
                            : 'border-slate-100'
                        } ${
                          isActiveSlot
                            ? 'bg-indigo-50/90 ring-1 ring-inset ring-indigo-300'
                            : 'hover:bg-blue-50/40'
                        }`}
                        title={`点击查找 ${formatDayLabel(day)} 第${periodSlot.period}节 可选课程`}
                      >
                        <span className="opacity-0 group-hover:opacity-100 absolute inset-0 flex items-center justify-center text-[10px] font-medium text-blue-500/80 pointer-events-none select-none transition">
                          + 找此空位课
                        </span>
                      </div>
                    );
                  })}

                  {dayBlocks.map((block) => {
                    const poolMeta = COURSE_POOL_META[block.cls.classType];
                    const nature = resolveCourseNature(block.cls);
                    const natureMeta = COURSE_NATURE_META[nature];
                    const selMeta = selectionMetaMap.get(block.cls.teachingClassId);
                    const topPx = (block.startPeriod - 1) * ROW_HEIGHT_PX + 2;
                    const heightPx =
                      (block.endPeriod - block.startPeriod + 1) * ROW_HEIGHT_PX - 4;
                    const widthPct = 100 / block.totalCols;
                    const leftPct = block.col * widthPct;

                    return (
                      <div
                        key={block.key}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (!block.isGhost) onClickCourseBlock(block.cls);
                        }}
                        style={{
                          top: `${topPx}px`,
                          height: `${heightPx}px`,
                          left: `calc(${leftPct}% + 2px)`,
                          width: `calc(${widthPct}% - 4px)`,
                          backgroundColor: block.isConflicted ? '#FEF2F2' : poolMeta.bgLight,
                          borderColor: block.isConflicted ? '#EF4444' : poolMeta.borderLight,
                        }}
                        className={`absolute rounded-lg border overflow-hidden transition-all select-none ${
                          block.isGhost
                            ? 'z-20 pointer-events-none border-dashed border-2 animate-ghost shadow-md'
                            : 'z-10 cursor-pointer hover:shadow-md hover:z-20 hover:brightness-[0.98]'
                        } ${block.isConflicted && !block.isGhost ? 'ring-1 ring-rose-400' : ''}`}
                      >
                        <div
                          className="absolute left-0 top-0 bottom-0 w-1"
                          style={{
                            backgroundColor: block.isConflicted ? '#DC2626' : poolMeta.color,
                          }}
                        />

                        <div className="pl-2 pr-1.5 py-1 h-full flex flex-col justify-between overflow-hidden">
                          <div className="min-h-0">
                            <div className="flex items-start justify-between gap-1">
                              <div
                                className="text-[11.5px] font-bold leading-tight line-clamp-2"
                                style={{
                                  color: block.isConflicted ? '#991B1B' : poolMeta.textDark,
                                }}
                              >
                                {block.cls.courseName}
                              </div>
                              {selMeta?.locked && !block.isGhost && (
                                <Lock className="w-2.5 h-2.5 text-amber-600 shrink-0 mt-0.5" />
                              )}
                            </div>

                            {heightPx >= MIN_DETAIL_BLOCK_HEIGHT_PX && (
                              <div className="mt-0.5 text-[10px] text-slate-600 truncate">
                                {block.cls.teacherName}
                                {block.location ? ` · ${block.location}` : ''}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center justify-between gap-1 flex-wrap mt-0.5">
                            <span className="text-[9.5px] font-medium text-slate-500 truncate">
                              {block.weekText}
                            </span>

                            <div className="flex items-center gap-0.5">
                              {nature !== 'unknown' && (
                                <span
                                  className="text-[8.5px] font-semibold px-1 rounded border"
                                  style={{
                                    backgroundColor: '#FFFFFFCC',
                                    color: natureMeta.textDark,
                                    borderColor: natureMeta.borderLight,
                                  }}
                                >
                                  {natureMeta.shortLabel}
                                </span>
                              )}
                              {block.isGhost && (
                                <span className="text-[9px] font-bold px-1 rounded bg-indigo-600 text-white">
                                  预览
                                </span>
                              )}
                              {!block.isGhost && block.isConflicted && (
                                <span className="text-[9px] font-bold px-1 rounded bg-rose-600 text-white">
                                  冲突
                                </span>
                              )}
                              {!block.isGhost && block.isNonOverlappingShare && (
                                <span
                                  className="text-[9px] font-semibold px-1 rounded bg-emerald-100 text-emerald-700"
                                  title="与同格课程周次不重叠，无冲突"
                                >
                                  错峰
                                </span>
                              )}
                              {!block.isGhost && selMeta?.volunteerRank && (
                                <span className="text-[9px] font-semibold px-1 rounded bg-white/80 text-blue-700 border border-blue-200/70">
                                  {selMeta.volunteerRank === 'backup'
                                    ? '备'
                                    : `V${selMeta.volunteerRank}`}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>

        <div className="mt-2.5 px-1 flex items-center justify-between gap-3 flex-wrap text-[11px] text-slate-500">
          <div className="flex items-center gap-3 flex-wrap">
            {Object.values(COURSE_POOL_META).map((poolMeta) => (
              <span key={poolMeta.code} className="inline-flex items-center gap-1">
                <span
                  className="w-2.5 h-2.5 rounded-xs"
                  style={{ backgroundColor: poolMeta.color }}
                />
                <span>{poolMeta.label}</span>
              </span>
            ))}
          </div>
          <span className="inline-flex items-center gap-1 text-slate-400">
            <Sparkles className="w-3 h-3" />
            <span>悬停左侧教学班即时预览占位 · 点击空白格子反查该时段可选课</span>
          </span>
        </div>
      </div>
    </div>
  );
});
