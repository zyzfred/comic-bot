import { useCallback, useEffect, useRef, useState } from "react";

import type {
  CandidateImageBrowserModel,
  EpisodeCandidateImagesSnapshot,
} from "../shared/candidate-image-api";
import type {
  DesktopProblem,
  DesktopProductionEvent,
  DesktopResult,
  GenerateEpisodeCandidateImagesRequest,
  StaticComicDesktopApi,
} from "../shared/desktop-api";

const candidateImagesRefreshEvents = new Set([
  "images.shot.completed",
  "images.shot.failed",
  "images.waiting_for_user",
]);

export function shouldRefreshCandidateImagesForProductionEvent(
  event: DesktopProductionEvent,
  selectedProjectId: string,
  selectedEpisodeId: string | null,
): boolean {
  return (
    selectedEpisodeId !== null &&
    event.projectId === selectedProjectId &&
    event.episodeId === selectedEpisodeId &&
    candidateImagesRefreshEvents.has(event.type)
  );
}

export type RetryFailedCandidateImageShotsResult =
  | { ok: true; value: EpisodeCandidateImagesSnapshot }
  | {
      ok: false;
      problem: DesktopProblem;
      problemShotId: string;
      latestSnapshot: EpisodeCandidateImagesSnapshot;
    };

export interface CandidateImagesOperationIdentity {
  requestId: number;
  projectId: string;
  episodeId: string | null;
  projectRevision: string;
}

export type CandidateImagesOperation =
  | {
      kind:
        | "open_browser"
        | "generate"
        | "continue"
        | "update_model"
        | "compile_prompts";
    }
  | { kind: "retry_failures" }
  | { kind: "retry"; shotId: string }
  | { kind: "regenerate"; shotId: string }
  | { kind: "select"; shotId: string; candidateId: string }
  | null;

export type CandidateImagesProblemContext =
  | "load"
  | "open_browser"
  | "generate"
  | "stop"
  | "continue"
  | "retry_failures"
  | "retry"
  | "regenerate"
  | "select"
  | "update_model"
  | "compile_prompts";

export interface CandidateImagesFailureNotice {
  occurrenceId: string;
  episodeId: string;
  shotId: string | null;
  shotOrdinal: number | null;
  code: string;
  context: CandidateImagesProblemContext;
}

export function candidateImagesFailureOccurrenceId(
  episodeId: string,
  shotId: string,
  attempts: number,
  code: string,
): string {
  return `failure:${episodeId}:${shotId}:${attempts}:${code}`;
}

interface PendingCandidateImagesFailureEvent {
  event: DesktopProductionEvent;
  operation: CandidateImagesOperation;
  preferredShotId: string | null;
}

export function isCancellableCandidateImageGenerationOperation(
  operation: CandidateImagesOperation,
): boolean {
  return (
    operation?.kind === "generate" ||
    operation?.kind === "continue" ||
    operation?.kind === "retry_failures" ||
    operation?.kind === "retry" ||
    operation?.kind === "regenerate"
  );
}

export function canContinueCandidateImageGeneration(
  snapshot: EpisodeCandidateImagesSnapshot,
): boolean {
  const hasRecoverableShot = snapshot.shots.some(
    (shot) =>
      shot.status === "not_started" ||
      (shot.status === "failed" && shot.problem?.retryable === true),
  );
  return (
    snapshot.promptManifestRevision !== null &&
    (snapshot.interaction !== null ||
      ((snapshot.status === "partial" || snapshot.status === "failed") &&
        hasRecoverableShot))
  );
}

export interface CandidateImagesProblemVisibilityInput {
  snapshot: EpisodeCandidateImagesSnapshot | null;
  operation: CandidateImagesOperation;
  problemCode: string | null;
  problemContext: CandidateImagesProblemContext | null;
}

export function shouldDisplayCandidateImagesProblem(
  input: CandidateImagesProblemVisibilityInput,
): boolean {
  return (
    input.problemCode !== null &&
    !(
      input.problemContext === "load" &&
      input.snapshot !== null &&
      isCancellableCandidateImageGenerationOperation(input.operation)
    )
  );
}

type CandidateImagesLoadBoundary = Pick<
  StaticComicDesktopApi,
  "getEpisodeCandidateImages"
>;

type CandidateImagesGenerateBoundary = Pick<
  StaticComicDesktopApi,
  "generateEpisodeCandidateImages"
>;

type CandidateImagesStopBoundary = Pick<
  StaticComicDesktopApi,
  "stopEpisodeCandidateImages"
>;

type CandidateImageModelBoundary = Pick<
  StaticComicDesktopApi,
  "updateEpisodeCandidateImageModel"
>;

