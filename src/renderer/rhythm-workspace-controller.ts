import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  MAXIMUM_BGM_CLIP_ID_LENGTH,
  MAXIMUM_BGM_CLIPS,
  MAXIMUM_BGM_SNAP_TOLERANCE_FRAMES,
} from "../shared/bgm-constants";
import type {
  DesktopResult,
  EpisodeBgmAudio,
  EpisodeBgmAudioRequest,
  EpisodeBgmMixPlan,
  EpisodeBgmWorkspaceClip,
  EpisodeBgmWorkspaceSnapshot,
  StaticComicDesktopApi,
} from "../shared/desktop-api";
import type {
  RhythmClipPatch,
  RhythmDuckingPatch,
} from "./rhythm-workspace";

export type RhythmPlan = EpisodeBgmMixPlan;

export interface RhythmOperationContext {
  episodeId: string | null;
  projectRevision: string;
  timelineRevision: number | null;
  requestId: number;
}

type RhythmImportAuthority = Pick<
  EpisodeBgmWorkspaceSnapshot,
  "episodeId" | "projectRevision" | "timelineRevision"
>;

export function rhythmImportAuthority(
  snapshot: RhythmImportAuthority | null,
  fallback: {
    episodeId: string | null;
    projectRevision: string;
    timelineRevision: number | null;
  },
): RhythmImportAuthority | null {
  const episodeId = snapshot?.episodeId ?? fallback.episodeId;
  const timelineRevision =
    snapshot?.timelineRevision ?? fallback.timelineRevision;
  if (episodeId === null || timelineRevision === null) {
    return null;
  }
  return {
    episodeId,
    projectRevision: snapshot?.projectRevision ?? fallback.projectRevision,
    timelineRevision,
  };
}

export function isRhythmOperationContextCurrent(
  started: RhythmOperationContext,
  current: RhythmOperationContext,
): boolean {
  return (
    started.episodeId === current.episodeId &&
    started.projectRevision === current.projectRevision &&
    started.timelineRevision === current.timelineRevision &&
    started.requestId === current.requestId
  );
}

type RhythmPlanSaveBoundary = Pick<
  StaticComicDesktopApi,
  "saveEpisodeBgmPlan"
>;

type RhythmImportBoundary = Pick<
  StaticComicDesktopApi,
  "chooseAndImportEpisodeBgm"
>;

type RhythmDefaultBoundary = Pick<
  StaticComicDesktopApi,
  "ensureEpisodeDefaultBgm"
>;

type RhythmGenerateBoundary = Pick<
  StaticComicDesktopApi,
  "generateEpisodeBgmRoughMix"
>;

type RhythmNarrationLedGenerateBoundary = Pick<
  StaticComicDesktopApi,
  "generateNarrationLedEpisodeBeatMap"
>;

type RhythmGenerationBoundary = RhythmPlanSaveBoundary & RhythmGenerateBoundary;

export interface RhythmGenerationCommitCallbacks {
  isCurrent(snapshot: EpisodeBgmWorkspaceSnapshot): boolean;
  commit(snapshot: EpisodeBgmWorkspaceSnapshot): void;
  notifyProjectStateChanged(): Promise<unknown>;
}

export type RhythmDesktopBoundary = Pick<
  StaticComicDesktopApi,
  | "getEpisodeBgm"
  | "chooseAndImportEpisodeBgm"
  | "saveEpisodeBgmPlan"
  | "generateEpisodeBgmRoughMix"
  | "generateNarrationLedEpisodeBeatMap"
  | "getEpisodeBgmAudio"
  | "releaseEpisodeBgmAudio"
> & Partial<RhythmDefaultBoundary>;

export interface UseRhythmWorkspaceOptions {
  episodeId: string | null;
  projectRevision: string;
  timelineRevision: number | null;
  timelineDurationFrames?: number | null;
  boundary?: RhythmDesktopBoundary;
  onProjectStateChanged?(): Promise<unknown>;
}

export interface RhythmWorkspaceController {
  snapshot: EpisodeBgmWorkspaceSnapshot | null;
  selectedClipId: string | null;
  auditioningTrackId: string | null;
  auditioningRoughMix: boolean;
  auditionUrl: string | null;
  loading: boolean;
  importing: boolean;
  saving: boolean;
  generating: boolean;
  planDirty: boolean;
  problemCode: string | null;
  reload(): Promise<void>;
  importTrack(): Promise<void>;
  selectClip(clipId: string): void;
  addTrack(trackId: string): void;
  moveClip(clipId: string, direction: "earlier" | "later"): void;
  removeClip(clipId: string): void;
  changeClip(clipId: string, patch: RhythmClipPatch): void;
  changeDucking(patch: RhythmDuckingPatch): void;
  changeSnapTolerance(frames: number): void;
  discardPlan(): void;
  savePlan(): Promise<void>;
  analyzeNarration(): Promise<void>;
  generate(): Promise<void>;
  auditionTrack(trackId: string): Promise<void>;
  auditionRoughMix(): Promise<void>;
  stopAudition(): void;
}

type RhythmAudioBoundary = Pick<
  StaticComicDesktopApi,
  "getEpisodeBgmAudio" | "releaseEpisodeBgmAudio"
>;

