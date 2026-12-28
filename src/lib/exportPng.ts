import {
  COURSE_POOL_META,
  XJTU_BELL_SCHEDULE,
  type CourseClass,
  type PlanAnalysis,
  type SeasonSchedule,
} from '@shared/types';
import { DAYS_PER_WEEK, PERIODS_PER_DAY, WORKDAYS_COUNT } from '@shared/constants';
import { DAY_LABELS } from '@shared/scheduleParser';
import { analyzePlan, layoutDayScheduleBlocks } from '@shared/conflictEngine';
import { sanitizeFilename } from '@shared/exporters';
import { downloadBlob } from './download';

const PNG_SCALE = 2;
const LEFT_COL_WIDTH = 86;
const DAY_COL_WIDTH_WEEKEND = 175;
const DAY_COL_WIDTH_WORKDAY = 220;
const HEADER_HEIGHT = 84;
const DAY_HEADER_HEIGHT = 42;
const ROW_HEIGHT = 64;
const UNSCHEDULED_BAND_HEIGHT = 46;
const FOOTER_HEIGHT = 40;
const CANVAS_PAD_X = 24;
const BOTTOM_MARGIN = 20;

const FONT_FAMILY_SANS = '"PingFang SC", "Microsoft YaHei UI", sans-serif';
const FONT_FAMILY_MONO = '"Inter", monospace';

interface PngExportOptions {
  planName: string;
  termLabel: string;
  classes: CourseClass[];
  selectedWeek: number | 'all';
  season: SeasonSchedule;
  showWeekend: boolean;
}

interface CanvasLayoutMetrics {
  days: number;
  dayColW: number;
  gridWidth: number;
  gridBottom: number;
  width: number;
  height: number;
  unscheduledBandH: number;
}

function drawRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * 按像素宽度折行并截断末行文本（按 Unicode 码点安全切分，避免拆断 emoji 等代理对）。
 */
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

function drawHeader(
  ctx: CanvasRenderingContext2D,
  opts: PngExportOptions,
  analysis: PlanAnalysis,
  weekTag: string,
): void {
  ctx.fillStyle = '#0F172A';
  ctx.font = `700 22px ${FONT_FAMILY_SANS}`;
  ctx.fillText(`仙交排课大师 · ${opts.planName}`, CANVAS_PAD_X, 38);

  const seasonTag = opts.season === 'winter' ? '冬春季作息' : '夏秋季作息';
  const { creditSummary } = analysis;
  const subtitle = `${opts.termLabel}  |  ${weekTag}  |  ${seasonTag}  |  共 ${creditSummary.courseCount} 门课 · ${creditSummary.total} 学分（计划内 ${creditSummary.inPlan} / 跨选 ${creditSummary.crossSelect} / 通识 ${creditSummary.general}）`;
  ctx.fillStyle = '#64748B';
  ctx.font = `400 13px ${FONT_FAMILY_SANS}`;
  ctx.fillText(subtitle, CANVAS_PAD_X, 64);
}

function drawGridFramework(
  ctx: CanvasRenderingContext2D,
  metrics: CanvasLayoutMetrics,
  season: SeasonSchedule,
): void {
  const bell = XJTU_BELL_SCHEDULE[season];
  const gridTop = HEADER_HEIGHT;
  const gridLeft = CANVAS_PAD_X;
  const totalGridH = DAY_HEADER_HEIGHT + ROW_HEIGHT * PERIODS_PER_DAY;

  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(gridLeft, gridTop, metrics.gridWidth, DAY_HEADER_HEIGHT);
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 1;
  ctx.strokeRect(gridLeft, gridTop, metrics.gridWidth, totalGridH);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#334155';
  ctx.font = `600 14px ${FONT_FAMILY_SANS}`;
  ctx.fillText('节次', gridLeft + LEFT_COL_WIDTH / 2, gridTop + DAY_HEADER_HEIGHT / 2);

  for (let dayIdx = 0; dayIdx < metrics.days; dayIdx++) {
    const x = gridLeft + LEFT_COL_WIDTH + dayIdx * metrics.dayColW;
    ctx.beginPath();
    ctx.moveTo(x, gridTop);
    ctx.lineTo(x, gridTop + totalGridH);
    ctx.strokeStyle = '#E2E8F0';
    ctx.stroke();

    ctx.fillStyle = '#1E293B';
    ctx.font = `600 14px ${FONT_FAMILY_SANS}`;
    ctx.fillText(DAY_LABELS[dayIdx], x + metrics.dayColW / 2, gridTop + DAY_HEADER_HEIGHT / 2);
  }

  for (let periodIdx = 0; periodIdx < PERIODS_PER_DAY; periodIdx++) {
    const y = gridTop + DAY_HEADER_HEIGHT + periodIdx * ROW_HEIGHT;
    const isMajorBreak = periodIdx === 4 || periodIdx === 8;
    ctx.beginPath();
    ctx.moveTo(gridLeft, y);
    ctx.lineTo(gridLeft + metrics.gridWidth, y);
    ctx.strokeStyle = isMajorBreak ? '#CBD5E1' : '#F1F5F9';
    ctx.lineWidth = isMajorBreak ? 1.5 : 1;
    ctx.stroke();

    const periodInfo = bell[periodIdx];
    ctx.fillStyle = '#334155';
    ctx.font = `600 13px ${FONT_FAMILY_SANS}`;
    ctx.fillText(`第 ${periodInfo.period} 节`, gridLeft + LEFT_COL_WIDTH / 2, y + 22);
    ctx.fillStyle = '#94A3B8';
    ctx.font = `400 11px ${FONT_FAMILY_MONO}`;
    ctx.fillText(`${periodInfo.start}-${periodInfo.end}`, gridLeft + LEFT_COL_WIDTH / 2, y + 42);
  }
}

