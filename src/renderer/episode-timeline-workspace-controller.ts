import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type {
  EpisodeTimelineReviewSnapshot,
  ProjectEpisodeIndexSnapshot,
} from "../shared/episode-timeline-api";
import { normalizeEpisodeSubtitleDisplayText } from "../shared/episode-timeline-api";
import type {
  DesktopResult,
  StaticComicDesktopApi,
} from "../shared/desktop-api";
import type {
  ProjectSourcesSnapshot,
  SourceScriptProjection,
} from "../shared/script-analysis-contract";

type EpisodeIndexBoundary = Pick<
  StaticComicDesktopApi,
  "getProjectEpisodeIndex"
>;

type EpisodeReviewBoundary = Pick<
  StaticComicDesktopApi,
  "getEpisodeTimelineReview"
>;

type EpisodeGenerationBoundary = Pick<
  StaticComicDesktopApi,
  "runEpisodeTimelines"
>;

type EpisodeSubtitleBoundary = Pick<
  StaticComicDesktopApi,
  "saveEpisodeSubtitle"
>;

export interface RunEpisodeTimelineCompilationInput {
  sourceId: string;
  sourceSha256: string;
  projectRevision: string;
}

export function runEpisodeTimelineCompilation(
  boundary: EpisodeGenerationBoundary,
  input: RunEpisodeTimelineCompilationInput,
): Promise<DesktopResult<ProjectEpisodeIndexSnapshot>> {
  return boundary.runEpisodeTimelines({
    sourceId: input.sourceId,
    expectedProjectRevision: input.projectRevision,
    expectedSourceSha256: input.sourceSha256,
  });
}

export interface EpisodeSubtitleSaveValue {
  displayText: string;
  startFrame: number;
  endFrame: number;
}

export interface EpisodeSubtitleDraft {
  displayText: string;
  startFrame: string;
  endFrame: string;
}

export function retainEpisodeReviewWhileRefreshing(
  current: EpisodeTimelineReviewSnapshot | null,
  selectedEpisodeId: string,
): EpisodeTimelineReviewSnapshot | null {
  return current?.episode.id === selectedEpisodeId ? current : null;
}

export type EpisodeSubtitleDraftProblem =
  | "text"
  | "format"
  | "integer"
  | "range"
  | "duration"
  | "overlap"
  | "unavailable";

export type EpisodeSubtitleDraftValidation =
  | { ok: true; value: EpisodeSubtitleSaveValue }
  | { ok: false; problem: EpisodeSubtitleDraftProblem };

export function validateEpisodeSubtitleDraft(
  review: EpisodeTimelineReviewSnapshot,
  subtitleId: string,
  draft: EpisodeSubtitleDraft,
): EpisodeSubtitleDraftValidation {
  const subtitleIndex = review.subtitles.findIndex(({ id }) => id === subtitleId);
  if (subtitleIndex < 0) {
    return { ok: false, problem: "unavailable" };
  }
  const displayText = normalizeEpisodeSubtitleDisplayText(draft.displayText);
  if (displayText === null) {
    return {
      ok: false,
      problem: draft.displayText.trim().length === 0 ? "text" : "format",
    };
  }
  const startFrame = parseDraftFrame(draft.startFrame);
  const endFrame = parseDraftFrame(draft.endFrame);
  if (startFrame === null || endFrame === null) {
    return { ok: false, problem: "integer" };
  }
  if (startFrame < 0 || endFrame <= startFrame) {
    return { ok: false, problem: "range" };
  }
  if (endFrame > review.episode.actualDurationFrames) {
    return { ok: false, problem: "duration" };
  }
  const previous = review.subtitles[subtitleIndex - 1];
  const next = review.subtitles[subtitleIndex + 1];
  if (
    (previous !== undefined && startFrame < previous.endFrame) ||
    (next !== undefined && endFrame > next.startFrame)
  ) {
    return { ok: false, problem: "overlap" };
  }
  return {
    ok: true,
    value: { displayText, startFrame, endFrame },
  };
}

function parseDraftFrame(value: string): number | null {
  if (value.trim().length === 0) {
    return null;
  }
  const frame = Number(value);
  return Number.isSafeInteger(frame) ? frame : null;
}

