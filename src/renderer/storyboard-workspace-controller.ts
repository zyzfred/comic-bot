import { useCallback, useEffect, useRef, useState } from "react";

import type {
  DesktopResult,
  StaticComicDesktopApi,
} from "../shared/desktop-api";
import type {
  EpisodeStoryboardSnapshot,
  StoryboardShotPatch,
} from "../shared/storyboard-api";
import type {
  StoryboardApprovalMode,
  StoryboardOperation,
  StoryboardProblemContext,
  StoryboardShotDraft,
} from "./storyboard-workspace";

type StoryboardGenerationBoundary = Pick<
  StaticComicDesktopApi,
  "generateEpisodeStoryboard"
>;

type StoryboardShotSaveBoundary = Pick<
  StaticComicDesktopApi,
  "saveEpisodeStoryboardShot"
>;

type StoryboardShotRetryBoundary = Pick<
  StaticComicDesktopApi,
  "retryEpisodeStoryboardShot"
>;

type StoryboardApprovalBoundary = Pick<
  StaticComicDesktopApi,
  "approveEpisodeStoryboard"
>;

export interface RunStoryboardGenerationInput {
  episodeId: string;
  projectRevision: string;
  timelineRevision: number;
  approvalMode: StoryboardApprovalMode;
}

export function runStoryboardGeneration(
  boundary: StoryboardGenerationBoundary,
  input: RunStoryboardGenerationInput,
): Promise<DesktopResult<EpisodeStoryboardSnapshot>> {
  return boundary.generateEpisodeStoryboard({
    episodeId: input.episodeId,
    expectedProjectRevision: input.projectRevision,
    expectedTimelineRevision: input.timelineRevision,
    approvalMode: input.approvalMode,
  });
}

export function saveStoryboardShot(
  boundary: StoryboardShotSaveBoundary,
  snapshot: EpisodeStoryboardSnapshot,
  shotId: string,
  patch: StoryboardShotPatch,
): Promise<DesktopResult<EpisodeStoryboardSnapshot>> {
  if (snapshot.storyboardRevision === null) {
    return Promise.resolve({
      ok: false,
      problem: { code: "storyboard.shot_unavailable", retryable: true },
    });
  }
  return boundary.saveEpisodeStoryboardShot({
    episodeId: snapshot.episodeId,
    shotId,
    expectedProjectRevision: snapshot.projectRevision,
    expectedStoryboardRevision: snapshot.storyboardRevision,
    patch,
  });
}

export function retryStoryboardShot(
  boundary: StoryboardShotRetryBoundary,
  snapshot: EpisodeStoryboardSnapshot,
  shotId: string,
): Promise<DesktopResult<EpisodeStoryboardSnapshot>> {
  if (snapshot.storyboardRevision === null) {
    return Promise.resolve({
      ok: false,
      problem: { code: "storyboard.shot_unavailable", retryable: true },
    });
  }
  return boundary.retryEpisodeStoryboardShot({
    episodeId: snapshot.episodeId,
    shotId,
    expectedProjectRevision: snapshot.projectRevision,
    expectedStoryboardRevision: snapshot.storyboardRevision,
  });
}

export function approveStoryboard(
  boundary: StoryboardApprovalBoundary,
  snapshot: EpisodeStoryboardSnapshot,
): Promise<DesktopResult<EpisodeStoryboardSnapshot>> {
  if (snapshot.storyboardRevision === null) {
    return Promise.resolve({
      ok: false,
      problem: { code: "storyboard.approval_unavailable", retryable: true },
    });
  }
  return boundary.approveEpisodeStoryboard({
    episodeId: snapshot.episodeId,
    expectedProjectRevision: snapshot.projectRevision,
    expectedStoryboardRevision: snapshot.storyboardRevision,
  });
}

