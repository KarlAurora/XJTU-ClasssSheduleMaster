import { solveSchedules } from '@shared/autoScheduler';
import type { CourseClass, CourseGroup, SchedulerPreferences, SchedulerResult } from '@shared/types';

export interface SchedulerRequest {
  lockedClasses: CourseClass[];
  targetGroups: CourseGroup[];
  prefs: SchedulerPreferences;
}

export type SchedulerResponse =
  | { result: SchedulerResult }
  | { error: string };

self.onmessage = ({ data }: MessageEvent<SchedulerRequest>) => {
  try {
    const result = solveSchedules(data.lockedClasses, data.targetGroups, data.prefs);
    self.postMessage({ result } satisfies SchedulerResponse);
  } catch (err) {
    self.postMessage({
      error: err instanceof Error ? err.message : '排课计算失败',
    } satisfies SchedulerResponse);
  }
};
