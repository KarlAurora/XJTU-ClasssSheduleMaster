import { describe, expect, it } from 'vitest';
import {
  collectInPlanPeCourseKeys,
  matchesCoursePoolFilter,
} from '../shared/courseClassification';
import type { CoursePoolType } from '../shared/types';

describe('course browser pool filter', () => {
  it('includes recommended, in-plan cross-selection, and student-plan PE but not unrelated pools', () => {
    const pools: CoursePoolType[] = ['TJKC', 'FANKC', 'FAWKC', 'XGXK', 'TYKC', 'MANUAL'];
    expect(pools.filter((classType) => matchesCoursePoolFilter({ classType }, 'IN_PLAN'))).toEqual([
      'TJKC',
      'FANKC',
      'TYKC',
    ]);
    expect(pools.every((classType) => matchesCoursePoolFilter({ classType }, 'ALL'))).toBe(true);
    expect(
      matchesCoursePoolFilter({ classType: 'TYKC', isPreselected: true }, 'PRESELECTED'),
    ).toBe(true);
    expect(
      matchesCoursePoolFilter({ classType: 'TJKC', isPreselected: false }, 'PRESELECTED'),
    ).toBe(false);
  });

  it('keeps student-plan PE parallel classes in IN_PLAN while excluding cross-grade jwxt-only PE', () => {
    const catalog = [
      {
        classType: 'TYKC' as const,
        courseKey: 'PHED109350::TYKC',
        dataSource: 'xkfw' as const,
        isPreselected: false,
      },
      {
        classType: 'TYKC' as const,
        courseKey: 'PHED109350::TYKC',
        dataSource: 'jwxt' as const,
        isPreselected: false,
      },
      {
        classType: 'TYKC' as const,
        courseKey: 'PHED109050::TYKC',
        dataSource: 'jwxt' as const,
        isPreselected: false,
      },
      {
        classType: 'TYKC' as const,
        courseKey: 'PHED109150::TYKC',
        dataSource: 'jwxt' as const,
        isPreselected: true,
      },
    ];

    const inPlanPeKeys = collectInPlanPeCourseKeys(catalog);
    expect(Array.from(inPlanPeKeys)).toEqual(['PHED109350::TYKC', 'PHED109150::TYKC']);

    // 本学期体育4 的 xkfw 与 jwxt 平行班均留在 IN_PLAN
    expect(matchesCoursePoolFilter(catalog[0], 'IN_PLAN', { inPlanPeKeys })).toBe(true);
    expect(matchesCoursePoolFilter(catalog[1], 'IN_PLAN', { inPlanPeKeys })).toBe(true);
    // 跨年级纯教务体育1 不污染默认 IN_PLAN 视图
    expect(matchesCoursePoolFilter(catalog[2], 'IN_PLAN', { inPlanPeKeys })).toBe(false);
    // 系统已选体育课始终留在 IN_PLAN
    expect(matchesCoursePoolFilter(catalog[3], 'IN_PLAN', { inPlanPeKeys })).toBe(true);
  });
});
