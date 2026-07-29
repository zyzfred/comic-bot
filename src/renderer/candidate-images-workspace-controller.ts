import { useCallback, useEffect, useRef, useState } from "react";

import type { EpisodeCandidateImagesSnapshot } from "../shared/candidate-image-api";
import type {
  DesktopResult,
  GenerateEpisodeCandidateImagesRequest,
  StaticComicDesktopApi,
} from "../shared/desktop-api";

export interface CandidateImagesOperationIdentity {
  requestId: number;
  episodeId: string | null;
  projectRevision: string;
}

export type CandidateImagesOperation =
  | { kind: "open_browser" | "generate" | "continue" }
  | { kind: "retry"; shotId: string }
  | null;

export type CandidateImagesProblemContext =
  | "load"
  | "open_browser"
  | "generate"
  | "continue"
  | "retry";

type CandidateImagesLoadBoundary = Pick<
  StaticComicDesktopApi,
  "getEpisodeCandidateImages"
>;

type CandidateImagesGenerateBoundary = Pick<
  StaticComicDesktopApi,
  "generateEpisodeCandidateImages"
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
    started.episodeId === current.episodeId &&
    started.projectRevision === current.projectRevision
  );
}

export interface CandidateImagesWorkspaceController {
  snapshot: EpisodeCandidateImagesSnapshot | null;
  loading: boolean;
  operation: CandidateImagesOperation;
  problemCode: string | null;
  problemContext: CandidateImagesProblemContext | null;
  reload(): Promise<void>;
  openBrowser(): Promise<void>;
  generate(): Promise<void>;
  continueGeneration(): Promise<void>;
  retryShot(shotId: string): Promise<void>;
}

export interface UseCandidateImagesWorkspaceOptions {
  projectRevision: string;
  selectedEpisodeId: string | null;
  onProjectStateChanged(): void | Promise<void>;
}

export function useCandidateImagesWorkspace({
  projectRevision,
  selectedEpisodeId,
  onProjectStateChanged,
}: UseCandidateImagesWorkspaceOptions): CandidateImagesWorkspaceController {
  const [snapshot, setSnapshot] =
    useState<EpisodeCandidateImagesSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [operation, setOperation] = useState<CandidateImagesOperation>(null);
  const [problemCode, setProblemCode] = useState<string | null>(null);
  const [problemContext, setProblemContext] =
    useState<CandidateImagesProblemContext | null>(null);
  const loadRequestRef = useRef(0);
  const operationRequestRef = useRef(0);
  const workspaceIdentityRef = useRef({
    episodeId: selectedEpisodeId,
    projectRevision,
  });
  const operationOwnerRef = useRef<CandidateImagesOperationIdentity | null>(
    null,
  );
  const problemOwnerRef = useRef<CandidateImagesOperationIdentity | null>(null);
  const projectStateChangedRef = useRef(onProjectStateChanged);
  const nextWorkspaceIdentity = {
    episodeId: selectedEpisodeId,
    projectRevision,
  };
  if (
    workspaceIdentityRef.current.episodeId !==
      nextWorkspaceIdentity.episodeId ||
    workspaceIdentityRef.current.projectRevision !==
      nextWorkspaceIdentity.projectRevision
  ) {
    loadRequestRef.current += 1;
    operationRequestRef.current += 1;
  }
  workspaceIdentityRef.current = nextWorkspaceIdentity;
  projectStateChangedRef.current = onProjectStateChanged;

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
    setSnapshot(next);
    setProblemCode(null);
    setProblemContext(null);
    problemOwnerRef.current = null;
  }, []);

  const reload = useCallback(async () => {
    const started = { ...workspaceIdentityRef.current };
    const requestId = ++loadRequestRef.current;
    if (started.episodeId === null) {
      setSnapshot(null);
      setProblemCode(null);
      setProblemContext(null);
      setLoading(false);
      return;
    }
    setSnapshot((current) =>
      current?.episodeId === started.episodeId ? current : null,
    );
    setLoading(true);
    setProblemCode(null);
    setProblemContext(null);
    problemOwnerRef.current = null;
    const loadIsCurrent = () =>
      requestId === loadRequestRef.current &&
      workspaceIdentityRef.current.episodeId === started.episodeId &&
      workspaceIdentityRef.current.projectRevision === started.projectRevision;
    try {
      const result = await loadCandidateImages(
        window.staticComic,
        started.episodeId,
      );
      if (!loadIsCurrent()) return;
      if (!result.ok) {
        setProblemCode(result.problem.code);
        setProblemContext("load");
        return;
      }
      adopt(result.value);
    } catch {
      if (loadIsCurrent()) {
        setProblemCode("images.workspace_failed");
        setProblemContext("load");
      }
    } finally {
      if (loadIsCurrent()) setLoading(false);
    }
  }, [adopt]);

  useEffect(() => {
    setOperation(null);
    operationOwnerRef.current = null;
    void reload();
  }, [projectRevision, reload, selectedEpisodeId]);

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
    ) => {
      const started = currentOperationIdentity(
        ++operationRequestRef.current,
      );
      operationOwnerRef.current = started;
      problemOwnerRef.current = null;
      setOperation(nextOperation);
      setProblemCode(null);
      setProblemContext(null);
      try {
        const result = await invoke();
        if (!operationIsCurrent(started)) return;
        if (!result.ok) {
          problemOwnerRef.current = started;
          setProblemCode(result.problem.code);
          setProblemContext(nextOperation.kind);
          return;
        }
        adopt(result.value);
        if (notifyProjectChange) await notifyProjectStateChanged();
      } catch {
        if (operationIsCurrent(started)) {
          problemOwnerRef.current = started;
          setProblemCode(fallbackProblemCode);
          setProblemContext(nextOperation.kind);
        }
      } finally {
        if (operationIsCurrent(started)) {
          operationOwnerRef.current = null;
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

  const visibleSnapshot =
    selectedEpisodeId !== null && snapshot?.episodeId === selectedEpisodeId
      ? snapshot
      : null;
  const visibleOperation = identityOwnerIsCurrent(operationOwnerRef.current)
    ? operation
    : null;
  const problemIsVisible =
    problemCode !== null &&
    (problemOwnerRef.current === null ||
      identityOwnerIsCurrent(problemOwnerRef.current));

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
    await execute(
      { kind: "generate" },
      () => startCandidateImageGeneration(window.staticComic, visibleSnapshot),
      "images.generate_failed",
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
      visibleSnapshot.interaction === null ||
      visibleSnapshot.promptManifestRevision === null
    ) {
      return;
    }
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
    problemCode: problemIsVisible ? problemCode : null,
    problemContext: problemIsVisible ? problemContext : null,
    reload,
    openBrowser,
    generate,
    continueGeneration,
    retryShot,
  };
}
