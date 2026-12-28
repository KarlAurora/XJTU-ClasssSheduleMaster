import { Plus, Trash2 } from 'lucide-react';
import { DAYS_PER_WEEK, PERIODS_PER_DAY } from '@shared/constants';
import type { TeachingSession } from '@shared/types';
import { DAY_LABELS, formatWeeks, parseWeekString } from '@shared/scheduleParser';

export interface SessionSlotDraft {
  dayOfWeek: number;
  startPeriod: number;
  endPeriod: number;
  weekInput: string;
  location: string;
}

/**
 * 将草稿时段数组解析并标准化为 TeachingSession 列表。
 */
export function buildSessionsFromDrafts(drafts: readonly SessionSlotDraft[]): TeachingSession[] {
  return drafts.map((draft) => {
    const startPeriod = Math.max(1, Math.min(PERIODS_PER_DAY, Math.floor(draft.startPeriod) || 1));
    const endPeriod = Math.max(startPeriod, Math.min(PERIODS_PER_DAY, Math.floor(draft.endPeriod) || startPeriod));
    const weeks = parseWeekString(draft.weekInput);
    return {
      dayOfWeek: Math.max(1, Math.min(DAYS_PER_WEEK, Math.floor(draft.dayOfWeek) || 1)),
      startPeriod,
      endPeriod,
      weeks,
      weekText: formatWeeks(weeks),
      location: draft.location.trim(),
    };
  });
}

interface SessionSlotsEditorProps {
  slots: SessionSlotDraft[];
  onChange: (nextSlots: SessionSlotDraft[]) => void;
  title: string;
  addButtonLabel: string;
  defaultNewSlot: () => SessionSlotDraft;
  variant?: 'card' | 'compact';
  weekPlaceholder?: string;
  locationPlaceholder?: string;
}

/**
 * 复用的上课时段列表编辑器（用于手动加课弹窗与课程详情补录时间）。
 */
