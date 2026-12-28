import { describe, expect, it } from 'vitest';
import { matchesCoursePoolFilter } from '../shared/courseClassification';
import type { CoursePoolType } from '../shared/types';

describe('course browser pool filter', () => {
  it('includes recommended and in-plan cross-selection but not unrelated pools', () => {
    const pools: CoursePoolType[] = ['TJKC', 'FANKC', 'FAWKC', 'XGXK', 'TYKC', 'MANUAL'];
    expect(pools.filter(classType => matchesCoursePoolFilter({ classType }, 'IN_PLAN')))
      .toEqual(['TJKC', 'FANKC']);
    expect(pools.every(classType => matchesCoursePoolFilter({ classType }, 'ALL'))).toBe(true);
    expect(matchesCoursePoolFilter({ classType: 'TYKC', isPreselected: true }, 'PRESELECTED')).toBe(true);
    expect(matchesCoursePoolFilter({ classType: 'TJKC', isPreselected: false }, 'PRESELECTED')).toBe(false);
  });
});
