import { describe, expect, it } from 'vitest';
import { createDefaultWorkspace, applyCatalogSync } from '../src/lib/storage';
import { createDemoSnapshot } from '../shared/demoData';

const snapshot = { ...createDemoSnapshot(), source: 'xkfw' as const, batchCode: '20252026201', studentCode: '123' };

describe('catalog synchronization', () => {
  it('keeps plans and user settings across rounds in the same term', () => {
    const ws = createDefaultWorkspace(snapshot);
    ws.plans[0].name = '我的方案';
    ws.plans[0].selections[0].volunteerRank = '4';
    ws.activePlanId = ws.plans[1].id;
    ws.trainingPlan[0].completed = true;
    ws.manualCourses = [{ ...snapshot.courses[0], teachingClassId: 'MANUAL-1', dataSource: 'manual' }];
    ws.crossSelectCourses = [{ ...snapshot.courses[0], teachingClassId: 'cross-1' }];
    const updated = { ...snapshot, batchCode: '20252026202', exportedAt: '2026-12-20T00:00:00Z' };
    const result = applyCatalogSync(ws, updated);
    expect(result.catalog.batchCode).toBe(updated.batchCode);
    expect(result.plans).toBe(ws.plans);
    expect(result.activePlanId).toBe(ws.activePlanId);
    expect(result.trainingPlan).toBe(ws.trainingPlan);
    expect(result.manualCourses).toBe(ws.manualCourses);
    expect(result.crossSelectCourses).toBe(ws.crossSelectCourses);
  });

  it('retains referenced classes missing from a partial sync', () => {
    const ws = createDefaultWorkspace(snapshot);
    const id = ws.plans[0].selections[0].teachingClassId;
    const updated = { ...snapshot, courses: snapshot.courses.filter(c => c.teachingClassId !== id) };
    const result = applyCatalogSync(ws, updated);
    expect(result.plans).toBe(ws.plans);
    expect(result.crossSelectCourses.some(c => c.teachingClassId === id)).toBe(true);
  });

  it('adds newly selected courses without overriding other simulated teaching classes', () => {
    const ws = createDefaultWorkspace(snapshot);
    const c = snapshot.courses.find(c => !snapshot.selectedIds.includes(c.teachingClassId) &&
      !snapshot.courses.some(other => snapshot.selectedIds.includes(other.teachingClassId) && other.courseKey === c.courseKey))!;
    const alternative = { ...c, teachingClassId: 'alternative' };
    ws.crossSelectCourses.push(alternative);
    ws.plans[0].selections.push({ teachingClassId: alternative.teachingClassId });
    const result = applyCatalogSync(ws, { ...snapshot, selectedIds: [...snapshot.selectedIds, c.teachingClassId] });
    expect(result.plans[0]).toBe(ws.plans[0]);
    expect(result.plans[1].selections).toContainEqual({ teachingClassId: c.teachingClassId, locked: true, volunteerRank: '' });
  });

  it('retains personal additions on an actual term change and discards demo plans when connecting', () => {
    const ws = createDefaultWorkspace(snapshot);
    ws.plans[0].name = '旧方案';
    ws.manualCourses = [{ ...snapshot.courses[0], teachingClassId: 'MANUAL-1', dataSource: 'manual' }];
    const result = applyCatalogSync(ws, { ...snapshot, batchCode: '20262027101', termLabel: '2026-2027学年第一学期' });
    expect(result.plans[0].name).not.toBe('旧方案');
    expect(result.manualCourses).toBe(ws.manualCourses);
    const demo = createDefaultWorkspace();
    demo.plans[0].name = '演示方案';
    expect(applyCatalogSync(demo, snapshot).plans[0].name).not.toBe('演示方案');
  });

  it('keeps known system selection information when syncing the same term from JWXT only', () => {
    const ws = createDefaultWorkspace(snapshot);
    const result = applyCatalogSync(ws, { ...snapshot, batchCode: 'JWXT-2025-2026-2', studentCode: undefined, selectedIds: [], courses: snapshot.courses.map(c => ({ ...c, isPreselected: false })) });
    expect(result.catalog.selectedIds).toEqual(snapshot.selectedIds);
    expect(result.catalog.studentCode).toBe(snapshot.studentCode);
    expect(result.catalog.courses.filter(c => c.isPreselected).map(c => c.teachingClassId)).toEqual(snapshot.selectedIds);
  });
});