export function SessionSlotsEditor({
  slots,
  onChange,
  title,
  addButtonLabel,
  defaultNewSlot,
  variant = 'card',
  weekPlaceholder = '1-16周(单)',
  locationPlaceholder = '上课教室（如 主楼B-103）',
}: SessionSlotsEditorProps) {
  const updateSlot = (index: number, patch: Partial<SessionSlotDraft>) => {
    onChange(slots.map((slot, idx) => (idx === index ? { ...slot, ...patch } : slot)));
  };

  const removeSlot = (index: number) => {
    onChange(slots.filter((_, idx) => idx !== index));
  };

  const addSlot = () => {
    onChange([...slots, defaultNewSlot()]);
  };

  const clampPeriod = (raw: string): number =>
    Math.max(1, Math.min(PERIODS_PER_DAY, Number(raw) || 1));

  if (variant === 'compact') {
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-indigo-900">{title}</span>
          <button
            type="button"
            onClick={addSlot}
            className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-indigo-700 hover:underline cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>{addButtonLabel}</span>
          </button>
        </div>

        <div className="space-y-1.5">
          {slots.map((slot, idx) => (
            <div
              key={idx}
              className="grid grid-cols-12 gap-1.5 items-center bg-white p-2 rounded-lg border border-indigo-100"
            >
              <select
                value={slot.dayOfWeek}
                onChange={(e) => updateSlot(idx, { dayOfWeek: Number(e.target.value) })}
                className="col-span-3 px-1.5 py-1 text-[11px] border border-slate-200 rounded bg-white outline-none"
              >
                {DAY_LABELS.map((label, dayIdx) => (
                  <option key={dayIdx} value={dayIdx + 1}>
                    {label}
                  </option>
                ))}
              </select>

              <div className="col-span-3 flex items-center gap-1">
                <input
                  type="number"
                  min={1}
                  max={PERIODS_PER_DAY}
                  value={slot.startPeriod}
                  onChange={(e) => {
                    const start = clampPeriod(e.target.value);
                    updateSlot(idx, {
                      startPeriod: start,
                      endPeriod: Math.max(start, slot.endPeriod),
                    });
                  }}
                  className="w-full px-1 py-1 text-[11px] text-center border border-slate-200 rounded tabular-nums outline-none"
                  title="开始节次"
                />
                <span className="text-slate-400">-</span>
                <input
                  type="number"
                  min={1}
                  max={PERIODS_PER_DAY}
                  value={slot.endPeriod}
                  onChange={(e) => {
                    const end = clampPeriod(e.target.value);
                    updateSlot(idx, { endPeriod: Math.max(slot.startPeriod, end) });
                  }}
                  className="w-full px-1 py-1 text-[11px] text-center border border-slate-200 rounded tabular-nums outline-none"
                  title="结束节次"
                />
              </div>

              <input
                type="text"
                value={slot.weekInput}
                onChange={(e) => updateSlot(idx, { weekInput: e.target.value })}
                placeholder={weekPlaceholder}
                className="col-span-3 px-1.5 py-1 text-[11px] border border-slate-200 rounded outline-none"
              />

              <input
                type="text"
                value={slot.location}
                onChange={(e) => updateSlot(idx, { location: e.target.value })}
                placeholder={locationPlaceholder}
                className="col-span-2 px-1.5 py-1 text-[11px] border border-slate-200 rounded outline-none"
              />

              <button
                type="button"
                disabled={slots.length <= 1}
                onClick={() => removeSlot(idx)}
                className="col-span-1 flex justify-center text-slate-400 hover:text-rose-600 disabled:opacity-30 cursor-pointer"
                title="删除此时段"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2 pt-1">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold text-slate-700">{title}</span>
        <button
          type="button"
          onClick={addSlot}
          className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:text-blue-700 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{addButtonLabel}</span>
        </button>
      </div>

      {slots.map((slot, idx) => {
        const previewWeeks = formatWeeks(parseWeekString(slot.weekInput));
        return (
          <div
            key={idx}
            className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2"
          >
            <div className="grid grid-cols-12 gap-2 items-center">
              <select
                value={slot.dayOfWeek}
                onChange={(e) => updateSlot(idx, { dayOfWeek: Number(e.target.value) })}
                className="col-span-3 px-2 py-1.5 text-xs bg-white border border-slate-200 rounded-lg outline-none"
              >
                {DAY_LABELS.map((label, dayIdx) => (
                  <option key={dayIdx} value={dayIdx + 1}>
                    {label}
                  </option>
                ))}
              </select>

              <div className="col-span-5 flex items-center gap-1 text-xs">
                <span className="text-slate-500">第</span>
                <input
                  type="number"
                  min={1}
                  max={PERIODS_PER_DAY}
                  value={slot.startPeriod}
                  onChange={(e) => updateSlot(idx, { startPeriod: Number(e.target.value) })}
                  className="w-12 px-1.5 py-1.5 text-center bg-white border border-slate-200 rounded-lg tabular-nums"
                />
                <span className="text-slate-500">-</span>
                <input
                  type="number"
                  min={1}
                  max={PERIODS_PER_DAY}
                  value={slot.endPeriod}
                  onChange={(e) => updateSlot(idx, { endPeriod: Number(e.target.value) })}
                  className="w-12 px-1.5 py-1.5 text-center bg-white border border-slate-200 rounded-lg tabular-nums"
                />
                <span className="text-slate-500">节</span>
              </div>

              <input
                value={slot.weekInput}
                onChange={(e) => updateSlot(idx, { weekInput: e.target.value })}
                placeholder={weekPlaceholder}
                className="col-span-3 px-2 py-1.5 text-xs bg-white border border-slate-200 rounded-lg outline-none"
              />

              <div className="col-span-1 flex justify-end">
                {slots.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeSlot(idx)}
                    className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <input
                value={slot.location}
                onChange={(e) => updateSlot(idx, { location: e.target.value })}
                placeholder={locationPlaceholder}
                className="flex-1 px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg outline-none"
              />
              <span className="text-[11px] text-blue-700 bg-blue-50 px-2 py-1 rounded-md shrink-0">
                解析：{previewWeeks}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