function storyboardDraftFor(
  snapshot: EpisodeStoryboardSnapshot,
  shotId: string | null,
): StoryboardShotDraft | null {
  const shot = snapshot.shots.find(({ id }) => id === shotId);
  if (shot === undefined) {
    return null;
  }
  return {
    shotId: shot.id,
    startFrame: shot.startFrame,
    endFrame: shot.endFrame,
    narrativeBeat: shot.narrativeBeat,
    visualDescription: shot.visualDescription,
    scene: shot.scene,
    characters: [...shot.characters],
    action: shot.action,
    expression: shot.expression,
    composition: shot.composition,
    lighting: shot.lighting,
    props: [...shot.props],
    characterStateIds: [...shot.characterStateIds],
    textIdentityIds: [...shot.textIdentityIds],
    sourceRatio: shot.sourceRatio,
    ...(shot.prompt === undefined ? {} : { prompt: shot.prompt }),
    motion: structuredClone(shot.motion),
  };
}

function storyboardPatchFromDraft(
  draft: StoryboardShotDraft,
): StoryboardShotPatch {
  const {
    shotId: _shotId,
    negativePrompt: _legacyNegativePrompt,
    ...patch
  } = draft;
  return {
    ...patch,
    ...(patch.narrativeBeat === undefined
      ? {}
      : { narrativeBeat: patch.narrativeBeat.trim() }),
    ...(patch.visualDescription === undefined
      ? {}
      : { visualDescription: patch.visualDescription.trim() }),
    ...(patch.scene === undefined ? {} : { scene: patch.scene.trim() }),
    ...(patch.action === undefined ? {} : { action: patch.action.trim() }),
    ...(patch.expression === undefined
      ? {}
      : { expression: patch.expression.trim() }),
    ...(patch.composition === undefined
      ? {}
      : { composition: patch.composition.trim() }),
    ...(patch.lighting === undefined
      ? {}
      : { lighting: patch.lighting.trim() }),
    ...(patch.prompt === undefined ? {} : { prompt: patch.prompt.trim() }),
  };
}

export interface StoryboardWorkspaceController {
  snapshot: EpisodeStoryboardSnapshot | null;
  selectedShotId: string | null;
  draft: StoryboardShotDraft | null;
  draftDirty: boolean;
  loading: boolean;
  operation: StoryboardOperation;
  problemCode: string | null;
  problemContext: StoryboardProblemContext | null;
  reload(): Promise<void>;
  discardDraft(): void;
  selectShot(shotId: string): void;
  changeDraft(patch: StoryboardShotPatch): void;
  generate(approvalMode: StoryboardApprovalMode): Promise<void>;
  saveShot(): Promise<void>;
  retryShot(shotId: string): Promise<void>;
  approve(): Promise<EpisodeStoryboardSnapshot | null>;
}

export interface UseStoryboardWorkspaceOptions {
  projectRevision: string;
  selectedEpisodeId: string | null;
  timelineRevision: number | null;
  onProjectStateChanged(): void | Promise<void>;
}

interface StoryboardOperationIdentity {
  requestId: number;
  episodeId: string | null;
}