export interface RhythmAudioGrantLoaderDependencies {
  getAudio: RhythmAudioBoundary["getEpisodeBgmAudio"];
  releaseAudio: RhythmAudioBoundary["releaseEpisodeBgmAudio"];
  presentUrl(url: string | null): void;
  resetAudition(): void;
  reportProblem(code: string): void;
}

export class RhythmAudioGrantLoader {
  readonly #dependencies: RhythmAudioGrantLoaderDependencies;
  #activeUrl: string | null = null;
  #requestId = 0;
  #disposed = false;

  constructor(dependencies: RhythmAudioGrantLoaderDependencies) {
    this.#dependencies = dependencies;
  }

  async load(
    snapshot: Pick<
      EpisodeBgmWorkspaceSnapshot,
      "episodeId" | "projectRevision" | "timelineRevision"
    >,
    target: EpisodeBgmAudioRequest["target"],
    isCurrent: () => boolean,
  ): Promise<void> {
    if (this.#disposed) {
      return;
    }
    const requestId = ++this.#requestId;
    const request: EpisodeBgmAudioRequest = {
      episodeId: snapshot.episodeId,
      expectedProjectRevision: snapshot.projectRevision,
      expectedTimelineRevision: snapshot.timelineRevision,
      target,
    };
    let result: DesktopResult<EpisodeBgmAudio>;
    try {
      result = await this.#dependencies.getAudio(request);
    } catch {
      if (requestId === this.#requestId && isCurrent() && !this.#disposed) {
        this.#failCurrentAttempt("bgm.audio_unavailable");
      }
      return;
    }
    if (!result.ok) {
      if (requestId === this.#requestId && isCurrent() && !this.#disposed) {
        this.#failCurrentAttempt(result.problem.code);
      }
      return;
    }
    const playbackUrl = result.value.playbackUrl;
    if (
      !isOpaqueRhythmPlaybackUrl(playbackUrl) ||
      requestId !== this.#requestId ||
      !isCurrent() ||
      this.#disposed
    ) {
      this.#release(playbackUrl);
      if (
        !isOpaqueRhythmPlaybackUrl(playbackUrl) &&
        requestId === this.#requestId &&
        isCurrent() &&
        !this.#disposed
      ) {
        this.#failCurrentAttempt("bgm.audio_unavailable");
      }
      return;
    }
    this.#releaseActive();
    this.#activeUrl = playbackUrl;
    this.#dependencies.presentUrl(playbackUrl);
  }

  clear(): void {
    if (this.#disposed) {
      return;
    }
    this.#requestId += 1;
    this.#releaseActive();
    this.#dependencies.presentUrl(null);
  }

  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.#requestId += 1;
    this.#releaseActive();
    this.#dependencies.presentUrl(null);
  }

  #releaseActive(): void {
    if (this.#activeUrl === null) {
      return;
    }
    this.#release(this.#activeUrl);
    this.#activeUrl = null;
  }

  #failCurrentAttempt(code: string): void {
    this.#releaseActive();
    this.#dependencies.presentUrl(null);
    this.#dependencies.resetAudition();
    this.#dependencies.reportProblem(code);
  }

  #release(playbackUrl: string): void {
    void this.#dependencies.releaseAudio({ playbackUrl });
  }
}

export function isOpaqueRhythmPlaybackUrl(value: string): boolean {
  return /^static-comic-media:\/\/audio\/[a-f0-9]{32}$/u.test(value);
}

export function rhythmPlanFromSnapshot(
  snapshot: EpisodeBgmWorkspaceSnapshot,
): RhythmPlan {
  return {
    snapToleranceFrames: snapshot.snapToleranceFrames,
    ducking: { ...snapshot.ducking },
    clips: snapshot.clips.map((clip) => ({ ...clip })),
  };
}

export function rhythmPlansEqual(first: RhythmPlan, second: RhythmPlan): boolean {
  return JSON.stringify(first) === JSON.stringify(second);
}

export function reconcileRhythmAuthorityUpdate(
  currentAuthority: EpisodeBgmWorkspaceSnapshot,
  currentPlan: RhythmPlan,
  refreshedAuthority: EpisodeBgmWorkspaceSnapshot,
): {
  authority: EpisodeBgmWorkspaceSnapshot;
  plan: RhythmPlan;
  problemCode: string | null;
} {
  if (
    rhythmPlansEqual(rhythmPlanFromSnapshot(currentAuthority), currentPlan)
  ) {
    return {
      authority: refreshedAuthority,
      plan: rhythmPlanFromSnapshot(refreshedAuthority),
      problemCode: refreshedAuthority.problem?.code ?? null,
    };
  }
  const bgmLineageUnchanged =
    currentAuthority.episodeId === refreshedAuthority.episodeId &&
    currentAuthority.timelineRevision === refreshedAuthority.timelineRevision &&
    currentAuthority.fps === refreshedAuthority.fps &&
    JSON.stringify(currentAuthority.tracks) ===
      JSON.stringify(refreshedAuthority.tracks) &&
    rhythmPlansEqual(
      rhythmPlanFromSnapshot(currentAuthority),
      rhythmPlanFromSnapshot(refreshedAuthority),
    );
  return bgmLineageUnchanged
    ? {
        authority: refreshedAuthority,
        plan: currentPlan,
        problemCode: refreshedAuthority.problem?.code ?? null,
      }
    : {
        authority: currentAuthority,
        plan: currentPlan,
        problemCode: "bgm.plan_conflict",
      };
}

