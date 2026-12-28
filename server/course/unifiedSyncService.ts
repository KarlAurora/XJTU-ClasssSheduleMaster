import type { CatalogSnapshot, CoursePoolType } from '../../shared/types.js';
import {
  inferTargetTermCodeFromTjkc,
  resolveSelectionTermCode,
} from '../../shared/programPlan.js';
import {
  extractBatchTermCodes,
  extractTermCodeFromCourses,
  inferTermCodeFromBatch,
} from '../../shared/termCode.js';
import type { XjtuCasSession } from '../auth/casClient.js';
import { sanitizeErrorMessage } from '../security.js';
import { mergeXkfwAndJwxtCourses, type UnifiedMergeStats } from './catalogMerger.js';
import type { JwxtMetadata, JwxtSchoolCourseClient } from './jwxtClient.js';
import { mapCampusToJwxtCode } from './jwxtNormalizer.js';
import type { XkfwReadOnlyClient } from './xkfwClient.js';

export interface UnifiedSyncParams {
  campuses?: string[];
  pools?: Array<Exclude<CoursePoolType, 'MANUAL'>>;
  shouldIncludeJwxt: boolean;
  requestedTermCode: string;
  jwxtDepartments?: string[];
}

export interface UnifiedSyncResult {
  snapshot: CatalogSnapshot;
  mergeStats: UnifiedMergeStats;
  jwxtIncluded: boolean;
  jwxtNeedsSafetyVerify: boolean;
  jwxtTermCode: string;
  programPlanIncluded: boolean;
  programPlanName?: string;
  programPlanWarning?: string;
  jwxtWarning?: string;
  syncWarnings?: string[];
}

type JwxtPrewarmResult =
  | { status: 'not_ready'; needsSafetyVerify: boolean }
  | { status: 'error'; err: unknown }
  | {
      status: 'ready';
      meta: JwxtMetadata;
      planOutcome:
        | { ok: true; res: Awaited<ReturnType<JwxtSchoolCourseClient['fetchTrainingPlan']>> }
        | { ok: false; err: unknown };
      earlyTermCode: string;
      earlyJwxtCampuses: string[];
      earlyJwxtCoursesPromise: Promise<
        Awaited<ReturnType<JwxtSchoolCourseClient['fetchCatalogCourses']>>
      > | null;
    };

async function prewarmJwxtContext(
  casSession: XjtuCasSession,
  xkfwClient: XkfwReadOnlyClient,
  jwxtClient: JwxtSchoolCourseClient,
  params: UnifiedSyncParams,
): Promise<JwxtPrewarmResult> {
  try {
    const sso = await casSession.ensureJwxtSso();
    if (!sso.ready) {
      return { status: 'not_ready', needsSafetyVerify: sso.needsSafetyVerify };
    }

    const preKnownBatchCode = casSession.batchCode || '';
    const preKnownBatchName = xkfwClient.getCurrentBatchName();
    const preKnownCampuses = xkfwClient.getCampuses();
    const preKnownCampusMap = new Map(preKnownCampuses.map((campus) => [campus.code, campus.name]));
    const preTargetCampuses =
      params.campuses && params.campuses.length > 0
        ? params.campuses
        : [casSession.campus || preKnownCampuses[0]?.code || '1'];
    const earlyJwxtCampuses = preTargetCampuses
      .map((code) => mapCampusToJwxtCode(code, preKnownCampusMap.get(code) || ''))
      .filter(Boolean);

    const [meta, planOutcome] = await Promise.all([
      jwxtClient.getMetadata(),
      jwxtClient
        .fetchTrainingPlan({ studentProfile: xkfwClient.getStudentProfile() })
        .then((res) => ({ ok: true as const, res }))
        .catch((err) => ({ ok: false as const, err })),
    ]);

    let earlyTermCode = params.requestedTermCode;
    if (!earlyTermCode && extractBatchTermCodes(preKnownBatchName, preKnownBatchCode).length > 0) {
      earlyTermCode = inferTermCodeFromBatch(preKnownBatchName, preKnownBatchCode, meta.terms, '');
    }

    const earlyJwxtCoursesPromise = earlyTermCode
      ? jwxtClient.fetchCatalogCourses({
          termCode: earlyTermCode,
          campusCodes: earlyJwxtCampuses,
          departmentCodes: params.jwxtDepartments,
        })
      : null;
    // 防止并发分支早于主协程 await 拒绝时触发未处理异常
    earlyJwxtCoursesPromise?.catch(() => undefined);

    return {
      status: 'ready',
      meta,
      planOutcome,
      earlyTermCode,
      earlyJwxtCampuses,
      earlyJwxtCoursesPromise,
    };
  } catch (err) {
    return { status: 'error', err };
  }
}