function drawCourseCards(
  ctx: CanvasRenderingContext2D,
  metrics: CanvasLayoutMetrics,
  classes: CourseClass[],
  selectedWeek: number | 'all',
  analysis: PlanAnalysis,
): void {
  const gridTop = HEADER_HEIGHT;
  const gridLeft = CANVAS_PAD_X;

  for (let day = 1; day <= metrics.days; day++) {
    const blocks: Array<{
      course: CourseClass;
      startPeriod: number;
      endPeriod: number;
      weekText: string;
      location: string;
    }> = [];

    for (const course of classes) {
      for (const session of course.sessions) {
        if (session.dayOfWeek !== day) continue;
        if (selectedWeek !== 'all' && !session.weeks.includes(selectedWeek)) continue;
        blocks.push({
          course,
          startPeriod: session.startPeriod,
          endPeriod: session.endPeriod,
          weekText: session.weekText,
          location: session.location,
        });
      }
    }

    const placedBlocks = layoutDayScheduleBlocks(blocks);
    for (const item of placedBlocks) {
      const colW = (metrics.dayColW - 8) / item.totalCols;
      const x = gridLeft + LEFT_COL_WIDTH + (day - 1) * metrics.dayColW + 4 + item.col * colW;
      const y = gridTop + DAY_HEADER_HEIGHT + (item.startPeriod - 1) * ROW_HEIGHT + 3;
      const w = colW - 3;
      const h = (item.endPeriod - item.startPeriod + 1) * ROW_HEIGHT - 6;

      const meta = COURSE_POOL_META[item.course.classType];
      const isConflict = analysis.conflicts.some(
        (cf) =>
          (cf.classAId === item.course.teachingClassId ||
            cf.classBId === item.course.teachingClassId) &&
          cf.dayOfWeek === day &&
          (selectedWeek === 'all' || cf.overlapWeeks.includes(selectedWeek)) &&
          cf.overlapPeriods.some((p) => p >= item.startPeriod && p <= item.endPeriod),
      );

      drawRoundRect(ctx, x, y, w, h, 8);
      ctx.fillStyle = isConflict ? '#FEF2F2' : meta.bgLight;
      ctx.fill();
      ctx.strokeStyle = isConflict ? '#EF4444' : meta.borderLight;
      ctx.lineWidth = isConflict ? 1.5 : 1;
      ctx.stroke();

      drawRoundRect(ctx, x, y, 4, h, 2);
      ctx.fillStyle = isConflict ? '#DC2626' : meta.color;
      ctx.fill();

      ctx.save();
      ctx.beginPath();
      ctx.rect(x + 6, y + 4, w - 10, h - 8);
      ctx.clip();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = isConflict ? '#991B1B' : meta.textDark;
      ctx.font = `600 12px ${FONT_FAMILY_SANS}`;
      const maxTextWidth = w - 14;
      let cursorY = y + 7;
      for (const line of wrapText(ctx, item.course.courseName, maxTextWidth, 2)) {
        ctx.fillText(line, x + 9, cursorY);
        cursorY += 15;
      }

      ctx.fillStyle = '#475569';
      ctx.font = `400 10.5px ${FONT_FAMILY_SANS}`;
      if (item.course.teacherName && cursorY + 13 < y + h - 4) {
        const teacherLine = wrapText(
          ctx,
          `${item.course.teacherName} · ${item.course.credit}学分`,
          maxTextWidth,
          1,
        )[0];
        if (teacherLine) {
          ctx.fillText(teacherLine, x + 9, cursorY + 2);
          cursorY += 15;
        }
      }
      if (item.location && cursorY + 13 < y + h - 4) {
        const locLine = wrapText(ctx, item.location, maxTextWidth, 1)[0];
        if (locLine) {
          ctx.fillText(locLine, x + 9, cursorY + 2);
          cursorY += 15;
        }
      }
      if (cursorY + 12 < y + h - 4) {
        ctx.fillStyle = '#64748B';
        const weekLine = wrapText(ctx, `${item.weekText} · ${meta.shortLabel}`, maxTextWidth, 1)[0];
        if (weekLine) ctx.fillText(weekLine, x + 9, cursorY + 2);
      }
      ctx.restore();
    }
  }
}