type CandidateImagePromptCompilationBoundary = Pick<
  StaticComicDesktopApi,
  "compileEpisodeCandidateImagePrompts"
>;

type CandidateImagesOpenBrowserBoundary = Pick<
  StaticComicDesktopApi,
  "openEpisodeCandidateImageBrowser"
>;

type CandidateImagesContinueBoundary = Pick<
  StaticComicDesktopApi,
  "continueEpisodeCandidateImages"
>;

type CandidateImageRetryBoundary = Pick<
  StaticComicDesktopApi,
  "retryEpisodeCandidateImageShot"
>;

type CandidateImageRetryQueueBoundary = CandidateImageRetryBoundary &
  CandidateImagesLoadBoundary;

type CandidateImageRegenerateBoundary = Pick<
  StaticComicDesktopApi,
  "regenerateEpisodeCandidateImageShot"
>;

type CandidateImageSelectBoundary = Pick<
  StaticComicDesktopApi,
  "selectEpisodeCandidateImage"
>;

export function loadCandidateImages(
  boundary: CandidateImagesLoadBoundary,
  episodeId: string,
): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> {
  return boundary.getEpisodeCandidateImages({ episodeId });
}

export function startCandidateImageGeneration(
  boundary: CandidateImagesGenerateBoundary,
  snapshot: EpisodeCandidateImagesSnapshot,
): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> {
  const request = generationRequestFor(snapshot);
  return request === null
    ? missingPromptManifest()
    : boundary.generateEpisodeCandidateImages(request);
}

export function stopCandidateImageGeneration(
  boundary: CandidateImagesStopBoundary,
  episodeId: string,
): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> {
  return boundary.stopEpisodeCandidateImages({ episodeId });
}

export function updateCandidateImageModel(
  boundary: CandidateImageModelBoundary,
  snapshot: EpisodeCandidateImagesSnapshot,
  model: CandidateImageBrowserModel,
): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> {
  return boundary.updateEpisodeCandidateImageModel({
    episodeId: snapshot.episodeId,
    expectedProjectRevision: snapshot.projectRevision,
    model,
  });
}

export function compileCandidateImagePrompts(
  boundary: CandidateImagePromptCompilationBoundary,
  snapshot: EpisodeCandidateImagesSnapshot,
): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> {
  return boundary.compileEpisodeCandidateImagePrompts({
    episodeId: snapshot.episodeId,
    expectedProjectRevision: snapshot.projectRevision,
  });
}

export function openCandidateImageBrowser(
  boundary: CandidateImagesOpenBrowserBoundary,
  snapshot: EpisodeCandidateImagesSnapshot,
): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> {
  const request = generationRequestFor(snapshot);
  return request === null
    ? missingPromptManifest()
    : boundary.openEpisodeCandidateImageBrowser(request);
}

export function continueCandidateImageGeneration(
  boundary: CandidateImagesContinueBoundary,
  snapshot: EpisodeCandidateImagesSnapshot,
): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> {
  const request = generationRequestFor(snapshot);
  return request === null
    ? missingPromptManifest()
    : boundary.continueEpisodeCandidateImages(request);
}

export function retryCandidateImageShot(
  boundary: CandidateImageRetryBoundary,
  snapshot: EpisodeCandidateImagesSnapshot,
  shotId: string,
): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> {
  const request = generationRequestFor(snapshot);
  return request === null
    ? missingPromptManifest()
    : boundary.retryEpisodeCandidateImageShot({ ...request, shotId });
}

export function regenerateCandidateImageShot(
  boundary: CandidateImageRegenerateBoundary,
  snapshot: EpisodeCandidateImagesSnapshot,
  shotId: string,
): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> {
  const request = generationRequestFor(snapshot);
  return request === null
    ? missingPromptManifest()
    : boundary.regenerateEpisodeCandidateImageShot({ ...request, shotId });
}

