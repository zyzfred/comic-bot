import { useCallback, useEffect, useRef, useState } from "react";

import type {
  DesktopProblem,
  DesktopProductionEvent,
  DesktopResult,
  InvalidateNarrationMasterRequest,
  NarrationDraftAudio,
  NarrationDraftAudioRequest,
  NarrationGenerationDesktopRequest,
  PronunciationLexiconSnapshot,
  SavePronunciationLexiconRequest,
} from "../shared/desktop-api";
import type {
  NarrationProductionSettings,
  NarrationVoiceCatalogItem,
  SourceNarrationSnapshot,
} from "../shared/narration-production-contract";
import type {
  ProjectSourcesSnapshot,
  SourceScriptProjection,
} from "../shared/script-analysis-contract";
import { DEFAULT_NARRATION_SETTINGS } from "../shared/narration-policy";
import type {
  NarrationMasterInvalidationIntent,
  NarrationVoiceOption,
  NarrationWorkspaceSettings,
} from "./narration-workspace";
import { defaultNarrationVoiceOptions } from "./narration-workspace";

export const defaultNarrationWorkspaceSettings = {
  voiceId: "Chinese (Mandarin)_Gentleman",
  voiceGender: "male",
  preferredCharactersPerMinute:
    DEFAULT_NARRATION_SETTINGS.charactersPerMinute,
  pausesSeconds: { ...DEFAULT_NARRATION_SETTINGS.pausesSeconds },
  pronunciationDictionary: [],
} as const satisfies NarrationWorkspaceSettings;

export interface NarrationWorkspaceController {
  snapshot: SourceNarrationSnapshot | null;
  settings: NarrationWorkspaceSettings;
  voiceOptions: readonly NarrationVoiceOption[];
  voiceCatalogLoading: boolean;
  voiceCatalogProblemCode: string | null;
  voicePreviewUrl: string | null;
  voicePreviewVoiceId: string | null;
  voicePreviewLoadingId: string | null;
  voicePreviewProblemCode: string | null;
  draftSpeedRatio: number;
  retimingDraft: boolean;
  previewUrl: string | null;
  draftAudioUrl: string | null;
  draftAudioEnvelope: readonly number[] | null;
  pronunciationDictionaryDirty: boolean;
  savingPronunciationDictionary: boolean;
  revisionSyncRequired: boolean;
  loading: boolean;
  problemCode: string | null;
  reload(): Promise<void>;
  reloadVoiceCatalog(): Promise<void>;
  assignVoiceGender(
    voiceId: string,
    gender: "male" | "female",
  ): Promise<boolean>;
  previewVoice(voiceId: string): Promise<void>;
  changeDraftSpeedRatio(speedRatio: number): void;
  retimeDraft(): Promise<void>;
  changeSettings(
    settings: NarrationWorkspaceSettings,
    confirmLockedMasterInvalidation: boolean,
  ): Promise<void>;
  savePronunciationDictionary(): Promise<void>;
  preview(): Promise<void>;
  generate(confirmLockedMasterInvalidation: boolean): Promise<void>;
  retry(
    confirmLockedMasterInvalidation: boolean,
    confirmedUncertainGenerationId?: string,
  ): Promise<void>;
  cancel(): Promise<void>;
  lock(): Promise<void>;
}

export interface NarrationWorkspaceProjectContext {
  projectId: string;
  projectRevision: string;
}

export interface UseNarrationWorkspaceOptions
  extends NarrationWorkspaceProjectContext {
  selectedSource: SourceScriptProjection | null;
  confirmLockedMasterInvalidation: (
    intent: NarrationMasterInvalidationIntent,
  ) => boolean | Promise<boolean>;
  consumeLockedMasterConfirmation: () => void;
  onProjectStateChanged: () => Promise<ProjectSourcesSnapshot | null>;
}

export interface NarrationWorkspaceSettingsCache {
  projectId: string;
  settingsBySource: Record<string, NarrationWorkspaceSettings>;
}

export function narrationWorkspaceSettingsCacheForProject(
  cache: NarrationWorkspaceSettingsCache,
  project: NarrationWorkspaceProjectContext,
): NarrationWorkspaceSettingsCache {
  return cache.projectId === project.projectId
    ? cache
    : { projectId: project.projectId, settingsBySource: {} };
}

function updateNarrationWorkspaceSettingsCache(
  cache: NarrationWorkspaceSettingsCache,
  project: NarrationWorkspaceProjectContext,
  update: (
    current: Record<string, NarrationWorkspaceSettings>,
  ) => Record<string, NarrationWorkspaceSettings>,
): NarrationWorkspaceSettingsCache {
  const scoped = narrationWorkspaceSettingsCacheForProject(cache, project);
  return { ...scoped, settingsBySource: update(scoped.settingsBySource) };
}

export interface NarrationOperationContext {
  projectRevision: string;
  sourceId: string | null;
}

export function isNarrationOperationContextCurrent(
  started: NarrationOperationContext,
  current: NarrationOperationContext,
): boolean {
  return (
    started.projectRevision === current.projectRevision &&
    started.sourceId === current.sourceId
  );
}

export function currentNarrationProjectRevision(
  openedProjectRevision: string,
  sourcesRevision: string | null,
): string {
  return sourcesRevision ?? openedProjectRevision;
}

function isNarrationVoicePreviewAudio(
  value: {
    voiceId: string;
    playbackUrl: string;
    mediaType: string;
    byteLength: number;
    durationMilliseconds: number;
  },
  expectedVoiceId: string,
): boolean {
  return (
    value.voiceId === expectedVoiceId &&
    value.mediaType === "audio/mpeg" &&
    /^static-comic-media:\/\/audio\/[a-f0-9]{32}$/u.test(value.playbackUrl) &&
    Number.isSafeInteger(value.byteLength) &&
    value.byteLength > 0 &&
    value.byteLength <= 16 * 1024 * 1024 &&
    Number.isSafeInteger(value.durationMilliseconds) &&
    value.durationMilliseconds > 0 &&
    value.durationMilliseconds <= 60_000
  );
}