export function useStoryboardWorkspace({
  projectRevision,
  selectedEpisodeId,
  timelineRevision,
  onProjectStateChanged,
}: UseStoryboardWorkspaceOptions): StoryboardWorkspaceController {
  const [snapshot, setSnapshot] =
    useState<EpisodeStoryboardSnapshot | null>(null);
  const [selectedShotId, setSelectedShotId] = useState<string | null>(null);
  const [draft, setDraft] = useState<StoryboardShotDraft | null>(null);
  const [draftDirty, setDraftDirty] = useState(false);
  const [loading, setLoading] = useState(false);
  const [operation, setOperation] = useState<StoryboardOperation>(null);
  const [problemCode, setProblemCode] = useState<string | null>(null);
  const [problemContext, setProblemContext] =
    useState<StoryboardProblemContext | null>(null);
  const loadRequestRef = useRef(0);
  const operationRequestRef = useRef(0);
  const operationRef = useRef(operation);
  const identityRef = useRef<StoryboardOperationIdentity>({
    requestId: 0,
    episodeId: selectedEpisodeId,
  });
  const snapshotRef = useRef(snapshot);
  const selectedShotIdRef = useRef(selectedShotId);
  const draftRef = useRef(draft);
  const draftDirtyRef = useRef(draftDirty);
  const projectStateChangedRef = useRef(onProjectStateChanged);
  snapshotRef.current = snapshot;
  selectedShotIdRef.current = selectedShotId;
  draftRef.current = draft;
  draftDirtyRef.current = draftDirty;
  operationRef.current = operation;
  projectStateChangedRef.current = onProjectStateChanged;
  identityRef.current = {
    requestId: operationRequestRef.current,
    episodeId: selectedEpisodeId,
  };

  const operationIsCurrent = useCallback(
    (started: StoryboardOperationIdentity) =>
      started.requestId === identityRef.current.requestId &&
      started.episodeId === identityRef.current.episodeId,
    [],
  );

  const adopt = useCallback(
    (next: EpisodeStoryboardSnapshot, preserveDraft: boolean) => {
      const currentSnapshot = snapshotRef.current;
      const currentSelection = selectedShotIdRef.current;
      const selected = next.shots.some(({ id }) => id === currentSelection)
        ? currentSelection
        : (next.shots[0]?.id ?? null);
      const canPreserveDraft =
        preserveDraft &&
        draftDirtyRef.current &&
        draftRef.current?.shotId === selected &&
        currentSnapshot?.episodeId === next.episodeId &&
        currentSnapshot.storyboardRevision === next.storyboardRevision;
      const nextDraft = canPreserveDraft
        ? draftRef.current
        : storyboardDraftFor(next, selected);
      snapshotRef.current = next;
      selectedShotIdRef.current = selected;
      draftRef.current = nextDraft;
      draftDirtyRef.current = canPreserveDraft;
      setSnapshot(next);
      setSelectedShotId(selected);
      setDraft(nextDraft);
      setDraftDirty(canPreserveDraft);
      setProblemCode(next.problem?.code ?? null);
      setProblemContext(null);
    },
    [],
  );

  const reload = useCallback(async () => {
    const requestId = ++loadRequestRef.current;
    if (selectedEpisodeId === null) {
      setSnapshot(null);
      setSelectedShotId(null);
      setDraft(null);
      setDraftDirty(false);
      setProblemCode(null);
      setProblemContext(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setProblemCode(null);
    setProblemContext(null);
    try {
      const result = await window.staticComic.getEpisodeStoryboard({
        episodeId: selectedEpisodeId,
      });
      if (requestId !== loadRequestRef.current) {
        return;
      }
      if (!result.ok) {
        setProblemCode(result.problem.code);
        setProblemContext("load");
        return;
      }
      adopt(result.value, true);
    } catch {
      if (requestId === loadRequestRef.current) {
        setProblemCode("storyboard.workspace_failed");
        setProblemContext("load");
      }
    } finally {
      if (requestId === loadRequestRef.current) {
        setLoading(false);
      }
    }
  }, [adopt, selectedEpisodeId]);

  useEffect(() => {
    operationRequestRef.current += 1;
    operationRef.current = null;
    setOperation(null);
    void reload();
    return () => {
      loadRequestRef.current += 1;
      operationRequestRef.current += 1;
    };
  }, [projectRevision, reload, selectedEpisodeId]);

  const startOperation = useCallback(
    (next: Exclude<StoryboardOperation, null>): StoryboardOperationIdentity => {
      const started = {
        requestId: ++operationRequestRef.current,
        episodeId: selectedEpisodeId,
      };
      identityRef.current = started;
      operationRef.current = next;
      setOperation(next);
      setProblemCode(null);
      setProblemContext(null);
      return started;
    },
    [selectedEpisodeId],
  );

  const notifyProjectStateChanged = useCallback(async () => {
    try {
      await projectStateChangedRef.current();
    } catch {
      // The operation result already carries the authoritative projection.
    }
  }, []);

  const reconcileCompletedStoryboard = useCallback(async () => {
    if (selectedEpisodeId === null) {
      return;
    }
    const episodeId = selectedEpisodeId;
    const requestId = ++loadRequestRef.current;
    try {
      const result = await window.staticComic.getEpisodeStoryboard({
        episodeId,
      });
      if (
        requestId !== loadRequestRef.current ||
        identityRef.current.episodeId !== episodeId ||
        !result.ok
      ) {
        return;
      }
      adopt(result.value, true);
      const currentOperation = operationRef.current;
      if (
        currentOperation?.kind === "generate" ||
        currentOperation?.kind === "retry"
      ) {
        const nextRequestId = ++operationRequestRef.current;
        identityRef.current = {
          requestId: nextRequestId,
          episodeId,
        };
        operationRef.current = null;
        setOperation(null);
      }
      void notifyProjectStateChanged();
    } catch {
      // The original command can still return; keep its current UI state.
    }
  }, [adopt, notifyProjectStateChanged, selectedEpisodeId]);

  useEffect(
    () =>
      window.staticComic.onProductionEvent((event) => {
        if (
          event.episodeId !== selectedEpisodeId ||
          (event.type !== "storyboard.completed" &&
            event.type !== "storyboard.cache_reused")
        ) {
          return;
        }
        void reconcileCompletedStoryboard();
      }),
    [reconcileCompletedStoryboard, selectedEpisodeId],
  );

  const generate = useCallback(async (approvalMode: StoryboardApprovalMode) => {
    if (
      selectedEpisodeId === null ||
      timelineRevision === null ||
      draftDirty ||
      operation !== null
    ) {
      return;
    }
    const started = startOperation({ kind: "generate" });
    try {
      const result = await runStoryboardGeneration(window.staticComic, {
        episodeId: selectedEpisodeId,
        projectRevision,
        timelineRevision,
        approvalMode,
      });
      if (!operationIsCurrent(started)) {
        return;
      }
      if (!result.ok) {
        setProblemCode(result.problem.code);
        setProblemContext("generate");
        return;
      }
      adopt(result.value, false);
      await notifyProjectStateChanged();
    } catch {
      if (operationIsCurrent(started)) {
        setProblemCode("storyboard.generate_failed");
        setProblemContext("generate");
      }
    } finally {
      if (operationIsCurrent(started)) {
        setOperation(null);
      }
    }
  }, [
    adopt,
    draftDirty,
    notifyProjectStateChanged,
    operation,
    operationIsCurrent,
    projectRevision,
    selectedEpisodeId,
    startOperation,
    timelineRevision,
  ]);

  const saveShot = useCallback(async () => {
    if (
      snapshot === null ||
      draft === null ||
      !draftDirty ||
      operation !== null ||
      draft.shotId !== selectedShotId
    ) {
      return;
    }
    const started = startOperation({ kind: "save", shotId: draft.shotId });
    try {
      const result = await saveStoryboardShot(
        window.staticComic,
        snapshot,
        draft.shotId,
        storyboardPatchFromDraft(draft),
      );
      if (!operationIsCurrent(started)) {
        return;
      }
      if (!result.ok) {
        setProblemCode(result.problem.code);
        setProblemContext("save");
        return;
      }
      adopt(result.value, false);
      await notifyProjectStateChanged();
    } catch {
      if (operationIsCurrent(started)) {
        setProblemCode("storyboard.shot_save_failed");
        setProblemContext("save");
      }
    } finally {
      if (operationIsCurrent(started)) {
        setOperation(null);
      }
    }
  }, [
    adopt,
    draft,
    draftDirty,
    notifyProjectStateChanged,
    operation,
    operationIsCurrent,
    selectedShotId,
    snapshot,
    startOperation,
  ]);

  const retryShot = useCallback(
    async (shotId: string) => {
      if (
        snapshot === null ||
        operation !== null ||
        (draftDirty && selectedShotId === shotId) ||
        !snapshot.shots.some(({ id }) => id === shotId)
      ) {
        return;
      }
      const started = startOperation({ kind: "retry", shotId });
      try {
        const result = await retryStoryboardShot(
          window.staticComic,
          snapshot,
          shotId,
        );
        if (!operationIsCurrent(started)) {
          return;
        }
        if (!result.ok) {
          setProblemCode(result.problem.code);
          setProblemContext("retry");
          return;
        }
        adopt(result.value, false);
        await notifyProjectStateChanged();
      } catch {
        if (operationIsCurrent(started)) {
          setProblemCode("storyboard.shot_retry_failed");
          setProblemContext("retry");
        }
      } finally {
        if (operationIsCurrent(started)) {
          setOperation(null);
        }
      }
    },
    [
      adopt,
      draftDirty,
      notifyProjectStateChanged,
      operation,
      operationIsCurrent,
      selectedShotId,
      snapshot,
      startOperation,
    ],
  );

  const approve = useCallback(async () => {
    if (
      snapshot === null ||
      snapshot.status !== "waiting_approval" ||
      draftDirty ||
      operation !== null
    ) {
      return null;
    }
    const started = startOperation({ kind: "approve" });
    try {
      const result = await approveStoryboard(window.staticComic, snapshot);
      if (!operationIsCurrent(started)) {
        return null;
      }
      if (!result.ok) {
        setProblemCode(result.problem.code);
        setProblemContext("approve");
        return null;
      }
      adopt(result.value, false);
      void notifyProjectStateChanged();
      return result.value;
    } catch {
      if (operationIsCurrent(started)) {
        setProblemCode("storyboard.approve_failed");
        setProblemContext("approve");
      }
      return null;
    } finally {
      if (operationIsCurrent(started)) {
        operationRef.current = null;
        setOperation(null);
      }
    }
  }, [
    adopt,
    draftDirty,
    notifyProjectStateChanged,
    operation,
    operationIsCurrent,
    snapshot,
    startOperation,
  ]);

  const discardDraft = useCallback(() => {
    const nextDraft =
      snapshot === null ? null : storyboardDraftFor(snapshot, selectedShotId);
    draftRef.current = nextDraft;
    draftDirtyRef.current = false;
    setDraft(nextDraft);
    setDraftDirty(false);
    setProblemCode(null);
    setProblemContext(null);
  }, [selectedShotId, snapshot]);

  useEffect(
    () => () => {
      loadRequestRef.current += 1;
      operationRequestRef.current += 1;
    },
    [],
  );

  return {
    snapshot,
    selectedShotId,
    draft,
    draftDirty,
    loading,
    operation,
    problemCode,
    problemContext,
    reload,
    discardDraft,
    selectShot: (shotId) => {
      if (operation !== null || !snapshot?.shots.some(({ id }) => id === shotId)) {
        return;
      }
      const nextDraft = storyboardDraftFor(snapshot, shotId);
      selectedShotIdRef.current = shotId;
      draftRef.current = nextDraft;
      draftDirtyRef.current = false;
      setSelectedShotId(shotId);
      setDraft(nextDraft);
      setDraftDirty(false);
      setProblemCode(null);
      setProblemContext(null);
    },
    changeDraft: (patch) => {
      if (operation !== null || draft === null || snapshot?.status === "stale") {
        return;
      }
      const next = { ...draft, ...structuredClone(patch) };
      draftRef.current = next;
      draftDirtyRef.current = true;
      setDraft(next);
      setDraftDirty(true);
      setProblemCode(null);
      setProblemContext(null);
    },
    generate,
    saveShot,
    retryShot,
    approve,
  };
}