export function rhythmPresentationSnapshot(
  snapshot: EpisodeBgmWorkspaceSnapshot,
  plan: RhythmPlan,
): EpisodeBgmWorkspaceSnapshot {
  const unchanged = rhythmPlansEqual(rhythmPlanFromSnapshot(snapshot), plan);
  return {
    ...snapshot,
    snapToleranceFrames: plan.snapToleranceFrames,
    ducking: { ...plan.ducking },
    clips: plan.clips.map((clip) => ({ ...clip })),
    roughMix: unchanged || snapshot.roughMix === null
      ? snapshot.roughMix === null
        ? null
        : { ...snapshot.roughMix }
      : null,
  };
}

export function moveRhythmClip(
  plan: RhythmPlan,
  clipId: string,
  direction: "earlier" | "later",
): RhythmPlan {
  const index = plan.clips.findIndex(({ id }) => id === clipId);
  const destination = index + (direction === "earlier" ? -1 : 1);
  if (index < 0 || destination < 0 || destination >= plan.clips.length) {
    return plan;
  }
  const clips = plan.clips.map((clip) => ({ ...clip }));
  const current = clips[index];
  const adjacent = clips[destination];
  if (current === undefined || adjacent === undefined) {
    return plan;
  }
  clips[index] = adjacent;
  clips[destination] = current;
  return { ...plan, clips };
}

export function removeRhythmClip(
  plan: RhythmPlan,
  clipId: string,
): RhythmPlan {
  if (!plan.clips.some(({ id }) => id === clipId)) {
    return plan;
  }
  return {
    ...plan,
    clips: plan.clips
      .filter(({ id }) => id !== clipId)
      .map((clip) => ({ ...clip })),
  };
}

export function addRhythmTrackClip(
  snapshot: EpisodeBgmWorkspaceSnapshot,
  plan: RhythmPlan,
  trackId: string,
  timelineDurationFrames: number,
): RhythmPlan {
  const track = snapshot.tracks.find((candidate) => candidate.trackId === trackId);
  if (
    track === undefined ||
    plan.clips.some((clip) => clip.trackId === trackId) ||
    plan.clips.length >= MAXIMUM_BGM_CLIPS ||
    !Number.isSafeInteger(timelineDurationFrames) ||
    timelineDurationFrames <= 0
  ) {
    return plan;
  }
  const clipId = uniqueRhythmClipId(
    trackId,
    new Set(plan.clips.map(({ id }) => id)),
  );
  const fadeFrames = Math.min(30, timelineDurationFrames);
  return {
    ...plan,
    clips: [
      ...plan.clips.map((clip) => ({ ...clip })),
      {
        id: clipId,
        trackId,
        timelineStartFrame: 0,
        timelineEndFrame: timelineDurationFrames,
        sourceStartFrame: 0,
        sourceEndFrame: track.durationFrames,
        gainDb: -12,
        loop: track.durationFrames < timelineDurationFrames,
        fadeInFrames: fadeFrames,
        fadeOutFrames: fadeFrames,
      },
    ],
  };
}

function uniqueRhythmClipId(trackId: string, existingIds: Set<string>): string {
  const suffix = trackId
    .replace(/^bgm_/u, "")
    .replace(/[^A-Za-z0-9_-]/gu, "_") || "track";
  const base = `bgm_clip_${suffix}`.slice(0, MAXIMUM_BGM_CLIP_ID_LENGTH);
  if (!existingIds.has(base)) {
    return base;
  }
  for (let ordinal = 2; ordinal <= MAXIMUM_BGM_CLIPS + 1; ordinal += 1) {
    const ordinalSuffix = `_${ordinal}`;
    const candidate = `${base.slice(
      0,
      MAXIMUM_BGM_CLIP_ID_LENGTH - ordinalSuffix.length,
    )}${ordinalSuffix}`;
    if (!existingIds.has(candidate)) {
      return candidate;
    }
  }
  return base;
}