export async function retryFailedCandidateImageShots(
  boundary: CandidateImageRetryQueueBoundary,
  snapshot: EpisodeCandidateImagesSnapshot,
  shouldStop: () => boolean = () => false,
  onRetryingShot: (shotId: string) => void = () => undefined,
): Promise<RetryFailedCandidateImageShotsResult> {
  const retryableShotIds = [
    ...new Set(
      snapshot.shots
        .filter(
          (shot) =>
            shot.status === "failed" && shot.problem?.retryable === true,
        )
        .map(({ shotId }) => shotId),
    ),
  ];
  let currentSnapshot = snapshot;
  let firstProblem: DesktopProblem | null = null;
  let firstProblemShotId: string | null = null;
  for (const shotId of retryableShotIds) {
    if (shouldStop()) break;
    if (currentSnapshot.interaction !== null) break;
    const stillRetryable = currentSnapshot.shots.some(
      (shot) =>
        shot.shotId === shotId &&
        shot.status === "failed" &&
        shot.problem?.retryable === true,
    );
    if (!stillRetryable) continue;
    onRetryingShot(shotId);
    const result = await retryCandidateImageShot(
      boundary,
      currentSnapshot,
      shotId,
    );
    if (!result.ok) {
      if (firstProblem === null) {
        firstProblem = result.problem;
        firstProblemShotId = shotId;
      }
      let refreshed: DesktopResult<EpisodeCandidateImagesSnapshot>;
      try {
        refreshed = await loadCandidateImages(
          boundary,
          currentSnapshot.episodeId,
        );
      } catch {
        break;
      }
      if (!refreshed.ok) break;
      currentSnapshot = refreshed.value;
      if (currentSnapshot.interaction !== null) {
        return { ok: true, value: currentSnapshot };
      }
      continue;
    }
    currentSnapshot = result.value;
  }
  return firstProblem === null || firstProblemShotId === null
    ? { ok: true, value: currentSnapshot }
    : {
        ok: false,
        problem: firstProblem,
        problemShotId: firstProblemShotId,
        latestSnapshot: currentSnapshot,
      };
}

export function selectCandidateImage(
  boundary: CandidateImageSelectBoundary,
  snapshot: EpisodeCandidateImagesSnapshot,
  shotId: string,
  candidateId: string,
): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> {
  const shot = snapshot.shots.find((candidate) => candidate.shotId === shotId);
  const candidate = shot?.candidates.find(({ id }) => id === candidateId);
  if (
    shot === undefined ||
    candidate === undefined ||
    snapshot.candidateManifestRevision === null ||
    snapshot.selectionManifestRevision === null
  ) {
    return Promise.resolve({
      ok: false,
      problem: { code: "images.selection_stale", retryable: true },
    });
  }
  return boundary.selectEpisodeCandidateImage({
    episodeId: snapshot.episodeId,
    shotId,
    generationInputSha256: shot.generationInputSha256,
    candidateId,
    candidateOrdinal: candidate.ordinal,
    candidateArtifactSha256: candidate.sha256,
    expectedProjectRevision: snapshot.projectRevision,
    expectedCandidateManifestRevision: snapshot.candidateManifestRevision,
    expectedSelectionManifestRevision: snapshot.selectionManifestRevision,
  });
}

function generationRequestFor(
  snapshot: EpisodeCandidateImagesSnapshot,
): GenerateEpisodeCandidateImagesRequest | null {
  return snapshot.promptManifestRevision === null
    ? null
    : {
        episodeId: snapshot.episodeId,
        expectedProjectRevision: snapshot.projectRevision,
        expectedPromptManifestRevision: snapshot.promptManifestRevision,
      };
}

function missingPromptManifest(): Promise<
  DesktopResult<EpisodeCandidateImagesSnapshot>
> {
  return Promise.resolve({
    ok: false,
    problem: { code: "images.prompt_required", retryable: true },
  });
}

export function isCandidateImagesOperationIdentityCurrent(
  started: CandidateImagesOperationIdentity,
  current: CandidateImagesOperationIdentity,
): boolean {
  return (
    started.requestId === current.requestId &&
    started.projectId === current.projectId &&
    started.episodeId === current.episodeId &&
    started.projectRevision === current.projectRevision
  );
}

export interface CandidateImagesWorkspaceController {
  snapshot: EpisodeCandidateImagesSnapshot | null;
  loading: boolean;
  operation: CandidateImagesOperation;
  stopping: boolean;
  problemCode: string | null;
  problemContext: CandidateImagesProblemContext | null;
  reload(): Promise<void>;
  updateModel(model: CandidateImageBrowserModel): Promise<void>;
  compilePrompts(): Promise<void>;
  openBrowser(): Promise<void>;
  generate(): Promise<void>;
  stopGeneration(): Promise<void>;
  continueGeneration(): Promise<void>;
  retryFailures(): Promise<void>;
  retryShot(shotId: string): Promise<void>;
  regenerateShot(shotId: string): Promise<void>;
  selectCandidate(shotId: string, candidateId: string): Promise<void>;
}

export interface UseCandidateImagesWorkspaceOptions {
  projectId: string;
  projectRevision: string;
  selectedEpisodeId: string | null;
  onProjectStateChanged(): void | Promise<void>;
  onFailureNotice?(notice: CandidateImagesFailureNotice): void;
}