export async function runNarrationSettingsChange(
  nextSettings: NarrationWorkspaceSettings,
  invalidationRequest: InvalidateNarrationMasterRequest | null,
  invalidate: (
    request: InvalidateNarrationMasterRequest,
  ) => Promise<DesktopResult<SourceNarrationSnapshot>>,
  refreshProjectState: () => Promise<ProjectSourcesSnapshot | null>,
  commit: (
    settings: NarrationWorkspaceSettings,
    invalidatedSnapshot: SourceNarrationSnapshot | null,
    refreshedProjectState: ProjectSourcesSnapshot | null,
  ) => void,
): Promise<DesktopProblem | null> {
  let invalidatedSnapshot: SourceNarrationSnapshot | null = null;
  let refreshedProjectState: ProjectSourcesSnapshot | null = null;
  if (invalidationRequest !== null) {
    const result = await invalidate(invalidationRequest);
    if (!result.ok) {
      return result.problem;
    }
    invalidatedSnapshot = result.value;
    refreshedProjectState = await refreshProjectState();
  }
  commit(nextSettings, invalidatedSnapshot, refreshedProjectState);
  if (invalidationRequest !== null && refreshedProjectState === null) {
    return { code: "narration.project_reload_required" };
  }
  return null;
}

export interface NarrationDraftAudioLoaderDependencies {
  getAudio(
    request: NarrationDraftAudioRequest,
  ): Promise<DesktopResult<NarrationDraftAudio>>;
  releaseAudio(playbackUrl: string): void | Promise<void>;
  presentUrl(url: string | null): void;
  reportProblem(code: string): void;
}

export class NarrationDraftAudioLoader {
  readonly #dependencies: NarrationDraftAudioLoaderDependencies;
  #requestToken = 0;
  #identity: string | null = null;
  #playbackUrl: string | null = null;
  #disposed = false;

  constructor(dependencies: NarrationDraftAudioLoaderDependencies) {
    this.#dependencies = dependencies;
  }

  async load(
    request: NarrationDraftAudioRequest,
    isCurrent: () => boolean,
  ): Promise<void> {
    const identity = `${request.sourceId}\u0000${request.generationId}`;
    if (this.#disposed || this.#identity === identity) {
      return;
    }
    const requestToken = ++this.#requestToken;
    this.#identity = identity;
    this.#releasePlaybackUrl();
    this.#dependencies.presentUrl(null);

    try {
      const result = await this.#dependencies.getAudio(request);
      if (
        this.#disposed ||
        requestToken !== this.#requestToken ||
        !isCurrent()
      ) {
        if (result.ok) {
          void this.#dependencies.releaseAudio(result.value.playbackUrl);
        }
        if (requestToken === this.#requestToken) {
          this.#identity = null;
        }
        return;
      }
      if (!result.ok) {
        this.#identity = null;
        this.#dependencies.reportProblem("narration.draft_unavailable");
        return;
      }
      if (
        !/^static-comic-media:\/\/audio\/[a-f0-9]{32}$/u.test(
          result.value.playbackUrl,
        ) ||
        !Number.isSafeInteger(result.value.byteLength) ||
        result.value.byteLength <= 0 ||
        result.value.byteLength > 64 * 1024 * 1024
      ) {
        throw new TypeError();
      }
      const playbackUrl = result.value.playbackUrl;
      this.#playbackUrl = playbackUrl;
      this.#dependencies.presentUrl(playbackUrl);
    } catch {
      if (
        !this.#disposed &&
        requestToken === this.#requestToken &&
        isCurrent()
      ) {
        this.#identity = null;
        this.#dependencies.reportProblem("narration.draft_unavailable");
      }
    }
  }

  clear(): void {
    if (this.#disposed) {
      return;
    }
    this.#requestToken += 1;
    this.#identity = null;
    this.#releasePlaybackUrl();
    this.#dependencies.presentUrl(null);
  }

  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.#requestToken += 1;
    this.#identity = null;
    this.#releasePlaybackUrl();
  }

  #releasePlaybackUrl(): void {
    if (this.#playbackUrl === null) {
      return;
    }
    const playbackUrl = this.#playbackUrl;
    this.#playbackUrl = null;
    void this.#dependencies.releaseAudio(playbackUrl);
  }
}

export function mountNarrationDraftAudioLoader(
  target: { current: NarrationDraftAudioLoader | null },
  dependencies: NarrationDraftAudioLoaderDependencies,
): () => void {
  target.current?.dispose();
  const loader = new NarrationDraftAudioLoader(dependencies);
  target.current = loader;
  return () => {
    loader.dispose();
    if (target.current === loader) {
      target.current = null;
    }
  };
}

export type NarrationLexiconGateResult<T> =
  | { ready: false; problem: DesktopProblem }
  | {
      ready: true;
      lexicon: PronunciationLexiconSnapshot;
      saved: boolean;
      actionResult: T;
    };

export async function runNarrationActionAfterLexiconPersistence<T>(
  request: SavePronunciationLexiconRequest,
  persistedEntries: readonly SavePronunciationLexiconRequest["entries"][number][],
  save: (
    request: SavePronunciationLexiconRequest,
  ) => Promise<DesktopResult<PronunciationLexiconSnapshot>>,
  action: (lexicon: PronunciationLexiconSnapshot) => Promise<T>,
  onPersisted?: (
    lexicon: PronunciationLexiconSnapshot,
    saved: boolean,
  ) => void,
): Promise<NarrationLexiconGateResult<T>> {
  const entries = request.entries.map((entry) => ({ ...entry }));
  const needsSave = !pronunciationDictionariesEqual(
    entries,
    persistedEntries,
  );
  const lexiconResult = needsSave
    ? await save({ ...request, entries })
    : {
        ok: true as const,
        value: {
          revision: request.expectedProjectRevision,
          entries,
        },
      };
  if (!lexiconResult.ok) {
    return { ready: false, problem: lexiconResult.problem };
  }
  const lexicon = {
    revision: lexiconResult.value.revision,
    entries: lexiconResult.value.entries.map((entry) => ({ ...entry })),
  };
  onPersisted?.(lexicon, needsSave);
  return {
    ready: true,
    lexicon,
    saved: needsSave,
    actionResult: await action(lexicon),
  };
}

export function pronunciationDictionariesEqual(
  left: readonly SavePronunciationLexiconRequest["entries"][number][],
  right: readonly SavePronunciationLexiconRequest["entries"][number][],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (entry, index) =>
        entry.term === right[index]?.term &&
        entry.pronunciation === right[index]?.pronunciation,
    )
  );
}