export function changeRhythmClip(
  snapshot: EpisodeBgmWorkspaceSnapshot,
  plan: RhythmPlan,
  clipId: string,
  patch: RhythmClipPatch,
  maximumTimelineFrame = Number.MAX_SAFE_INTEGER,
): RhythmPlan {
  const clip = plan.clips.find(({ id }) => id === clipId);
  if (clip === undefined) {
    return plan;
  }
  const track = snapshot.tracks.find(({ trackId }) => trackId === clip.trackId);
  if (track === undefined) {
    return plan;
  }
  const candidate: EpisodeBgmWorkspaceClip = { ...clip, ...patch };
  const sourceStartFrame = clampInteger(
    candidate.sourceStartFrame,
    0,
    Math.max(0, track.durationFrames - 1),
  );
  const sourceEndFrame = clampInteger(
    candidate.sourceEndFrame,
    sourceStartFrame + 1,
    track.durationFrames,
  );
  const timelineLimit = clampInteger(
    maximumTimelineFrame,
    1,
    Number.MAX_SAFE_INTEGER,
  );
  const timelineStartFrame = clampInteger(
    Number.isSafeInteger(candidate.timelineStartFrame)
      ? candidate.timelineStartFrame
      : clip.timelineStartFrame,
    0,
    timelineLimit - 1,
  );
  const requestedTimelineEndFrame = clampInteger(
    Number.isSafeInteger(candidate.timelineEndFrame)
      ? candidate.timelineEndFrame
      : clip.timelineEndFrame,
    timelineStartFrame + 1,
    timelineLimit,
  );
  const timelineEndFrame = candidate.loop
    ? requestedTimelineEndFrame
    : Math.min(
        requestedTimelineEndFrame,
        timelineStartFrame + (sourceEndFrame - sourceStartFrame),
      );
  const durationFrames = timelineEndFrame - timelineStartFrame;
  const next: EpisodeBgmWorkspaceClip = {
    ...candidate,
    sourceStartFrame,
    sourceEndFrame,
    timelineStartFrame,
    timelineEndFrame,
    gainDb: clampFinite(candidate.gainDb, -60, 12, clip.gainDb),
    loop: candidate.loop === true,
    ...(candidate.fadeInFrames === undefined
      ? {}
      : {
          fadeInFrames: clampInteger(
            candidate.fadeInFrames,
            0,
            durationFrames,
          ),
        }),
    ...(candidate.fadeOutFrames === undefined
      ? {}
      : {
          fadeOutFrames: clampInteger(
            candidate.fadeOutFrames,
            0,
            durationFrames,
          ),
        }),
  };
  return {
    ...plan,
    clips: plan.clips.map((current) =>
      current.id === clipId ? next : { ...current },
    ),
  };
}

export function changeRhythmDucking(
  plan: RhythmPlan,
  patch: RhythmDuckingPatch,
): RhythmPlan {
  const candidate = { ...plan.ducking, ...patch };
  return {
    ...plan,
    ducking: {
      enabled: true,
      targetGainDb: clampFinite(
        candidate.targetGainDb,
        -60,
        0,
        plan.ducking.targetGainDb,
      ),
      attackFrames: clampInteger(candidate.attackFrames, 0, 300),
      releaseFrames: clampInteger(candidate.releaseFrames, 0, 300),
    },
    clips: plan.clips.map((clip) => ({ ...clip })),
  };
}

export function changeRhythmSnapTolerance(
  plan: RhythmPlan,
  frames: number,
): RhythmPlan {
  return {
    ...plan,
    snapToleranceFrames: clampInteger(
      frames,
      0,
      MAXIMUM_BGM_SNAP_TOLERANCE_FRAMES,
    ),
    ducking: { ...plan.ducking },
    clips: plan.clips.map((clip) => ({ ...clip })),
  };
}

export function saveRhythmPlan(
  boundary: RhythmPlanSaveBoundary,
  snapshot: EpisodeBgmWorkspaceSnapshot,
  plan: RhythmPlan,
): Promise<DesktopResult<EpisodeBgmWorkspaceSnapshot>> {
  return boundary.saveEpisodeBgmPlan({
    episodeId: snapshot.episodeId,
    expectedProjectRevision: snapshot.projectRevision,
    expectedTimelineRevision: snapshot.timelineRevision,
    plan: structuredClone(plan),
  });
}

export function importRhythmTrack(
  boundary: RhythmImportBoundary,
  snapshot: Pick<
    EpisodeBgmWorkspaceSnapshot,
    "episodeId" | "projectRevision" | "timelineRevision"
  >,
  planDirty = false,
): ReturnType<RhythmImportBoundary["chooseAndImportEpisodeBgm"]> | Promise<null> {
  if (planDirty) {
    return Promise.resolve(null);
  }
  return boundary.chooseAndImportEpisodeBgm({
    episodeId: snapshot.episodeId,
    expectedProjectRevision: snapshot.projectRevision,
    expectedTimelineRevision: snapshot.timelineRevision,
  });
}

export function ensureDefaultRhythmTrack(
  boundary: RhythmDefaultBoundary,
  snapshot: EpisodeBgmWorkspaceSnapshot,
): ReturnType<RhythmDefaultBoundary["ensureEpisodeDefaultBgm"]> | Promise<null> {
  if (snapshot.status !== "empty") {
    return Promise.resolve(null);
  }
  return boundary.ensureEpisodeDefaultBgm({
    episodeId: snapshot.episodeId,
    expectedProjectRevision: snapshot.projectRevision,
    expectedTimelineRevision: snapshot.timelineRevision,
  });
}

export function rhythmProblemAfterImport(
  previousProblemCode: string | null,
  result: DesktopResult<EpisodeBgmWorkspaceSnapshot | null>,
): string | null {
  if (!result.ok) {
    return result.problem.code;
  }
  return result.value === null
    ? previousProblemCode
    : (result.value.problem?.code ?? null);
}

export async function executeRhythmImport(
  boundary: RhythmImportBoundary,
  snapshot: Pick<
    EpisodeBgmWorkspaceSnapshot,
    "episodeId" | "projectRevision" | "timelineRevision"
  >,
  planDirty: boolean,
  callbacks: {
    isCurrent(): boolean;
    commit(snapshot: EpisodeBgmWorkspaceSnapshot): void;
    notifyProjectStateChanged(): Promise<unknown>;
  },
): Promise<DesktopResult<EpisodeBgmWorkspaceSnapshot | null> | null> {
  const result = await importRhythmTrack(boundary, snapshot, planDirty);
  if (result === null || !callbacks.isCurrent()) {
    return null;
  }
  if (!result.ok) {
    await callbacks.notifyProjectStateChanged();
    return result;
  }
  if (result.value !== null) {
    callbacks.commit(result.value);
    await callbacks.notifyProjectStateChanged();
  }
  return result;
}