export function useCandidateImagesWorkspace({
  projectId,
  projectRevision,
  selectedEpisodeId,
  onProjectStateChanged,
  onFailureNotice,
}: UseCandidateImagesWorkspaceOptions): CandidateImagesWorkspaceController {
  const [snapshot, setSnapshot] =
    useState<EpisodeCandidateImagesSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [operation, setOperation] = useState<CandidateImagesOperation>(null);
  const [stopping, setStopping] = useState(false);
  const [problemCode, setProblemCode] = useState<string | null>(null);
  const [problemContext, setProblemContext] =
    useState<CandidateImagesProblemContext | null>(null);
  const snapshotOwnerRef = useRef<CandidateImagesOperationIdentity | null>(
    null,
  );
  const loadRequestRef = useRef(0);
  const operationRequestRef = useRef(0);
  const workspaceIdentityRef = useRef({
    projectId,
    episodeId: selectedEpisodeId,
    projectRevision,
  });
  const operationOwnerRef = useRef<CandidateImagesOperationIdentity | null>(
    null,
  );
  const eventRefreshRunningRef = useRef(false);
  const eventRefreshPendingRef = useRef(false);
  const pendingFailureEventsRef = useRef<
    PendingCandidateImagesFailureEvent[]
  >([]);
  const activeOperationRef = useRef<CandidateImagesOperation>(null);
  const activeRetryShotIdRef = useRef<string | null>(null);
  const snapshotRef = useRef<EpisodeCandidateImagesSnapshot | null>(null);
  const stoppingRef = useRef(false);
  const stopRequestedRef = useRef(false);
  const stoppingOwnerRef = useRef<CandidateImagesOperationIdentity | null>(
    null,
  );
  const problemOwnerRef = useRef<CandidateImagesOperationIdentity | null>(null);
  const projectStateChangedRef = useRef(onProjectStateChanged);
  const failureNoticeRef = useRef(onFailureNotice);
  const nextWorkspaceIdentity = {
    projectId,
    episodeId: selectedEpisodeId,
    projectRevision,
  };
  if (
    workspaceIdentityRef.current.projectId !== nextWorkspaceIdentity.projectId ||
    workspaceIdentityRef.current.episodeId !==
      nextWorkspaceIdentity.episodeId ||
    workspaceIdentityRef.current.projectRevision !==
      nextWorkspaceIdentity.projectRevision
  ) {
    loadRequestRef.current += 1;
    operationRequestRef.current += 1;
    snapshotOwnerRef.current = null;
    snapshotRef.current = null;
    pendingFailureEventsRef.current.splice(0);
  }
  workspaceIdentityRef.current = nextWorkspaceIdentity;
  projectStateChangedRef.current = onProjectStateChanged;
  failureNoticeRef.current = onFailureNotice;

  const currentOperationIdentity = useCallback(
    (requestId: number): CandidateImagesOperationIdentity => ({
      requestId,
      ...workspaceIdentityRef.current,
    }),
    [],
  );
  const operationIsCurrent = useCallback(
    (started: CandidateImagesOperationIdentity) =>
      isCandidateImagesOperationIdentityCurrent(
        started,
        currentOperationIdentity(operationRequestRef.current),
      ),
    [currentOperationIdentity],
  );
  const identityOwnerIsCurrent = useCallback(
    (owner: CandidateImagesOperationIdentity | null) =>
      owner !== null && operationIsCurrent(owner),
    [operationIsCurrent],
  );

  const adopt = useCallback((next: EpisodeCandidateImagesSnapshot) => {
    snapshotOwnerRef.current = {
      requestId: operationRequestRef.current,
      ...workspaceIdentityRef.current,
    };
    snapshotRef.current = next;
    setSnapshot(next);
    setProblemCode(null);
    setProblemContext(null);
    problemOwnerRef.current = null;
  }, []);

  const reloadSnapshot = useCallback(async () => {
    const started = { ...workspaceIdentityRef.current };
    const requestId = ++loadRequestRef.current;
    const operationRequestId = operationRequestRef.current;
    if (started.episodeId === null) {
      snapshotOwnerRef.current = null;
      snapshotRef.current = null;
      setSnapshot(null);
      setProblemCode(null);
      setProblemContext(null);
      setLoading(false);
      return null;
    }
    const snapshotBelongsToLoad =
      snapshotOwnerRef.current !== null &&
      snapshotOwnerRef.current.projectId === started.projectId &&
      snapshotOwnerRef.current.episodeId === started.episodeId &&
      snapshotOwnerRef.current.projectRevision === started.projectRevision;
    setSnapshot((current) =>
      current?.episodeId === started.episodeId && snapshotBelongsToLoad
        ? current
        : null,
    );
    setLoading(true);
    setProblemCode(null);
    setProblemContext(null);
    problemOwnerRef.current = null;
    const loadIsCurrent = () =>
      requestId === loadRequestRef.current &&
      operationRequestId === operationRequestRef.current &&
      workspaceIdentityRef.current.projectId === started.projectId &&
      workspaceIdentityRef.current.episodeId === started.episodeId &&
      workspaceIdentityRef.current.projectRevision === started.projectRevision;
    try {
      const result = await loadCandidateImages(
        window.staticComic,
        started.episodeId,
      );
      if (!loadIsCurrent()) return null;
      if (!result.ok) {
        problemOwnerRef.current = currentOperationIdentity(operationRequestId);
        setProblemCode(result.problem.code);
        setProblemContext("load");
        return null;
      }
      adopt(result.value);
      return result.value;
    } catch {
      if (loadIsCurrent()) {
        problemOwnerRef.current = currentOperationIdentity(operationRequestId);
        setProblemCode("images.workspace_failed");
        setProblemContext("load");
      }
      return null;
    } finally {
      if (loadIsCurrent()) setLoading(false);
    }
  }, [adopt, currentOperationIdentity]);

  const reload = useCallback(async () => {
    await reloadSnapshot();
  }, [reloadSnapshot]);

  useEffect(() => {
    setOperation(null);
    activeOperationRef.current = null;
    activeRetryShotIdRef.current = null;
    pendingFailureEventsRef.current.splice(0);
    operationOwnerRef.current = null;
    void reload();
  }, [projectId, projectRevision, reload, selectedEpisodeId]);

  useEffect(
    () =>
      window.staticComic.onProductionEvent((event) => {
        if (
          !shouldRefreshCandidateImagesForProductionEvent(
            event,
            workspaceIdentityRef.current.projectId,
            workspaceIdentityRef.current.episodeId,
          )
        ) {
          return;
        }
        if (event.type === "images.shot.failed") {
          const activeOperation = activeOperationRef.current;
          pendingFailureEventsRef.current.push({
            event,
            operation: activeOperation,
            preferredShotId:
              activeOperation !== null && "shotId" in activeOperation
                ? activeOperation.shotId
                : activeRetryShotIdRef.current,
          });
        }
        eventRefreshPendingRef.current = true;
        if (eventRefreshRunningRef.current) return;
        eventRefreshRunningRef.current = true;
        void (async () => {
          const claimedShotIds = new Set<string>();
          try {
            while (eventRefreshPendingRef.current) {
              eventRefreshPendingRef.current = false;
              const failureEvents = pendingFailureEventsRef.current.splice(0);
              const previousSnapshot = snapshotRef.current;
              const refreshedSnapshot = await reloadSnapshot();
              if (refreshedSnapshot !== null) {
                for (const failure of failureEvents) {
                  const notice = candidateImagesFailureNoticeForEvent(
                    failure.event,
                    previousSnapshot,
                    refreshedSnapshot,
                    failure.operation,
                    failure.preferredShotId,
                    claimedShotIds,
                  );
                  if (notice !== null) {
                    if (notice.shotId !== null) {
                      claimedShotIds.add(notice.shotId);
                    }
                    try {
                      failureNoticeRef.current?.(notice);
                    } catch {
                      // Failure visibility must not interrupt snapshot refresh.
                    }
                  }
                }
              }
            }
          } finally {
            eventRefreshRunningRef.current = false;
          }
        })();
      }),
    [reloadSnapshot],
  );

  const notifyProjectStateChanged = useCallback(async () => {
    try {
      await projectStateChangedRef.current();
    } catch {
      // The Candidate Images response already carries the authoritative view.
    }
  }, []);

  const execute = useCallback(
    async (
      nextOperation: Exclude<CandidateImagesOperation, null>,
      invoke: () => Promise<DesktopResult<EpisodeCandidateImagesSnapshot>>,
      fallbackProblemCode: string,
      notifyProjectChange = true,
      failureSnapshot: () => EpisodeCandidateImagesSnapshot | null = () =>
        null,
    ) => {
      const started = currentOperationIdentity(
        ++operationRequestRef.current,
      );
      operationOwnerRef.current = started;
      activeOperationRef.current = nextOperation;
      problemOwnerRef.current = null;
      setOperation(nextOperation);
      setProblemCode(null);
      setProblemContext(null);
      try {
        const result = await invoke();
        if (!operationIsCurrent(started)) return;
        if (!result.ok) {
          const partialSnapshot = failureSnapshot();
          if (partialSnapshot !== null) adopt(partialSnapshot);
          problemOwnerRef.current = started;
          setProblemCode(result.problem.code);
          setProblemContext(nextOperation.kind);
          reportCandidateImagesOperationFailure(
            failureNoticeRef.current,
            started.requestId,
            partialSnapshot ?? snapshotRef.current,
            nextOperation,
            activeRetryShotIdRef.current,
            result.problem.code,
          );
          return;
        }
        adopt(result.value);
        if (notifyProjectChange) await notifyProjectStateChanged();
      } catch {
        if (operationIsCurrent(started)) {
          problemOwnerRef.current = started;
          setProblemCode(fallbackProblemCode);
          setProblemContext(nextOperation.kind);
          reportCandidateImagesOperationFailure(
            failureNoticeRef.current,
            started.requestId,
            snapshotRef.current,
            nextOperation,
            activeRetryShotIdRef.current,
            fallbackProblemCode,
          );
        }
      } finally {
        if (operationIsCurrent(started)) {
          operationOwnerRef.current = null;
          activeOperationRef.current = null;
          activeRetryShotIdRef.current = null;
          setOperation(null);
        }
      }
    },
    [
      adopt,
      currentOperationIdentity,
      notifyProjectStateChanged,
      operationIsCurrent,
    ],
  );

  const snapshotOwner = snapshotOwnerRef.current;
  const snapshotBelongsToCurrentWorkspace =
    snapshotOwner !== null &&
    snapshotOwner.projectId === projectId &&
    snapshotOwner.episodeId === selectedEpisodeId &&
    snapshotOwner.projectRevision === projectRevision;
  const visibleSnapshot =
    selectedEpisodeId !== null &&
    snapshot?.episodeId === selectedEpisodeId &&
    snapshotBelongsToCurrentWorkspace
      ? snapshot
      : null;
  const visibleOperation = identityOwnerIsCurrent(operationOwnerRef.current)
    ? operation
    : null;
  const problemIsVisible =
    shouldDisplayCandidateImagesProblem({
      snapshot: visibleSnapshot,
      operation: visibleOperation,
      problemCode,
      problemContext,
    }) &&
    problemOwnerRef.current !== null &&
    identityOwnerIsCurrent(problemOwnerRef.current);

  const generate = useCallback(async () => {
    if (
      visibleSnapshot === null ||
      visibleOperation !== null ||
      visibleSnapshot.promptManifestRevision === null ||
      (visibleSnapshot.status !== "not_started" &&
        visibleSnapshot.status !== "stale")
    ) {
      return;
    }
    stopRequestedRef.current = false;
    await execute(
      { kind: "generate" },
      () => startCandidateImageGeneration(window.staticComic, visibleSnapshot),
      "images.generate_failed",
    );
  }, [execute, visibleOperation, visibleSnapshot]);

  const stopGeneration = useCallback(async () => {
    const operationIsCancellable =
      visibleOperation?.kind === "generate" ||
      visibleOperation?.kind === "continue" ||
      visibleOperation?.kind === "retry_failures" ||
      visibleOperation?.kind === "retry" ||
      visibleOperation?.kind === "regenerate";
    if (
      visibleSnapshot === null ||
      !operationIsCancellable ||
      (stoppingRef.current &&
        identityOwnerIsCurrent(stoppingOwnerRef.current))
    ) {
      return;
    }
    const started = currentOperationIdentity(operationRequestRef.current);
    const episodeId = visibleSnapshot.episodeId;
    stopRequestedRef.current = true;
    stoppingRef.current = true;
    stoppingOwnerRef.current = started;
    setStopping(true);
    setProblemCode(null);
    setProblemContext(null);
    try {
      const result = await stopCandidateImageGeneration(
        window.staticComic,
        episodeId,
      );
      if (!operationIsCurrent(started)) return;
      if (!result.ok) {
        problemOwnerRef.current = started;
        setProblemCode(result.problem.code);
        setProblemContext("stop");
        return;
      }
      adopt(result.value);
      await notifyProjectStateChanged();
    } catch {
      if (operationIsCurrent(started)) {
        problemOwnerRef.current = started;
        setProblemCode("images.stop_failed");
        setProblemContext("stop");
      }
    } finally {
      if (stoppingOwnerRef.current === started) {
        stoppingOwnerRef.current = null;
        stoppingRef.current = false;
        setStopping(false);
      }
    }
  }, [
    adopt,
    currentOperationIdentity,
    identityOwnerIsCurrent,
    notifyProjectStateChanged,
    operationIsCurrent,
    visibleOperation,
    visibleSnapshot,
  ]);

  const updateModel = useCallback(
    async (model: CandidateImageBrowserModel) => {
      if (
        visibleSnapshot === null ||
        visibleOperation !== null ||
        visibleSnapshot.projectImageModel === model ||
        visibleSnapshot.interaction !== null
      ) {
        return;
      }
      await execute(
        { kind: "update_model" },
        () => updateCandidateImageModel(window.staticComic, visibleSnapshot, model),
        "images.model_save_failed",
      );
    },
    [execute, visibleOperation, visibleSnapshot],
  );

  const compilePrompts = useCallback(async () => {
    if (
      visibleSnapshot === null ||
      visibleOperation !== null ||
      visibleSnapshot.promptManifestRevision !== null ||
      visibleSnapshot.interaction !== null ||
      visibleSnapshot.status !== "not_started"
    ) {
      return;
    }
    await execute(
      { kind: "compile_prompts" },
      () => compileCandidateImagePrompts(window.staticComic, visibleSnapshot),
      "images.prompt_compile_failed",
    );
  }, [execute, visibleOperation, visibleSnapshot]);

  const openBrowser = useCallback(async () => {
    if (
      visibleSnapshot === null ||
      visibleOperation !== null ||
      visibleSnapshot.promptManifestRevision === null
    ) {
      return;
    }
    await execute(
      { kind: "open_browser" },
      () => openCandidateImageBrowser(window.staticComic, visibleSnapshot),
      "images.browser_open_failed",
      false,
    );
  }, [execute, visibleOperation, visibleSnapshot]);

  const continueGeneration = useCallback(async () => {
    if (
      visibleSnapshot === null ||
      visibleOperation !== null ||
      !canContinueCandidateImageGeneration(visibleSnapshot)
    ) {
      return;
    }
    stopRequestedRef.current = false;
    await execute(
      { kind: "continue" },
      () =>
        continueCandidateImageGeneration(window.staticComic, visibleSnapshot),
      "images.continue_failed",
    );
  }, [execute, visibleOperation, visibleSnapshot]);

  const retryShot = useCallback(
    async (shotId: string) => {
      if (
        visibleSnapshot === null ||
        visibleOperation !== null ||
        visibleSnapshot.promptManifestRevision === null ||
        !visibleSnapshot.shots.some(
          (shot) => shot.shotId === shotId && shot.status === "failed",
        )
      ) {
        return;
      }
      stopRequestedRef.current = false;
      await execute(
        { kind: "retry", shotId },
        () =>
          retryCandidateImageShot(
            window.staticComic,
            visibleSnapshot,
            shotId,
          ),
        "images.shot_retry_failed",
      );
    },
    [execute, visibleOperation, visibleSnapshot],
  );

  const retryFailures = useCallback(async () => {
    if (
      visibleSnapshot === null ||
      visibleOperation !== null ||
      identityOwnerIsCurrent(operationOwnerRef.current) ||
      visibleSnapshot.promptManifestRevision === null ||
      visibleSnapshot.interaction !== null ||
      !visibleSnapshot.shots.some(
        (shot) =>
          shot.status === "failed" && shot.problem?.retryable === true,
      )
    ) {
      return;
    }
    stopRequestedRef.current = false;
    let partialSnapshot: EpisodeCandidateImagesSnapshot | null = null;
    let partialSnapshotAdopted = false;
    await execute(
      { kind: "retry_failures" },
      async () => {
        const result = await retryFailedCandidateImageShots(
          window.staticComic,
          visibleSnapshot,
          () => stopRequestedRef.current,
          (shotId) => {
            activeRetryShotIdRef.current = shotId;
          },
        );
        if (!result.ok) {
          activeRetryShotIdRef.current = result.problemShotId;
        }
        if (
          !result.ok &&
          result.latestSnapshot.projectRevision !==
            visibleSnapshot.projectRevision
        ) {
          partialSnapshot = result.latestSnapshot;
        }
        return result;
      },
      "images.shot_retry_failed",
      true,
      () => {
        partialSnapshotAdopted = partialSnapshot !== null;
        return partialSnapshot;
      },
    );
    if (partialSnapshotAdopted) await notifyProjectStateChanged();
  }, [
    execute,
    identityOwnerIsCurrent,
    notifyProjectStateChanged,
    visibleOperation,
    visibleSnapshot,
  ]);

  const regenerateShot = useCallback(
    async (shotId: string) => {
      if (
        visibleSnapshot === null ||
        visibleOperation !== null ||
        visibleSnapshot.promptManifestRevision === null ||
        visibleSnapshot.interaction !== null ||
        !visibleSnapshot.shots.some(
          (shot) =>
            shot.shotId === shotId &&
            shot.status !== "running" &&
            shot.status !== "waiting_for_user",
        )
      ) {
        return;
      }
      stopRequestedRef.current = false;
      await execute(
        { kind: "regenerate", shotId },
        () =>
          regenerateCandidateImageShot(
            window.staticComic,
            visibleSnapshot,
            shotId,
          ),
        "images.shot_regenerate_failed",
      );
    },
    [execute, visibleOperation, visibleSnapshot],
  );

  const selectCandidate = useCallback(
    async (shotId: string, candidateId: string) => {
      if (
        visibleSnapshot === null ||
        visibleOperation !== null ||
        visibleSnapshot.candidateManifestRevision === null ||
        visibleSnapshot.selectionManifestRevision === null
      ) {
        return;
      }
      const shot = visibleSnapshot.shots.find(
        (candidate) => candidate.shotId === shotId,
      );
      const candidate = shot?.candidates.find(({ id }) => id === candidateId);
      if (
        shot === undefined ||
        candidate === undefined ||
        (shot.selection?.candidateId === candidateId &&
          shot.selection.mode === "manual")
      ) {
        return;
      }
      await execute(
        { kind: "select", shotId, candidateId },
        () =>
          selectCandidateImage(
            window.staticComic,
            visibleSnapshot,
            shotId,
            candidateId,
          ),
        "images.selection_failed",
      );
    },
    [execute, visibleOperation, visibleSnapshot],
  );

  useEffect(
    () => () => {
      loadRequestRef.current += 1;
      operationRequestRef.current += 1;
    },
    [],
  );

  return {
    snapshot: visibleSnapshot,
    loading,
    operation: visibleOperation,
    stopping:
      stopping && identityOwnerIsCurrent(stoppingOwnerRef.current),
    problemCode: problemIsVisible ? problemCode : null,
    problemContext: problemIsVisible ? problemContext : null,
    reload,
    updateModel,
    compilePrompts,
    openBrowser,
    generate,
    stopGeneration,
    continueGeneration,
    retryFailures,
    retryShot,
    regenerateShot,
    selectCandidate,
  };
}