export function narrationPreviewMatchesWorkspaceSettings(
  previewSettings: NarrationProductionSettings,
  workspaceSettings: NarrationWorkspaceSettings,
): boolean {
  return (
    previewSettings.voice.id === workspaceSettings.voiceId &&
    previewSettings.voice.gender === workspaceSettings.voiceGender &&
    previewSettings.preferredCharactersPerMinute ===
      workspaceSettings.preferredCharactersPerMinute &&
    previewSettings.pausesSeconds.intraSentence ===
      workspaceSettings.pausesSeconds.intraSentence &&
    previewSettings.pausesSeconds.interSentence ===
      workspaceSettings.pausesSeconds.interSentence &&
    previewSettings.pausesSeconds.paragraph ===
      workspaceSettings.pausesSeconds.paragraph &&
    pronunciationDictionariesEqual(
      previewSettings.pronunciationDictionary ?? [],
      workspaceSettings.pronunciationDictionary ?? [],
    )
  );
}

export function narrationSnapshotForWorkspaceSettings(
  snapshot: SourceNarrationSnapshot,
  workspaceSettings: NarrationWorkspaceSettings,
): SourceNarrationSnapshot {
  return snapshot.preview.settings !== undefined &&
    !narrationPreviewMatchesWorkspaceSettings(
      snapshot.preview.settings,
      workspaceSettings,
    )
    ? { ...snapshot, preview: { status: "idle" } }
    : snapshot;
}

export function narrationSnapshotWithProblem(
  snapshot: SourceNarrationSnapshot | null,
  problemCode: string | null,
): SourceNarrationSnapshot | null {
  if (
    snapshot === null ||
    problemCode === null ||
    isNarrationSubmissionSafetyProblem(snapshot.problem?.code) ||
    snapshot.problem?.code === problemCode
  ) {
    return snapshot;
  }
  return {
    ...snapshot,
    problem: { code: problemCode, retryable: true },
  };
}

function isNarrationSubmissionSafetyProblem(code: string | undefined): boolean {
  return (
    code === "narration.checkpoint_invalid" ||
    code === "narration.submission_uncertain"
  );
}