function drawUnscheduledBand(
  ctx: CanvasRenderingContext2D,
  metrics: CanvasLayoutMetrics,
  unscheduled: readonly CourseClass[],
): void {
  if (unscheduled.length === 0) return;
  const bandY = metrics.gridBottom + 8;
  drawRoundRect(ctx, CANVAS_PAD_X, bandY, metrics.gridWidth, 34, 8);
  ctx.fillStyle = '#F0FDFA';
  ctx.fill();
  ctx.strokeStyle = '#99F6E4';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#115E59';
  ctx.font = `600 12px ${FONT_FAMILY_SANS}`;
  const summaryText = `未排固定节次 / 实践实习（${unscheduled.length} 门）：${unscheduled
    .map((course) => {
      const detail = [
        `${course.credit}学分`,
        course.teacherName || '',
        course.classTime && course.classTime !== '时间待定' ? course.classTime : '不占固定节次',
      ]
        .filter(Boolean)
        .join('·');
      return `${course.courseName}(${detail})`;
    })
    .join('；')}`;
  const line = wrapText(ctx, summaryText, metrics.gridWidth - 24, 1)[0] ?? summaryText;
  ctx.fillText(line, CANVAS_PAD_X + 12, bandY + 17);
}

function drawLegendFooter(ctx: CanvasRenderingContext2D, metrics: CanvasLayoutMetrics): void {
  const footerY = metrics.gridBottom + metrics.unscheduledBandH + 22;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  let legendX = CANVAS_PAD_X;

  for (const meta of Object.values(COURSE_POOL_META)) {
    ctx.fillStyle = meta.color;
    drawRoundRect(ctx, legendX, footerY - 5, 10, 10, 3);
    ctx.fill();
    ctx.fillStyle = '#475569';
    ctx.font = `500 12px ${FONT_FAMILY_SANS}`;
    ctx.fillText(meta.label, legendX + 15, footerY);
    legendX += ctx.measureText(meta.label).width + 34;
  }

  ctx.textAlign = 'right';
  ctx.fillStyle = '#94A3B8';
  ctx.font = '400 11px "Inter", sans-serif';
  ctx.fillText('Generated by XJTU-ClasssSheduleMaster', metrics.width - CANVAS_PAD_X, footerY);
}

/**
 * 纯 Canvas 2x 高清课表渲染导出器，生成带作息表、冲突高亮与未排节次汇总的 PNG 图片并下载。
 */
export async function exportTimetablePng(opts: PngExportOptions): Promise<void> {
  const days = opts.showWeekend ? DAYS_PER_WEEK : WORKDAYS_COUNT;
  const dayColW = opts.showWeekend ? DAY_COL_WIDTH_WEEKEND : DAY_COL_WIDTH_WORKDAY;
  const analysis = analyzePlan(opts.classes);
  const unscheduled = opts.classes.filter((course) => course.sessions.length === 0);
  const unscheduledBandH = unscheduled.length > 0 ? UNSCHEDULED_BAND_HEIGHT : 0;
  const gridWidth = LEFT_COL_WIDTH + dayColW * days;
  const gridBottom = HEADER_HEIGHT + DAY_HEADER_HEIGHT + ROW_HEIGHT * PERIODS_PER_DAY;
  const metrics: CanvasLayoutMetrics = {
    days,
    dayColW,
    gridWidth,
    gridBottom,
    width: CANVAS_PAD_X * 2 + gridWidth,
    height: gridBottom + unscheduledBandH + FOOTER_HEIGHT + BOTTOM_MARGIN,
    unscheduledBandH,
  };

  const canvas = document.createElement('canvas');
  canvas.width = metrics.width * PNG_SCALE;
  canvas.height = metrics.height * PNG_SCALE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法取得 Canvas 绘图环境');

  ctx.scale(PNG_SCALE, PNG_SCALE);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, metrics.width, metrics.height);

  const weekTag = opts.selectedWeek === 'all' ? '全学期总览' : `第 ${opts.selectedWeek} 周课表`;
  drawHeader(ctx, opts, analysis, weekTag);
  drawGridFramework(ctx, metrics, opts.season);
  drawCourseCards(ctx, metrics, opts.classes, opts.selectedWeek, analysis);
  drawUnscheduledBand(ctx, metrics, unscheduled);
  drawLegendFooter(ctx, metrics);

  const filename = `${sanitizeFilename(opts.planName, 'schedule')}-${sanitizeFilename(weekTag, 'all')}.png`;
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result) resolve(result);
      else reject(new Error('无法生成 PNG 图片'));
    }, 'image/png');
  });
  downloadBlob(blob, filename);
}
