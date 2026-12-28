import { useRef, useState } from 'react';
import {
  Calendar,
  Download,
  FileJson,
  FileSpreadsheet,
  GitMerge,
  ImageDown,
  Rocket,
  RotateCcw,
  ShieldCheck,
  Smartphone,
  Upload,
  X,
} from 'lucide-react';
import type {
  CatalogSnapshot,
  CourseClass,
  SchedulePlan,
  SeasonSchedule,
} from '@shared/types';
import {
  exportToCourseGeniusConfig,
  exportToICS,
  exportToWakeUpCSV,
  exportToWakeUpSchedule,
  isCourseGeniusExportable,
  sanitizeFilename,
  sanitizeSnapshotForSharing,
  validateCatalogSnapshot,
} from '@shared/exporters';
import { extractBatchTermCodes } from '@shared/termCode';
import { downloadTextFile } from '../lib/download';
import {
  sanitizeWorkspaceData,
  sanitizeWorkspaceForSharing,
  type PersistedWorkspace,
} from '../lib/storage';

const MAX_IMPORT_FILE_BYTES = 20 * 1024 * 1024;

interface ImportExportModalProps {
  workspace: PersistedWorkspace;
  activePlan: SchedulePlan;
  activeClasses: CourseClass[];
  courseMap: Map<string, CourseClass>;
  onClose: () => void;
  onExportPng: () => void;
  onUpdateTermStartMonday: (date: string) => void;
  onImportSnapshot: (snapshot: CatalogSnapshot) => void;
  onMergeCrossSnapshot: (snapshot: CatalogSnapshot) => void;
  onImportWorkspace: (ws: PersistedWorkspace) => void;
  onResetToDemo: () => void;
}

async function readJsonFileSafely(file: File): Promise<unknown> {
  if (file.size > MAX_IMPORT_FILE_BYTES) {
    throw new Error('导入文件过大（超过 20MB 安全限制）');
  }
  return JSON.parse(await file.text());
}

