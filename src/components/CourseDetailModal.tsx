import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Bookmark,
  BookmarkCheck,
  Briefcase,
  Building2,
  CalendarPlus,
  Check,
  Clock,
  Flag,
  GraduationCap,
  Lock,
  MapPin,
  Plus,
  RefreshCw,
  RotateCcw,
  Tag,
  Trash2,
  Unlock,
  User,
  Users,
  X,
} from 'lucide-react';
import {
  COURSE_NATURE_META,
  COURSE_POOL_META,
  type CourseClass,
  type CourseNature,
  type CoursePoolType,
  type PlanSelection,
  type ScheduleOverride,
  type TeachingSession,
} from '@shared/types';
import {
  isPracticeOrInternshipCourse,
  resolveCourseNature,
} from '@shared/courseClassification';
import { PLAN_SCOPE_META } from '@shared/programPlan';
import { evaluateCandidateAgainstPlan } from '@shared/conflictEngine';
import {
  DAY_LABELS,
  dayLabel,
  formatLocationsSummary,
  formatWeeks,
  mergeAndSortSessions,
  parseWeekString,
} from '@shared/scheduleParser';

interface CourseDetailModalProps {
  course: CourseClass | null;
  allCourses: CourseClass[];
  selectedClasses: CourseClass[];
  selectionMeta: PlanSelection | undefined;
  inTrainingPlan: boolean;
  isLiveConnected: boolean;
  isRemovableCrossCourse?: boolean;
  manualNatureOverride?: CourseNature;
  manualPoolOverride?: CoursePoolType;
  manualScheduleOverride?: ScheduleOverride;
  initialEditingSchedule?: boolean;
  onClose: () => void;
  onToggleClass: (cls: CourseClass) => void;
  onToggleLock: (teachingClassId: string) => void;
  onSetVolunteerRank: (teachingClassId: string, rank: string) => void;
  onToggleTrainingPlan: (cls: CourseClass) => void;
  onSetCourseNature: (courseKey: string, nature: CourseNature | null) => void;
  onSetCoursePool: (
    teachingClassIds: string[],
    courseKey: string,
    pool: CoursePoolType | null,
  ) => void;
  onSetCourseSchedule?: (
    teachingClassId: string,
    override: ScheduleOverride | null,
  ) => void;
  onDeleteManualCourse?: (teachingClassId: string) => void;
  onDeleteCrossCourse?: (teachingClassId: string) => void;
  onRefreshCapacity: (teachingClassId: string) => Promise<void>;
}

interface DraftScheduleSlot {
  dayOfWeek: number;
  startPeriod: number;
  endPeriod: number;
  weekStr: string;
  location: string;
}

const EDITABLE_POOLS: CoursePoolType[] = ['TJKC', 'FANKC', 'FAWKC', 'XGXK', 'TYKC'];

const EDITABLE_NATURES: CourseNature[] = [
  'major_required',
  'major_elective',
  'general_core',
  'general_elective',
  'public_required',
  'cross_elective',
];