export function saveEpisodeSubtitle(
  boundary: EpisodeSubtitleBoundary,
  review: EpisodeTimelineReviewSnapshot,
  subtitleId: string,
  value: EpisodeSubtitleSaveValue,
): Promise<DesktopResult<EpisodeTimelineReviewSnapshot>> {
  return boundary.saveEpisodeSubtitle({
    episodeId: review.episode.id,
    subtitleId,
    displayText: value.displayText,
    startFrame: value.startFrame,
    endFrame: value.endFrame,
    expectedProjectRevision: review.projectRevision,
    expectedTimelineRevision: review.timelineRevision,
  });
}

export type EpisodeSubtitleDrafts = Readonly<
  Record<string, EpisodeSubtitleDraft>
>;

export function episodeSubtitleDraftKey(
  narrationMasterSha256: string,
  episodeId: string,
  subtitleId: string,
): string {
  return JSON.stringify([narrationMasterSha256, episodeId, subtitleId]);
}

export function episodeSubtitleDraftFor(
  drafts: EpisodeSubtitleDrafts,
  review: EpisodeTimelineReviewSnapshot,
  subtitleId: string,
): EpisodeSubtitleDraft | null {
  const subtitle = review.subtitles.find(({ id }) => id === subtitleId);
  if (subtitle === undefined) {
    return null;
  }
  return (
    drafts[
      episodeSubtitleDraftKey(
        review.narrationMasterSha256,
        review.episode.id,
        subtitleId,
      )
    ] ?? {
      displayText: subtitle.displayText,
      startFrame: String(subtitle.startFrame),
      endFrame: String(subtitle.endFrame),
    }
  );
}

export function updateEpisodeSubtitleDraft(
  drafts: EpisodeSubtitleDrafts,
  review: EpisodeTimelineReviewSnapshot,
  subtitleId: string,
  draft: EpisodeSubtitleDraft,
): EpisodeSubtitleDrafts {
  const subtitle = review.subtitles.find(({ id }) => id === subtitleId);
  if (subtitle === undefined) {
    return drafts;
  }
  const key = episodeSubtitleDraftKey(
    review.narrationMasterSha256,
    review.episode.id,
    subtitleId,
  );
  if (
    draft.displayText === subtitle.displayText &&
    draft.startFrame === String(subtitle.startFrame) &&
    draft.endFrame === String(subtitle.endFrame)
  ) {
    return clearEpisodeSubtitleDraft(
      drafts,
      review.narrationMasterSha256,
      review.episode.id,
      subtitleId,
    );
  }
  return { ...drafts, [key]: { ...draft } };
}

export function clearEpisodeSubtitleDraft(
  drafts: EpisodeSubtitleDrafts,
  narrationMasterSha256: string,
  episodeId: string,
  subtitleId: string,
): EpisodeSubtitleDrafts {
  const key = episodeSubtitleDraftKey(
    narrationMasterSha256,
    episodeId,
    subtitleId,
  );
  if (!(key in drafts)) {
    return drafts;
  }
  const next = { ...drafts };
  delete next[key];
  return next;
}

export interface EpisodeTimelineSelectionIdentity {
  sourceId: string | null;
  episodeId: string | null;
  subtitleId: string | null;
  projectRevision: string | null;
  timelineRevision: number | null;
}

export function isEpisodeTimelineSelectionIdentityCurrent(
  started: EpisodeTimelineSelectionIdentity,
  current: EpisodeTimelineSelectionIdentity,
): boolean {
  return (
    started.sourceId === current.sourceId &&
    started.episodeId === current.episodeId &&
    started.subtitleId === current.subtitleId &&
    started.projectRevision === current.projectRevision &&
    started.timelineRevision === current.timelineRevision
  );
}

export function episodeTimelineReviewAfterSubtitleSave(
  currentReview: EpisodeTimelineReviewSnapshot | null,
  savedReview: EpisodeTimelineReviewSnapshot,
  started: EpisodeTimelineSelectionIdentity,
  current: EpisodeTimelineSelectionIdentity,
): EpisodeTimelineReviewSnapshot | null {
  return isEpisodeTimelineSelectionIdentityCurrent(started, current)
    ? savedReview
    : currentReview;
}