export function useNarrationWorkspace({
  projectId,
  projectRevision,
  selectedSource,
  confirmLockedMasterInvalidation,
  consumeLockedMasterConfirmation,
  onProjectStateChanged,
}: UseNarrationWorkspaceOptions): NarrationWorkspaceController {
  const sourceId = selectedSource?.id ?? null;
  const sourceSha256 = selectedSource?.sha256 ?? null;
  const [snapshot, setSnapshot] = useState<SourceNarrationSnapshot | null>(null);
  const projectContext = { projectId, projectRevision };
  const [settingsCache, setSettingsCache] =
    useState<NarrationWorkspaceSettingsCache>({
      projectId,
      settingsBySource: {},
    });
  const activeSettingsCache = narrationWorkspaceSettingsCacheForProject(
    settingsCache,
    projectContext,
  );
  const settingsBySource = activeSettingsCache.settingsBySource;
  const settingsBySourceRef = useRef(settingsBySource);
  settingsBySourceRef.current = settingsBySource;
  const [loading, setLoading] = useState(false);
  const [invalidatingSettings, setInvalidatingSettings] = useState(false);
  const invalidatingSettingsRef = useRef(false);
  const [revisionSyncRequired, setRevisionSyncRequired] = useState(false);
  const revisionSyncRequiredRef = useRef(false);
  const [problemCode, setProblemCode] = useState<string | null>(null);
  const [voiceOptions, setVoiceOptions] = useState<
    readonly NarrationVoiceCatalogItem[]
  >(defaultNarrationVoiceOptions);
  const [voiceCatalogLoading, setVoiceCatalogLoading] = useState(false);
  const [voiceCatalogProblemCode, setVoiceCatalogProblemCode] = useState<
    string | null
  >(null);
  const [voicePreviewUrl, setVoicePreviewUrl] = useState<string | null>(null);
  const [voicePreviewVoiceId, setVoicePreviewVoiceId] = useState<string | null>(
    null,
  );
  const [voicePreviewLoadingId, setVoicePreviewLoadingId] = useState<
    string | null
  >(null);
  const [voicePreviewProblemCode, setVoicePreviewProblemCode] = useState<
    string | null
  >(null);
  const [draftSpeedRatio, setDraftSpeedRatio] = useState(1);
  const [retimingDraft, setRetimingDraft] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [draftAudioUrl, setDraftAudioUrl] = useState<string | null>(null);
  const draftAudioEnvelope: readonly number[] | null = null;
  const [savingPronunciationDictionary, setSavingPronunciationDictionary] =
    useState(false);
  const requestIdRef = useRef(0);
  const voiceCatalogRequestIdRef = useRef(0);
  const voicePreviewRequestIdRef = useRef(0);
  const voicePreviewRef = useRef<{
    voiceId: string;
    playbackUrl: string;
  } | null>(null);
  const previewAudioRequestIdRef = useRef(0);
  const previewUrlRef = useRef<string | null>(null);
  const sourceIdRef = useRef(sourceId);
  sourceIdRef.current = sourceId;
  const projectRevisionPropRef = useRef(projectRevision);
  const effectiveProjectRevisionRef = useRef(projectRevision);
  if (projectRevisionPropRef.current !== projectRevision) {
    projectRevisionPropRef.current = projectRevision;
    effectiveProjectRevisionRef.current = projectRevision;
  }
  const operationContextRef = useRef<NarrationOperationContext>({
    projectRevision: effectiveProjectRevisionRef.current,
    sourceId,
  });
  operationContextRef.current = {
    projectRevision: effectiveProjectRevisionRef.current,
    sourceId,
  };
  const projectStateChangedRef = useRef(onProjectStateChanged);
  projectStateChangedRef.current = onProjectStateChanged;
  const draftAudioLoaderRef = useRef<NarrationDraftAudioLoader | null>(null);

  useEffect(() =>
    mountNarrationDraftAudioLoader(draftAudioLoaderRef, {
      getAudio: (request) => window.staticComic.getNarrationDraftAudio(request),
      releaseAudio: (playbackUrl) =>
        window.staticComic
          .releaseNarrationAudio({ playbackUrl })
          .then(() => undefined),
      presentUrl: setDraftAudioUrl,
      reportProblem: setProblemCode,
    }), []);

  useEffect(() => {
    setSettingsCache((current) =>
      narrationWorkspaceSettingsCacheForProject(current, projectContext),
    );
  }, [projectId]);

  useEffect(() => {
    revisionSyncRequiredRef.current = false;
    setRevisionSyncRequired(false);
  }, [projectId, projectRevision]);

  const reloadVoiceCatalog = useCallback(async (): Promise<void> => {
    const requestId = ++voiceCatalogRequestIdRef.current;
    setVoiceCatalogLoading(true);
    setVoiceCatalogProblemCode(null);
    try {
      const result = await window.staticComic.getNarrationVoiceCatalog();
      if (requestId !== voiceCatalogRequestIdRef.current) {
        return;
      }
      if (!result.ok) {
        setVoiceCatalogProblemCode(result.problem.code);
        return;
      }
      setVoiceOptions(result.value.voices);
    } catch {
      if (requestId === voiceCatalogRequestIdRef.current) {
        setVoiceCatalogProblemCode("narration.voice_catalog_failed");
      }
    } finally {
      if (requestId === voiceCatalogRequestIdRef.current) {
        setVoiceCatalogLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    voiceCatalogRequestIdRef.current += 1;
    setVoiceOptions(defaultNarrationVoiceOptions);
    void reloadVoiceCatalog();
  }, [projectId, reloadVoiceCatalog]);

  const releaseCurrentVoicePreview = useCallback((): void => {
    const current = voicePreviewRef.current;
    voicePreviewRef.current = null;
    setVoicePreviewUrl(null);
    setVoicePreviewVoiceId(null);
    if (current !== null) {
      void window.staticComic
        .releaseNarrationAudio({ playbackUrl: current.playbackUrl })
        .catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    voicePreviewRequestIdRef.current += 1;
    releaseCurrentVoicePreview();
    setVoicePreviewLoadingId(null);
    setVoicePreviewProblemCode(null);
  }, [projectId, releaseCurrentVoicePreview]);

  useEffect(
    () => () => {
      voicePreviewRequestIdRef.current += 1;
      const current = voicePreviewRef.current;
      voicePreviewRef.current = null;
      if (current !== null) {
        void window.staticComic
          .releaseNarrationAudio({ playbackUrl: current.playbackUrl })
          .catch(() => undefined);
      }
    },
    [],
  );

  const previewVoice = useCallback(
    async (voiceId: string): Promise<void> => {
      if (voicePreviewRef.current?.voiceId === voiceId) {
        voicePreviewRequestIdRef.current += 1;
        releaseCurrentVoicePreview();
        setVoicePreviewLoadingId(null);
        setVoicePreviewProblemCode(null);
        return;
      }
      const requestId = ++voicePreviewRequestIdRef.current;
      const startedProjectId = projectId;
      releaseCurrentVoicePreview();
      setVoicePreviewLoadingId(voiceId);
      setVoicePreviewProblemCode(null);
      try {
        const result = await window.staticComic.getNarrationVoicePreview({
          voiceId,
        });
        if (
          requestId !== voicePreviewRequestIdRef.current ||
          startedProjectId !== projectId
        ) {
          if (result.ok) {
            void window.staticComic.releaseNarrationAudio({
              playbackUrl: result.value.playbackUrl,
            });
          }
          return;
        }
        if (!result.ok) {
          setVoicePreviewProblemCode(result.problem.code);
          return;
        }
        if (!isNarrationVoicePreviewAudio(result.value, voiceId)) {
          void window.staticComic.releaseNarrationAudio({
            playbackUrl: result.value.playbackUrl,
          });
          throw new TypeError("Invalid narration voice preview handle.");
        }
        voicePreviewRef.current = {
          voiceId,
          playbackUrl: result.value.playbackUrl,
        };
        setVoicePreviewVoiceId(voiceId);
        setVoicePreviewUrl(result.value.playbackUrl);
      } catch {
        if (
          requestId === voicePreviewRequestIdRef.current &&
          startedProjectId === projectId
        ) {
          setVoicePreviewProblemCode("narration.voice_preview_failed");
        }
      } finally {
        if (
          requestId === voicePreviewRequestIdRef.current &&
          startedProjectId === projectId
        ) {
          setVoicePreviewLoadingId(null);
        }
      }
    },
    [projectId, releaseCurrentVoicePreview],
  );

  const revokePreviewUrl = useCallback((): void => {
    previewAudioRequestIdRef.current += 1;
    const currentUrl = previewUrlRef.current;
    previewUrlRef.current = null;
    setPreviewUrl(null);
    if (currentUrl !== null) {
      URL.revokeObjectURL(currentUrl);
    }
  }, []);

  const loadPreviewAudio = useCallback(
    async (requestedSourceId: string): Promise<void> => {
      const requestId = ++previewAudioRequestIdRef.current;
      try {
        const result = await window.staticComic.getNarrationPreviewAudio({
          sourceId: requestedSourceId,
        });
        if (
          requestId !== previewAudioRequestIdRef.current ||
          requestedSourceId !== sourceId ||
          !result.ok
        ) {
          return;
        }
        const bytes = Uint8Array.from(result.value.audioBytes);
        const nextUrl = URL.createObjectURL(
          new Blob([bytes.buffer], { type: result.value.mediaType }),
        );
        const previousUrl = previewUrlRef.current;
        previewUrlRef.current = nextUrl;
        setPreviewUrl(nextUrl);
        if (previousUrl !== null) {
          URL.revokeObjectURL(previousUrl);
        }
      } catch {
        // The preview status remains useful even if its transient bytes expired.
      }
    },
    [sourceId],
  );

  const loadDraftAudio = useCallback(
    (nextSnapshot: SourceNarrationSnapshot): void => {
      const request = narrationDraftAudioRequestFor(nextSnapshot);
      if (request === null) {
        draftAudioLoaderRef.current?.clear();
        return;
      }
      const started = { ...operationContextRef.current };
      void draftAudioLoaderRef.current?.load(request, () =>
        isNarrationOperationContextCurrent(
          started,
          operationContextRef.current,
        ),
      );
    },
    [],
  );

  const acceptSnapshot = useCallback(
    (nextSnapshot: SourceNarrationSnapshot, initializeSettings: boolean): void => {
      if (nextSnapshot.sourceId !== sourceIdRef.current) {
        return;
      }
      const workspaceSettings =
        settingsBySourceRef.current[nextSnapshot.sourceId] ??
        narrationWorkspaceSettingsFor(nextSnapshot);
      const presentedSnapshot = narrationSnapshotForWorkspaceSettings(
        nextSnapshot,
        workspaceSettings,
      );
      setSnapshot(presentedSnapshot);
      setDraftSpeedRatio(presentedSnapshot.draftReview?.speedRatio ?? 1);
      setProblemCode(nextSnapshot.problem?.code ?? null);
      if (initializeSettings) {
        setSettingsCache((current) =>
          updateNarrationWorkspaceSettingsCache(
            current,
            projectContext,
            (settingsBySource) =>
              settingsBySource[nextSnapshot.sourceId] === undefined
                ? {
                    ...settingsBySource,
                    [nextSnapshot.sourceId]:
                      narrationWorkspaceSettingsFor(nextSnapshot),
                  }
                : settingsBySource,
          ),
        );
      }
      if (presentedSnapshot.preview.status === "ready") {
        void loadPreviewAudio(presentedSnapshot.sourceId);
      } else {
        revokePreviewUrl();
      }
      loadDraftAudio(presentedSnapshot);
    },
    [loadDraftAudio, loadPreviewAudio, projectId, projectRevision, revokePreviewUrl],
  );

  const refresh = useCallback(
    async (reportProblem = true): Promise<SourceNarrationSnapshot | null> => {
      if (sourceId === null) {
        return null;
      }
      const requestId = ++requestIdRef.current;
      try {
        const result = await window.staticComic.getSourceNarration({ sourceId });
        if (requestId !== requestIdRef.current) {
          return null;
        }
        if (!result.ok) {
          if (reportProblem) {
            setProblemCode(result.problem.code);
          }
          return null;
        }
        acceptSnapshot(result.value, true);
        return result.value;
      } catch {
        if (requestId === requestIdRef.current && reportProblem) {
          setProblemCode("source.narration_failed");
        }
        return null;
      }
    },
    [acceptSnapshot, sourceId],
  );

  useEffect(() => {
    requestIdRef.current += 1;
    revokePreviewUrl();
    draftAudioLoaderRef.current?.clear();
    setSavingPronunciationDictionary(false);
    setRetimingDraft(false);
    setDraftSpeedRatio(1);
    setSnapshot(null);
    setProblemCode(null);
    if (sourceId === null) {
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    void refresh().finally(() => {
      if (active) {
        setLoading(false);
      }
    });
    return () => {
      active = false;
    };
  }, [projectRevision, refresh, revokePreviewUrl, sourceId, sourceSha256]);

  useEffect(() => {
    return window.staticComic.onProductionEvent((event) => {
      if (!isNarrationEventForSource(event, sourceId)) {
        return;
      }
      void refresh(false);
      void projectStateChangedRef.current();
    });
  }, [projectRevision, refresh, sourceId]);

  useEffect(() => {
    return () => {
      previewAudioRequestIdRef.current += 1;
      const currentUrl = previewUrlRef.current;
      previewUrlRef.current = null;
      if (currentUrl !== null) {
        URL.revokeObjectURL(currentUrl);
      }
    };
  }, []);

  const settings =
    sourceId === null
      ? defaultNarrationWorkspaceSettings
      : (settingsBySource[sourceId] ?? defaultNarrationWorkspaceSettings);

  const operationIsCurrent = (started: NarrationOperationContext): boolean =>
    isNarrationOperationContextCurrent(started, operationContextRef.current);

  const refreshAfterCommandProblem = async (
    commandProblemCode: string,
    operationContext: NarrationOperationContext,
  ): Promise<void> => {
    await refresh(false);
    if (operationIsCurrent(operationContext)) {
      setProblemCode(commandProblemCode);
    }
  };

  const baseGenerationRequest = () =>
    revisionSyncRequiredRef.current
      ? null
      : narrationGenerationRequestFor(selectedSource, settings);

  const runWithPersistedLexicon = async <T,>(
    request: NarrationGenerationDesktopRequest,
    action: (context: NarrationOperationContext) => Promise<T>,
  ): Promise<
    | { status: "completed"; result: T; context: NarrationOperationContext }
    | { status: "blocked" | "stale" }
    | {
        status: "failed";
        phase: "lexicon" | "action";
        context: NarrationOperationContext;
      }
  > => {
    const currentSnapshot =
      snapshot?.sourceId === request.sourceId ? snapshot : null;
    if (currentSnapshot === null) {
      return { status: "stale" };
    }
    let context = {
      projectRevision: effectiveProjectRevisionRef.current,
      sourceId: request.sourceId,
    } satisfies NarrationOperationContext;
    const entries = (request.pronunciationDictionary ?? []).map((entry) => ({
      ...entry,
    }));
    const needsSave = !pronunciationDictionariesEqual(
      entries,
      currentSnapshot.pronunciationDictionary,
    );
    let lexiconSaved = false;
    let actionStarted = false;
    if (needsSave) {
      setSavingPronunciationDictionary(true);
    }
    try {
      const gate = await runNarrationActionAfterLexiconPersistence(
        {
          expectedProjectRevision: context.projectRevision,
          entries,
        },
        currentSnapshot.pronunciationDictionary,
        (saveRequest) =>
          window.staticComic.savePronunciationLexicon(saveRequest),
        async (lexicon) => {
          if (!operationIsCurrent(context)) {
            return { stale: true as const };
          }
          if (needsSave) {
            context = {
              projectRevision: lexicon.revision,
              sourceId: request.sourceId,
            };
            operationContextRef.current = context;
            const persistedEntries = lexicon.entries.map((entry) => ({
              ...entry,
            }));
            setSnapshot((current) =>
              current?.sourceId === request.sourceId
                ? {
                    ...current,
                    pronunciationDictionary: persistedEntries,
                  }
                : current,
            );
            setSettingsCache((current) =>
              updateNarrationWorkspaceSettingsCache(
                current,
                projectContext,
                (settingsBySource) => {
                  const next = Object.fromEntries(
                    Object.entries(settingsBySource).map(
                      ([cachedSourceId, value]) => [
                        cachedSourceId,
                        {
                          ...value,
                          pronunciationDictionary: persistedEntries.map(
                            (entry) => ({ ...entry }),
                          ),
                        },
                      ],
                    ),
                  );
                  return {
                    ...next,
                    [request.sourceId]: {
                      ...(settingsBySource[request.sourceId] ?? settings),
                      pronunciationDictionary: persistedEntries.map(
                        (entry) => ({ ...entry }),
                      ),
                    },
                  };
                },
              ),
            );
          }
          setSavingPronunciationDictionary(false);
          actionStarted = true;
          return {
            stale: false as const,
            result: await action(context),
          };
        },
        (lexicon, saved) => {
          if (saved) {
            lexiconSaved = true;
            effectiveProjectRevisionRef.current = lexicon.revision;
          }
        },
      );
      if (!gate.ready) {
        if (operationIsCurrent(context)) {
          setProblemCode("pronunciation_lexicon.save_failed");
        }
        return { status: "blocked" };
      }
      if (gate.actionResult.stale) {
        return { status: "stale" };
      }
      return {
        status: "completed",
        result: gate.actionResult.result,
        context,
      };
    } catch {
      return {
        status: "failed",
        phase: actionStarted ? "action" : "lexicon",
        context,
      };
    } finally {
      if (sourceIdRef.current === request.sourceId) {
        setSavingPronunciationDictionary(false);
      }
      if (lexiconSaved) {
        void projectStateChangedRef.current();
      }
    }
  };

  const preview = async (): Promise<void> => {
    const request = baseGenerationRequest();
    if (request === null) {
      return;
    }
    setProblemCode(null);
    const outcome = await runWithPersistedLexicon(request, async () => {
      revokePreviewUrl();
      setSnapshot((current) =>
        current === null
          ? current
          : { ...current, preview: { status: "generating" } },
      );
      return window.staticComic.previewNarration(request);
    });
    if (outcome.status !== "completed") {
      if (outcome.status === "failed") {
        const commandProblemCode =
          outcome.phase === "lexicon"
            ? "pronunciation_lexicon.save_failed"
            : "narration.preview_failed";
        if (outcome.phase === "action") {
          await refreshAfterCommandProblem(
            commandProblemCode,
            outcome.context,
          );
        } else if (operationIsCurrent(outcome.context)) {
          setProblemCode(commandProblemCode);
        }
      }
      return;
    }
    if (!operationIsCurrent(outcome.context)) {
      return;
    }
    if (!outcome.result.ok) {
      await refreshAfterCommandProblem(
        outcome.result.problem.code,
        outcome.context,
      );
      return;
    }
    acceptSnapshot(outcome.result.value, false);
  };

  const reload = async (): Promise<void> => {
    if (sourceId === null || loading) {
      return;
    }
    let operationContext = {
      projectRevision: effectiveProjectRevisionRef.current,
      sourceId,
    } satisfies NarrationOperationContext;
    setLoading(true);
    setProblemCode(null);
    try {
      if (revisionSyncRequiredRef.current) {
        const refreshedProjectState = await projectStateChangedRef.current();
        if (refreshedProjectState === null) {
          setProblemCode("narration.project_reload_required");
          return;
        }
        operationContext = {
          projectRevision: refreshedProjectState.revision,
          sourceId,
        };
        effectiveProjectRevisionRef.current = refreshedProjectState.revision;
        operationContextRef.current = operationContext;
        revisionSyncRequiredRef.current = false;
        setRevisionSyncRequired(false);
      }
      await refresh();
    } finally {
      if (operationIsCurrent(operationContext)) {
        setLoading(false);
      }
    }
  };

  const generate = async (
    initialConfirmation: boolean,
    intent: "generate" | "retry",
    confirmedUncertainGenerationId?: string,
  ): Promise<void> => {
    const request = baseGenerationRequest();
    if (request === null) {
      return;
    }
    setProblemCode(null);
    const prepared = await runWithPersistedLexicon(
      request,
      async (operationContext) =>
        runDesktopCommandWithNarrationConfirmation(
          (
            confirmLockedMasterInvalidation,
            confirmedGenerationId,
          ) => {
            if (!operationIsCurrent(operationContext)) {
              return Promise.resolve({
                ok: false as const,
                problem: { code: "narration.operation_stale" },
              });
            }
            return window.staticComic.generateNarration(
              narrationGenerationDesktopRequestFor(
                request,
                confirmLockedMasterInvalidation,
                confirmedGenerationId,
              ),
            );
          },
          initialConfirmation,
          intent,
          confirmLockedMasterInvalidation,
          confirmedUncertainGenerationId,
        ),
    );
    if (prepared.status !== "completed") {
      if (prepared.status === "failed") {
        if (prepared.phase === "action") {
          consumeLockedMasterConfirmation();
        }
        const commandProblemCode =
          prepared.phase === "lexicon"
            ? "pronunciation_lexicon.save_failed"
            : "narration.generate_failed";
        if (prepared.phase === "action") {
          await refreshAfterCommandProblem(
            commandProblemCode,
            prepared.context,
          );
        } else if (operationIsCurrent(prepared.context)) {
          setProblemCode(commandProblemCode);
        }
      }
      return;
    }
    const outcome = prepared.result;
    if (outcome.usedConfirmation) {
      consumeLockedMasterConfirmation();
    }
    if (!operationIsCurrent(prepared.context)) {
      return;
    }
    if (!outcome.result.ok) {
      if (outcome.result.problem.code !== "narration.confirmation_required") {
        await refreshAfterCommandProblem(
          outcome.result.problem.code,
          prepared.context,
        );
        return;
      }
      await refresh(false);
      return;
    }
    acceptSnapshot(outcome.result.value, false);
    void projectStateChangedRef.current();
  };

  const savePronunciationDictionary = async (): Promise<void> => {
    const request = baseGenerationRequest();
    if (request === null) {
      return;
    }
    setProblemCode(null);
    const outcome = await runWithPersistedLexicon(
      request,
      async () => undefined,
    );
    if (outcome.status === "failed" && outcome.phase === "lexicon") {
      setProblemCode("pronunciation_lexicon.save_failed");
    }
  };

  const cancel = async (): Promise<void> => {
    if (sourceId === null || revisionSyncRequiredRef.current) {
      return;
    }
    const operationContext = {
      projectRevision: effectiveProjectRevisionRef.current,
      sourceId,
    } satisfies NarrationOperationContext;
    setProblemCode(null);
    try {
      const result = await window.staticComic.cancelNarration({ sourceId });
      if (!operationIsCurrent(operationContext)) {
        if (result.ok) {
          void projectStateChangedRef.current();
        }
        return;
      }
      if (!result.ok) {
        setProblemCode(result.problem.code);
        return;
      }
      acceptSnapshot(result.value, false);
      void projectStateChangedRef.current();
    } catch {
      if (!operationIsCurrent(operationContext)) {
        return;
      }
      setProblemCode("narration.cancel_failed");
    }
  };

  const lock = async (): Promise<void> => {
    if (
      revisionSyncRequiredRef.current ||
      sourceId === null ||
      snapshot?.sourceId !== sourceId ||
      snapshot.generationId === undefined ||
      snapshot.draftReview === null ||
      snapshot.draftReview.generationId !== snapshot.generationId ||
      draftAudioUrl === null
    ) {
      return;
    }
    const operationContext = {
      projectRevision: effectiveProjectRevisionRef.current,
      sourceId,
    } satisfies NarrationOperationContext;
    setProblemCode(null);
    try {
      const result = await window.staticComic.lockNarration({
        sourceId,
        expectedGenerationId: snapshot.generationId,
      });
      if (!operationIsCurrent(operationContext)) {
        if (result.ok) {
          void projectStateChangedRef.current();
        }
        return;
      }
      if (!result.ok) {
        setProblemCode(result.problem.code);
        return;
      }
      acceptSnapshot(result.value, false);
      void projectStateChangedRef.current();
    } catch {
      if (!operationIsCurrent(operationContext)) {
        return;
      }
      setProblemCode("narration.lock_failed");
    }
  };

  const retimeDraft = async (): Promise<void> => {
    if (
      sourceId === null ||
      snapshot?.sourceId !== sourceId ||
      snapshot.status !== "ready_to_lock" ||
      snapshot.generationId === undefined ||
      snapshot.draftReview?.generationId !== snapshot.generationId ||
      retimingDraft
    ) {
      return;
    }
    const operationContext = {
      projectRevision: effectiveProjectRevisionRef.current,
      sourceId,
    } satisfies NarrationOperationContext;
    const expectedGenerationId = snapshot.generationId;
    setRetimingDraft(true);
    setProblemCode(null);
    try {
      const result = await window.staticComic.retimeNarrationDraft({
        sourceId,
        expectedGenerationId,
        speedRatio: draftSpeedRatio,
      });
      if (!operationIsCurrent(operationContext)) {
        return;
      }
      if (!result.ok) {
        setProblemCode(result.problem.code);
        return;
      }
      acceptSnapshot(result.value, false);
    } catch {
      if (operationIsCurrent(operationContext)) {
        setProblemCode("narration.retime_failed");
      }
    } finally {
      if (operationIsCurrent(operationContext)) {
        setRetimingDraft(false);
      }
    }
  };

  const currentSnapshot = snapshot?.sourceId === sourceId ? snapshot : null;
  const pronunciationDictionaryDirty =
    currentSnapshot !== null &&
    !pronunciationDictionariesEqual(
      settings.pronunciationDictionary,
      currentSnapshot.pronunciationDictionary,
    );
  const presentedSnapshot = narrationSnapshotWithProblem(
    currentSnapshot,
    problemCode,
  );

  return {
    snapshot: presentedSnapshot,
    settings,
    voiceOptions,
    voiceCatalogLoading,
    voiceCatalogProblemCode,
    voicePreviewUrl,
    voicePreviewVoiceId,
    voicePreviewLoadingId,
    voicePreviewProblemCode,
    draftSpeedRatio,
    retimingDraft,
    previewUrl,
    draftAudioUrl,
    draftAudioEnvelope,
    pronunciationDictionaryDirty,
    savingPronunciationDictionary,
    revisionSyncRequired,
    loading:
      loading ||
      invalidatingSettings ||
      (sourceId !== null &&
        snapshot?.sourceId !== sourceId &&
        problemCode === null),
    problemCode,
    reload,
    reloadVoiceCatalog,
    previewVoice,
    changeDraftSpeedRatio: (speedRatio) => {
      if (
        Number.isFinite(speedRatio) &&
        speedRatio >= 0.75 &&
        speedRatio <= 1.25
      ) {
        setDraftSpeedRatio(Math.round(speedRatio * 100) / 100);
      }
    },
    retimeDraft,
    assignVoiceGender: async (voiceId, gender) => {
      const requestId = ++voiceCatalogRequestIdRef.current;
      setVoiceCatalogLoading(true);
      setVoiceCatalogProblemCode(null);
      try {
        const result = await window.staticComic.assignNarrationVoiceGender({
          voiceId,
          gender,
        });
        if (requestId !== voiceCatalogRequestIdRef.current) {
          return false;
        }
        if (!result.ok) {
          setVoiceCatalogProblemCode(result.problem.code);
          return false;
        }
        setVoiceOptions(result.value.voices);
        return true;
      } catch {
        if (requestId === voiceCatalogRequestIdRef.current) {
          setVoiceCatalogProblemCode("narration.voice_assignment_failed");
        }
        return false;
      } finally {
        if (requestId === voiceCatalogRequestIdRef.current) {
          setVoiceCatalogLoading(false);
        }
      }
    },
    changeSettings: async (
      nextSettings,
      confirmLockedMasterInvalidation,
    ) => {
      if (sourceId === null) {
        return;
      }
      if (revisionSyncRequiredRef.current) {
        return;
      }
      const lockedMaster = currentSnapshot?.master ?? null;
      if (lockedMaster !== null && !confirmLockedMasterInvalidation) {
        return;
      }
      if (lockedMaster !== null && invalidatingSettingsRef.current) {
        return;
      }
      let operationContext = {
        projectRevision: effectiveProjectRevisionRef.current,
        sourceId,
      } satisfies NarrationOperationContext;
      const requiresInvalidation = lockedMaster !== null;
      if (requiresInvalidation) {
        invalidatingSettingsRef.current = true;
        setInvalidatingSettings(true);
        setProblemCode(null);
      }
      try {
        const problem = await runNarrationSettingsChange(
          nextSettings,
          requiresInvalidation
            ? {
                sourceId,
                expectedProjectRevision:
                  effectiveProjectRevisionRef.current,
              }
            : null,
          (request) => window.staticComic.invalidateNarrationMaster(request),
          () => projectStateChangedRef.current(),
          (
            committedSettings,
            invalidatedSnapshot,
            refreshedProjectState,
          ) => {
            const refreshedOperationContext = {
              projectRevision:
                refreshedProjectState?.revision ??
                operationContext.projectRevision,
              sourceId,
            } satisfies NarrationOperationContext;
            if (
              !operationIsCurrent(operationContext) &&
              !operationIsCurrent(refreshedOperationContext)
            ) {
              return;
            }
            operationContext = refreshedOperationContext;
            effectiveProjectRevisionRef.current =
              refreshedOperationContext.projectRevision;
            operationContextRef.current = refreshedOperationContext;
            if (refreshedProjectState !== null) {
              revisionSyncRequiredRef.current = false;
              setRevisionSyncRequired(false);
            }
            revokePreviewUrl();
            if (invalidatedSnapshot === null) {
              setSnapshot(clearNarrationPreview);
            } else {
              acceptSnapshot(invalidatedSnapshot, false);
            }
            setSettingsCache((current) =>
              updateNarrationWorkspaceSettingsCache(
                current,
                projectContext,
                (settingsBySource) => ({
                  ...settingsBySource,
                  [sourceId]: committedSettings,
                }),
              ),
            );
          },
        );
        if (requiresInvalidation) {
          consumeLockedMasterConfirmation();
        }
        if (!operationIsCurrent(operationContext)) {
          return;
        }
        if (problem !== null) {
          if (problem.code === "narration.project_reload_required") {
            revisionSyncRequiredRef.current = true;
            setRevisionSyncRequired(true);
            setProblemCode(problem.code);
          } else {
            setProblemCode("narration.invalidation_failed");
          }
          return;
        }
      } catch {
        if (requiresInvalidation) {
          consumeLockedMasterConfirmation();
        }
        if (operationIsCurrent(operationContext)) {
          setProblemCode("narration.invalidation_failed");
        }
      } finally {
        if (requiresInvalidation) {
          invalidatingSettingsRef.current = false;
          setInvalidatingSettings(false);
        }
      }
    },
    savePronunciationDictionary,
    preview,
    generate: (confirmation) => generate(confirmation, "generate"),
    retry: (confirmation, confirmedUncertainGenerationId) =>
      generate(
        confirmation,
        "retry",
        confirmedUncertainGenerationId,
      ),
    cancel,
    lock,
  };
}

export function narrationWorkspaceSettingsFor(
  snapshot: SourceNarrationSnapshot,
): NarrationWorkspaceSettings {
  return {
    voiceId: snapshot.settings.voice.id,
    voiceGender: snapshot.settings.voice.gender,
    preferredCharactersPerMinute:
      snapshot.settings.preferredCharactersPerMinute,
    pausesSeconds: { ...snapshot.settings.pausesSeconds },
    pronunciationDictionary: snapshot.pronunciationDictionary.map((entry) => ({
      ...entry,
    })),
  };
}

export function narrationGenerationRequestFor(
  selectedSource: Pick<SourceScriptProjection, "id" | "sha256"> | null,
  settings: NarrationWorkspaceSettings,
): NarrationGenerationDesktopRequest | null {
  if (selectedSource === null) {
    return null;
  }
  const pronunciationDictionary = (
    settings.pronunciationDictionary ?? []
  ).map((entry) => ({ ...entry }));
  return {
    sourceId: selectedSource.id,
    expectedSourceSha256: selectedSource.sha256,
    voice: {
      id: settings.voiceId,
      gender: settings.voiceGender,
    },
    preferredCharactersPerMinute: settings.preferredCharactersPerMinute,
    pausesSeconds: { ...settings.pausesSeconds },
    ...(pronunciationDictionary.length === 0
      ? {}
      : { pronunciationDictionary }),
  };
}

export type NarrationGenerationDesktopCommandRequest =
  NarrationGenerationDesktopRequest & {
    confirmLockedMasterInvalidation: boolean;
    confirmedUncertainGenerationId?: string;
  };

export function narrationGenerationDesktopRequestFor(
  request: NarrationGenerationDesktopRequest,
  confirmLockedMasterInvalidation: boolean,
  confirmedUncertainGenerationId?: string,
): NarrationGenerationDesktopCommandRequest {
  return {
    ...request,
    confirmLockedMasterInvalidation,
    ...(confirmedUncertainGenerationId === undefined
      ? {}
      : { confirmedUncertainGenerationId }),
  };
}

export function narrationDraftAudioRequestFor(
  snapshot: SourceNarrationSnapshot | null,
): { sourceId: string; generationId: string } | null {
  if (snapshot === null) {
    return null;
  }
  const generationId =
    snapshot.status === "ready_to_lock" && snapshot.draftReview !== null
      ? snapshot.draftReview.generationId
      : snapshot.status === "locked" &&
          snapshot.master !== null &&
          snapshot.generationId !== undefined
        ? snapshot.generationId
        : null;
  if (generationId === null) {
    return null;
  }
  return {
    sourceId: snapshot.sourceId,
    generationId,
  };
}

export function clearNarrationPreview(
  snapshot: SourceNarrationSnapshot | null,
): SourceNarrationSnapshot | null {
  if (snapshot === null || snapshot.preview.status === "idle") {
    return snapshot;
  }
  return { ...snapshot, preview: { status: "idle" } };
}

export function isNarrationEventForSource(
  event: DesktopProductionEvent,
  sourceId: string | null,
): boolean {
  return (
    sourceId !== null &&
    event.sourceId === sourceId &&
    (event.type.startsWith("narration.") ||
      event.type === "source.narration.saved" ||
      event.type === "source.replaced" ||
      event.type === "script.analysis.completed")
  );
}

export function canReuseNarrationInvalidationConfirmation(
  confirmedIntent: NarrationMasterInvalidationIntent,
  nextIntent: NarrationMasterInvalidationIntent,
): boolean {
  return (
    confirmedIntent === "settings" &&
    (nextIntent === "settings" ||
      nextIntent === "generate" ||
      nextIntent === "retry")
  );
}

export async function runDesktopCommandWithNarrationConfirmation<T>(
  invoke: (
    confirmLockedMasterInvalidation: boolean,
    confirmedUncertainGenerationId?: string,
  ) => Promise<DesktopResult<T>>,
  initialConfirmation: boolean,
  intent: NarrationMasterInvalidationIntent,
  confirm: (
    intent: NarrationMasterInvalidationIntent,
  ) => boolean | Promise<boolean>,
  confirmedUncertainGenerationId?: string,
): Promise<{ result: DesktopResult<T>; usedConfirmation: boolean }> {
  const invokeCommand = (confirmLockedMasterInvalidation: boolean) =>
    confirmedUncertainGenerationId === undefined
      ? invoke(confirmLockedMasterInvalidation)
      : invoke(
          confirmLockedMasterInvalidation,
          confirmedUncertainGenerationId,
        );
  const firstResult = await invokeCommand(initialConfirmation);
  if (
    firstResult.ok ||
    firstResult.problem.code !== "narration.confirmation_required" ||
    initialConfirmation
  ) {
    return {
      result: firstResult,
      usedConfirmation: initialConfirmation,
    };
  }
  if (!(await confirm(intent))) {
    return { result: firstResult, usedConfirmation: false };
  }
  return {
    result: await invokeCommand(true),
    usedConfirmation: true,
  };
}