export function generateRhythmRoughMix(
  boundary: RhythmGenerateBoundary,
  snapshot: Pick<
    EpisodeBgmWorkspaceSnapshot,
    | "episodeId"
    | "projectRevision"
    | "timelineRevision"
    | "snapToleranceFrames"
  >,
): ReturnType<RhythmGenerateBoundary["generateEpisodeBgmRoughMix"]> {
  return boundary.generateEpisodeBgmRoughMix({
    episodeId: snapshot.episodeId,
    expectedProjectRevision: snapshot.projectRevision,
    expectedTimelineRevision: snapshot.timelineRevision,
    snapToleranceFrames: snapshot.snapToleranceFrames,
  });
}

export function generateNarrationLedRhythmBeatMap(
  boundary: RhythmNarrationLedGenerateBoundary,
  snapshot: Pick<
    EpisodeBgmWorkspaceSnapshot,
    "episodeId" | "projectRevision" | "timelineRevision"
  >,
): ReturnType<RhythmNarrationLedGenerateBoundary["generateNarrationLedEpisodeBeatMap"]> {
  return boundary.generateNarrationLedEpisodeBeatMap({
    episodeId: snapshot.episodeId,
    expectedProjectRevision: snapshot.projectRevision,
    expectedTimelineRevision: snapshot.timelineRevision,
  });
}

export async function executeRhythmGeneration(
  boundary: RhythmGenerationBoundary,
  authority: EpisodeBgmWorkspaceSnapshot,
  plan: RhythmPlan,
  planDirty: boolean,
  callbacks: RhythmGenerationCommitCallbacks,
): Promise<DesktopResult<EpisodeBgmWorkspaceSnapshot> | null> {
  let generationAuthority = authority;
  if (planDirty) {
    const saved = await saveRhythmPlan(boundary, authority, plan);
    if (!callbacks.isCurrent(authority)) {
      return null;
    }
    if (!saved.ok) {
      return saved;
    }
    generationAuthority = saved.value;
    callbacks.commit(saved.value);
    await callbacks.notifyProjectStateChanged();
  }

  const generated = await generateRhythmRoughMix(
    boundary,
    generationAuthority,
  );
  if (!callbacks.isCurrent(generationAuthority)) {
    return null;
  }
  if (generated.ok) {
    callbacks.commit(generated.value);
  }
  await callbacks.notifyProjectStateChanged();
  return generated;
}

