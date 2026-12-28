import { memo, useState } from 'react';
import {
  CalendarRange,
  Check,
  Copy,
  Download,
  Globe,
  GraduationCap,
  Pencil,
  Plus,
  PlusCircle,
  Sparkles,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { CatalogSnapshot, SchedulePlan } from '@shared/types';

interface HeaderBarProps {
  catalog: CatalogSnapshot;
  plans: SchedulePlan[];
  activePlanId: string;
  onSelectPlan: (id: string) => void;
  onCreatePlan: () => void;
  onDuplicatePlan: (id: string) => void;
  onRenamePlan: (id: string, name: string) => void;
  onDeletePlan: (id: string) => void;
  onOpenConnect: () => void;
  onOpenSchoolCourseSearch: () => void;
  onOpenAutoSchedule: () => void;
  onOpenManualCourse: () => void;
  onOpenImportExport: () => void;
}

function getSourceBadge(catalog: CatalogSnapshot) {
  if (catalog.source === 'xkfw') {
    return {
      label: `西交实连 · ${catalog.studentCode || '已认证'}`,
      className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      icon: <Wifi className="w-3.5 h-3.5 text-emerald-600" />,
    };
  }
  if (catalog.source === 'snapshot') {
    return {
      label: `离线快照 · ${catalog.termLabel}`,
      className: 'bg-blue-50 text-blue-700 border-blue-200',
      icon: <CalendarRange className="w-3.5 h-3.5 text-blue-600" />,
    };
  }
  return {
    label: '演示数据模式（可随时连接西交选课系统）',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
    icon: <WifiOff className="w-3.5 h-3.5 text-amber-600" />,
  };
}

export const HeaderBar = memo(function HeaderBar({
  catalog,
  plans,
  activePlanId,
  onSelectPlan,
  onCreatePlan,
  onDuplicatePlan,
  onRenamePlan,
  onDeletePlan,
  onOpenConnect,
  onOpenSchoolCourseSearch,
  onOpenAutoSchedule,
  onOpenManualCourse,
  onOpenImportExport,
}: HeaderBarProps) {
  const [editingPlanId, setEditingPlanId] = useState<string | null>(null);
  const [draftPlanName, setDraftPlanName] = useState('');

  const startRename = (plan: SchedulePlan) => {
    setEditingPlanId(plan.id);
    setDraftPlanName(plan.name);
  };

  const commitRename = () => {
    const trimmed = draftPlanName.trim();
    if (editingPlanId && trimmed) {
      onRenamePlan(editingPlanId, trimmed);
    }
    setEditingPlanId(null);
  };

  const sourceBadge = getSourceBadge(catalog);

  return (
    <header className="bg-white border-b border-slate-200/90 shrink-0 z-20">
      <div className="px-4 h-14 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-blue-700 to-indigo-600 text-white flex items-center justify-center shadow-sm shrink-0">
            <GraduationCap className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-[15px] font-bold tracking-tight text-slate-900 truncate">
                仙交排课大师
              </h1>
              <span className="hidden sm:inline-block text-[11px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                XJTU 选课规划模拟
              </span>
            </div>
            <p className="text-[11px] text-slate-500 truncate">{catalog.termLabel}</p>
          </div>

          <button
            onClick={onOpenConnect}
            className={`hidden lg:inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full border transition hover:brightness-95 cursor-pointer ${sourceBadge.className}`}
            title="点击连接西交选课系统 xkfw.xjtu.edu.cn 同步实时课程"
          >
            {sourceBadge.icon}
            <span className="max-w-[240px] truncate">{sourceBadge.label}</span>
          </button>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={onOpenSchoolCourseSearch}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 transition cursor-pointer"
            title="从本科教务系统检索全校开课，提前规划第一轮未开放的跨选课程"
          >
            <Globe className="w-3.5 h-3.5 text-amber-600" />
            <span>全校跨选</span>
          </button>

          <button
            onClick={onOpenAutoSchedule}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-700 hover:to-blue-700 shadow-xs transition cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>智能排课</span>
          </button>

          <button
            onClick={onOpenManualCourse}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/80 transition cursor-pointer"
            title="手动添加不在选课池中的自定义/跨选课程"
          >
            <PlusCircle className="w-3.5 h-3.5 text-slate-600" />
            <span className="hidden sm:inline">手动加课</span>
          </button>

          <button
            onClick={onOpenImportExport}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/80 transition cursor-pointer"
            title="导出 PNG / WakeUp 课表 / .ics 日历 / Course-Genius 配置 / 离线快照"
          >
            <Download className="w-3.5 h-3.5 text-slate-600" />
            <span className="hidden sm:inline">导入导出</span>
          </button>

          <button
            onClick={onOpenConnect}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 transition cursor-pointer"
          >
            <Wifi className="w-3.5 h-3.5" />
            <span>{catalog.source === 'xkfw' ? '同步西交课表' : '连接西交选课系统'}</span>
          </button>
        </div>
      </div>

      <div className="px-4 h-10 bg-slate-50/80 border-t border-slate-100 flex items-center gap-1.5 overflow-x-auto">
        <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mr-1 shrink-0">
          模拟方案
        </span>
        {plans.map((plan) => {
          const isActive = plan.id === activePlanId;
          const isEditing = editingPlanId === plan.id;

          return (
            <div
              key={plan.id}
              onClick={() => !isEditing && onSelectPlan(plan.id)}
              className={`group flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs transition shrink-0 cursor-pointer border ${
                isActive
                  ? 'bg-white text-blue-700 border-blue-200 shadow-2xs font-semibold'
                  : 'bg-transparent text-slate-600 border-transparent hover:bg-slate-200/60'
              }`}
            >
              {isEditing ? (
                <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                  <input
                    value={draftPlanName}
                    onChange={(e) => setDraftPlanName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRename();
                      if (e.key === 'Escape') setEditingPlanId(null);
                    }}
                    onBlur={commitRename}
                    autoFocus
                    className="w-28 px-1.5 py-0.5 text-xs bg-blue-50 border border-blue-300 rounded outline-none text-slate-900"
                  />
                  <button
                    onClick={commitRename}
                    className="p-0.5 text-emerald-600 hover:bg-emerald-50 rounded"
                  >
                    <Check className="w-3 h-3" />
                  </button>
                </div>
              ) : (
                <>
                  <span>{plan.name}</span>
                  <span
                    className={`text-[10px] px-1.5 py-0.2 rounded-full tabular-nums ${
                      isActive ? 'bg-blue-50 text-blue-600' : 'bg-slate-200/70 text-slate-500'
                    }`}
                  >
                    {plan.selections.length}
                  </span>
                  {isActive && (
                    <div className="flex items-center gap-0.5 ml-0.5">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          startRename(plan);
                        }}
                        className="p-0.5 text-slate-400 hover:text-blue-600 rounded"
                        title="重命名方案"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onDuplicatePlan(plan.id);
                        }}
                        className="p-0.5 text-slate-400 hover:text-blue-600 rounded"
                        title="复制为新方案做对比"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                      {plans.length > 1 && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeletePlan(plan.id);
                          }}
                          className="p-0.5 text-slate-400 hover:text-rose-600 rounded"
                          title="删除该方案"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })}

        <button
          onClick={onCreatePlan}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-slate-500 hover:text-blue-700 hover:bg-blue-50 transition shrink-0 cursor-pointer"
          title="新建空白模拟方案"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>新建方案</span>
        </button>
      </div>
    </header>
  );
});
