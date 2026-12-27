import { describe, expect, it } from 'vitest';
import { createDefaultWorkspace, applyCatalogSync, isSameCatalogRound, missingSelectionsOnSync } from '../src/lib/storage';
import { createDemoSnapshot } from '../shared/demoData';

const snapshot = { ...createDemoSnapshot(), source: 'xkfw' as const, batchCode: 'round-a', studentCode: '123' };

describe('catalog synchronization', () => {
  it('keeps custom plan names, selection ranks, active plan, training plan and overrides on refresh', () => {
    const ws = createDefaultWorkspace(snapshot);
    ws.plans[0].name = '我的方案';
    ws.plans[0].selections[0].volunteerRank = '4';
    ws.activePlanId = ws.plans[1].id;
    ws.trainingPlan[0].completed = true;
    const updated = { ...snapshot, exportedAt: '2026-12-20T00:00:00Z' };
    const result = applyCatalogSync(ws, updated);
    expect(result.catalog).toBe(updated);
    expect(result.plans).toBe(ws.plans);
    expect(result.activePlanId).toBe(ws.activePlanId);
    expect(result.trainingPlan).toBe(ws.trainingPlan);
    expect(result.poolOverrides).toBe(ws.poolOverrides);
  });

  it('detects missing classes before refresh without silently deleting other selections', () => {
    const ws = createDefaultWorkspace(snapshot);
    const id = ws.plans[0].selections[0].teachingClassId;
    const updated = { ...snapshot, courses: snapshot.courses.filter(c => c.teachingClassId !== id) };
    expect(missingSelectionsOnSync(ws, updated)).toContain(id);
    const result = applyCatalogSync(ws, updated);
    expect(result.plans[0].selections).toEqual(ws.plans[0].selections.filter(s => s.teachingClassId !== id));
  });

  it('does not mix demo, other accounts or another round into old plans', () => {
    const ws = createDefaultWorkspace(snapshot);
    const anotherRound = { ...snapshot, batchCode: 'round-b' };
    expect(isSameCatalogRound(snapshot, { ...snapshot, studentCode: '456' })).toBe(false);
    expect(isSameCatalogRound({ ...snapshot, source: 'demo' }, snapshot)).toBe(false);
    expect(isSameCatalogRound(snapshot, anotherRound)).toBe(false);
    ws.plans[0].name = '旧方案';
    expect(applyCatalogSync(ws, anotherRound).plans[0].name).not.toBe('旧方案');
  });
});