function resolveJwxtSyncTermCode(
  snapshot: CatalogSnapshot,
  meta: JwxtMetadata,
  prefetchedPlan: CatalogSnapshot['programPlan'] | null,
  requestedTermCode: string,
): string {
  if (requestedTermCode) return requestedTermCode;

  const directTermCandidates = extractBatchTermCodes(
    snapshot.batchName || snapshot.termLabel,
    snapshot.batchCode || '',
  );
  const courseTermCandidate = extractTermCodeFromCourses(snapshot.courses);
  if (courseTermCandidate && !directTermCandidates.includes(courseTermCandidate)) {
    directTermCandidates.push(courseTermCandidate);
  }
  if (directTermCandidates.length > 0) {
    return inferTermCodeFromBatch(
      snapshot.batchName || snapshot.termLabel,
      snapshot.batchCode || '',
      meta.terms,
      '',
      snapshot.courses,
    );
  }

  const tjkcTerm = inferTargetTermCodeFromTjkc(snapshot.courses, prefetchedPlan);
  if (tjkcTerm) {
    const termCodeSet = new Set(meta.terms.map((term) => term.code));
    return termCodeSet.size === 0 || termCodeSet.has(tjkcTerm) ? tjkcTerm : '';
  }

  return meta.currentTerm || meta.terms[0]?.code || '';
}

function createEmptyMergeStats(xkfwCount: number): UnifiedMergeStats {
  return {
    xkfwCount,
    jwxtAddedCount: 0,
    jwxtAddedInPlanCount: 0,
    jwxtAddedCrossYearInPlanCount: 0,
    jwxtAddedPeCount: 0,
    jwxtAddedCrossCount: 0,
    jwxtAddedGeneralCount: 0,
    enrichedCount: 0,
  };
}

/**
 * 编排选课系统 (xkfw) 与教务全校课表/培养方案 (jwxt) 的跨集群并行同步与双源合并。
 */