export function CourseDetailModal({
  course,
  allCourses,
  selectedClasses,
  selectionMeta,
  inTrainingPlan,
  isLiveConnected,
  isRemovableCrossCourse = false,
  manualNatureOverride,
  manualPoolOverride,
  manualScheduleOverride,
  initialEditingSchedule = false,
  onClose,
  onToggleClass,
  onToggleLock,
  onSetVolunteerRank,
  onToggleTrainingPlan,
  onSetCourseNature,
  onSetCoursePool,
  onSetCourseSchedule,
  onDeleteManualCourse,
  onDeleteCrossCourse,
  onRefreshCapacity,
}: CourseDetailModalProps) {
  const [refreshing, setRefreshing] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState(initialEditingSchedule);
  const [draftSlots, setDraftSlots] = useState<DraftScheduleSlot[]>(() => {
    const base = manualScheduleOverride?.sessions ?? course?.sessions ?? [];
    if (base.length > 0) {
      return base.map((s) => ({
        dayOfWeek: s.dayOfWeek,
        startPeriod: s.startPeriod,
        endPeriod: s.endPeriod,
        weekStr: s.weekText || formatWeeks(s.weeks),
        location: s.location || '',
      }));
    }
    return [
      {
        dayOfWeek: 1,
        startPeriod: 1,
        endPeriod: 2,
        weekStr:
          course?.classTime && /\d/.test(course.classTime) && course.classTime.includes('周')
            ? course.classTime
            : '1-16周',
        location: course?.teachingPlace || '',
      },
    ];
  });

  useEffect(() => {
    setEditingSchedule(initialEditingSchedule);
    const base = manualScheduleOverride?.sessions ?? course?.sessions ?? [];
    if (base.length > 0) {
      setDraftSlots(
        base.map((s) => ({
          dayOfWeek: s.dayOfWeek,
          startPeriod: s.startPeriod,
          endPeriod: s.endPeriod,
          weekStr: s.weekText || formatWeeks(s.weeks),
          location: s.location || '',
        })),
      );
    } else {
      setDraftSlots([
        {
          dayOfWeek: 1,
          startPeriod: 1,
          endPeriod: 2,
          weekStr:
            course?.classTime && /\d/.test(course.classTime) && course.classTime.includes('周')
              ? course.classTime
              : '1-16周',
          location: course?.teachingPlace || '',
        },
      ]);
    }
  }, [course?.teachingClassId, initialEditingSchedule, manualScheduleOverride]);

  if (!course) return null;

  const isPractice = isPracticeOrInternshipCourse(course);

  const handleSaveManualSchedule = () => {
    if (!onSetCourseSchedule) return;
    const built: TeachingSession[] = [];
    for (const slot of draftSlots) {
      const startP = Math.max(1, Math.min(11, Math.floor(slot.startPeriod)));
      const endP = Math.max(startP, Math.min(11, Math.floor(slot.endPeriod)));
      const weeks = parseWeekString(slot.weekStr);
      built.push({
        dayOfWeek: Math.max(1, Math.min(7, Math.floor(slot.dayOfWeek))),
        startPeriod: startP,
        endPeriod: endP,
        weeks,
        weekText: formatWeeks(weeks),
        location: slot.location.trim(),
      });
    }
    const merged = mergeAndSortSessions(built);
    if (merged.length === 0) return;
    onSetCourseSchedule(course.teachingClassId, {
      sessions: merged,
      teachingPlace: formatLocationsSummary(merged),
    });
    setEditingSchedule(false);
  };

  const meta = COURSE_POOL_META[course.classType];
  const resolvedNature = resolveCourseNature(course);
  const natureMeta = COURSE_NATURE_META[resolvedNature];
  const isSelected = Boolean(selectionMeta);
  const siblings = allCourses.filter((c) => c.courseKey === course.courseKey);

  // 同门课中与当前班处于同一归属池的兄弟教学班（便于一键整门归为方案内跨选/跨专业跨选，同时不误改主修推荐班）
  const samePoolSiblingIds = siblings
    .filter((s) => s.classType === course.classType)
    .map((s) => s.teachingClassId);
  const poolEditTargets =
    course.classType === 'FANKC' || course.classType === 'FAWKC'
      ? samePoolSiblingIds
      : [course.teachingClassId];

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshCapacity(course.teachingClassId);
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden max-h-[88vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏 */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span
                className="text-[11px] font-semibold px-2 py-0.5 rounded"
                style={{
                  backgroundColor: natureMeta.bgLight,
                  color: natureMeta.textDark,
                  border: `1px solid ${natureMeta.borderLight}`,
                }}
              >
                {natureMeta.label}
              </span>
              <span
                className="text-[11px] font-medium px-2 py-0.5 rounded"
                style={{
                  backgroundColor: meta.bgLight,
                  color: meta.textDark,
                  border: `1px solid ${meta.borderLight}`,
                }}
              >
                {meta.label}
              </span>
              {course.dataSource === 'jwxt' && course.classType !== 'TYKC' && (
                <span className="text-[10.5px] font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                  教务全校课表
                </span>
              )}
              <span className="text-xs font-semibold text-slate-600 tabular-nums">
                {course.credit} 学分
              </span>
              {course.courseNumber && (
                <span className="text-xs font-mono text-slate-400">
                  {course.courseNumber}
                  {course.sectionNumber ? `-${course.sectionNumber}` : ''}
                </span>
              )}
            </div>
            <h2 className="text-lg font-bold text-slate-900 mt-1">{course.courseName}</h2>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 内容区 */}
        <div className="p-5 overflow-y-auto space-y-4">
          {/* 基本信息网格 */}
          <div className="grid grid-cols-2 gap-3 text-xs bg-slate-50 rounded-xl p-3.5 border border-slate-100">
            <div className="flex items-center gap-2 text-slate-700">
              <User className="w-4 h-4 text-slate-400 shrink-0" />
              <div>
                <div className="text-[10.5px] text-slate-400">授课教师</div>
                <div className="font-semibold">{course.teacherName || '待定'}</div>
              </div>
            </div>
            <div className="flex items-center gap-2 text-slate-700">
              <Building2 className="w-4 h-4 text-slate-400 shrink-0" />
              <div>
                <div className="text-[10.5px] text-slate-400">校区 / 开课学院</div>
                <div className="font-semibold truncate">
                  {course.campusName || course.campus}
                  {course.departmentName ? ` · ${course.departmentName}` : ''}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 text-slate-700">
              <MapPin className="w-4 h-4 text-slate-400 shrink-0" />
              <div className="min-w-0">
                <div className="text-[10.5px] text-slate-400">教学班号</div>
                <div className="font-mono text-[11px] font-medium truncate">
                  {course.teachingClassId}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 text-slate-700">
              <Clock className="w-4 h-4 text-slate-400 shrink-0" />
              <div className="flex items-center gap-2">
                <div>
                  <div className="text-[10.5px] text-slate-400">容量与选课热度</div>
                  <div className="font-semibold tabular-nums">
                    {typeof course.capacity === 'number' && course.capacity > 0
                      ? `${course.selectedCount ?? 0} / ${course.capacity}`
                      : '暂无容量数据'}
                    {typeof course.firstVolunteerCount === 'number'
                      ? `（一志愿 ${course.firstVolunteerCount}）`
                      : ''}
                  </div>
                </div>
                {isLiveConnected && course.classType !== 'MANUAL' && course.dataSource !== 'jwxt' && (
                  <button
                    onClick={handleRefresh}
                    className="p-1 rounded-md text-blue-600 hover:bg-blue-50 cursor-pointer"
                    title="实时刷新该教学班最新容量"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                  </button>
                )}
              </div>
            </div>
            {course.classGroup && (
              <div className="col-span-2 flex items-center gap-2 text-slate-700 pt-1 border-t border-slate-200/70">
                <Users className="w-4 h-4 text-slate-400 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[10.5px] text-slate-400">面向行政班 / 归属专业</div>
                  <div className="font-medium truncate">{course.classGroup}</div>
                </div>
              </div>
            )}
            {(course.planScope || course.planTermLabel || course.planGroupName) && (
              <div className="col-span-2 flex items-center gap-2 text-emerald-900 pt-1 border-t border-slate-200/70">
                <GraduationCap className="w-4 h-4 text-emerald-600 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[10.5px] text-emerald-700">专业培养方案归属</div>
                  <div className="font-medium flex items-center gap-1.5 flex-wrap">
                    {course.planScope && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10.5px] font-semibold">
                        {PLAN_SCOPE_META[course.planScope].label}
                      </span>
                    )}
                    {course.planTermLabel && (
                      <span className="text-slate-700">计划修读：{course.planTermLabel}</span>
                    )}
                    {course.planGroupName && (
                      <span className="text-slate-500">· 模块：{course.planGroupName}</span>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 选课归属池核对与手动切换（清晰区分 方案内跨选 vs 跨专业跨选） */}
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700">
                <ArrowRightLeft className="w-3.5 h-3.5 text-slate-500" />
                <span>
                  选课归属（区分方案内跨选 / 跨专业跨选
                  {poolEditTargets.length > 1 ? ` · 同组 ${poolEditTargets.length} 个班同步` : ''}）
                </span>
              </span>
              {manualPoolOverride && (
                <span className="text-[10.5px] text-slate-500">已手动校正归属</span>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {EDITABLE_POOLS.map((pl) => {
                const pm = COURSE_POOL_META[pl];
                const active = course.classType === pl;
                return (
                  <button
                    key={pl}
                    type="button"
                    onClick={() => onSetCoursePool(poolEditTargets, course.courseKey, pl)}
                    style={
                      active
                        ? { backgroundColor: pm.color, color: '#FFFFFF', borderColor: pm.color }
                        : {
                            backgroundColor: pm.bgLight,
                            color: pm.textDark,
                            borderColor: pm.borderLight,
                          }
                    }
                    className="px-2 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer hover:brightness-95"
                  >
                    {pm.label}
                  </button>
                );
              })}
              {manualPoolOverride && (
                <button
                  type="button"
                  onClick={() => onSetCoursePool(poolEditTargets, course.courseKey, null)}
                  className="px-2 py-1 rounded-lg text-[11px] font-medium text-slate-500 bg-white border border-slate-200 hover:bg-slate-100 cursor-pointer"
                >
                  恢复默认
                </button>
              )}
            </div>
          </div>

          {/* 课程细分性质核对与手动标注（解决接口未提供细分性质或需按本专业培养方案校正的问题） */}
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700">
                <Tag className="w-3.5 h-3.5 text-slate-500" />
                <span>课程性质细分（同门课所有班同步生效）</span>
              </span>
              <span className="text-[10.5px] text-slate-500">
                原始标注：{course.rawNatureLabel || course.courseTypeName || '系统未提供'}
                {manualNatureOverride ? ' · 已手动校正' : ''}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {EDITABLE_NATURES.map((nat) => {
                const nm = COURSE_NATURE_META[nat];
                const active = resolvedNature === nat;
                return (
                  <button
                    key={nat}
                    type="button"
                    onClick={() => onSetCourseNature(course.courseKey, nat)}
                    style={
                      active
                        ? { backgroundColor: nm.color, color: '#FFFFFF', borderColor: nm.color }
                        : {
                            backgroundColor: nm.bgLight,
                            color: nm.textDark,
                            borderColor: nm.borderLight,
                          }
                    }
                    className="px-2 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer hover:brightness-95"
                  >
                    {nm.label}
                  </button>
                );
              })}
              {manualNatureOverride && (
                <button
                  type="button"
                  onClick={() => onSetCourseNature(course.courseKey, null)}
                  className="px-2 py-1 rounded-lg text-[11px] font-medium text-slate-500 bg-white border border-slate-200 hover:bg-slate-100 cursor-pointer"
                >
                  恢复默认
                </button>
              )}
            </div>
          </div>

          {/* 详细时间表（支持为专业实习等无排课节次课程手动补录时间，持久化且重同步不丢失） */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-bold text-slate-700">上课时间与地点</span>
                {manualScheduleOverride && (
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200">
                    已手动补录
                  </span>
                )}
              </div>
              {onSetCourseSchedule && (
                <div className="flex items-center gap-1.5">
                  {manualScheduleOverride && (
                    <button
                      type="button"
                      onClick={() => {
                        onSetCourseSchedule(course.teachingClassId, null);
                        setEditingSchedule(false);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 transition cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>恢复原始时间</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setEditingSchedule((v) => !v)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 transition cursor-pointer"
                  >
                    <CalendarPlus className="w-3 h-3" />
                    <span>
                      {editingSchedule
                        ? '收起编辑'
                        : course.sessions.length === 0
                          ? '手动补录时间'
                          : '调整本地时间'}
                    </span>
                  </button>
                </div>
              )}
            </div>

            {course.sessions.length === 0 ? (
              <div className="p-3 rounded-xl bg-teal-50/80 border border-teal-200/80 text-xs text-teal-900 space-y-1.5">
                <div className="flex items-center gap-1.5 font-semibold">
                  <Briefcase className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                  <span>
                    {isPractice
                      ? '实习 / 实践类预排课（不走本科教务教室排课）'
                      : '暂无固定星期/节次数据'}
                  </span>
                </div>
                <p className="text-[11px] text-teal-800/90 leading-relaxed">
                  {isPractice
                    ? '此类课程通常由学院或实践教学中心单独安排，不会进入本科教务系统的教室课表，因此在已选课程中存在但默认不占周课表节次格。我们已将其置顶展示在课表上方的「未排固定节次 / 实践实习」栏中，且默认不产生时间冲突；若学院已公布具体时间，也可点击上方「手动补录时间」将其排入周课表。'
                    : '选课/教务系统暂未公布该教学班的固定星期与节次，已在周课表顶部「未排固定节次」栏展示。你也可以点击上方「手动补录时间」自行标注占位。'}
                </p>
                {course.classTime && course.classTime !== '时间待定' && (
                  <p className="text-[11px] font-medium text-teal-900">
                    系统原始说明：{course.classTime}
                    {course.teachingPlace ? ` · ${course.teachingPlace}` : ''}
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-1.5">
                {course.sessions.map((s, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-white border border-slate-200 text-xs"
                  >
                    <span className="font-semibold text-slate-800">
                      {dayLabel(s.dayOfWeek)} 第{s.startPeriod}-{s.endPeriod}节
                    </span>
                    <span className="text-blue-700 bg-blue-50 px-2 py-0.5 rounded font-medium">
                      {s.weekText}
                    </span>
                    <span className="text-slate-600 truncate max-w-[180px]">
                      {s.location || '教室待定'}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {editingSchedule && onSetCourseSchedule && (
              <div className="p-3 rounded-xl bg-indigo-50/50 border border-indigo-200 space-y-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-indigo-900">
                    手动补录上课时段（仅本地生效，重同步不丢失）
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftSlots((prev) => [
                        ...prev,
                        {
                          dayOfWeek: 1,
                          startPeriod: 5,
                          endPeriod: 6,
                          weekStr: prev[0]?.weekStr || '1-16周',
                          location: prev[0]?.location || '',
                        },
                      ])
                    }
                    className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-indigo-700 hover:underline cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>加一时段</span>
                  </button>
                </div>

                <div className="space-y-1.5">
                  {draftSlots.map((slot, idx) => (
                    <div
                      key={idx}
                      className="grid grid-cols-12 gap-1.5 items-center bg-white p-2 rounded-lg border border-indigo-100"
                    >
                      <select
                        value={slot.dayOfWeek}
                        onChange={(e) =>
                          setDraftSlots((prev) =>
                            prev.map((s, i) =>
                              i === idx ? { ...s, dayOfWeek: Number(e.target.value) } : s,
                            ),
                          )
                        }
                        className="col-span-3 px-1.5 py-1 text-[11px] border border-slate-200 rounded bg-white outline-none"
                      >
                        {DAY_LABELS.map((lbl, dIdx) => (
                          <option key={dIdx} value={dIdx + 1}>
                            {lbl}
                          </option>
                        ))}
                      </select>

                      <div className="col-span-3 flex items-center gap-1">
                        <input
                          type="number"
                          min={1}
                          max={11}
                          value={slot.startPeriod}
                          onChange={(e) => {
                            const v = Math.max(1, Math.min(11, Number(e.target.value) || 1));
                            setDraftSlots((prev) =>
                              prev.map((s, i) =>
                                i === idx
                                  ? { ...s, startPeriod: v, endPeriod: Math.max(v, s.endPeriod) }
                                  : s,
                              ),
                            );
                          }}
                          className="w-full px-1 py-1 text-[11px] text-center border border-slate-200 rounded tabular-nums outline-none"
                          title="开始节次"
                        />
                        <span className="text-slate-400">-</span>
                        <input
                          type="number"
                          min={1}
                          max={11}
                          value={slot.endPeriod}
                          onChange={(e) => {
                            const v = Math.max(1, Math.min(11, Number(e.target.value) || 1));
                            setDraftSlots((prev) =>
                              prev.map((s, i) =>
                                i === idx
                                  ? { ...s, endPeriod: Math.max(s.startPeriod, v) }
                                  : s,
                              ),
                            );
                          }}
                          className="w-full px-1 py-1 text-[11px] text-center border border-slate-200 rounded tabular-nums outline-none"
                          title="结束节次"
                        />
                      </div>

                      <input
                        type="text"
                        value={slot.weekStr}
                        onChange={(e) =>
                          setDraftSlots((prev) =>
                            prev.map((s, i) =>
                              i === idx ? { ...s, weekStr: e.target.value } : s,
                            ),
                          )
                        }
                        placeholder="如 17-18周"
                        className="col-span-3 px-1.5 py-1 text-[11px] border border-slate-200 rounded outline-none"
                      />

                      <input
                        type="text"
                        value={slot.location}
                        onChange={(e) =>
                          setDraftSlots((prev) =>
                            prev.map((s, i) =>
                              i === idx ? { ...s, location: e.target.value } : s,
                            ),
                          )
                        }
                        placeholder="地点(选填)"
                        className="col-span-2 px-1.5 py-1 text-[11px] border border-slate-200 rounded outline-none"
                      />

                      <button
                        type="button"
                        disabled={draftSlots.length <= 1}
                        onClick={() =>
                          setDraftSlots((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="col-span-1 flex justify-center text-slate-400 hover:text-rose-600 disabled:opacity-30 cursor-pointer"
                        title="删除此时段"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingSchedule(false)}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveManualSchedule}
                    className="px-3 py-1 rounded-lg text-[11px] font-semibold text-white bg-indigo-600 hover:bg-indigo-700 cursor-pointer"
                  >
                    保存并排入周课表
                  </button>
                </div>
              </div>
            )}

            {course.rawSchedule && course.rawSchedule !== course.classTime && (
              <p className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200/80 rounded-lg px-3 py-1.5 break-all">
                原始排课文本：{course.rawSchedule}
              </p>
            )}
            {course.remark && (
              <p className="text-xs text-slate-500 bg-amber-50/70 border border-amber-200/70 rounded-lg px-3 py-2">
                备注：{course.remark}
              </p>
            )}
          </div>

          {/* 当前已选配置：锁定 + 预选志愿 */}
          {isSelected && (
            <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-blue-50/70 border border-blue-200/80 text-xs flex-wrap">
              <div className="flex items-center gap-2">
                <Flag className="w-3.5 h-3.5 text-blue-600" />
                <span className="font-semibold text-blue-900">预选志愿标注</span>
                <select
                  value={selectionMeta?.volunteerRank || ''}
                  onChange={(e) => onSetVolunteerRank(course.teachingClassId, e.target.value)}
                  className="bg-white border border-blue-200 rounded-md px-2 py-1 text-xs font-medium text-slate-800 outline-none cursor-pointer"
                >
                  <option value="">不标注</option>
                  <option value="1">第一志愿</option>
                  <option value="2">第二志愿</option>
                  <option value="3">第三志愿</option>
                  <option value="4">第四志愿</option>
                  <option value="5">第五志愿</option>
                  <option value="backup">捡漏备选</option>
                </select>
              </div>

              <button
                onClick={() => onToggleLock(course.teachingClassId)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-semibold border transition cursor-pointer ${
                  selectionMeta?.locked
                    ? 'bg-amber-100 text-amber-800 border-amber-300'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {selectionMeta?.locked ? (
                  <>
                    <Lock className="w-3.5 h-3.5" />
                    <span>已锁定</span>
                  </>
                ) : (
                  <>
                    <Unlock className="w-3.5 h-3.5" />
                    <span>锁定此班</span>
                  </>
                )}
              </button>
            </div>
          )}

          {/* 同门课其他平行教学班快速切换 */}
          {siblings.length > 1 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-700">
                  同门课全部教学班（共 {siblings.length} 个 · 点击一键换班）
                </span>
              </div>
              <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                {siblings.map((sib) => {
                  const sibPoolMeta = COURSE_POOL_META[sib.classType];
                  const evalRes = evaluateCandidateAgainstPlan(sib, selectedClasses, true);
                  const currentPicked = evalRes.isSelected;
                  const hasConflict = !currentPicked && evalRes.conflictsWith.length > 0;
                  return (
                    <div
                      key={sib.teachingClassId}
                      className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 text-xs ${
                        currentPicked
                          ? 'bg-blue-50 border-blue-300'
                          : hasConflict
                            ? 'bg-rose-50/40 border-rose-200'
                            : 'bg-white border-slate-200'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold text-slate-900">
                            {sib.teacherName || '待定'}
                          </span>
                          <span
                            className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded border"
                            style={{
                              backgroundColor: sibPoolMeta.bgLight,
                              color: sibPoolMeta.textDark,
                              borderColor: sibPoolMeta.borderLight,
                            }}
                          >
                            {sibPoolMeta.shortLabel}
                          </span>
                          {sib.sportName && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-50 text-cyan-700">
                              {sib.sportName}
                            </span>
                          )}
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                            {sib.campusName}
                          </span>
                          {typeof sib.capacity === 'number' && sib.capacity > 0 && (
                            <span className="text-[10px] text-slate-500 tabular-nums">
                              {sib.selectedCount ?? 0}/{sib.capacity}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-600 mt-0.5 truncate">
                          {sib.classTime}
                          {sib.teachingPlace ? ` · ${sib.teachingPlace}` : ''}
                        </div>
                        {sib.classGroup && (
                          <div className="text-[10.5px] text-slate-400 mt-0.5 truncate">
                            面向：{sib.classGroup}
                          </div>
                        )}
                        {hasConflict && (
                          <div className="text-[10.5px] text-rose-600 mt-0.5 inline-flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3" />
                            <span>与《{evalRes.conflictsWith[0].courseName}》冲突</span>
                          </div>
                        )}
                      </div>

                      {currentPicked ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-600 text-white text-[11px] font-semibold shrink-0">
                          <Check className="w-3 h-3" />
                          当前班
                        </span>
                      ) : (
                        <button
                          onClick={() => {
                            onToggleClass(sib);
                            onClose();
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200 text-[11px] font-semibold shrink-0 cursor-pointer"
                        >
                          <ArrowRightLeft className="w-3 h-3" />
                          <span>切换到此班</span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* 底部操作栏 */}
        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              onClick={() => onToggleTrainingPlan(course)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer ${
                inTrainingPlan
                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              {inTrainingPlan ? (
                <>
                  <BookmarkCheck className="w-3.5 h-3.5" />
                  <span>已在培养计划清单</span>
                </>
              ) : (
                <>
                  <Bookmark className="w-3.5 h-3.5" />
                  <span>加入培养计划清单</span>
                </>
              )}
            </button>

            {course.classType === 'MANUAL' && onDeleteManualCourse && (
              <button
                disabled={Boolean(selectionMeta?.locked)}
                onClick={() => {
                  onDeleteManualCourse(course.teachingClassId);
                  onClose();
                }}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border ${
                  selectionMeta?.locked
                    ? 'text-slate-400 bg-slate-100 border-slate-200 cursor-not-allowed'
                    : 'text-rose-700 bg-rose-50 hover:bg-rose-100 border-rose-200 cursor-pointer'
                }`}
                title={selectionMeta?.locked ? '请先解锁后再删除自定义课' : '删除此自定义课程'}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>删除自定义课</span>
              </button>
            )}

            {isRemovableCrossCourse && onDeleteCrossCourse && (
              <button
                disabled={Boolean(selectionMeta?.locked)}
                onClick={() => {
                  onDeleteCrossCourse(course.teachingClassId);
                  onClose();
                }}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border ${
                  selectionMeta?.locked
                    ? 'text-slate-400 bg-slate-100 border-slate-200 cursor-not-allowed'
                    : 'text-rose-700 bg-rose-50 hover:bg-rose-100 border-rose-200 cursor-pointer'
                }`}
                title={selectionMeta?.locked ? '请先解锁后再移出跨选候选' : '从跨选候选池移出'}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>移出跨选候选</span>
              </button>
            )}
          </div>

          <button
            disabled={Boolean(selectionMeta?.locked)}
            onClick={() => {
              onToggleClass(course);
              onClose();
            }}
            className={`px-4 py-1.5 rounded-lg text-xs font-semibold transition ${
              selectionMeta?.locked
                ? 'bg-slate-200 text-slate-400 cursor-not-allowed'
                : isSelected
                  ? 'bg-rose-600 text-white hover:bg-rose-700 cursor-pointer'
                  : 'bg-blue-600 text-white hover:bg-blue-700 cursor-pointer'
            }`}
          >
            {selectionMeta?.locked
              ? '已锁定（需先解锁）'
              : isSelected
                ? '从当前课表移除'
                : '加入当前模拟课表'}
          </button>
        </div>
      </div>
    </div>
  );
}
