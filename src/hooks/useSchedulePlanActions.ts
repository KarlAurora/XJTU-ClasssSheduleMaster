import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { CourseClass, SchedulePlan } from '@shared/types';
import {
  addCourseSelection,
  buildPreselectedSelections,
  buildSelectionsFromSchedule,
} from '@shared/planSelections';
import { getActivePlan, type PersistedWorkspace } from '../lib/storage';

/**
 * 封装模拟方案 CRUD 及教学班选入、换班、锁定、志愿标注与应用自动排课结果等状态操作。
 */
export function useSchedulePlanActions(
  setWorkspace: Dispatch<SetStateAction<PersistedWorkspace>>,
  workspaceRef: MutableRefObject<PersistedWorkspace>,
  courseMapRef: MutableRefObject<Map<string, CourseClass>>,
  showToast: (message: string) => void,
) {
  const updateActivePlan = useCallback(
    (updater: (plan: SchedulePlan) => SchedulePlan) => {
      setWorkspace((prev) => {
        const targetId = getActivePlan(prev).id;
        return {
          ...prev,
          plans: prev.plans.map((plan) =>
            plan.id === targetId
              ? { ...updater(plan), updatedAt: new Date().toISOString() }
              : plan,
          ),
        };
      });
    },
    [setWorkspace],
  );

  const handleToggleCourseClass = useCallback(
    (cls: CourseClass) => {
      const currentPlan = getActivePlan(workspaceRef.current);
      const existing = currentPlan.selections.find(
        (sel) => sel.teachingClassId === cls.teachingClassId,
      );

      if (existing) {
        if (existing.locked) {
          showToast(`「${cls.courseName}」已锁定，请先解锁后再移出`);
          return;
        }
        updateActivePlan((plan) => ({
          ...plan,
          selections: plan.selections.filter(
            (sel) => sel.teachingClassId !== cls.teachingClassId,
          ),
        }));
        showToast(`已从「${currentPlan.name}」移出《${cls.courseName}》`);
        return;
      }

      const defaultRank = cls.isPreselected ? '' : '1';
      const result = addCourseSelection(
        currentPlan.selections,
        cls,
        courseMapRef.current,
        defaultRank,
      );
      if (result.status === 'locked') {
        showToast('同门课已有锁定教学班，请先解锁后再换班');
        return;
      }
      updateActivePlan((plan) => ({
        ...plan,
        selections: addCourseSelection(plan.selections, cls, courseMapRef.current, defaultRank)
          .selections,
      }));
      showToast(
        result.status === 'replaced'
          ? `已将《${cls.courseName}》切换至 ${cls.teacherName} 教学班`
          : `已加入《${cls.courseName}》（${cls.teacherName}）`,
      );
    },
    [courseMapRef, showToast, updateActivePlan, workspaceRef],
  );

  const handleToggleLock = useCallback(
    (teachingClassId: string) => {
      updateActivePlan((plan) => ({
        ...plan,
        selections: plan.selections.map((sel) =>
          sel.teachingClassId === teachingClassId ? { ...sel, locked: !sel.locked } : sel,
        ),
      }));
    },
    [updateActivePlan],
  );

  const handleSetVolunteerRank = useCallback(
    (teachingClassId: string, rank: string) => {
      updateActivePlan((plan) => ({
        ...plan,
        selections: plan.selections.map((sel) =>
          sel.teachingClassId === teachingClassId ? { ...sel, volunteerRank: rank } : sel,
        ),
      }));
    },
    [updateActivePlan],
  );

  const handleRemoveClass = useCallback(
    (teachingClassId: string) => {
      updateActivePlan((plan) => ({
        ...plan,
        selections: plan.selections.filter((sel) => sel.teachingClassId !== teachingClassId),
      }));
    },
    [updateActivePlan],
  );

  const handleClearUnlocked = useCallback(() => {
    updateActivePlan((plan) => ({
      ...plan,
      selections: plan.selections.filter((sel) => sel.locked),
    }));
    showToast('已清空所有未锁定课程');
  }, [showToast, updateActivePlan]);

  const handleSelectPlan = useCallback(
    (id: string) => {
      setWorkspace((prev) => ({ ...prev, activePlanId: id }));
    },
    [setWorkspace],
  );

  const handleCreatePlan = useCallback(() => {
    const now = new Date().toISOString();
    const id = `plan-${Date.now()}`;
    let createdName = '';
    setWorkspace((prev) => {
      createdName = `方案 ${prev.plans.length + 1}`;
      const newPlan: SchedulePlan = {
        id,
        name: createdName,
        createdAt: now,
        updatedAt: now,
        selections: buildPreselectedSelections(prev.catalog.selectedIds),
      };
      return { ...prev, plans: [...prev.plans, newPlan], activePlanId: id };
    });
    showToast(`已新建「${createdName || '新方案'}」`);
  }, [setWorkspace, showToast]);

  const handleDuplicatePlan = useCallback(
    (sourceId: string) => {
      const now = new Date().toISOString();
      const id = `plan-${Date.now()}`;
      let copyName = '';
      setWorkspace((prev) => {
        const source = prev.plans.find((plan) => plan.id === sourceId);
        if (!source) return prev;
        copyName = `${source.name} 副本`;
        const copy: SchedulePlan = {
          ...source,
          id,
          name: copyName,
          createdAt: now,
          updatedAt: now,
          selections: source.selections.map((sel) => ({ ...sel })),
        };
        return { ...prev, plans: [...prev.plans, copy], activePlanId: id };
      });
      if (copyName) showToast(`已复制出「${copyName}」用于方案对比`);
    },
    [setWorkspace, showToast],
  );

  const handleRenamePlan = useCallback(
    (id: string, name: string) => {
      setWorkspace((prev) => ({
        ...prev,
        plans: prev.plans.map((plan) => (plan.id === id ? { ...plan, name } : plan)),
      }));
    },
    [setWorkspace],
  );

  const handleDeletePlan = useCallback(
    (id: string) => {
      setWorkspace((prev) => {
        if (prev.plans.length <= 1) return prev;
        const rest = prev.plans.filter((plan) => plan.id !== id);
        return {
          ...prev,
          plans: rest,
          activePlanId: prev.activePlanId === id ? rest[0].id : prev.activePlanId,
        };
      });
    },
    [setWorkspace],
  );

  const handleApplyAutoSchedule = useCallback(
    (classes: CourseClass[]) => {
      updateActivePlan((plan) => ({
        ...plan,
        selections: buildSelectionsFromSchedule(classes, plan.selections),
      }));
      showToast(`已应用智能无冲突方案（共 ${classes.length} 门课）`);
    },
    [showToast, updateActivePlan],
  );

  const handleSaveAutoScheduleAsNew = useCallback(
    (name: string, classes: CourseClass[]) => {
      const now = new Date().toISOString();
      const id = `plan-${Date.now()}`;
      setWorkspace((prev) => {
        const currentPlan = getActivePlan(prev);
        const newPlan: SchedulePlan = {
          id,
          name,
          createdAt: now,
          updatedAt: now,
          selections: buildSelectionsFromSchedule(classes, currentPlan.selections),
        };
        return { ...prev, plans: [...prev.plans, newPlan], activePlanId: id };
      });
      showToast(`已保存新方案「${name}」`);
    },
    [setWorkspace, showToast],
  );

  return {
    handleToggleCourseClass,
    handleToggleLock,
    handleSetVolunteerRank,
    handleRemoveClass,
    handleClearUnlocked,
    handleSelectPlan,
    handleCreatePlan,
    handleDuplicatePlan,
    handleRenamePlan,
    handleDeletePlan,
    handleApplyAutoSchedule,
    handleSaveAutoScheduleAsNew,
  };
}
