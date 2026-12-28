import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultWorkspace, flushHotUserToLocalStorage, loadWorkspaceAsync,
  saveWorkspaceAsync, type WorkspaceSaveRefs,
} from '../src/lib/storage';

// Minimal test double for the three-key IndexedDB transaction; values are cloned on write.
function installStorage() {
  const mirror = new Map<string, string>();
  const records = new Map<string, unknown>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => mirror.get(key) ?? null,
    setItem: (key: string, value: string) => mirror.set(key, value),
    removeItem: (key: string) => mirror.delete(key),
  });
  const db = {
    transaction: (_name: string, _mode: string) => {
      const tx = {
        oncomplete: () => {},
        objectStore: () => ({
          get: (key: string) => {
            const request = { result: structuredClone(records.get(key)), onsuccess: () => {} };
            queueMicrotask(() => request.onsuccess());
            return request;
          },
          put: (value: unknown, key: string) => {
            records.set(key, structuredClone(value));
          },
        }),
      };
      setTimeout(() => tx.oncomplete(), 0);
      return tx;
    },
  };
  vi.stubGlobal('indexedDB', {
    open: () => {
      const req = { result: db, onsuccess: () => {} };
      queueMicrotask(() => req.onsuccess());
      return req;
    },
  });
  return { mirror, records };
}

afterEach(() => vi.unstubAllGlobals());

describe('workspace persistence', () => {
  it('does not mark pagehide-only writes as committed, and restores only matching hot state', async () => {
    const { mirror, records } = installStorage();
    const refs: WorkspaceSaveRefs = {};
    const initial = createDefaultWorkspace();
    expect((await saveWorkspaceAsync(initial, refs)).ok).toBe(true);
    const initialRevision = refs.coldRevision;
    const extra = { ...initial.catalog.courses[0], teachingClassId: 'cross-extra' };
    const changed = {
      ...initial, crossSelectCourses: [extra],
      plans: initial.plans.map((p, i) => i === 0 ? {
        ...p, selections: [...p.selections, { teachingClassId: extra.teachingClassId }],
      } : p),
    };
    flushHotUserToLocalStorage(changed, refs);
    expect(refs.crossSelectCourses).toBe(initial.crossSelectCourses);
    expect(JSON.parse(mirror.get('xjtu_schedule_master_user_v2')!).plans)
      .toEqual(initial.plans);
    // Simulate closing before the asynchronous write begins.
    const recovered = await loadWorkspaceAsync();
    expect(recovered.crossSelectCourses).toEqual(changed.crossSelectCourses);
    expect(recovered.plans[0].selections.some(s => s.teachingClassId === 'cross-extra')).toBe(true);
    expect(mirror.has('xjtu_schedule_master_pending_v2')).toBe(false);
    expect((await saveWorkspaceAsync(changed, refs)).ok).toBe(true);
    expect(refs.coldRevision).not.toBe(initialRevision);
    expect(records.get('cross')).toEqual(changed.crossSelectCourses);
    const restoredRefs: WorkspaceSaveRefs = {};
    const restored = await loadWorkspaceAsync(restoredRefs);
    expect(restored.crossSelectCourses[0].teachingClassId).toBe('cross-extra');
    expect(restoredRefs.coldRevision).toBe(refs.coldRevision);
    expect(restoredRefs.crossSelectCourses).toBe(restored.crossSelectCourses);
    expect(restored.plans[0].selections.some(s => s.teachingClassId === 'cross-extra')).toBe(true);

    // Concurrent writes (including a revert to the first cold reference) must preserve
    // the last call's complete snapshot, rather than only updating its hot payload.
    await Promise.all([saveWorkspaceAsync(initial, refs), saveWorkspaceAsync(changed, refs)]);
    expect((await loadWorkspaceAsync()).crossSelectCourses).toHaveLength(1);
    const user = JSON.parse(mirror.get('xjtu_schedule_master_user_v2')!);
    mirror.set('xjtu_schedule_master_user_v2', JSON.stringify({
      ...user, savedAt: user.savedAt + 1000, coldRevision: initialRevision, activePlanId: initial.plans[1].id,
    }));
    expect((await loadWorkspaceAsync()).activePlanId).toBe(initial.activePlanId);
    mirror.set('xjtu_schedule_master_user_v2', JSON.stringify({
      ...user, savedAt: user.savedAt + 1000, activePlanId: initial.plans[1].id,
    }));
    expect((await loadWorkspaceAsync()).activePlanId).toBe(initial.plans[1].id);

    // The user reverts a cold change while an earlier write is still pending.
    const inFlight = saveWorkspaceAsync(initial, refs);
    const reverted = { ...changed, activePlanId: initial.plans[1].id };
    flushHotUserToLocalStorage(reverted, refs);
    await inFlight;
    const afterRevert = await loadWorkspaceAsync();
    expect(afterRevert.crossSelectCourses).toHaveLength(1);
    expect(afterRevert.activePlanId).toBe(initial.plans[1].id);

    // Existing v1.0.2 workspaces have catalogKey but no revision.
    const legacy = { ...(records.get('user') as typeof user) };
    delete legacy.coldRevision;
    records.set('user', legacy);
    mirror.set('xjtu_schedule_master_user_v2', JSON.stringify({
      ...legacy, savedAt: legacy.savedAt + 1000, activePlanId: initial.plans[1].id,
    }));
    const legacyRefs: WorkspaceSaveRefs = {};
    const legacyWorkspace = await loadWorkspaceAsync(legacyRefs);
    expect(legacyWorkspace.activePlanId).toBe(initial.plans[1].id);
    flushHotUserToLocalStorage({ ...legacyWorkspace, activePlanId: initial.plans[0].id }, legacyRefs);
    expect((await loadWorkspaceAsync()).activePlanId).toBe(initial.plans[0].id);
  });
});
