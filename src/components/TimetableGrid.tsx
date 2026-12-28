import { memo, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Briefcase,
  Bus,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  ImageDown,
  Lock,
  Sparkles,
  Sun,
  Snowflake,
} from 'lucide-react';
import {
  COURSE_NATURE_META,
  COURSE_POOL_META,
  XJTU_BELL_SCHEDULE,
  type CourseClass,
  type PlanAnalysis,
  type PlanSelection,
  type SeasonSchedule,
} from '@shared/types';
import {
  isPracticeOrInternshipCourse,
  isUnscheduledCourse,
  resolveCourseNature,
} from '@shared/courseClassification';
import { DAY_LABELS, dayLabel, formatWeeks } from '@shared/scheduleParser';
import { checkSessionOverlap, layoutDayScheduleBlocks } from '@shared/conflictEngine';
import type { SlotFilter } from './CourseExplorer';

interface TimetableGridProps {
  planName: string;
  classes: CourseClass[];
  selections: PlanSelection[];
  analysis: PlanAnalysis;
  hoverClass: CourseClass | null;
  selectedWeek: number | 'all';
  onSelectWeek: (w: number | 'all') => void;
  season: SeasonSchedule;
  onChangeSeason: (s: SeasonSchedule) => void;
  showWeekend: boolean;
  onToggleWeekend: () => void;
  activeSlotFilter: SlotFilter | null;
  onClickEmptySlot: (dayOfWeek: number, period: number) => void;
  onClickCourseBlock: (cls: CourseClass) => void;
  onEditCourseSchedule?: (cls: CourseClass) => void;
  onExportPng: () => void;
}

interface RenderBlock {
  key: string;
  cls: CourseClass;
  dayOfWeek: number;
  startPeriod: number;
  endPeriod: number;
  weeks: number[];
  weekText: string;
  location: string;
  isGhost: boolean;
  isConflicted: boolean;
  isNonOverlappingShare: boolean;
  col: number;
  totalCols: number;
}

const ROW_HEIGHT = 56; // px per period

