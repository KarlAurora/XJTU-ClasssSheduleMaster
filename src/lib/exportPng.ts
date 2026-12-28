import {
  COURSE_POOL_META,
  XJTU_BELL_SCHEDULE,
  type CourseClass,
  type SeasonSchedule,
} from '@shared/types';
import { DAY_LABELS } from '@shared/scheduleParser';
import { analyzePlan, layoutDayScheduleBlocks } from '@shared/conflictEngine';
import { sanitizeFilename } from '@shared/exporters';

export interface PngExportOptions {
  planName: string;
  termLabel: string;
  classes: CourseClass[];
  selectedWeek: number | 'all';
  season: SeasonSchedule;
  showWeekend: boolean;
}

/**
 * 纯 Canvas 2x 高清课表渲染导出器，生成干净美观的 PNG 课表图片。
 */
export async function exportTimetablePng(opts: PngExportOptions): Promise<void> {
  const { planName, termLabel, classes, selectedWeek, season, showWeekend } = opts;
  const days = showWeekend ? 7 : 5;
  const periods = 11;
  const bell = XJTU_BELL_SCHEDULE[season];
  const analysis = analyzePlan(classes);
  const unscheduled = classes.filter((c) => c.sessions.length === 0);

  const scale = 2;
  const leftColW = 86;
  const dayColW = showWeekend ? 175 : 220;
  const headerH = 84;
  const dayHeaderH = 42;
  const rowH = 64;
  const unscheduledBandH = unscheduled.length > 0 ? 46 : 0;
  const footerH = 40;
  const padX = 24;

  const width = padX * 2 + leftColW + dayColW * days;
  const height = headerH + dayHeaderH + rowH * periods + unscheduledBandH + footerH + 20;

  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法取得 Canvas 绘图环境');

  ctx.scale(scale, scale);

  // 背景
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);

  // 顶部标题栏
  ctx.fillStyle = '#0F172A';
  ctx.font = '700 22px "PingFang SC", "Microsoft YaHei UI", sans-serif';
  ctx.fillText(`仙交排课大师 · ${planName}`, padX, 38);

  ctx.fillStyle = '#64748B';
  ctx.font = '400 13px "PingFang SC", "Microsoft YaHei UI", sans-serif';
  const weekTag = selectedWeek === 'all' ? '全学期总览' : `第 ${selectedWeek} 周课表`;
  const seasonTag = season === 'winter' ? '冬春季作息' : '夏秋季作息';
  const sub = `${termLabel}  |  ${weekTag}  |  ${seasonTag}  |  共 ${analysis.creditSummary.courseCount} 门课 · ${analysis.creditSummary.total} 学分（计划内 ${analysis.creditSummary.inPlan} / 跨选 ${analysis.creditSummary.crossSelect} / 通识 ${analysis.creditSummary.general}）`;
  ctx.fillText(sub, padX, 64);

  const gridTop = headerH;
  const gridLeft = padX;

  // 表头底色
  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(gridLeft, gridTop, leftColW + dayColW * days, dayHeaderH);

  // 外框线
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 1;
  ctx.strokeRect(gridLeft, gridTop, leftColW + dayColW * days, dayHeaderH + rowH * periods);

  // 星期表头与竖线
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#334155';
  ctx.font = '600 14px "PingFang SC", "Microsoft YaHei UI", sans-serif';
  ctx.fillText('节次', gridLeft + leftColW / 2, gridTop + dayHeaderH / 2);

  for (let d = 0; d < days; d++) {
    const x = gridLeft + leftColW + d * dayColW;
    ctx.beginPath();
    ctx.moveTo(x, gridTop);
    ctx.lineTo(x, gridTop + dayHeaderH + rowH * periods);
    ctx.strokeStyle = '#E2E8F0';
    ctx.stroke();

    ctx.fillStyle = '#1E293B';
    ctx.font = '600 14px "PingFang SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillText(DAY_LABELS[d], x + dayColW / 2, gridTop + dayHeaderH / 2);
  }

  // 节次行与横线
  for (let p = 0; p < periods; p++) {
    const y = gridTop + dayHeaderH + p * rowH;
    ctx.beginPath();
    ctx.moveTo(gridLeft, y);
    ctx.lineTo(gridLeft + leftColW + dayColW * days, y);
    ctx.strokeStyle = p === 4 || p === 8 ? '#CBD5E1' : '#F1F5F9';
    ctx.lineWidth = p === 4 || p === 8 ? 1.5 : 1;
    ctx.stroke();

    const pt = bell[p];
    ctx.fillStyle = '#334155';
    ctx.font = '600 13px "PingFang SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillText(`第 ${pt.period} 节`, gridLeft + leftColW / 2, y + 22);
    ctx.fillStyle = '#94A3B8';
    ctx.font = '400 11px "Inter", monospace';
    ctx.fillText(`${pt.start}-${pt.end}`, gridLeft + leftColW / 2, y + 42);
  }

  // 绘制课程卡片（连通冲突簇等宽布局，彻底避免链式交叠遮挡）
  for (let day = 1; day <= days; day++) {
    const blocks: Array<{
      course: CourseClass;
      startPeriod: number;
      endPeriod: number;
      weekText: string;
      location: string;
    }> = [];

    for (const c of classes) {
      for (const s of c.sessions) {
        if (s.dayOfWeek !== day) continue;
        if (selectedWeek !== 'all' && !s.weeks.includes(selectedWeek)) continue;
        blocks.push({
          course: c,
          startPeriod: s.startPeriod,
          endPeriod: s.endPeriod,
          weekText: s.weekText,
          location: s.location,
        });
      }
    }

    const placed = layoutDayScheduleBlocks(blocks);

    for (const item of placed) {
      const colW = (dayColW - 8) / item.totalCols;
      const x = gridLeft + leftColW + (day - 1) * dayColW + 4 + item.col * colW;
      const y = gridTop + dayHeaderH + (item.startPeriod - 1) * rowH + 3;
      const w = colW - 3;
      const h = (item.endPeriod - item.startPeriod + 1) * rowH - 6;

      const meta = COURSE_POOL_META[item.course.classType];
      const isConflict = analysis.conflicts.some(
        (cf) =>
          (cf.classAId === item.course.teachingClassId ||
            cf.classBId === item.course.teachingClassId) &&
          cf.dayOfWeek === day &&
          (selectedWeek === 'all' || cf.overlapWeeks.includes(selectedWeek)) &&
          cf.overlapPeriods.some((p) => p >= item.startPeriod && p <= item.endPeriod),
      );

      // 圆角卡片
      drawRoundRect(ctx, x, y, w, h, 8);
      ctx.fillStyle = isConflict ? '#FEF2F2' : meta.bgLight;
      ctx.fill();
      ctx.strokeStyle = isConflict ? '#EF4444' : meta.borderLight;
      ctx.lineWidth = isConflict ? 1.5 : 1;
      ctx.stroke();

      // 左侧色条
      drawRoundRect(ctx, x, y, 4, h, 2);
      ctx.fillStyle = isConflict ? '#DC2626' : meta.color;
      ctx.fill();

      // 文本绘制
      ctx.save();
      ctx.beginPath();
      ctx.rect(x + 6, y + 4, w - 10, h - 8);
      ctx.clip();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = isConflict ? '#991B1B' : meta.textDark;
      ctx.font = '600 12px "PingFang SC", "Microsoft YaHei UI", sans-serif';
      const titleLines = wrapText(ctx, item.course.courseName, w - 14, 2);
      let curY = y + 7;
      for (const line of titleLines) {
        ctx.fillText(line, x + 9, curY);
        curY += 15;
      }

      ctx.fillStyle = '#475569';
      ctx.font = '400 10.5px "PingFang SC", "Microsoft YaHei UI", sans-serif';
      const maxMetaWidth = w - 14;
      if (item.course.teacherName && curY + 13 < y + h - 4) {
        const teacherLine = wrapText(
          ctx,
          `${item.course.teacherName} · ${item.course.credit}学分`,
          maxMetaWidth,
          1,
        )[0];
        if (teacherLine) {
          ctx.fillText(teacherLine, x + 9, curY + 2);
          curY += 15;
        }
      }
      if (item.location && curY + 13 < y + h - 4) {
        const locLine = wrapText(ctx, item.location, maxMetaWidth, 1)[0];
        if (locLine) {
          ctx.fillText(locLine, x + 9, curY + 2);
          curY += 15;
        }
      }
      if (curY + 12 < y + h - 4) {
        ctx.fillStyle = '#64748B';
        const weekLine = wrapText(ctx, `${item.weekText} · ${meta.shortLabel}`, maxMetaWidth, 1)[0];
        if (weekLine) {
          ctx.fillText(weekLine, x + 9, curY + 2);
        }
      }
      ctx.restore();
    }
  }

  // 未排固定节次 / 实践实习课程补充行（保证导出图片与顶部总门数/总学分一致）
  const gridBottom = gridTop + dayHeaderH + rowH * periods;
  if (unscheduled.length > 0) {
    const bandY = gridBottom + 8;
    const bandW = leftColW + dayColW * days;
    drawRoundRect(ctx, gridLeft, bandY, bandW, 34, 8);
    ctx.fillStyle = '#F0FDFA';
    ctx.fill();
    ctx.strokeStyle = '#99F6E4';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#115E59';
    ctx.font = '600 12px "PingFang SC", "Microsoft YaHei UI", sans-serif';
    const summaryText = `未排固定节次 / 实践实习（${unscheduled.length} 门）：${unscheduled
      .map((c) => {
        const detail = [
          `${c.credit}学分`,
          c.teacherName || '',
          c.classTime && c.classTime !== '时间待定' ? c.classTime : '不占固定节次',
        ]
          .filter(Boolean)
          .join('·');
        return `${c.courseName}(${detail})`;
      })
      .join('；')}`;
    const line = wrapText(ctx, summaryText, bandW - 24, 1)[0] ?? summaryText;
    ctx.fillText(line, gridLeft + 12, bandY + 17);
  }

  // 页脚图例
  const footerY = gridBottom + unscheduledBandH + 22;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  let legendX = padX;
  for (const meta of Object.values(COURSE_POOL_META)) {
    ctx.fillStyle = meta.color;
    drawRoundRect(ctx, legendX, footerY - 5, 10, 10, 3);
    ctx.fill();
    ctx.fillStyle = '#475569';
    ctx.font = '500 12px "PingFang SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillText(meta.label, legendX + 15, footerY);
    legendX += ctx.measureText(meta.label).width + 34;
  }

  ctx.textAlign = 'right';
  ctx.fillStyle = '#94A3B8';
  ctx.font = '400 11px "Inter", sans-serif';
  ctx.fillText('Generated by XJTU-ClasssSheduleMaster', width - padX, footerY);

  const filename = `${sanitizeFilename(planName, 'schedule')}-${sanitizeFilename(weekTag, 'all')}.png`;
  if (typeof canvas.toBlob === 'function') {
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => {
        if (result) resolve(result);
        else reject(new Error('无法生成 PNG 图片'));
      }, 'image/png');
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = filename;
    link.href = url;
    try {
      link.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
    return;
  }

  const link = document.createElement('a');
  link.download = filename;
  link.href = canvas.toDataURL('image/png');
  link.click();
}

function drawRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function wrapText(
  ctx: Pick<CanvasRenderingContext2D, 'measureText'>,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  if (maxLines <= 0 || maxWidth <= 0) return [];
  const lines: string[] = [];
  let line = '';
  for (const ch of text) {
    if (ctx.measureText(line + ch).width > maxWidth) {
      if (lines.length === maxLines - 1) {
        const chars = [...line];
        while (chars.length && ctx.measureText(chars.join('') + '…').width > maxWidth) {
          chars.pop();
        }
        if (ctx.measureText('…').width <= maxWidth) lines.push(chars.join('') + '…');
        return lines;
      }
      if (line) lines.push(line);
      line = ch;
    } else {
      line += ch;
    }
  }
  if (line) lines.push(line);
  return lines;
}