export function episodeTimelineIndexAfterSubtitleSave(
  currentIndex: ProjectEpisodeIndexSnapshot | null,
  savedReview: EpisodeTimelineReviewSnapshot,
  started: EpisodeTimelineSelectionIdentity,
  currentSelection: EpisodeTimelineSelectionIdentity,
): ProjectEpisodeIndexSnapshot | null {
  if (
    currentIndex === null ||
    currentIndex.projectRevision !== started.projectRevision ||
    !isEpisodeTimelineSelectionIdentityCurrent(started, currentSelection)
  ) {
    return currentIndex;
  }
  return {
    ...currentIndex,
    projectRevision: savedReview.projectRevision,
    sources: currentIndex.sources.map((source) => ({
      ...source,
      episodes: source.episodes.map((episode) =>
        episode.id === savedReview.episode.id
          ? {
              ...episode,
              timelineRevision: savedReview.timelineRevision,
            }
          : episode,
      ),
    })),
  };
}

export interface EpisodeTimelineWorkspaceController {
  index: ProjectEpisodeIndexSnapshot | null;
  review: EpisodeTimelineReviewSnapshot | null;
  selectedEpisodeId: string | null;
  selectedSubtitleId: string | null;
  subtitleDraft: EpisodeSubtitleDraft | null;
  subtitleEditable: boolean;
  loading: boolean;
  reviewLoading: boolean;
  running: boolean;
  saving: boolean;
  problemCode: string | null;
  problemContext: "load" | "generate" | null;
  subtitleProblemCode: string | null;
  subtitleDraftProblem: EpisodeSubtitleDraftProblem | null;
  reload(): Promise<void>;
  run(): Promise<void>;
  selectEpisode(episodeId: string): void;
  selectSubtitle(subtitleId: string): void;
  changeSubtitleDraft(draft: EpisodeSubtitleDraft): void;
  saveSubtitle(): Promise<void>;
}

export interface UseEpisodeTimelineWorkspaceOptions {
  projectRevision: string;
  selectedSource: SourceScriptProjection | null;
  onProjectStateChanged(): Promise<ProjectSourcesSnapshot | null>;
}