export async function executeUnifiedCatalogSync(
  casSession: XjtuCasSession,
  xkfwClient: XkfwReadOnlyClient,
  jwxtClient: JwxtSchoolCourseClient,
  params: UnifiedSyncParams,
): Promise<UnifiedSyncResult> {
  const syncWarnings: string[] = [];
  const jwxtPrewarmPromise = params.shouldIncludeJwxt
    ? prewarmJwxtContext(casSession, xkfwClient, jwxtClient, params)
    : null;

  const snapshot = await xkfwClient.syncCatalog(params.campuses, params.pools, syncWarnings);
  const baseResult: UnifiedSyncResult = {
    snapshot,
    mergeStats: createEmptyMergeStats(snapshot.courses.length),
    jwxtIncluded: false,
    jwxtNeedsSafetyVerify: false,
    jwxtTermCode: '',
    programPlanIncluded: false,
    ...(syncWarnings.length > 0 ? { syncWarnings } : {}),
  };

  if (!jwxtPrewarmPromise) return baseResult;

  const prewarm = await jwxtPrewarmPromise;
  if (prewarm.status === 'not_ready') {
    return { ...baseResult, jwxtNeedsSafetyVerify: prewarm.needsSafetyVerify };
  }
  if (prewarm.status === 'error') {
    return {
      ...baseResult,
      jwxtWarning: sanitizeErrorMessage(prewarm.err, '合并教务全校课表失败，已保留选课系统数据'),
    };
  }

  try {
    const { meta, planOutcome } = prewarm;
    const prefetchedPlan = planOutcome.ok ? planOutcome.res.plan : null;
    const jwxtTermCode = resolveJwxtSyncTermCode(
      snapshot,
      meta,
      prefetchedPlan,
      params.requestedTermCode,
    );
    if (!jwxtTermCode) {
      return {
        ...baseResult,
        jwxtWarning: '选课轮次对应的教务学期尚不可用，已保留选课系统数据',
      };
    }

    const campusNameByCode = new Map(snapshot.campuses.map((campus) => [campus.code, campus.name]));
    const targetCampuses =
      params.campuses && params.campuses.length > 0
        ? params.campuses
        : [snapshot.defaultCampus || '1'];
    const jwxtCampuses = targetCampuses
      .map((code) => mapCampusToJwxtCode(code, campusNameByCode.get(code) || ''))
      .filter(Boolean);

    const canReuseEarlyCourses =
      Boolean(prewarm.earlyJwxtCoursesPromise) &&
      prewarm.earlyTermCode === jwxtTermCode &&
      prewarm.earlyJwxtCampuses.join(',') === jwxtCampuses.join(',');

    const hasUnscheduledPreselected = snapshot.courses.some(
      (course) => course.isPreselected && course.sessions.length === 0,
    );

    const [jwxtCourses, unscheduledHints] = await Promise.all([
      canReuseEarlyCourses
        ? prewarm.earlyJwxtCoursesPromise!
        : jwxtClient.fetchCatalogCourses({
            termCode: jwxtTermCode,
            campusCodes: jwxtCampuses,
            departmentCodes: params.jwxtDepartments,
          }),
      hasUnscheduledPreselected
        ? jwxtClient.fetchUnscheduledSelectedCourses(jwxtTermCode)
        : Promise.resolve([]),
    ]);

    const programPlan =
      planOutcome.ok && planOutcome.res.plan && planOutcome.res.plan.courses.length > 0
        ? planOutcome.res.plan
        : undefined;
    const programPlanWarning = !planOutcome.ok
      ? sanitizeErrorMessage(
          planOutcome.err,
          '暂未能读取个人培养方案，已按当前学期规则匹配方案内跨选',
        )
      : undefined;

    const resolvedSelectionTerm =
      params.requestedTermCode ||
      resolveSelectionTermCode({
        explicitTermCode: jwxtTermCode || snapshot.termCode,
        batchName: snapshot.batchName || snapshot.termLabel,
        batchCode: snapshot.batchCode,
        courses: snapshot.courses,
        programPlan,
      }) ||
      jwxtTermCode ||
      snapshot.termCode;

    const merged = mergeXkfwAndJwxtCourses(snapshot.courses, jwxtCourses, {
      studentProfile: xkfwClient.getStudentProfile(),
      programPlan,
      currentTermCode: resolvedSelectionTerm,
      unscheduledHints,
    });
    snapshot.courses = merged.courses;
    if (resolvedSelectionTerm) snapshot.termCode = resolvedSelectionTerm;
    if (programPlan) snapshot.programPlan = programPlan;

    return {
      ...baseResult,
      snapshot,
      mergeStats: merged.stats,
      jwxtIncluded: true,
      jwxtTermCode,
      programPlanIncluded: Boolean(programPlan),
      ...(programPlan ? { programPlanName: programPlan.planName } : {}),
      ...(programPlanWarning ? { programPlanWarning } : {}),
    };
  } catch (err) {
    return {
      ...baseResult,
      jwxtWarning: sanitizeErrorMessage(err, '合并教务全校课表失败，已保留选课系统数据'),
    };
  }
}
