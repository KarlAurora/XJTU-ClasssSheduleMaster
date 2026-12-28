import { describe, expect, it } from 'vitest';
import { createDemoSchoolCourses, createDemoSnapshot } from '../shared/demoData';

describe('demo course provenance', () => {
  it('does not label simulated school courses as official school records', () => {
    const courses = [...createDemoSchoolCourses(), ...createDemoSnapshot().courses];
    expect(courses.length).toBeGreaterThan(0);
    expect(courses.every(c => c.dataSource === 'demo')).toBe(true);
    expect(courses.every(c => c.courseNatureSource === 'inferred')).toBe(true);
  });
});