export function useEpisodeTimelineWorkspace({
  projectRevision,
  selectedSource,
  onProjectStateChanged,
}: UseEpisodeTimelineWorkspaceOptions): EpisodeTimelineWorkspaceController {
  const [index, setIndex] = useState<ProjectEpisodeIndexSnapshot | null>(null);
  const [review, setReview] =
    useState<EpisodeTimelineReviewSnapshot | null>(null);
  const [selectedEpisodeId, setSelectedEpisodeId] = useState<string | null>(
    null,
  );
  const [selectedSubtitleId, setSelectedSubtitleId] = useState<string | null>(
    null,
  );
  const [subtitleDrafts, setSubtitleDrafts] =
    useState<EpisodeSubtitleDrafts>({});
  const [loading, setLoading] = useState(true);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problemCode, setProblemCode] = useState<string | null>(null);
  const [problemContext, setProblemContext] = useState<
    "load" | "generate" | null
  >(null);
  const [subtitleProblemCode, setSubtitleProblemCode] = useState<string | null>(
    null,
  );
  const [subtitleDraftProblem, setSubtitleDraftProblem] =
    useState<EpisodeSubtitleDraftProblem | null>(null);
  const [reviewRefreshToken, setReviewRefreshToken] = useState(0);
  const indexRequestRef = useRef(0);
  const reviewRequestRef = useRef(0);
  const operationRef = useRef(0);
  const selectionIdentityRef = useRef<EpisodeTimelineSelectionIdentity>({
    sourceId: null,
    episodeId: null,
    subtitleId: null,
    projectRevision: null,
    timelineRevision: null,
  });
  selectionIdentityRef.current = {
    sourceId: selectedSource?.id ?? null,
    episodeId: selectedEpisodeId,
    subtitleId: selectedSubtitleId,
    projectRevision: review?.projectRevision ?? null,
    timelineRevision: review?.timelineRevision ?? null,
  };

  const reload = useCallback(async () => {
    const requestId = ++indexRequestRef.current;
    setLoading(true);
    setProblemCode(null);
    setProblemContext(null);
    setSubtitleProblemCode(null);
    setSubtitleDraftProblem(null);
    try {
      const result = await (window.staticComic as EpisodeIndexBoundary)
        .getProjectEpisodeIndex();
      if (requestId !== indexRequestRef.current) {
        return;
      }
      if (!result.ok) {
        setProblemCode(result.problem.code);
        setProblemContext("load");
        return;
      }
      setIndex(result.value);
      setReviewRefreshToken((current) => current + 1);
    } catch {
      if (requestId === indexRequestRef.current) {
        setProblemCode("episode_timeline.index_failed");
        setProblemContext("load");
      }
    } finally {
      if (requestId === indexRequestRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void reload();
    return () => {
      indexRequestRef.current += 1;
    };
  }, [projectRevision, reload]);

  const sourceEpisodes = useMemo(
    () =>
      index?.sources.find(({ sourceId }) => sourceId === selectedSource?.id)
        ?.episodes ?? [],
    [index, selectedSource?.id],
  );
  const subtitleEditable =
    review !== null &&
    selectedSource?.id === review.episode.sourceId &&
    index?.sources.find(
      ({ sourceId }) =>
        sourceId === (review?.episode.sourceId ?? selectedSource?.id),
    )?.status === "ready";
  const episodeIdentity = sourceEpisodes.map(({ id }) => id).join("\u0000");

  useEffect(() => {
    setProblemCode(null);
    setProblemContext(null);
    setSubtitleDraftProblem(null);
    setSelectedEpisodeId((current) =>
      sourceEpisodes.some(({ id }) => id === current)
        ? current
        : (sourceEpisodes[0]?.id ?? null),
    );
  }, [selectedSource?.id, episodeIdentity]);

  useEffect(() => {
    const requestId = ++reviewRequestRef.current;
    setProblemCode(null);
    setSubtitleProblemCode(null);
    setSubtitleDraftProblem(null);
    setSelectedSubtitleId(null);
    if (selectedEpisodeId === null) {
      setReview(null);
      setReviewLoading(false);
      return;
    }
    setReview((current) =>
      retainEpisodeReviewWhileRefreshing(current, selectedEpisodeId),
    );
    setReviewLoading(true);
    void (async () => {
      try {
        const result = await (window.staticComic as EpisodeReviewBoundary)
          .getEpisodeTimelineReview({ episodeId: selectedEpisodeId });
        if (requestId !== reviewRequestRef.current) {
          return;
        }
        if (!result.ok) {
          setProblemCode(result.problem.code);
          setProblemContext("load");
          return;
        }
        setReview(result.value);
        setSelectedSubtitleId(result.value.subtitles[0]?.id ?? null);
      } catch {
        if (requestId === reviewRequestRef.current) {
          setProblemCode("episode_timeline.review_failed");
          setProblemContext("load");
        }
      } finally {
        if (requestId === reviewRequestRef.current) {
          setReviewLoading(false);
        }
      }
    })();
    return () => {
      reviewRequestRef.current += 1;
    };
  }, [reviewRefreshToken, selectedEpisodeId]);

  const subtitleDraft = useMemo(
    () =>
      review === null || selectedSubtitleId === null
        ? null
        : episodeSubtitleDraftFor(
            subtitleDrafts,
            review,
            selectedSubtitleId,
          ),
    [review, selectedSubtitleId, subtitleDrafts],
  );

  const changeSubtitleDraft = useCallback(
    (draft: EpisodeSubtitleDraft) => {
      if (
        review === null ||
        selectedSubtitleId === null ||
        saving ||
        !subtitleEditable
      ) {
        return;
      }
      setSubtitleDrafts((current) =>
        updateEpisodeSubtitleDraft(
          current,
          review,
          selectedSubtitleId,
          draft,
        ),
      );
      setSubtitleProblemCode(null);
      setSubtitleDraftProblem(null);
    },
    [review, saving, selectedSubtitleId, subtitleEditable],
  );

  const run = useCallback(async () => {
    if (selectedSource === null || running || saving) {
      return;
    }
    const operationId = ++operationRef.current;
    setRunning(true);
    setProblemCode(null);
    setProblemContext(null);
    setSubtitleProblemCode(null);
    setSubtitleDraftProblem(null);
    try {
      const result = await runEpisodeTimelineCompilation(window.staticComic, {
        sourceId: selectedSource.id,
        sourceSha256: selectedSource.sha256,
        projectRevision: index?.projectRevision ?? projectRevision,
      });
      if (operationId !== operationRef.current) {
        return;
      }
      if (!result.ok) {
        setProblemCode(result.problem.code);
        setProblemContext("generate");
        return;
      }
      setIndex(result.value);
      setReviewRefreshToken((current) => current + 1);
      const generated = result.value.sources.find(
        ({ sourceId }) => sourceId === selectedSource.id,
      );
      setSelectedEpisodeId(generated?.episodes[0]?.id ?? null);
      try {
        await onProjectStateChanged();
      } catch {
        // The generated index already carries the authoritative revision.
      }
    } catch {
      if (operationId === operationRef.current) {
        setProblemCode("episode_timeline.compile_failed");
        setProblemContext("generate");
      }
    } finally {
      if (operationId === operationRef.current) {
        setRunning(false);
      }
    }
  }, [
    index?.projectRevision,
    onProjectStateChanged,
    projectRevision,
    running,
    saving,
    selectedSource,
  ]);

  const saveSubtitle = useCallback(
    async () => {
      if (
        review === null ||
        selectedSubtitleId === null ||
        subtitleDraft === null ||
        !subtitleEditable ||
        saving ||
        running
      ) {
        return;
      }
      const validation = validateEpisodeSubtitleDraft(
        review,
        selectedSubtitleId,
        subtitleDraft,
      );
      if (!validation.ok) {
        setSubtitleDraftProblem(validation.problem);
        return;
      }
      const operationId = ++operationRef.current;
      const startedEpisodeId = review.episode.id;
      const startedSubtitleId = selectedSubtitleId;
      const startedSelection: EpisodeTimelineSelectionIdentity = {
        sourceId: review.episode.sourceId,
        episodeId: startedEpisodeId,
        subtitleId: startedSubtitleId,
        projectRevision: review.projectRevision,
        timelineRevision: review.timelineRevision,
      };
      if (
        !isEpisodeTimelineSelectionIdentityCurrent(
          startedSelection,
          selectionIdentityRef.current,
        )
      ) {
        return;
      }
      setSaving(true);
      setSubtitleProblemCode(null);
      setSubtitleDraftProblem(null);
      try {
        const result = await saveEpisodeSubtitle(
          window.staticComic,
          review,
          selectedSubtitleId,
          validation.value,
        );
        if (operationId !== operationRef.current) {
          return;
        }
        if (!result.ok) {
          if (
            isEpisodeTimelineSelectionIdentityCurrent(
              startedSelection,
              selectionIdentityRef.current,
            )
          ) {
            setSubtitleProblemCode(result.problem.code);
          }
          return;
        }
        setSubtitleDrafts((current) =>
          clearEpisodeSubtitleDraft(
            current,
            review.narrationMasterSha256,
            startedEpisodeId,
            startedSubtitleId,
          ),
        );
        setReview((current) =>
          episodeTimelineReviewAfterSubtitleSave(
            current,
            result.value,
            startedSelection,
            selectionIdentityRef.current,
          ),
        );
        setIndex((current) =>
          episodeTimelineIndexAfterSubtitleSave(
            current,
            result.value,
            startedSelection,
            selectionIdentityRef.current,
          ),
        );
        try {
          await onProjectStateChanged();
        } catch {
          // The saved review already carries the authoritative revision.
        }
      } catch {
        if (
          operationId === operationRef.current &&
          isEpisodeTimelineSelectionIdentityCurrent(
            startedSelection,
            selectionIdentityRef.current,
          )
        ) {
          setSubtitleProblemCode("episode_timeline.subtitle_save_failed");
        }
      } finally {
        if (operationId === operationRef.current) {
          setSaving(false);
        }
      }
    },
    [
      onProjectStateChanged,
      review,
      running,
      saving,
      subtitleDraft,
      selectedSubtitleId,
      subtitleEditable,
    ],
  );

  useEffect(
    () => () => {
      indexRequestRef.current += 1;
      reviewRequestRef.current += 1;
      operationRef.current += 1;
    },
    [],
  );

  return {
    index,
    review,
    selectedEpisodeId,
    selectedSubtitleId,
    subtitleDraft,
    subtitleEditable,
    loading,
    reviewLoading,
    running,
    saving,
    problemCode,
    problemContext,
    subtitleProblemCode,
    subtitleDraftProblem,
    reload,
    run,
    selectEpisode: (episodeId) => {
      if (saving) {
        return;
      }
      setProblemCode(null);
      setProblemContext(null);
      setSubtitleProblemCode(null);
      setSubtitleDraftProblem(null);
      setSelectedEpisodeId(episodeId);
    },
    selectSubtitle: (subtitleId) => {
      if (saving) {
        return;
      }
      setSubtitleProblemCode(null);
      setSubtitleDraftProblem(null);
      setSelectedSubtitleId(subtitleId);
    },
    changeSubtitleDraft,
    saveSubtitle,
  };
}
