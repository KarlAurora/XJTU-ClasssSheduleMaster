import { useEffect, useState } from 'react';
import {
  ArrowRightLeft,
  Bookmark,
  BookmarkCheck,
  Briefcase,
  Building2,
  CalendarPlus,
  Clock,
  Flag,
  GraduationCap,
  Lock,
  MapPin,
  RefreshCw,
  RotateCcw,
  Tag,
  Trash2,
  Unlock,
  User,
  Users,
  X,
} from 'lucide-react';
import { VOLUNTEER_RANK_OPTIONS } from '@shared/constants';
import {
  COURSE_NATURE_META,
  COURSE_POOL_META,
  type CourseClass,
  type CourseNature,
  type CoursePoolType,
  type PlanSelection,
  type ScheduleOverride,
} from '@shared/types';
import { isPracticeOrInternshipCourse, resolveCourseNature } from '@shared/courseClassification';
import { PLAN_SCOPE_META } from '@shared/programPlan';
import {
  formatDayLabel,
  formatLocationsSummary,
  formatWeeks,
  mergeAndSortSessions,
} from '@shared/scheduleParser';
import {
  buildSessionsFromDrafts,
  SessionSlotsEditor,
  type SessionSlotDraft,
} from './shared/SessionSlotsEditor';
import { SiblingClassesList } from './shared/SiblingClassesList';

const EDITABLE_POOLS: readonly CoursePoolType[] = ['TJKC', 'FANKC', 'FAWKC', 'XGXK', 'TYKC'];

const EDITABLE_NATURES: readonly CourseNature[] = [
  'major_required',
  'major_elective',
  'general_core',
  'general_elective',
  'public_required',
  'cross_elective',
];

interface CourseDetailModalProps {
  course: CourseClass;
  allCourses: CourseClass[];
  selectedClasses: CourseClass[];
  selectionMeta: PlanSelection | undefined;
  isInTrainingPlan: boolean;
  isLiveConnected: boolean;
  isRemovableCrossCourse?: boolean;
  manualNatureOverride?: CourseNature;
  manualPoolOverride?: CoursePoolType;
  manualScheduleOverride?: ScheduleOverride;
  shouldStartEditingSchedule?: boolean;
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
  onSetCourseSchedule?: (teachingClassId: string, override: ScheduleOverride | null) => void;
  onDeleteManualCourse?: (teachingClassId: string) => void;
  onDeleteCrossCourse?: (teachingClassId: string) => void;
  onRefreshCapacity: (teachingClassId: string) => Promise<void>;
}

function buildInitialDraftSlots(
  course: CourseClass,
  manualScheduleOverride?: ScheduleOverride,
): SessionSlotDraft[] {
  const baseSessions = manualScheduleOverride?.sessions ?? course.sessions;
  if (baseSessions.length > 0) {
    return baseSessions.map((session) => ({
      dayOfWeek: session.dayOfWeek,
      startPeriod: session.startPeriod,
      endPeriod: session.endPeriod,
      weekInput: session.weekText || formatWeeks(session.weeks),
      location: session.location || '',
    }));
  }
  const hasWeekHint = /\d/.test(course.classTime) && course.classTime.includes('周');
  return [
    {
      dayOfWeek: 1,
      startPeriod: 1,
      endPeriod: 2,
      weekInput: hasWeekHint ? course.classTime : '1-16周',
      location: course.teachingPlace || '',
    },
  ];
}