function candidateImagesFailureNoticeForEvent(
  event: DesktopProductionEvent,
  previousSnapshot: EpisodeCandidateImagesSnapshot | null,
  snapshot: EpisodeCandidateImagesSnapshot,
  operation: CandidateImagesOperation,
  preferredShotId: string | null,
  excludedShotIds: ReadonlySet<string>,
): CandidateImagesFailureNotice | null {
  const failedShots = snapshot.shots.filter(
    (shot) =>
      shot.status === "failed" &&
      shot.problem !== null &&
      !excludedShotIds.has(shot.shotId),
  );
  if (failedShots.length === 0) return null;

  const previousByShotId = new Map(
    (previousSnapshot?.shots ?? []).map((shot) => [shot.shotId, shot]),
  );
  const changedFailure = failedShots.find((shot) => {
    const previous = previousByShotId.get(shot.shotId);
    return (
      previous?.status !== "failed" ||
      previous.problem?.code !== shot.problem?.code
    );
  });
  const operationFailure = failedShots.find(
    (shot) => shot.shotId === preferredShotId,
  );
  const shot = operationFailure ?? changedFailure ?? failedShots[0]!;
  const code = shot.problem?.code;
  if (code === undefined) return null;

  return {
    occurrenceId: candidateImagesFailureOccurrenceId(
      snapshot.episodeId,
      shot.shotId,
      shot.attempts,
      code,
    ),
    episodeId: snapshot.episodeId,
    shotId: shot.shotId,
    shotOrdinal:
      snapshot.shots.findIndex(({ shotId }) => shotId === shot.shotId) + 1,
    code,
    context: operation?.kind ?? "generate",
  };
}