export const TimetableGrid = memo(function TimetableGrid({
  planName,
  classes,
  selections,
  analysis,
  hoverClass,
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
  const [alertExpanded, setAlertExpanded] = useState(false);

  const bell = XJTU_BELL_SCHEDULE[season];
  const dayCount = showWeekend ? 7 : 5;

  const selectionMetaMap = useMemo(() => {
    const map = new Map<string, PlanSelection>();
    for (const s of selections) map.set(s.teachingClassId, s);
    return map;
  }, [selections]);

  // 检测周末是否有课，若有自动提醒可展开周末
  const hasWeekendCourses = useMemo(
    () => classes.some((c) => c.sessions.some((s) => s.dayOfWeek >= 6)),
    [classes],
  );

  // 已选但缺少固定星期/节次的课程（如专业实习、生产实习、科研训练、集中实践等不走本科教务教室排课的预排课）
  const unscheduledClasses = useMemo(
    () => classes.filter((c) => isUnscheduledCourse(c)),
    [classes],
  );

  // 计算每一周有多少节课，用于在周次条上显示小圆点
  const weekActivity = useMemo(() => {
    const counts = new Array(21).fill(0) as number[];
    for (const c of classes) {
      for (const s of c.sessions) {
        for (const w of s.weeks) {
          if (w >= 1 && w <= 20) counts[w]++;
        }
      }
    }
    return counts;
  }, [classes]);

  // 鼠标悬停预览时，找出与 hoverClass 冲突的当前已选教学班
  const hoverConflictingIds = useMemo(() => {
    const ids = new Set<string>();
    if (!hoverClass) return ids;
    for (const c of classes) {
      if (c.teachingClassId === hoverClass.teachingClassId) continue;
      if (c.courseKey === hoverClass.courseKey) continue; // 同门换班不标红冲突
      for (const sa of c.sessions) {
        for (const sb of hoverClass.sessions) {
          if (checkSessionOverlap(sa, sb)) {
            ids.add(c.teachingClassId);
          }
        }
      }
    }
    return ids;
  }, [classes, hoverClass]);

  // 1) 基础周课表布局（仅依赖已选课程与视图周次，悬停预览期间零重算）
  const baseBlocksByDay = useMemo(() => {
    const result = new Map<number, RenderBlock[]>();

    for (let day = 1; day <= dayCount; day++) {
      const rawItems: Array<{
        key: string;
        cls: CourseClass;
        startPeriod: number;
        endPeriod: number;
        weeks: number[];
        weekText: string;
        location: string;
        isGhost: boolean;
      }> = [];

      for (const cls of classes) {
        for (let idx = 0; idx < cls.sessions.length; idx++) {
          const s = cls.sessions[idx];
          if (s.dayOfWeek !== day) continue;
          if (selectedWeek !== 'all' && !s.weeks.includes(selectedWeek)) continue;
          rawItems.push({
            key: `${cls.teachingClassId}-${idx}`,
            cls,
            startPeriod: s.startPeriod,
            endPeriod: s.endPeriod,
            weeks: s.weeks,
            weekText: s.weekText,
            location: s.location,
            isGhost: false,
          });
        }
      }

      const tempPlaced = layoutDayScheduleBlocks(rawItems);
      const laidOut: RenderBlock[] = tempPlaced.map((item) => {
        const isConflicted = analysis.conflicts.some(
          (cf) =>
            (cf.classAId === item.cls.teachingClassId ||
              cf.classBId === item.cls.teachingClassId) &&
            cf.dayOfWeek === day &&
            (selectedWeek === 'all' || cf.overlapWeeks.includes(selectedWeek)) &&
            cf.overlapPeriods.some((p) => p >= item.startPeriod && p <= item.endPeriod),
        );
        const sharesSlotWithOtherReal = tempPlaced.some(
          (o) =>
            o.key !== item.key &&
            !(o.endPeriod < item.startPeriod || o.startPeriod > item.endPeriod),
        );
        return {
          ...item,
          dayOfWeek: day,
          isConflicted,
          isNonOverlappingShare: sharesSlotWithOtherReal && !isConflicted,
        };
      });

      result.set(day, laidOut);
    }

    return result;
  }, [classes, dayCount, selectedWeek, analysis.conflicts]);

  // 2) 悬停预览增量叠加：仅重排 hoverClass 实际涉及的 1~2 天，其余日期直接复用 baseBlocksByDay 缓存引用
  const blocksByDay = useMemo(() => {
    if (!hoverClass) return baseBlocksByDay;
    const isHoverAlreadySelected = classes.some(
      (c) => c.teachingClassId === hoverClass.teachingClassId,
    );
    if (isHoverAlreadySelected) return baseBlocksByDay;

    const affectedDays = new Set<number>();
    for (const s of hoverClass.sessions) {
      if (s.dayOfWeek < 1 || s.dayOfWeek > dayCount) continue;
      if (selectedWeek !== 'all' && !s.weeks.includes(selectedWeek)) continue;
      affectedDays.add(s.dayOfWeek);
    }
    if (affectedDays.size === 0) return baseBlocksByDay;

    const result = new Map(baseBlocksByDay);

    for (const day of affectedDays) {
      const rawItems: Array<{
        key: string;
        cls: CourseClass;
        startPeriod: number;
        endPeriod: number;
        weeks: number[];
        weekText: string;
        location: string;
        isGhost: boolean;
      }> = [];

      for (const cls of classes) {
        for (let idx = 0; idx < cls.sessions.length; idx++) {
          const s = cls.sessions[idx];
          if (s.dayOfWeek !== day) continue;
          if (selectedWeek !== 'all' && !s.weeks.includes(selectedWeek)) continue;
          rawItems.push({
            key: `${cls.teachingClassId}-${idx}`,
            cls,
            startPeriod: s.startPeriod,
            endPeriod: s.endPeriod,
            weeks: s.weeks,
            weekText: s.weekText,
            location: s.location,
            isGhost: false,
          });
        }
      }

      for (let idx = 0; idx < hoverClass.sessions.length; idx++) {
        const s = hoverClass.sessions[idx];
        if (s.dayOfWeek !== day) continue;
        if (selectedWeek !== 'all' && !s.weeks.includes(selectedWeek)) continue;
        rawItems.push({
          key: `ghost-${hoverClass.teachingClassId}-${idx}`,
          cls: hoverClass,
          startPeriod: s.startPeriod,
          endPeriod: s.endPeriod,
          weeks: s.weeks,
          weekText: s.weekText,
          location: s.location,
          isGhost: true,
        });
      }

      const tempPlaced = layoutDayScheduleBlocks(rawItems);
      const laidOut: RenderBlock[] = tempPlaced.map((item) => {
        const effectiveWeeks = selectedWeek === 'all' ? item.weeks : [selectedWeek];
        let isConflicted = false;
        if (!item.isGhost) {
          const hasRealSessionConflict = analysis.conflicts.some(
            (cf) =>
              (cf.classAId === item.cls.teachingClassId ||
                cf.classBId === item.cls.teachingClassId) &&
              cf.dayOfWeek === day &&
              (selectedWeek === 'all' || cf.overlapWeeks.includes(selectedWeek)) &&
              cf.overlapPeriods.some((p) => p >= item.startPeriod && p <= item.endPeriod),
          );
          const hasHoverSessionConflict =
            hoverConflictingIds.has(item.cls.teachingClassId) &&
            hoverClass.sessions.some((hs) =>
              Boolean(
                checkSessionOverlap(
                  {
                    dayOfWeek: day,
                    startPeriod: item.startPeriod,
                    endPeriod: item.endPeriod,
                    weeks: effectiveWeeks,
                    weekText: item.weekText,
                    location: item.location,
                  },
                  hs,
                ),
              ),
            );
          isConflicted = hasRealSessionConflict || hasHoverSessionConflict;
        } else {
          isConflicted = classes.some(
            (c) =>
              c.teachingClassId !== item.cls.teachingClassId &&
              c.courseKey !== item.cls.courseKey &&
              c.sessions.some((cs) =>
                Boolean(
                  checkSessionOverlap(
                    {
                      dayOfWeek: day,
                      startPeriod: item.startPeriod,
                      endPeriod: item.endPeriod,
                      weeks: effectiveWeeks,
                      weekText: item.weekText,
                      location: item.location,
                    },
                    cs,
                  ),
                ),
              ),
          );
        }

        const sharesSlotWithOtherReal =
          !item.isGhost &&
          tempPlaced.some(
            (o) =>
              !o.isGhost &&
              o.key !== item.key &&
              !(o.endPeriod < item.startPeriod || o.startPeriod > item.endPeriod),
          );

        return {
          ...item,
          dayOfWeek: day,
          isConflicted,
          isNonOverlappingShare: sharesSlotWithOtherReal && !isConflicted,
        };
      });

      result.set(day, laidOut);
    }

    return result;
  }, [baseBlocksByDay, classes, hoverClass, dayCount, selectedWeek, analysis.conflicts, hoverConflictingIds]);

  const conflictCount = analysis.conflicts.length;
  const crossCampusCount = analysis.crossCampusWarnings.length;

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#F6F8FB]">
      {/* 课表顶部控制栏 */}
      <div className="px-4 py-2.5 bg-white border-b border-slate-200/80 flex items-center justify-between gap-3 flex-wrap shrink-0">
        {/* 周次切换器 */}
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
              onChange={(e) =>
                onSelectWeek(e.target.value ? Number(e.target.value) : 'all')
              }
              className="bg-transparent text-xs font-semibold text-slate-700 px-1.5 py-0.5 outline-none cursor-pointer tabular-nums"
            >
              <option value="">单周查看...</option>
              {Array.from({ length: 20 }, (_, i) => i + 1).map((w) => (
                <option key={w} value={w}>
                  第 {w} 周 ({weekActivity[w]}节次)
                </option>
              ))}
            </select>
            <button
              onClick={() =>
                onSelectWeek(selectedWeek === 'all' ? 1 : Math.min(20, selectedWeek + 1))
              }
              className="p-1 text-slate-500 hover:text-slate-900 rounded cursor-pointer"
              title="下一周"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* 快捷周次圆点 (1-16周) */}
          <div className="hidden xl:flex items-center gap-0.5 ml-1">
            {Array.from({ length: 16 }, (_, i) => i + 1).map((w) => {
              const active = selectedWeek === w;
              const hasClass = weekActivity[w] > 0;
              return (
                <button
                  key={w}
                  onClick={() => onSelectWeek(active ? 'all' : w)}
                  className={`w-6 h-6 rounded-md text-[11px] font-medium tabular-nums transition cursor-pointer ${
                    active
                      ? 'bg-blue-600 text-white font-bold shadow-2xs'
                      : hasClass
                        ? 'bg-blue-50/80 text-blue-700 hover:bg-blue-100'
                        : 'text-slate-400 hover:bg-slate-100'
                  }`}
                  title={`第 ${w} 周`}
                >
                  {w}
                </button>
              );
            })}
          </div>
        </div>

        {/* 右侧：作息切换 + 周末开关 + 学分与导出 */}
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
              unscheduledClasses.length > 0
                ? `共 ${analysis.creditSummary.courseCount} 门已排课（含 ${unscheduledClasses.length} 门未排固定节次/实践实习课，已在课表上方列出）`
                : undefined
            }
          >
            <span>{analysis.creditSummary.courseCount} 门</span>
            {unscheduledClasses.length > 0 && (
              <span className="text-[10.5px] font-medium text-teal-700 bg-teal-50 border border-teal-200 px-1.5 py-0.2 rounded">
                含{unscheduledClasses.length}门未排节次
              </span>
            )}
            <span className="text-slate-300">|</span>
            <span className="text-blue-700">{analysis.creditSummary.total} 学分</span>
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

      {/* 冲突 / 跨校区实时预警条 */}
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
              onClick={() => setAlertExpanded((v) => !v)}
              className="text-[11px] font-semibold underline underline-offset-2 cursor-pointer"
            >
              {alertExpanded ? '收起详情' : '查看详情'}
            </button>
          </div>

          {alertExpanded && (
            <div className="mt-2 space-y-1 text-[11px]">
              {analysis.conflicts.map((cf, i) => (
                <div key={`cf-${i}`} className="flex items-center gap-1.5 text-rose-700">
                  <span className="font-semibold">[时间冲突]</span>
                  <span>
                    《{cf.classAName}》与《{cf.classBName}》在 {dayLabel(cf.dayOfWeek)} 第
                    {cf.overlapPeriods[0]}-{cf.overlapPeriods[cf.overlapPeriods.length - 1]}节（
                    {formatWeeks(cf.overlapWeeks)}）重叠
                  </span>
                </div>
              ))}
              {analysis.crossCampusWarnings.map((cw, i) => (
                <div key={`cw-${i}`} className="flex items-center gap-1.5 text-amber-800">
                  <span className="font-semibold">
                    [{cw.severity === 'high' ? '高危赶课' : '跨校区提醒'}]
                  </span>
                  <span>
                    {dayLabel(cw.dayOfWeek)}（{formatWeeks(cw.overlapWeeks)}）：《{cw.classAName}
                    》({cw.campusA}) 与《{cw.classBName}》({cw.campusB}) 节次紧邻
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 未排固定节次 / 实践实习类预排课展示条（解决专业实习等不走教务排课的已选课在课表不可见的问题） */}
      {unscheduledClasses.length > 0 && (
        <div className="px-4 py-2 bg-teal-50/85 border-b border-teal-200/80 shrink-0">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-teal-900">
              <Briefcase className="w-3.5 h-3.5 text-teal-600 shrink-0" />
              <span>未排固定节次 / 实践实习课程（{unscheduledClasses.length} 门）</span>
              <span className="text-[11px] font-normal text-teal-700 hidden sm:inline">
                · 不走教务教室排课或暂未定节次，不占用下方周课表网格，点击可查看详情或手动补录时间
              </span>
            </div>
          </div>

          <div className="mt-1.5 flex items-center gap-2 flex-wrap">
            {unscheduledClasses.map((cls) => {
              const meta = COURSE_POOL_META[cls.classType];
              const selMeta = selectionMetaMap.get(cls.teachingClassId);
              const isPractice = isPracticeOrInternshipCourse(cls);
              const timeHint =
                cls.classTime && cls.classTime !== '时间待定'
                  ? cls.classTime
                  : isPractice
                    ? '实习/实践 · 不走教务排课'
                    : '时间待定';
              return (
                <div
                  key={cls.teachingClassId}
                  onClick={() => onClickCourseBlock(cls)}
                  className="inline-flex items-center gap-1.5 pl-2 pr-1.5 py-1 rounded-lg bg-white border border-teal-200/90 hover:border-teal-400 shadow-2xs transition cursor-pointer text-[11.5px] max-w-full"
                  title={`${cls.courseName}（${cls.credit}学分 · ${timeHint}）— 点击查看详情或补录上课时间`}
                >
                  <span
                    className="w-1.5 h-4 rounded-full shrink-0"
                    style={{ backgroundColor: meta.color }}
                  />
                  <span className="font-semibold text-slate-900 truncate max-w-[160px]">
                    {cls.courseName}
                  </span>
                  <span className="text-[10.5px] text-slate-500 tabular-nums shrink-0">
                    {cls.credit}分
                  </span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200/70 truncate max-w-[160px]">
                    {timeHint}
                  </span>
                  {selMeta?.locked && (
                    <Lock className="w-3 h-3 text-amber-600 shrink-0" />
                  )}
                  {onEditCourseSchedule && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onEditCourseSchedule(cls);
                      }}
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[10px] font-semibold transition cursor-pointer shrink-0"
                      title="手动补录该课程的上课时间，以便显示在周课表网格中"
                    >
                      <CalendarPlus className="w-3 h-3" />
                      <span>补录时间</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 主体周课表网格 */}
      <div className="flex-1 overflow-auto p-3">
        <div className="min-w-[640px] bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
          {/* 星期表头 */}
          <div
            className="grid border-b border-slate-200 bg-slate-50/90 sticky top-0 z-10"
            style={{
              gridTemplateColumns: `72px repeat(${dayCount}, minmax(0, 1fr))`,
            }}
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
                  <span className="text-[10px] font-normal text-slate-400">
                    W{selectedWeek}
                  </span>
                )}
              </div>
            ))}
          </div>

          {/* 节次轴 + 每天课程层 */}
          <div
            className="grid relative"
            style={{
              gridTemplateColumns: `72px repeat(${dayCount}, minmax(0, 1fr))`,
              height: `${11 * ROW_HEIGHT}px`,
            }}
          >
            {/* 左侧时间轴 */}
            <div className="border-r border-slate-200/80 bg-slate-50/40">
              {bell.map((pt, idx) => (
                <div
                  key={pt.period}
                  style={{ height: `${ROW_HEIGHT}px` }}
                  className={`flex flex-col items-center justify-center px-1 border-b last:border-b-0 ${
                    idx === 3 || idx === 7
                      ? 'border-b-2 border-slate-300/80'
                      : 'border-slate-100'
                  }`}
                >
                  <span className="text-xs font-bold text-slate-700 tabular-nums">
                    {pt.period}
                  </span>
                  <span className="text-[10px] text-slate-400 tabular-nums leading-tight">
                    {pt.start}
                  </span>
                  <span className="text-[10px] text-slate-300 tabular-nums leading-tight">
                    {pt.end}
                  </span>
                </div>
              ))}
            </div>

            {/* 每天的列 */}
            {Array.from({ length: dayCount }, (_, i) => i + 1).map((day) => {
              const dayBlocks = blocksByDay.get(day) ?? [];

              return (
                <div
                  key={day}
                  className="relative border-r last:border-r-0 border-slate-200/70"
                >
                  {/* 底层可点击空位格 */}
                  {bell.map((pt, idx) => {
                    const isActiveSlot =
                      activeSlotFilter?.dayOfWeek === day &&
                      activeSlotFilter?.period === pt.period;
                    return (
                      <div
                        key={pt.period}
                        style={{ height: `${ROW_HEIGHT}px` }}
                        onClick={() => onClickEmptySlot(day, pt.period)}
                        className={`group border-b last:border-b-0 transition cursor-pointer relative ${
                          idx === 3 || idx === 7
                            ? 'border-b-2 border-slate-200/90'
                            : 'border-slate-100'
                        } ${
                          isActiveSlot
                            ? 'bg-indigo-50/90 ring-1 ring-inset ring-indigo-300'
                            : 'hover:bg-blue-50/40'
                        }`}
                        title={`点击查找 ${dayLabel(day)} 第${pt.period}节 可选课程`}
                      >
                        <span className="opacity-0 group-hover:opacity-100 absolute inset-0 flex items-center justify-center text-[10px] font-medium text-blue-500/80 pointer-events-none select-none transition">
                          + 找此空位课
                        </span>
                      </div>
                    );
                  })}

                  {/* 课程卡片叠加层 */}
                  {dayBlocks.map((block) => {
                    const meta = COURSE_POOL_META[block.cls.classType];
                    const nature = resolveCourseNature(block.cls);
                    const natureMeta = COURSE_NATURE_META[nature];
                    const selMeta = selectionMetaMap.get(block.cls.teachingClassId);
                    const topPx = (block.startPeriod - 1) * ROW_HEIGHT + 2;
                    const heightPx =
                      (block.endPeriod - block.startPeriod + 1) * ROW_HEIGHT - 4;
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
                          backgroundColor: block.isConflicted
                            ? '#FEF2F2'
                            : meta.bgLight,
                          borderColor: block.isConflicted
                            ? '#EF4444'
                            : meta.borderLight,
                        }}
                        className={`absolute rounded-lg border overflow-hidden transition-all select-none ${
                          block.isGhost
                            ? 'z-20 pointer-events-none border-dashed border-2 animate-ghost shadow-md'
                            : 'z-10 cursor-pointer hover:shadow-md hover:z-20 hover:brightness-[0.98]'
                        } ${block.isConflicted && !block.isGhost ? 'ring-1 ring-rose-400' : ''}`}
                      >
                        {/* 左侧分类色带 */}
                        <div
                          className="absolute left-0 top-0 bottom-0 w-1"
                          style={{
                            backgroundColor: block.isConflicted ? '#DC2626' : meta.color,
                          }}
                        />

                        <div className="pl-2 pr-1.5 py-1 h-full flex flex-col justify-between overflow-hidden">
                          <div className="min-h-0">
                            <div className="flex items-start justify-between gap-1">
                              <div
                                className="text-[11.5px] font-bold leading-tight line-clamp-2"
                                style={{
                                  color: block.isConflicted ? '#991B1B' : meta.textDark,
                                }}
                              >
                                {block.cls.courseName}
                              </div>
                              {selMeta?.locked && !block.isGhost && (
                                <Lock className="w-2.5 h-2.5 text-amber-600 shrink-0 mt-0.5" />
                              )}
                            </div>

                            {heightPx >= 72 && (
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

        {/* 底部交互提示 + 分类图例 */}
        <div className="mt-2.5 px-1 flex items-center justify-between gap-3 flex-wrap text-[11px] text-slate-500">
          <div className="flex items-center gap-3 flex-wrap">
            {Object.values(COURSE_POOL_META).map((meta) => (
              <span key={meta.code} className="inline-flex items-center gap-1">
                <span
                  className="w-2.5 h-2.5 rounded-xs"
                  style={{ backgroundColor: meta.color }}
                />
                <span>{meta.label}</span>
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