export function CourseDetailModal({
  course,
  allCourses,
  selectedClasses,
  selectionMeta,
  isInTrainingPlan,
  isLiveConnected,
  isRemovableCrossCourse = false,
  manualNatureOverride,
  manualPoolOverride,
  manualScheduleOverride,
  shouldStartEditingSchedule = false,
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
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isEditingSchedule, setIsEditingSchedule] = useState(shouldStartEditingSchedule);
  const [draftSlots, setDraftSlots] = useState<SessionSlotDraft[]>(() =>
    buildInitialDraftSlots(course, manualScheduleOverride),
  );

  useEffect(() => {
    setIsEditingSchedule(shouldStartEditingSchedule);
    setDraftSlots(buildInitialDraftSlots(course, manualScheduleOverride));
  }, [course.teachingClassId, shouldStartEditingSchedule, manualScheduleOverride]);

  const isPractice = isPracticeOrInternshipCourse(course);
  const poolMeta = COURSE_POOL_META[course.classType];
  const resolvedNature = resolveCourseNature(course);
  const natureMeta = COURSE_NATURE_META[resolvedNature];
  const isSelected = Boolean(selectionMeta);
  const siblings = allCourses.filter((item) => item.courseKey === course.courseKey);

  // 同门课中与当前班处于同一归属池的兄弟教学班（仅对跨选池批量调整，避免误改主修推荐班）
  const samePoolSiblingIds = siblings
    .filter((sibling) => sibling.classType === course.classType)
    .map((sibling) => sibling.teachingClassId);
  const poolEditTargets =
    course.classType === 'FANKC' || course.classType === 'FAWKC'
      ? samePoolSiblingIds
      : [course.teachingClassId];

  const handleSaveManualSchedule = () => {
    if (!onSetCourseSchedule) return;
    const merged = mergeAndSortSessions(buildSessionsFromDrafts(draftSlots));
    if (merged.length === 0) return;
    onSetCourseSchedule(course.teachingClassId, {
      sessions: merged,
      teachingPlace: formatLocationsSummary(merged),
    });
    setIsEditingSchedule(false);
  };

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await onRefreshCapacity(course.teachingClassId);
    } finally {
      setIsRefreshing(false);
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
                  backgroundColor: poolMeta.bgLight,
                  color: poolMeta.textDark,
                  border: `1px solid ${poolMeta.borderLight}`,
                }}
              >
                {poolMeta.label}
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

        <div className="p-5 overflow-y-auto space-y-4">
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
                {isLiveConnected &&
                  course.classType !== 'MANUAL' &&
                  course.dataSource !== 'jwxt' && (
                    <button
                      onClick={handleRefresh}
                      className="p-1 rounded-md text-blue-600 hover:bg-blue-50 cursor-pointer"
                      title="实时刷新该教学班最新容量"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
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
              {EDITABLE_POOLS.map((pool) => {
                const itemMeta = COURSE_POOL_META[pool];
                const isActive = course.classType === pool;
                return (
                  <button
                    key={pool}
                    type="button"
                    onClick={() => onSetCoursePool(poolEditTargets, course.courseKey, pool)}
                    style={
                      isActive
                        ? {
                            backgroundColor: itemMeta.color,
                            color: '#FFFFFF',
                            borderColor: itemMeta.color,
                          }
                        : {
                            backgroundColor: itemMeta.bgLight,
                            color: itemMeta.textDark,
                            borderColor: itemMeta.borderLight,
                          }
                    }
                    className="px-2 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer hover:brightness-95"
                  >
                    {itemMeta.label}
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
              {EDITABLE_NATURES.map((nature) => {
                const itemMeta = COURSE_NATURE_META[nature];
                const isActive = resolvedNature === nature;
                return (
                  <button
                    key={nature}
                    type="button"
                    onClick={() => onSetCourseNature(course.courseKey, nature)}
                    style={
                      isActive
                        ? {
                            backgroundColor: itemMeta.color,
                            color: '#FFFFFF',
                            borderColor: itemMeta.color,
                          }
                        : {
                            backgroundColor: itemMeta.bgLight,
                            color: itemMeta.textDark,
                            borderColor: itemMeta.borderLight,
                          }
                    }
                    className="px-2 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer hover:brightness-95"
                  >
                    {itemMeta.label}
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
                        setIsEditingSchedule(false);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 transition cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>恢复原始时间</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setIsEditingSchedule((prev) => !prev)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 transition cursor-pointer"
                  >
                    <CalendarPlus className="w-3 h-3" />
                    <span>
                      {isEditingSchedule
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
                {course.sessions.map((session, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-white border border-slate-200 text-xs"
                  >
                    <span className="font-semibold text-slate-800">
                      {formatDayLabel(session.dayOfWeek)} 第{session.startPeriod}-
                      {session.endPeriod}节
                    </span>
                    <span className="text-blue-700 bg-blue-50 px-2 py-0.5 rounded font-medium">
                      {session.weekText}
                    </span>
                    <span className="text-slate-600 truncate max-w-[180px]">
                      {session.location || '教室待定'}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {isEditingSchedule && onSetCourseSchedule && (
              <div className="p-3 rounded-xl bg-indigo-50/50 border border-indigo-200 space-y-2.5 text-xs">
                <SessionSlotsEditor
                  variant="compact"
                  slots={draftSlots}
                  onChange={setDraftSlots}
                  title="手动补录上课时段（仅本地生效，重同步不丢失）"
                  addButtonLabel="加一时段"
                  weekPlaceholder="如 17-18周"
                  locationPlaceholder="地点(选填)"
                  defaultNewSlot={() => ({
                    dayOfWeek: 1,
                    startPeriod: 5,
                    endPeriod: 6,
                    weekInput: draftSlots[0]?.weekInput || '1-16周',
                    location: draftSlots[0]?.location || '',
                  })}
                />

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setIsEditingSchedule(false)}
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
                  {VOLUNTEER_RANK_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.value === '' ? '不标注' : option.label}
                    </option>
                  ))}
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

          {siblings.length > 1 && (
            <SiblingClassesList
              siblings={siblings}
              selectedClasses={selectedClasses}
              onSwitchClass={(sibling) => {
                onToggleClass(sibling);
                onClose();
              }}
            />
          )}
        </div>

        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              onClick={() => onToggleTrainingPlan(course)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer ${
                isInTrainingPlan
                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              {isInTrainingPlan ? (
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