export function ImportExportModal({
  workspace,
  activePlan,
  activeClasses,
  courseMap,
  onClose,
  onExportPng,
  onUpdateTermStartMonday,
  onImportSnapshot,
  onMergeCrossSnapshot,
  onImportWorkspace,
  onResetToDemo,
}: ImportExportModalProps) {
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [shouldAnonymizeSnapshot, setShouldAnonymizeSnapshot] = useState(true);
  const [shouldAnonymizeWorkspace, setShouldAnonymizeWorkspace] = useState(false);
  const snapshotInputRef = useRef<HTMLInputElement>(null);
  const mergeCrossInputRef = useRef<HTMLInputElement>(null);
  const workspaceInputRef = useRef<HTMLInputElement>(null);

  const preselectedClasses = workspace.catalog.selectedIds
    .map((id) => courseMap.get(id))
    .filter((course): course is CourseClass => Boolean(course));

  const scheduledClasses = activeClasses.filter((course) =>
    course.sessions.some((session) => session.weeks.length > 0),
  );
  const unscheduledSkippedCount = activeClasses.length - scheduledClasses.length;
  const skippedNotice =
    unscheduledSkippedCount > 0
      ? `（已跳过 ${unscheduledSkippedCount} 门未排固定节次的实践/实习课）`
      : '';

  const handleExportICS = () => {
    if (scheduledClasses.length === 0) {
      setFeedback({
        type: 'err',
        text: '当前方案暂无已排定时间的课程可导出，请先排课或为未排节次课程补录上课时间',
      });
      return;
    }
    const icsContent = exportToICS(
      activePlan.name,
      activeClasses,
      workspace.termStartMonday,
      workspace.season as SeasonSchedule,
    );
    const filename = `${sanitizeFilename(activePlan.name, 'schedule')}.ics`;
    downloadTextFile(filename, icsContent, 'text/calendar');
    setFeedback({
      type: 'ok',
      text: `已导出「${filename}」${skippedNotice}，可直接导入 Apple / Google / Outlook / 飞书等系统日历`,
    });
  };

  const handleExportWakeUpSchedule = () => {
    if (scheduledClasses.length === 0) {
      setFeedback({
        type: 'err',
        text: '当前方案暂无已排定时间的课程可导出，请先排课或为未排节次课程补录上课时间',
      });
      return;
    }
    const content = exportToWakeUpSchedule(
      activePlan.name,
      activeClasses,
      workspace.termStartMonday,
      workspace.season as SeasonSchedule,
      { showWeekend: workspace.showWeekend },
    );
    const filename = `${sanitizeFilename(activePlan.name, 'schedule')}.wakeup_schedule`;
    downloadTextFile(filename, content, 'application/octet-stream');
    setFeedback({
      type: 'ok',
      text: `已导出「${filename}」${skippedNotice}（含西交${workspace.season === 'summer' ? '夏秋' : '冬春'}作息与开学日期），Android 端可用 WakeUp「从导出文件导入」或直接用 WakeUp 打开`,
    });
  };

  const handleExportWakeUpCSV = () => {
    if (scheduledClasses.length === 0) {
      setFeedback({
        type: 'err',
        text: '当前方案暂无已排定时间的课程可导出，请先排课或为未排节次课程补录上课时间',
      });
      return;
    }
    const content = exportToWakeUpCSV(activeClasses);
    const filename = `${sanitizeFilename(activePlan.name, 'schedule')}-wakeup.csv`;
    downloadTextFile(filename, content, 'text/csv');
    setFeedback({
      type: 'ok',
      text: `已导出「${filename}」${skippedNotice}，iOS / Android 端均可在 WakeUp 中选择「从 Excel / CSV 导入」`,
    });
  };

  const handleExportCourseGenius = () => {
    const demoCatalogIds =
      workspace.catalog.source === 'demo'
        ? new Set(workspace.catalog.courses.map((course) => course.teachingClassId))
        : null;
    const exportMap = demoCatalogIds
      ? new Map([...courseMap].filter(([id]) => !demoCatalogIds.has(id)))
      : courseMap;
    const skippedCount = activePlan.selections.filter((sel) => {
      const course = exportMap.get(sel.teachingClassId);
      return !course || !isCourseGeniusExportable(course);
    }).length;

    let config;
    try {
      config = exportToCourseGeniusConfig(
        activePlan.selections,
        exportMap,
        preselectedClasses.filter((course) => exportMap.has(course.teachingClassId)),
      );
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '无法导出选课配置' });
      return;
    }

    if (config.course.length === 0) {
      setFeedback({
        type: 'err',
        text: skippedCount
          ? `当前方案没有可导出的真实待选教学班（已跳过 ${skippedCount} 个自建、演示或缺少真实教学班号的课程）`
          : '当前方案没有需要新增抢选的教学班（已有课程均为系统预置/已选或方案为空）',
      });
      return;
    }

    downloadTextFile('config.json', JSON.stringify(config, null, 2));
    setFeedback({
      type: 'ok',
      text: `已导出 ${config.course.length} 个待选教学班${skippedCount ? `，跳过 ${skippedCount} 个自建或演示课程` : ''}`,
    });
  };

  const handleExportSnapshot = () => {
    const payload = shouldAnonymizeSnapshot
      ? sanitizeSnapshotForSharing(workspace.catalog)
      : workspace.catalog;
    const filename = `xjtu-catalog-${sanitizeFilename(workspace.catalog.batchCode || 'snapshot')}.json`;
    downloadTextFile(filename, JSON.stringify(payload, null, 2));
    setFeedback({
      type: 'ok',
      text: shouldAnonymizeSnapshot
        ? `已脱敏导出离线课程池快照（共 ${payload.courses.length} 个教学班，已隐藏学号与个人已选）`
        : `已导出离线课程池快照（共 ${payload.courses.length} 个教学班）`,
    });
  };

  const handleExportWorkspace = () => {
    const payload: PersistedWorkspace = shouldAnonymizeWorkspace
      ? sanitizeWorkspaceForSharing(workspace)
      : workspace;
    downloadTextFile(
      `xjtu-schedule-backup-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(payload, null, 2),
    );
    setFeedback({
      type: 'ok',
      text: shouldAnonymizeWorkspace
        ? '已脱敏导出完整工作区存档（已隐藏学号、培养方案年级/模块及本班指纹，保留全部多套方案与培养计划）'
        : '已导出完整工作区存档（含所有多套模拟方案、跨选候选与培养计划）',
    });
  };

  const handleReadSnapshot = async (
    e: React.ChangeEvent<HTMLInputElement>,
    mode: 'replace' | 'merge-cross',
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = await readJsonFileSafely(file);
      const snapshot = validateCatalogSnapshot(parsed);
      if (mode === 'merge-cross') {
        const current = workspace.catalog;
        const currentTerms = extractBatchTermCodes(
          current.batchName || current.termLabel,
          current.batchCode || '',
        );
        const incomingTerms = extractBatchTermCodes(
          snapshot.batchName || snapshot.termLabel,
          snapshot.batchCode || '',
        );
        const hasDifferentTerms =
          currentTerms.length > 0 &&
          incomingTerms.length > 0 &&
          !currentTerms.some((term) => incomingTerms.includes(term));
        if (
          hasDifferentTerms &&
          !window.confirm(
            `当前方案为 ${currentTerms[0]}，此快照为 ${incomingTerms[0]}。仍然合并课程吗？`,
          )
        ) {
          return;
        }
        onMergeCrossSnapshot(snapshot);
        setFeedback({
          type: 'ok',
          text: `已将快照「${snapshot.termLabel}」中的课程合并为跨选候选（不影响本专业原目录与已排课表）`,
        });
      } else {
        onImportSnapshot(snapshot);
        setFeedback({
          type: 'ok',
          text: `成功导入课程快照「${snapshot.termLabel}」（共 ${snapshot.courses.length} 个教学班）`,
        });
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '导入快照失败' });
    } finally {
      e.target.value = '';
    }
  };

  const handleReadWorkspace = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = await readJsonFileSafely(file);
      const safeWorkspace = sanitizeWorkspaceData(parsed);
      onImportWorkspace(safeWorkspace);
      setFeedback({
        type: 'ok',
        text: `成功恢复工作区备份（包含 ${safeWorkspace.plans.length} 套方案）`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '导入工作区备份失败' });
    } finally {
      e.target.value = '';
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900">导入与导出中心</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              导出高清课表图 / WakeUp 课表 / 系统日历 / 抢课配置，或保存与合并离线课程快照
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[82vh] overflow-y-auto">
          {feedback && (
            <div
              className={`px-3.5 py-2.5 rounded-xl text-xs border ${
                feedback.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-rose-50 border-rose-200 text-rose-700'
              }`}
            >
              {feedback.text}
            </div>
          )}

          <div className="space-y-2">
            <div className="text-xs font-bold text-slate-700">当前方案导出（{activePlan.name}）</div>
            <div className="grid sm:grid-cols-2 gap-2.5">
              <button
                onClick={onExportPng}
                className="p-3.5 rounded-xl border border-slate-200 hover:border-blue-400 hover:bg-blue-50/40 text-left transition cursor-pointer"
              >
                <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                  <ImageDown className="w-4 h-4 text-blue-600" />
                  <span>导出高清课表 PNG</span>
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  2x Retina 分辨率，含作息时间、周次与分类图例
                </p>
              </button>

              <button
                onClick={handleExportCourseGenius}
                className="p-3.5 rounded-xl border border-slate-200 hover:border-indigo-400 hover:bg-indigo-50/40 text-left transition cursor-pointer"
              >
                <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                  <Rocket className="w-4 h-4 text-indigo-600" />
                  <span>导出 Course-Genius 配置</span>
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  兼容 XJTU-Course-Genius 的 config.json，自动填入志愿与冲突退课列表
                </p>
              </button>
            </div>

            <div className="p-3 rounded-xl border border-slate-200/90 bg-slate-50/70 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 text-[11px] text-slate-700">
                <span className="font-semibold">第 1 周周一日期：</span>
                <input
                  type="date"
                  value={workspace.termStartMonday}
                  onChange={(e) => onUpdateTermStartMonday(e.target.value)}
                  className="px-2 py-0.5 bg-white border border-slate-200 rounded-md text-xs outline-none"
                />
              </div>
              <span className="text-[11px] text-slate-500">
                当前作息：
                <strong className="text-slate-700">
                  {workspace.season === 'summer' ? '夏秋 (下午 14:30)' : '冬春 (下午 14:00)'}
                </strong>
                · 同时用于 WakeUp 与 .ics
              </span>
            </div>

            <div className="p-3.5 rounded-xl border border-teal-200/80 bg-teal-50/40 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                  <Smartphone className="w-4 h-4 text-teal-600" />
                  <span>导入 WakeUp 课程表</span>
                </div>
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-teal-100/80 text-teal-800">
                  Android / iOS 专属兼容
                </span>
              </div>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                WakeUp 课程表不支持 .ics 导入：Android 推荐导出{' '}
                <code className="px-1 py-0.2 rounded bg-white/80 text-teal-800 font-semibold">
                  .wakeup_schedule
                </code>
                （自动写入西交 11 节作息表、开学日期与学分配色）；iOS 与全平台通用可导出{' '}
                <code className="px-1 py-0.2 rounded bg-white/80 text-teal-800 font-semibold">
                  .csv
                </code>
                ，在 App 内选择「从 Excel / CSV 导入」。
              </p>
              <div className="grid sm:grid-cols-2 gap-2">
                <button
                  onClick={handleExportWakeUpSchedule}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold transition cursor-pointer"
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>下载 .wakeup_schedule (安卓完整版)</span>
                </button>
                <button
                  onClick={handleExportWakeUpCSV}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-white hover:bg-teal-50 border border-teal-300 text-teal-800 text-xs font-semibold transition cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>下载 .csv (iOS / 安卓通用)</span>
                </button>
              </div>
            </div>

            <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/60 flex items-center justify-between gap-3 flex-wrap">
              <div>
                <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                  <Calendar className="w-4 h-4 text-emerald-600" />
                  <span>导出标准日历 (.ics)</span>
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  兼容 Apple 日历 / Google 日历 / Outlook / 飞书等系统日历（不支持直接导入 WakeUp）
                </p>
              </div>
              <button
                onClick={handleExportICS}
                className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
              >
                下载 .ics
              </button>
            </div>
          </div>

          <div className="space-y-2 pt-2 border-t border-slate-100">
            <div className="text-xs font-bold text-slate-700">离线课程池快照 & 跨专业快照拼课</div>
            <div className="grid sm:grid-cols-2 gap-2.5">
              <div className="p-3.5 rounded-xl border border-slate-200 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                  <FileJson className="w-4 h-4 text-amber-600" />
                  <span>课程池快照 JSON</span>
                </div>
                <p className="text-[11px] text-slate-500">
                  保存课表快照离线排课，或将其他专业同学的快照「合并为跨选候选」
                </p>
                <label className="flex items-center gap-1.5 text-[11px] text-emerald-800 bg-emerald-50/70 px-2 py-1 rounded-md border border-emerald-200/70 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={shouldAnonymizeSnapshot}
                    onChange={(e) => setShouldAnonymizeSnapshot(e.target.checked)}
                    className="rounded border-emerald-300 text-emerald-600"
                  />
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span>导出脱敏（隐藏学号与个人已选）</span>
                </label>
                <div className="flex gap-1.5">
                  <button
                    onClick={handleExportSnapshot}
                    className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    导出
                  </button>
                  <button
                    onClick={() => snapshotInputRef.current?.click()}
                    className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-xs font-semibold text-blue-700 cursor-pointer"
                    title="用新快照替换当前主目录"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    导入替换
                  </button>
                </div>
                <button
                  onClick={() => mergeCrossInputRef.current?.click()}
                  className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-200 text-xs font-semibold text-amber-800 cursor-pointer"
                  title="把其他专业同学分享的快照课程追加到方案外跨选池，不覆盖你的本专业课表"
                >
                  <GitMerge className="w-3.5 h-3.5" />
                  <span>合并同学快照为跨选候选</span>
                </button>
                <input
                  ref={snapshotInputRef}
                  type="file"
                  accept=".json"
                  className="hidden"
                  onChange={(e) => void handleReadSnapshot(e, 'replace')}
                />
                <input
                  ref={mergeCrossInputRef}
                  type="file"
                  accept=".json"
                  className="hidden"
                  onChange={(e) => void handleReadSnapshot(e, 'merge-cross')}
                />
              </div>

              <div className="p-3.5 rounded-xl border border-slate-200 space-y-2 flex flex-col justify-between">
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                    <FileJson className="w-4 h-4 text-blue-600" />
                    <span>完整规划存档</span>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    包含全部多套模拟方案、志愿标注、教务跨选候选、手动性质标注与培养计划清单
                  </p>
                  <label className="flex items-center gap-1.5 text-[11px] text-slate-700 bg-slate-50 px-2 py-1 rounded-md border border-slate-200/80 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={shouldAnonymizeWorkspace}
                      onChange={(e) => setShouldAnonymizeWorkspace(e.target.checked)}
                      className="rounded border-slate-300 text-blue-600"
                    />
                    <ShieldCheck className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span>备份时隐藏学号（外发分享时勾选）</span>
                  </label>
                </div>
                <div className="flex gap-2 pt-2">
                  <button
                    onClick={handleExportWorkspace}
                    className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    备份存档
                  </button>
                  <button
                    onClick={() => workspaceInputRef.current?.click()}
                    className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-xs font-semibold text-blue-700 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    恢复存档
                  </button>
                  <input
                    ref={workspaceInputRef}
                    type="file"
                    accept=".json"
                    className="hidden"
                    onChange={(e) => void handleReadWorkspace(e)}
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="pt-2 border-t border-slate-100 flex items-center justify-between">
            <span className="text-xs text-slate-500">需要重新体验默认示例数据？</span>
            <button
              onClick={() => {
                onResetToDemo();
                setFeedback({ type: 'ok', text: '已重置为内置西交选课演示数据集' });
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:text-rose-700 hover:bg-rose-50 border border-slate-200 transition cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>重置为演示数据</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
