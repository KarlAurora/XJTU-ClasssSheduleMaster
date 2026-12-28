import { useMemo } from 'react';
import { MAX_TIMETABLE_VIEW_WEEK } from '@shared/constants';
import type { CourseClass, TimeConflict } from '@shared/types';
import { checkSessionOverlap, layoutDayScheduleBlocks } from '@shared/conflictEngine';

export interface TimetableRenderBlock {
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

interface RawDaySessionItem {
  key: string;
  cls: CourseClass;
  startPeriod: number;
  endPeriod: number;
  weeks: number[];
  weekText: string;
  location: string;
  isGhost: boolean;
}

function collectDaySessionItems(
  classes: readonly CourseClass[],
  day: number,
  selectedWeek: number | 'all',
  ghostClass?: CourseClass,
): RawDaySessionItem[] {
  const items: RawDaySessionItem[] = [];
  for (const cls of classes) {
    for (let idx = 0; idx < cls.sessions.length; idx++) {
      const session = cls.sessions[idx];
      if (session.dayOfWeek !== day) continue;
      if (selectedWeek !== 'all' && !session.weeks.includes(selectedWeek)) continue;
      items.push({
        key: `${cls.teachingClassId}-${idx}`,
        cls,
        startPeriod: session.startPeriod,
        endPeriod: session.endPeriod,
        weeks: session.weeks,
        weekText: session.weekText,
        location: session.location,
        isGhost: false,
      });
    }
  }

  if (ghostClass) {
    for (let idx = 0; idx < ghostClass.sessions.length; idx++) {
      const session = ghostClass.sessions[idx];
      if (session.dayOfWeek !== day) continue;
      if (selectedWeek !== 'all' && !session.weeks.includes(selectedWeek)) continue;
      items.push({
        key: `ghost-${ghostClass.teachingClassId}-${idx}`,
        cls: ghostClass,
        startPeriod: session.startPeriod,
        endPeriod: session.endPeriod,
        weeks: session.weeks,
        weekText: session.weekText,
        location: session.location,
        isGhost: true,
      });
    }
  }

  return items;
}

function hasRealSessionConflict(
  item: RawDaySessionItem,
  day: number,
  selectedWeek: number | 'all',
  conflicts: readonly TimeConflict[],
): boolean {
  return conflicts.some(
    (conflict) =>
      (conflict.classAId === item.cls.teachingClassId ||
        conflict.classBId === item.cls.teachingClassId) &&
      conflict.dayOfWeek === day &&
      (selectedWeek === 'all' || conflict.overlapWeeks.includes(selectedWeek)) &&
      conflict.overlapPeriods.some(
        (period) => period >= item.startPeriod && period <= item.endPeriod,
      ),
  );
}

function isBlockConflictingInView(
  item: RawDaySessionItem,
  day: number,
  selectedWeek: number | 'all',
  conflicts: readonly TimeConflict[],
  classes: readonly CourseClass[],
  hoveredClass: CourseClass | null,
  hoverConflictingIds: ReadonlySet<string>,
): boolean {
  const effectiveWeeks = selectedWeek === 'all' ? item.weeks : [selectedWeek];
  const blockSession = {
    dayOfWeek: day,
    startPeriod: item.startPeriod,
    endPeriod: item.endPeriod,
    weeks: effectiveWeeks,
    weekText: item.weekText,
    location: item.location,
  };

  if (item.isGhost) {
    return classes.some(
      (course) =>
        course.teachingClassId !== item.cls.teachingClassId &&
        course.courseKey !== item.cls.courseKey &&
        course.sessions.some((session) => Boolean(checkSessionOverlap(blockSession, session))),
    );
  }

  if (hasRealSessionConflict(item, day, selectedWeek, conflicts)) {
    return true;
  }

  if (!hoveredClass || !hoverConflictingIds.has(item.cls.teachingClassId)) {
    return false;
  }

  return hoveredClass.sessions.some((session) =>
    Boolean(checkSessionOverlap(blockSession, session)),
  );
}

function layoutDayBlocks(
  rawItems: RawDaySessionItem[],
  day: number,
  selectedWeek: number | 'all',
  conflicts: readonly TimeConflict[],
  classes: readonly CourseClass[],
  hoveredClass: CourseClass | null,
  hoverConflictingIds: ReadonlySet<string>,
): TimetableRenderBlock[] {
  const positionedBlocks = layoutDayScheduleBlocks(rawItems);
  return positionedBlocks.map((item) => {
    const isConflicted = isBlockConflictingInView(
      item,
      day,
      selectedWeek,
      conflicts,
      classes,
      hoveredClass,
      hoverConflictingIds,
    );
    const sharesSlotWithOtherReal =
      !item.isGhost &&
      positionedBlocks.some(
        (other) =>
          !other.isGhost &&
          other.key !== item.key &&
          !(other.endPeriod < item.startPeriod || other.startPeriod > item.endPeriod),
      );
    return {
      ...item,
      dayOfWeek: day,
      isConflicted,
      isNonOverlappingShare: sharesSlotWithOtherReal && !isConflicted,
    };
  });
}

/**
 * 计算周课表每周活跃节次、基础日列分栏布局，以及仅重排受悬停影响天数的增量预览叠加层。
 */
export function useTimetableLayout(
  classes: CourseClass[],
  conflicts: TimeConflict[],
  hoveredClass: CourseClass | null,
  dayCount: number,
  selectedWeek: number | 'all',
) {
  const weekActivity = useMemo(() => {
    const counts = new Array(MAX_TIMETABLE_VIEW_WEEK + 1).fill(0) as number[];
    for (const course of classes) {
      for (const session of course.sessions) {
        for (const week of session.weeks) {
          if (week >= 1 && week <= MAX_TIMETABLE_VIEW_WEEK) counts[week]++;
        }
      }
    }
    return counts;
  }, [classes]);

  const hoverConflictingIds = useMemo(() => {
    const ids = new Set<string>();
    if (!hoveredClass) return ids;
    for (const course of classes) {
      if (
        course.teachingClassId === hoveredClass.teachingClassId ||
        course.courseKey === hoveredClass.courseKey
      ) {
        continue;
      }
      const hasOverlap = course.sessions.some((sa) =>
        hoveredClass.sessions.some((sb) => Boolean(checkSessionOverlap(sa, sb))),
      );
      if (hasOverlap) ids.add(course.teachingClassId);
    }
    return ids;
  }, [classes, hoveredClass]);

  const baseBlocksByDay = useMemo(() => {
    const emptySet = new Set<string>();
    const byDay = new Map<number, TimetableRenderBlock[]>();
    for (let day = 1; day <= dayCount; day++) {
      const rawItems = collectDaySessionItems(classes, day, selectedWeek);
      byDay.set(
        day,
        layoutDayBlocks(rawItems, day, selectedWeek, conflicts, classes, null, emptySet),
      );
    }
    return byDay;
  }, [classes, dayCount, selectedWeek, conflicts]);

  const blocksByDay = useMemo(() => {
    if (!hoveredClass) return baseBlocksByDay;
    const isHoverAlreadySelected = classes.some(
      (course) => course.teachingClassId === hoveredClass.teachingClassId,
    );
    if (isHoverAlreadySelected) return baseBlocksByDay;

    const affectedDays = new Set<number>();
    for (const session of hoveredClass.sessions) {
      if (session.dayOfWeek < 1 || session.dayOfWeek > dayCount) continue;
      if (selectedWeek !== 'all' && !session.weeks.includes(selectedWeek)) continue;
      affectedDays.add(session.dayOfWeek);
    }
    if (affectedDays.size === 0) return baseBlocksByDay;

    const merged = new Map(baseBlocksByDay);
    for (const day of affectedDays) {
      const rawItems = collectDaySessionItems(classes, day, selectedWeek, hoveredClass);
      merged.set(
        day,
        layoutDayBlocks(
          rawItems,
          day,
          selectedWeek,
          conflicts,
          classes,
          hoveredClass,
          hoverConflictingIds,
        ),
      );
    }
    return merged;
  }, [
    baseBlocksByDay,
    classes,
    hoveredClass,
    dayCount,
    selectedWeek,
    conflicts,
    hoverConflictingIds,
  ]);

  return { weekActivity, blocksByDay };
}