export function useRhythmWorkspace({
  episodeId,
  projectRevision,
  timelineRevision,
  timelineDurationFrames = null,
  boundary,
  onProjectStateChanged,
}: UseRhythmWorkspaceOptions): RhythmWorkspaceController {
  const desktop = boundary ?? window.staticComic;
  const [authority, setAuthority] =
    useState<EpisodeBgmWorkspaceSnapshot | null>(null);
  const [plan, setPlan] = useState<RhythmPlan | null>(null);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [auditioningTrackId, setAuditioningTrackId] = useState<
    string | null
  >(null);
  const [auditioningRoughMix, setAuditioningRoughMix] = useState(false);
  const [auditionUrl, setAuditionUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [problemCode, setProblemCode] = useState<string | null>(null);
  const authorityRef = useRef<EpisodeBgmWorkspaceSnapshot | null>(authority);
  const planRef = useRef<RhythmPlan | null>(plan);
  authorityRef.current = authority;
  planRef.current = plan;
  const loadRequestRef = useRef(0);
  const operationRef = useRef(0);
  const onProjectStateChangedRef = useRef(onProjectStateChanged);
  const audioLoaderRef = useRef<RhythmAudioGrantLoader | null>(null);
  const auditionTargetRef = useRef<string | null>(null);
  onProjectStateChangedRef.current = onProjectStateChanged;
  const identityRef = useRef<RhythmOperationContext>({
    episodeId,
    projectRevision,
    timelineRevision,
    requestId: 0,
  });
  identityRef.current = {
    episodeId,
    projectRevision: authority?.projectRevision ?? projectRevision,
    timelineRevision: authority?.timelineRevision ?? timelineRevision,
    requestId: operationRef.current,
  };

  const adopt = useCallback(
    (snapshot: EpisodeBgmWorkspaceSnapshot) => {
      const nextPlan = rhythmPlanFromSnapshot(snapshot);
      authorityRef.current = snapshot;
      planRef.current = nextPlan;
      setAuthority(snapshot);
      setPlan(nextPlan);
      setSelectedClipId((current) =>
        snapshot.clips.some(({ id }) => id === current)
          ? current
          : (snapshot.clips[0]?.id ?? null),
      );
      setProblemCode(snapshot.problem?.code ?? null);
      identityRef.current = {
        episodeId: snapshot.episodeId,
        projectRevision: snapshot.projectRevision,
        timelineRevision: snapshot.timelineRevision,
        requestId: operationRef.current,
      };
    },
    [],
  );

  const adoptAuthorityRefresh = useCallback(
    (snapshot: EpisodeBgmWorkspaceSnapshot) => {
      const currentAuthority = authorityRef.current;
      const currentPlan = planRef.current;
      if (currentAuthority === null || currentPlan === null) {
        adopt(snapshot);
        return;
      }
      const reconciled = reconcileRhythmAuthorityUpdate(
        currentAuthority,
        currentPlan,
        snapshot,
      );
      authorityRef.current = reconciled.authority;
      planRef.current = reconciled.plan;
      setAuthority(reconciled.authority);
      setPlan(reconciled.plan);
      setSelectedClipId((current) =>
        reconciled.plan.clips.some(({ id }) => id === current)
          ? current
          : (reconciled.plan.clips[0]?.id ?? null),
      );
      setProblemCode(reconciled.problemCode);
      identityRef.current = {
        episodeId: reconciled.authority.episodeId,
        projectRevision: reconciled.authority.projectRevision,
        timelineRevision: reconciled.authority.timelineRevision,
        requestId: operationRef.current,
      };
    },
    [adopt],
  );

  const notifyProjectStateChanged = useCallback(async () => {
    const callback = onProjectStateChangedRef.current;
    if (callback === undefined) {
      return;
    }
    try {
      await callback();
    } catch {
      // The BGM projection already carries the authoritative Project revision.
    }
  }, []);

  const reload = useCallback(async () => {
    const requestId = ++loadRequestRef.current;
    setProblemCode(null);
    if (episodeId === null || timelineRevision === null) {
      authorityRef.current = null;
      planRef.current = null;
      setAuthority(null);
      setPlan(null);
      setSelectedClipId(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const result = await desktop.getEpisodeBgm({ episodeId });
      if (requestId !== loadRequestRef.current) {
        return;
      }
      if (!result.ok) {
        setProblemCode(result.problem.code);
        return;
      }
      let next = result.value;
      if (
        next.status === "empty" &&
        desktop.ensureEpisodeDefaultBgm !== undefined
      ) {
        const ensured = await ensureDefaultRhythmTrack(
          { ensureEpisodeDefaultBgm: desktop.ensureEpisodeDefaultBgm },
          next,
        );
        if (requestId !== loadRequestRef.current || ensured === null) {
          return;
        }
        if (!ensured.ok) {
          adoptAuthorityRefresh(next);
          setProblemCode(ensured.problem.code);
          return;
        }
        next = ensured.value;
        void notifyProjectStateChanged();
      }
      adoptAuthorityRefresh(next);
    } catch {
      if (requestId === loadRequestRef.current) {
        setProblemCode("bgm.workspace_unavailable");
      }
    } finally {
      if (requestId === loadRequestRef.current) {
        setLoading(false);
      }
    }
  }, [
    adoptAuthorityRefresh,
    desktop,
    episodeId,
    notifyProjectStateChanged,
    timelineRevision,
  ]);

  useEffect(() => {
    void reload();
    return () => {
      loadRequestRef.current += 1;
    };
  }, [projectRevision, reload]);

  useEffect(() => {
    const loader = new RhythmAudioGrantLoader({
      getAudio: (request) => desktop.getEpisodeBgmAudio(request),
      releaseAudio: (request) => desktop.releaseEpisodeBgmAudio(request),
      presentUrl: setAuditionUrl,
      resetAudition: () => {
        auditionTargetRef.current = null;
        setAuditioningTrackId(null);
        setAuditioningRoughMix(false);
        setAuditionUrl(null);
      },
      reportProblem: setProblemCode,
    });
    audioLoaderRef.current = loader;
    return () => {
      loader.dispose();
      if (audioLoaderRef.current === loader) {
        audioLoaderRef.current = null;
      }
    };
  }, [desktop]);

  useEffect(() => {
    auditionTargetRef.current = null;
    setAuditioningTrackId(null);
    setAuditioningRoughMix(false);
    audioLoaderRef.current?.clear();
  }, [
    authority?.projectRevision,
    authority?.timelineRevision,
    episodeId,
    projectRevision,
    timelineRevision,
  ]);

  useEffect(
    () => () => {
      loadRequestRef.current += 1;
      operationRef.current += 1;
    },
    [],
  );

  const snapshot = useMemo(
    () =>
      authority === null || plan === null
        ? authority
        : rhythmPresentationSnapshot(authority, plan),
    [authority, plan],
  );
  const planDirty =
    authority !== null &&
    plan !== null &&
    !rhythmPlansEqual(rhythmPlanFromSnapshot(authority), plan);
  const busy = importing || saving || generating;
  const authorityConflict = problemCode === "bgm.plan_conflict";

  const startOperation = useCallback(
    (snapshot: RhythmImportAuthority): RhythmOperationContext => {
      const requestId = ++operationRef.current;
      const context = {
        episodeId: snapshot.episodeId,
        projectRevision: snapshot.projectRevision,
        timelineRevision: snapshot.timelineRevision,
        requestId,
      };
      identityRef.current = context;
      return context;
    },
    [],
  );

  const operationIsCurrent = useCallback(
    (started: RhythmOperationContext) =>
      isRhythmOperationContextCurrent(started, identityRef.current),
    [],
  );

  const importTrack = useCallback(async () => {
    if (busy || planDirty) {
      return;
    }
    const importAuthority = rhythmImportAuthority(authority, {
      episodeId,
      projectRevision,
      timelineRevision,
    });
    if (importAuthority === null) {
      setProblemCode("bgm.timeline_required");
      return;
    }
    const previousProblemCode = problemCode;
    const started = startOperation(importAuthority);
    setImporting(true);
    setProblemCode(null);
    try {
      const result = await executeRhythmImport(
        desktop,
        importAuthority,
        planDirty,
        {
          isCurrent: () => operationIsCurrent(started),
          commit: adopt,
          notifyProjectStateChanged,
        },
      );
      if (result === null) {
        return;
      }
      if (!result.ok) {
        setProblemCode(rhythmProblemAfterImport(previousProblemCode, result));
        return;
      }
      if (result.value === null) {
        setProblemCode(rhythmProblemAfterImport(previousProblemCode, result));
        return;
      }
    } catch {
      if (operationIsCurrent(started)) {
        setProblemCode("bgm.import_failed");
      }
    } finally {
      if (identityRef.current.requestId === started.requestId) {
        setImporting(false);
      }
    }
  }, [
    adopt,
    authority,
    busy,
    desktop,
    episodeId,
    notifyProjectStateChanged,
    operationIsCurrent,
    planDirty,
    problemCode,
    projectRevision,
    startOperation,
    timelineRevision,
  ]);

  const selectClip = useCallback(
    (clipId: string) => {
      if (!busy && plan?.clips.some(({ id }) => id === clipId)) {
        setSelectedClipId(clipId);
      }
    },
    [busy, plan?.clips],
  );

  const addTrack = useCallback(
    (trackId: string) => {
      if (
        authority === null ||
        timelineDurationFrames === null ||
        busy ||
        authorityConflict
      ) {
        return;
      }
      setPlan((current) => {
        if (current === null) {
          return null;
        }
        const existingIds = new Set(current.clips.map(({ id }) => id));
        const next = addRhythmTrackClip(
          authority,
          current,
          trackId,
          timelineDurationFrames,
        );
        const added = next.clips.find(({ id }) => !existingIds.has(id));
        if (added !== undefined) {
          setSelectedClipId(added.id);
        }
        planRef.current = next;
        return next;
      });
      setProblemCode(null);
    },
    [authority, authorityConflict, busy, timelineDurationFrames],
  );

  const moveClip = useCallback(
    (clipId: string, direction: "earlier" | "later") => {
      if (!busy && !authorityConflict) {
        setPlan((current) =>
          current === null
            ? null
            : (() => {
                const next = moveRhythmClip(current, clipId, direction);
                planRef.current = next;
                return next;
              })(),
        );
        setProblemCode(null);
      }
    },
    [authorityConflict, busy],
  );

  const removeClip = useCallback(
    (clipId: string) => {
      if (busy || authorityConflict) {
        return;
      }
      setPlan((current) => {
        if (current === null) {
          return null;
        }
        const next = removeRhythmClip(current, clipId);
        setSelectedClipId((selection) =>
          selection === clipId ? (next.clips[0]?.id ?? null) : selection,
        );
        planRef.current = next;
        return next;
      });
      setProblemCode(null);
    },
    [authorityConflict, busy],
  );

  const changeClip = useCallback(
    (clipId: string, patch: RhythmClipPatch) => {
      if (authority === null || busy || authorityConflict) {
        return;
      }
      setPlan((current) => {
        if (current === null) {
          return null;
        }
        const next = changeRhythmClip(
          authority,
          current,
          clipId,
          patch,
          timelineDurationFrames ?? Number.MAX_SAFE_INTEGER,
        );
        planRef.current = next;
        return next;
      });
      setProblemCode(null);
    },
    [authority, authorityConflict, busy, timelineDurationFrames],
  );

  const changeDucking = useCallback(
    (patch: RhythmDuckingPatch) => {
      if (!busy && !authorityConflict) {
        setPlan((current) => {
          if (current === null) {
            return null;
          }
          const next = changeRhythmDucking(current, patch);
          planRef.current = next;
          return next;
        });
        setProblemCode(null);
      }
    },
    [authorityConflict, busy],
  );

  const changeSnapTolerance = useCallback(
    (frames: number) => {
      if (!busy && !authorityConflict) {
        setPlan((current) => {
          if (current === null) {
            return null;
          }
          const next = changeRhythmSnapTolerance(current, frames);
          planRef.current = next;
          return next;
        });
        setProblemCode(null);
      }
    },
    [authorityConflict, busy],
  );

  const savePlan = useCallback(async () => {
    if (
      authority === null ||
      plan === null ||
      !planDirty ||
      busy ||
      authorityConflict
    ) {
      return;
    }
    const started = startOperation(authority);
    setSaving(true);
    setProblemCode(null);
    try {
      const result = await saveRhythmPlan(desktop, authority, plan);
      if (!operationIsCurrent(started)) {
        return;
      }
      if (!result.ok) {
        setProblemCode(result.problem.code);
        return;
      }
      adopt(result.value);
      await notifyProjectStateChanged();
    } catch {
      if (operationIsCurrent(started)) {
        setProblemCode("bgm.plan_save_failed");
      }
    } finally {
      if (identityRef.current.requestId === started.requestId) {
        setSaving(false);
      }
    }
  }, [adopt, authority, authorityConflict, busy, desktop, notifyProjectStateChanged, operationIsCurrent, plan, planDirty, startOperation]);

  const generate = useCallback(async () => {
    if (
      authority === null ||
      plan === null ||
      busy ||
      authorityConflict ||
      plan.clips.length === 0
    ) {
      return;
    }
    const started = startOperation(authority);
    setGenerating(true);
    setProblemCode(null);
    try {
      const generated = await executeRhythmGeneration(
        desktop,
        authority,
        plan,
        planDirty,
        {
          isCurrent: (snapshot) => operationIsCurrent({
            episodeId: snapshot.episodeId,
            projectRevision: snapshot.projectRevision,
            timelineRevision: snapshot.timelineRevision,
            requestId: started.requestId,
          }),
          commit: (snapshot) => {
            adopt(snapshot);
            identityRef.current = {
              episodeId: snapshot.episodeId,
              projectRevision: snapshot.projectRevision,
              timelineRevision: snapshot.timelineRevision,
              requestId: started.requestId,
            };
          },
          notifyProjectStateChanged,
        },
      );
      if (generated === null) {
        return;
      }
      if (!generated.ok) {
        setProblemCode(generated.problem.code);
      }
    } catch {
      if (identityRef.current.requestId === started.requestId) {
        setProblemCode("bgm.rough_mix_failed");
      }
    } finally {
      if (identityRef.current.requestId === started.requestId) {
        setGenerating(false);
      }
    }
  }, [adopt, authority, authorityConflict, busy, desktop, notifyProjectStateChanged, operationIsCurrent, plan, planDirty, startOperation]);

  const analyzeNarration = useCallback(async () => {
    if (
      authority === null ||
      busy ||
      authorityConflict ||
      authority.tracks.length !== 0 ||
      authority.status === "ready"
    ) {
      return;
    }
    const started = startOperation(authority);
    setGenerating(true);
    setProblemCode(null);
    try {
      const generated = await generateNarrationLedRhythmBeatMap(
        desktop,
        authority,
      );
      if (!operationIsCurrent(started)) {
        return;
      }
      if (!generated.ok) {
        setProblemCode(generated.problem.code);
        return;
      }
      adopt(generated.value);
      await notifyProjectStateChanged();
    } catch {
      if (identityRef.current.requestId === started.requestId) {
        setProblemCode("bgm.narration_only_failed");
      }
    } finally {
      if (identityRef.current.requestId === started.requestId) {
        setGenerating(false);
      }
    }
  }, [adopt, authority, authorityConflict, busy, desktop, notifyProjectStateChanged, operationIsCurrent, startOperation]);

  const stopAudition = useCallback(() => {
    auditionTargetRef.current = null;
    setAuditioningTrackId(null);
    setAuditioningRoughMix(false);
    audioLoaderRef.current?.clear();
  }, []);

  const discardPlan = useCallback(() => {
    if (authority === null || busy) {
      return;
    }
    const authoritativePlan = rhythmPlanFromSnapshot(authority);
    planRef.current = authoritativePlan;
    setPlan(authoritativePlan);
    setSelectedClipId((current) =>
      authoritativePlan.clips.some(({ id }) => id === current)
        ? current
        : (authoritativePlan.clips[0]?.id ?? null),
    );
    setProblemCode(authority.problem?.code ?? null);
    stopAudition();
  }, [authority, busy, stopAudition]);

  const audition = useCallback(
    async (
      target: EpisodeBgmAudioRequest["target"],
      targetKey: string,
    ) => {
      if (authority === null || busy || authorityConflict) {
        return;
      }
      if (auditionTargetRef.current === targetKey) {
        stopAudition();
        return;
      }
      auditionTargetRef.current = targetKey;
      const started = identityRef.current;
      setAuditioningTrackId(target.kind === "track" ? target.trackId : null);
      setAuditioningRoughMix(target.kind === "rough_mix");
      setProblemCode(null);
      await audioLoaderRef.current?.load(
        authority,
        target,
        () =>
          auditionTargetRef.current === targetKey &&
          isRhythmOperationContextCurrent(started, identityRef.current),
      );
    },
    [authority, authorityConflict, busy, stopAudition],
  );

  return {
    snapshot,
    selectedClipId,
    auditioningTrackId,
    auditioningRoughMix,
    auditionUrl,
    loading,
    importing,
    saving,
    generating,
    planDirty,
    problemCode,
    reload,
    importTrack,
    selectClip,
    addTrack,
    moveClip,
    removeClip,
    changeClip,
    changeDucking,
    changeSnapTolerance,
    discardPlan,
    savePlan,
    analyzeNarration,
    generate,
    auditionTrack: (trackId) =>
      audition({ kind: "track", trackId }, `track:${trackId}`),
    auditionRoughMix: () => audition({ kind: "rough_mix" }, "rough_mix"),
    stopAudition,
  };
}

function clampInteger(value: number, minimum: number, maximum: number): number {
  const integer = Number.isSafeInteger(value) ? value : minimum;
  return Math.min(maximum, Math.max(minimum, integer));
}

function clampFinite(
  value: number,
  minimum: number,
  maximum: number,
  fallback: number,
): number {
  return Math.min(
    maximum,
    Math.max(minimum, Number.isFinite(value) ? value : fallback),
  );
}
