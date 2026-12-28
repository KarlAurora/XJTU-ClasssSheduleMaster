import { useState } from 'react';
import { X } from 'lucide-react';
import { XJTU_CAMPUSES } from '@shared/constants';
import {
  COURSE_NATURE_META,
  type CampusInfo,
  type CourseClass,
  type CourseNature,
  type CoursePoolType,
} from '@shared/types';
import { formatLocationsSummary, formatSessionsSummary } from '@shared/scheduleParser';
import {
  buildSessionsFromDrafts,
  SessionSlotsEditor,
  type SessionSlotDraft,
} from './shared/SessionSlotsEditor';

const DEFAULT_MANUAL_CREDIT = '2.0';
const INITIAL_MANUAL_SLOT: SessionSlotDraft = {
  dayOfWeek: 1,
  startPeriod: 3,
  endPeriod: 4,
  weekInput: '1-16周',
  location: '中2-1200',
};
const NEW_MANUAL_SLOT: SessionSlotDraft = {
  dayOfWeek: 3,
  startPeriod: 3,
  endPeriod: 4,
  weekInput: '1-16周',
  location: '',
};

interface ManualCourseModalProps {
  campuses: CampusInfo[];
  onClose: () => void;
  onAddManualCourse: (cls: CourseClass, shouldAddToPlan: boolean) => void;
}

export function ManualCourseModal({
  campuses,
  onClose,
  onAddManualCourse,
}: ManualCourseModalProps) {
  const availableCampuses = campuses.length > 0 ? campuses : XJTU_CAMPUSES;
  const [courseName, setCourseName] = useState('');
  const [courseNumber, setCourseNumber] = useState('');
  const [teacherName, setTeacherName] = useState('');
  const [credit, setCredit] = useState(DEFAULT_MANUAL_CREDIT);
  const [classType, setClassType] = useState<CoursePoolType>('MANUAL');
  const [courseNature, setCourseNature] = useState<CourseNature>('cross_elective');
  const [campusCode, setCampusCode] = useState(availableCampuses[0]?.code || '1');
  const [shouldAddToPlan, setShouldAddToPlan] = useState(true);
  const [slotDrafts, setSlotDrafts] = useState<SessionSlotDraft[]>([INITIAL_MANUAL_SLOT]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = courseName.trim();
    if (!trimmedName) return;

    const parsedSessions = buildSessionsFromDrafts(slotDrafts);
    const selectedCampus = availableCampuses.find((item) => item.code === campusCode);
    const id = `MANUAL-${Date.now()}`;
    const trimmedNumber = courseNumber.trim();

    const manualCourse: CourseClass = {
      teachingClassId: id,
      courseNumber: trimmedNumber,
      courseKey: `${trimmedNumber || id}::${classType}`,
      courseName: trimmedName,
      teacherName: teacherName.trim() || '自定义教师',
      credit: Number(credit) || 2,
      classType,
      courseTypeName: COURSE_NATURE_META[courseNature].label,
      courseNature,
      courseNatureSource: 'manual',
      rawNatureLabel: COURSE_NATURE_META[courseNature].label,
      dataSource: 'manual',
      campus: campusCode,
      campusName: selectedCampus?.name || '兴庆校区',
      teachingPlace: formatLocationsSummary(parsedSessions),
      classTime: formatSessionsSummary(parsedSessions),
      sessions: parsedSessions,
    };

    onAddManualCourse(manualCourse, shouldAddToPlan);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900">手动添加模拟课程</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              用于添加尚未开放查询的跨选课、辅修课或科研实践时间占位
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-3.5 max-h-[80vh] overflow-y-auto">
          <div className="grid grid-cols-3 gap-2.5">
            <div className="col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1">课程名称 *</label>
              <input
                required
                value={courseName}
                onChange={(e) => setCourseName(e.target.value)}
                placeholder="例如：随机过程 / 大语言模型专题"
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">学分</label>
              <input
                type="number"
                step="0.5"
                min="0"
                max="12"
                value={credit}
                onChange={(e) => setCredit(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg outline-none focus:border-blue-500 tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">授课教师</label>
              <input
                value={teacherName}
                onChange={(e) => setTeacherName(e.target.value)}
                placeholder="选填"
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">选课池</label>
              <select
                value={classType}
                onChange={(e) => setClassType(e.target.value as CoursePoolType)}
                className="w-full px-2 py-2 text-xs border border-slate-200 rounded-lg bg-white outline-none"
              >
                <option value="MANUAL">自定义课程</option>
                <option value="TJKC">主修推荐</option>
                <option value="FANKC">方案内跨选</option>
                <option value="FAWKC">跨专业跨选（方案外）</option>
                <option value="XGXK">基础通识</option>
                <option value="TYKC">体育专项</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">课程性质</label>
              <select
                value={courseNature}
                onChange={(e) => setCourseNature(e.target.value as CourseNature)}
                className="w-full px-2 py-2 text-xs border border-slate-200 rounded-lg bg-white outline-none"
              >
                <option value="major_required">专业必修</option>
                <option value="major_elective">专业选修</option>
                <option value="general_core">通识核心</option>
                <option value="general_elective">通识选修</option>
                <option value="public_required">公共/体育必修</option>
                <option value="cross_elective">跨专业选修</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">校区</label>
              <select
                value={campusCode}
                onChange={(e) => setCampusCode(e.target.value)}
                className="w-full px-2 py-2 text-xs border border-slate-200 rounded-lg bg-white outline-none"
              >
                {availableCampuses.map((campus) => (
                  <option key={campus.code} value={campus.code}>
                    {campus.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              课程号（选填，同课程号自动归为平行班）
            </label>
            <input
              value={courseNumber}
              onChange={(e) => setCourseNumber(e.target.value)}
              placeholder="如 MATH3012"
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg outline-none focus:border-blue-500 font-mono"
            />
          </div>

          <SessionSlotsEditor
            slots={slotDrafts}
            onChange={setSlotDrafts}
            title="上课时间安排"
            addButtonLabel="添加时间段"
            defaultNewSlot={() => ({ ...NEW_MANUAL_SLOT })}
          />

          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={shouldAddToPlan}
              onChange={(e) => setShouldAddToPlan(e.target.checked)}
              className="rounded border-slate-300 text-blue-600"
            />
            <span>添加后立即排入当前模拟课表</span>
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer"
            >
              保存并添加
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
