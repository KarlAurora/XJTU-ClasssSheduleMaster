import { useEffect, useRef, useState } from 'react';
import {
  flushHotUserToLocalStorage,
  hasIndexedDbCatalogHint,
  loadWorkspace,
  loadWorkspaceAsync,
  saveWorkspaceAsync,
  type PersistedWorkspace,
  type WorkspaceSaveRefs,
} from '../lib/storage';

const WORKSPACE_SAVE_DEBOUNCE_MS = 250;

/**
 * 管理工作区状态、首屏 IndexedDB 异步水合、防抖落盘以及 pagehide 同步热刷盘。
 */
export function usePersistedWorkspace(showToast: (message: string) => void) {
  const [workspace, setWorkspace] = useState<PersistedWorkspace>(() => loadWorkspace());
  const [isHydratingStorage, setIsHydratingStorage] = useState<boolean>(() =>
    hasIndexedDbCatalogHint(),
  );

  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const saveRefsRef = useRef<WorkspaceSaveRefs>({});
  const hasWarnedQuotaRef = useRef(false);
  const isStorageHydratedRef = useRef(!hasIndexedDbCatalogHint());
  const shouldSkipNextSaveRef = useRef(true);
  const hasUserMutatedBeforeHydrateRef = useRef(false);

  useEffect(() => {
    let isCancelled = false;
    const hasIdbHint = hasIndexedDbCatalogHint();

    (async () => {
      try {
        const loadedRefs: WorkspaceSaveRefs = {};
        const loaded = await loadWorkspaceAsync(loadedRefs);
        if (isCancelled) return;
        if (hasIdbHint || !hasUserMutatedBeforeHydrateRef.current) {
          saveRefsRef.current = loadedRefs;
          shouldSkipNextSaveRef.current = true;
          isStorageHydratedRef.current = true;
          setWorkspace(loaded);
        }
      } finally {
        if (!isCancelled) {
          isStorageHydratedRef.current = true;
          setIsHydratingStorage(false);
        }
      }
    })();

    return () => {
      isCancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isStorageHydratedRef.current) {
      hasUserMutatedBeforeHydrateRef.current = true;
      return;
    }
    if (shouldSkipNextSaveRef.current) {
      shouldSkipNextSaveRef.current = false;
      return;
    }
    const timer = setTimeout(() => {
      void saveWorkspaceAsync(workspaceRef.current, saveRefsRef.current).then((res) => {
        if (res.quotaExceeded && !hasWarnedQuotaRef.current) {
          hasWarnedQuotaRef.current = true;
          showToast('浏览器本地存储空间已满，请前往「导入导出」备份存档或清理冗余跨选课程');
        } else if (!res.ok && !hasWarnedQuotaRef.current) {
          hasWarnedQuotaRef.current = true;
          showToast('工作区保存失败，请先导出备份');
        } else if (res.ok) {
          hasWarnedQuotaRef.current = false;
        }
      });
    }, WORKSPACE_SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [workspace, showToast]);

  useEffect(() => {
    const flushOnHide = () => {
      if (!isStorageHydratedRef.current) return;
      flushHotUserToLocalStorage(workspaceRef.current, saveRefsRef.current);
    };
    window.addEventListener('pagehide', flushOnHide);
    return () => window.removeEventListener('pagehide', flushOnHide);
  }, []);

  return {
    workspace,
    setWorkspace,
    workspaceRef,
    isHydratingStorage,
  };
}