function reportCandidateImagesOperationFailure(
  report: ((notice: CandidateImagesFailureNotice) => void) | undefined,
  requestId: number,
  snapshot: EpisodeCandidateImagesSnapshot | null,
  operation: Exclude<CandidateImagesOperation, null>,
  preferredShotId: string | null,
  code: string,
): void {
  if (
    report === undefined ||
    snapshot === null ||
    !isCancellableCandidateImageGenerationOperation(operation)
  ) {
    return;
  }
  const operationShotId =
    "shotId" in operation
      ? operation.shotId
      : preferredShotId ?? snapshot.interaction?.shotId ?? null;
  const shotIndex =
    operationShotId === null
      ? -1
      : snapshot.shots.findIndex(({ shotId }) => shotId === operationShotId);
  const shot = shotIndex < 0 ? null : snapshot.shots[shotIndex] ?? null;
  try {
    report({
      occurrenceId:
        shot === null
          ? `operation:${snapshot.episodeId}:${requestId}:episode:${code}`
          : candidateImagesFailureOccurrenceId(
              snapshot.episodeId,
              shot.shotId,
              shot.attempts,
              code,
            ),
      episodeId: snapshot.episodeId,
      shotId: shot?.shotId ?? null,
      shotOrdinal: shot === null ? null : shotIndex + 1,
      code,
      context: operation.kind,
    });
  } catch {
    // Failure visibility must not replace the mapped workspace problem.
  }
}
