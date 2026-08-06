import { useCallback, useEffect, useRef, useState } from "react";

import type {
  CharacterDesignDesktopMutationResult,
  CharacterReferenceImageRequest,
  DesktopProductionEvent,
  DesktopResult,
  StaticComicDesktopApi,
} from "../shared/desktop-api";
import type {
  CharacterDesignCatalogChange,
  CharacterDesignsSnapshot,
  CharacterIdentityInvalidationImpact,
  ManualCharacterDesignDraft,
} from "../shared/character-design-contract";
import { selectedCharacterReferenceId } from "../shared/character-reference-selection";
import type { SourceScriptProjection } from "../shared/script-analysis-contract";
import type {
  CharacterIdentitySelection,
  CharacterReferencePreviewPresentation,
} from "./character-design-workspace";
import {
  maximumConcurrentCharacterReferencePreviews,
  maximumVisibleCharacterReferencePreviews,
  visibleCharacterReferencePreviews,
} from "./character-reference-preview-policy";

export {
  maximumConcurrentCharacterReferencePreviews,
  maximumVisibleCharacterReferencePreviews,
} from "./character-reference-preview-policy";

type CharacterChangeBoundary = Pick<
  StaticComicDesktopApi,
  "getProjectSources" | "changeCharacterDesigns"
>;

type ManualCharacterCreateBoundary = Pick<
  StaticComicDesktopApi,
  "createManualCharacterDesigns" | "getProjectSources"
>;

type CharacterReferenceImportBoundary = Pick<
  StaticComicDesktopApi,
  "getProjectSources" | "chooseAndImportCharacterReference"
>;

type CharacterReferenceGenerationBoundary = Pick<
  StaticComicDesktopApi,
  | "getProjectSources"
  | "generateCharacterReference"
  | "continueCharacterReference"
  | "abandonCharacterReference"
>;

type CharacterReferencePreviewBoundary = Pick<
  StaticComicDesktopApi,
  "getCharacterReferenceImage"
>;

const characterReferenceRefreshEvents = new Set([
  "character_reference.completed",
  "character_reference.failed",
  "character_reference.waiting_for_user",
  "character_reference.abandoned",
]);

function isCharacterReferenceRefreshEvent(
  event: DesktopProductionEvent,
  sourceId: string | null,
): boolean {
  return (
    sourceId !== null &&
    event.sourceId === sourceId &&
    characterReferenceRefreshEvents.has(event.type)
  );
}

export interface CommitCharacterDesignChangeRequest {
  sourceId: string;
  expectedCatalogRevision: number;
  change: CharacterDesignCatalogChange;
}

export async function commitCharacterDesignChange(
  boundary: CharacterChangeBoundary,
  request: CommitCharacterDesignChangeRequest,
): Promise<DesktopResult<CharacterDesignDesktopMutationResult>> {
  const sources = await boundary.getProjectSources();
  if (!sources.ok) {
    return sources;
  }
  return boundary.changeCharacterDesigns({
    ...request,
    expectedProjectRevision: sources.value.revision,
  });
}

export async function createManualCharacterDesign(
  boundary: ManualCharacterCreateBoundary,
  request: { sourceId: string; draft: ManualCharacterDesignDraft },
): Promise<DesktopResult<CharacterDesignDesktopMutationResult>> {
  const sources = await boundary.getProjectSources();
  if (!sources.ok) {
    return sources;
  }
  return boundary.createManualCharacterDesigns({
    ...request,
    expectedProjectRevision: sources.value.revision,
  });
}

async function importCharacterReference(
  boundary: CharacterReferenceImportBoundary,
  request: {
    sourceId: string;
    characterDesignId: string;
    expectedCatalogRevision: number;
  },
): Promise<DesktopResult<CharacterDesignDesktopMutationResult | null>> {
  const sources = await boundary.getProjectSources();
  if (!sources.ok) {
    return sources;
  }
  return boundary.chooseAndImportCharacterReference({
    ...request,
    expectedProjectRevision: sources.value.revision,
  });
}

export async function generateCharacterReference(
  boundary: CharacterReferenceGenerationBoundary,
  request: {
    sourceId: string;
    characterDesignId: string;
    expectedCatalogRevision: number;
  },
): Promise<DesktopResult<CharacterDesignsSnapshot>> {
  const sources = await boundary.getProjectSources();
  if (!sources.ok) {
    return sources;
  }
  return boundary.generateCharacterReference({
    ...request,
    expectedProjectRevision: sources.value.revision,
  });
}

export async function continueCharacterReference(
  boundary: CharacterReferenceGenerationBoundary,
  request: {
    sourceId: string;
    characterDesignId: string;
    expectedCatalogRevision: number;
  },
): Promise<DesktopResult<CharacterDesignsSnapshot>> {
  const sources = await boundary.getProjectSources();
  if (!sources.ok) {
    return sources;
  }
  return boundary.continueCharacterReference({
    ...request,
    expectedProjectRevision: sources.value.revision,
  });
}

export async function abandonCharacterReference(
  boundary: CharacterReferenceGenerationBoundary,
  request: {
    sourceId: string;
    characterDesignId: string;
    expectedCatalogRevision: number;
  },
): Promise<DesktopResult<CharacterDesignsSnapshot>> {
  const sources = await boundary.getProjectSources();
  if (!sources.ok) {
    return sources;
  }
  return boundary.abandonCharacterReference({
    ...request,
    expectedProjectRevision: sources.value.revision,
  });
}

export interface CharacterReferencePreview {
  url: string;
  dispose(): void;
}

export interface CharacterOperationContext {
  projectRevision: string;
  sourceId: string | null;
  requestId: number;
}

export function isCharacterOperationContextCurrent(
  started: CharacterOperationContext,
  current: CharacterOperationContext,
): boolean {
  return (
    started.projectRevision === current.projectRevision &&
    started.sourceId === current.sourceId &&
    started.requestId === current.requestId
  );
}

export async function createCharacterReferencePreview(
  boundary: CharacterReferencePreviewBoundary,
  request: CharacterReferenceImageRequest,
  objectUrls: Pick<typeof URL, "createObjectURL" | "revokeObjectURL"> = URL,
): Promise<CharacterReferencePreview | null> {
  const result = await boundary.getCharacterReferenceImage(request);
  if (!result.ok) {
    return null;
  }
  const imageBytes = new Uint8Array(result.value.imageBytes.byteLength);
  imageBytes.set(result.value.imageBytes);
  const url = objectUrls.createObjectURL(
    new Blob([imageBytes], { type: result.value.mediaType }),
  );
  let active = true;
  return {
    url,
    dispose: () => {
      if (!active) {
        return;
      }
      active = false;
      objectUrls.revokeObjectURL(url);
    },
  };
}

export function characterReferencePreviewRequests(
  snapshot: CharacterDesignsSnapshot | null,
  selection: CharacterIdentitySelection | null,
): CharacterReferenceImageRequest[] {
  if (
    snapshot?.catalog === null ||
    snapshot?.catalog === undefined ||
    selection?.kind !== "character_design"
  ) {
    return [];
  }
  const design = snapshot.catalog.characterDesigns.find(
    ({ id }) => id === selection.id,
  );
  if (design === undefined) {
    return [];
  }
  return visibleCharacterReferencePreviews(
    design.localReferences,
    selectedCharacterReferenceId(design),
  ).map((reference) => ({
    sourceId: snapshot.catalog!.sourceId,
    characterDesignId: design.id,
    referenceId: reference.id,
  }));
}

export function characterReferencePreviewContextKey(
  projectRevision: string,
  snapshot: CharacterDesignsSnapshot | null,
  selection: CharacterIdentitySelection | null,
): string {
  const requests = characterReferencePreviewRequests(snapshot, selection);
  const catalog = snapshot?.catalog;
  const selectedDesign =
    catalog === null ||
    catalog === undefined ||
    selection?.kind !== "character_design"
      ? undefined
      : catalog.characterDesigns.find(({ id }) => id === selection.id);
  return JSON.stringify({
    projectRevision,
    sourceId: snapshot?.sourceId ?? null,
    catalogRevision: catalog?.revision ?? null,
    selection: selection ?? null,
    references: requests.map((request) => ({
      id: request.referenceId,
      sha256:
        selectedDesign?.localReferences.find(
          ({ id }) => id === request.referenceId,
        )?.sha256 ?? null,
    })),
  });
}

export interface LoadedCharacterReferencePreview {
  referenceId: string;
  status: "ready" | "failed";
  preview: CharacterReferencePreview | null;
}

export async function loadCharacterReferencePreviews(
  requests: readonly CharacterReferenceImageRequest[],
  load: (
    request: CharacterReferenceImageRequest,
  ) => Promise<CharacterReferencePreview | null>,
): Promise<LoadedCharacterReferencePreview[]> {
  const loaded = new Array<LoadedCharacterReferencePreview>(requests.length);
  let nextIndex = 0;
  const worker = async () => {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      const request = requests[index];
      if (request === undefined) {
        return;
      }
      let preview: CharacterReferencePreview | null = null;
      try {
        preview = await load(request);
      } catch {
        preview = null;
      }
      loaded[index] = {
        referenceId: request.referenceId,
        status: preview === null ? "failed" : "ready",
        preview,
      };
    }
  };
  await Promise.all(
    Array.from(
      {
        length: Math.min(
          requests.length,
          maximumConcurrentCharacterReferencePreviews,
        ),
      },
      worker,
    ),
  );
  return loaded;
}

export function replaceCharacterReferencePreviews(
  current: readonly CharacterReferencePreview[],
  next: readonly CharacterReferencePreview[],
): CharacterReferencePreview[] {
  for (const preview of current) {
    preview.dispose();
  }
  return [...next];
}

export interface CharacterDesignWorkspaceController {
  snapshot: CharacterDesignsSnapshot | null;
  loading: boolean;
  running: boolean;
  mutating: boolean;
  problemCode: string | null;
  invalidation: CharacterIdentityInvalidationImpact | null;
  selectedIdentity: CharacterIdentitySelection | null;
  referencePreviews: Readonly<
    Record<string, CharacterReferencePreviewPresentation>
  >;
  reload(): Promise<void>;
  generate(): Promise<void>;
  createManual(draft: ManualCharacterDesignDraft): Promise<void>;
  change(change: CharacterDesignCatalogChange): Promise<void>;
  importReference(characterDesignId: string): Promise<void>;
  generateReference(characterDesignId: string): Promise<void>;
  continueReference(characterDesignId: string): Promise<void>;
  abandonReference(characterDesignId: string): Promise<void>;
  retryReferencePreviews(): void;
  selectIdentity(selection: CharacterIdentitySelection): void;
}

export interface UseCharacterDesignWorkspaceOptions {
  projectRevision: string;
  selectedSource: SourceScriptProjection | null;
  onProjectStateChanged(): void | Promise<void>;
}

function identityExists(
  selection: CharacterIdentitySelection,
  snapshot: CharacterDesignsSnapshot,
): boolean {
  if (snapshot.catalog === null) {
    return false;
  }
  return selection.kind === "character_design"
    ? snapshot.catalog.characterDesigns.some(({ id }) => id === selection.id)
    : snapshot.catalog.textIdentities.some(({ id }) => id === selection.id);
}

function firstIdentity(
  snapshot: CharacterDesignsSnapshot,
): CharacterIdentitySelection | null {
  const characterDesign = snapshot.catalog?.characterDesigns[0];
  if (characterDesign !== undefined) {
    return { kind: "character_design", id: characterDesign.id };
  }
  const textIdentity = snapshot.catalog?.textIdentities[0];
  return textIdentity === undefined
    ? null
    : { kind: "text_identity", id: textIdentity.id };
}

export function useCharacterDesignWorkspace({
  projectRevision,
  selectedSource,
  onProjectStateChanged,
}: UseCharacterDesignWorkspaceOptions): CharacterDesignWorkspaceController {
  const [snapshot, setSnapshot] = useState<CharacterDesignsSnapshot | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [problemCode, setProblemCode] = useState<string | null>(null);
  const [invalidation, setInvalidation] =
    useState<CharacterIdentityInvalidationImpact | null>(null);
  const [selectedIdentity, setSelectedIdentity] =
    useState<CharacterIdentitySelection | null>(null);
  const [referencePreviews, setReferencePreviews] = useState<
    Readonly<Record<string, CharacterReferencePreviewPresentation>>
  >({});
  const [previewRetryRevision, setPreviewRetryRevision] = useState(0);
  const loadRequestRef = useRef(0);
  const operationRequestRef = useRef(0);
  const previewsRef = useRef<CharacterReferencePreview[]>([]);
  const snapshotRef = useRef(snapshot);
  const workspaceContextRef = useRef({
    projectRevision,
    sourceId: selectedSource?.id ?? null,
  });
  const projectStateChangedRef = useRef(onProjectStateChanged);
  const nextWorkspaceContext = {
    projectRevision,
    sourceId: selectedSource?.id ?? null,
  };
  if (
    workspaceContextRef.current.projectRevision !==
      nextWorkspaceContext.projectRevision ||
    workspaceContextRef.current.sourceId !== nextWorkspaceContext.sourceId
  ) {
    operationRequestRef.current += 1;
  }
  workspaceContextRef.current = nextWorkspaceContext;
  projectStateChangedRef.current = onProjectStateChanged;
  snapshotRef.current = snapshot;

  const presentSnapshot = useCallback((next: CharacterDesignsSnapshot) => {
    setSnapshot(next);
    setSelectedIdentity((current) =>
      current !== null && identityExists(current, next)
        ? current
        : firstIdentity(next),
    );
    setProblemCode(next.problem?.code ?? null);
  }, []);

  const reload = useCallback(async () => {
    const startedContext = { ...workspaceContextRef.current };
    const sourceId = startedContext.sourceId;
    const requestId = ++loadRequestRef.current;
    setInvalidation(null);
    if (sourceId === null) {
      setSnapshot(null);
      setSelectedIdentity(null);
      setProblemCode(null);
      setLoading(false);
      return;
    }
    setSnapshot((current) =>
      current?.sourceId === sourceId ? current : null,
    );
    setSelectedIdentity((current) =>
      snapshotRef.current?.sourceId === sourceId ? current : null,
    );
    setLoading(true);
    setProblemCode(null);
    try {
      const result = await window.staticComic.getCharacterDesigns({ sourceId });
      if (
        loadRequestRef.current !== requestId ||
        workspaceContextRef.current.projectRevision !==
          startedContext.projectRevision ||
        workspaceContextRef.current.sourceId !== startedContext.sourceId
      ) {
        return;
      }
      if (!result.ok) {
        setSnapshot(null);
        setProblemCode(result.problem.code);
        return;
      }
      presentSnapshot(result.value);
    } catch {
      if (
        loadRequestRef.current === requestId &&
        workspaceContextRef.current.projectRevision ===
          startedContext.projectRevision &&
        workspaceContextRef.current.sourceId === startedContext.sourceId
      ) {
        setSnapshot(null);
        setProblemCode("character_designs.load_failed");
      }
    } finally {
      if (
        loadRequestRef.current === requestId &&
        workspaceContextRef.current.projectRevision ===
          startedContext.projectRevision &&
        workspaceContextRef.current.sourceId === startedContext.sourceId
      ) {
        setLoading(false);
      }
    }
  }, [presentSnapshot]);

  useEffect(
    () =>
      window.staticComic.onProductionEvent((event) => {
        if (
          !isCharacterReferenceRefreshEvent(
            event,
            workspaceContextRef.current.sourceId,
          )
        ) {
          return;
        }
        void (async () => {
          try {
            await projectStateChangedRef.current();
          } catch {
            // Reload still projects the latest Character Reference state.
          }
          await reload();
        })();
      }),
    [reload],
  );

  useEffect(() => {
    void reload();
  }, [projectRevision, reload, selectedSource?.id]);

  const visibleSnapshot =
    selectedSource !== null && snapshot?.sourceId === selectedSource.id
      ? snapshot
      : null;
  const previewContextKey = characterReferencePreviewContextKey(
    projectRevision,
    visibleSnapshot,
    selectedIdentity,
  );
  const previewContextKeyRef = useRef(previewContextKey);
  previewContextKeyRef.current = previewContextKey;

  useEffect(() => {
    let active = true;
    const startedPreviewContextKey = previewContextKey;
    previewsRef.current = replaceCharacterReferencePreviews(
      previewsRef.current,
      [],
    );
    const requests = characterReferencePreviewRequests(
      visibleSnapshot,
      selectedIdentity,
    );
    setReferencePreviews(
      Object.fromEntries(
        requests.map(({ referenceId }) => [
          referenceId,
          { status: "loading" as const },
        ]),
      ),
    );
    if (requests.length === 0) {
      return () => {
        active = false;
      };
    }
    void loadCharacterReferencePreviews(requests, (request) =>
      createCharacterReferencePreview(window.staticComic, request),
    ).then((loaded) => {
      if (
        !active ||
        previewContextKeyRef.current !== startedPreviewContextKey
      ) {
        replaceCharacterReferencePreviews(
          loaded.flatMap(({ preview }) =>
            preview === null ? [] : [preview],
          ),
          [],
        );
        return;
      }
      const previews = loaded.flatMap(({ preview }) =>
        preview === null ? [] : [preview],
      );
      previewsRef.current = replaceCharacterReferencePreviews(
        previewsRef.current,
        previews,
      );
      setReferencePreviews(
        Object.fromEntries(
          loaded.map(({ referenceId, status, preview }) => [
            referenceId,
            status === "ready" && preview !== null
              ? { status: "ready" as const, url: preview.url }
              : { status: "failed" as const },
          ]),
        ),
      );
    });
    return () => {
      active = false;
      previewsRef.current = replaceCharacterReferencePreviews(
        previewsRef.current,
        [],
      );
    };
  }, [previewContextKey, previewRetryRevision]);

  const refreshProject = useCallback(async () => {
    await projectStateChangedRef.current();
  }, []);

  const currentOperationContext = useCallback(
    (requestId: number): CharacterOperationContext => ({
      ...workspaceContextRef.current,
      requestId,
    }),
    [],
  );

  const operationIsCurrent = useCallback(
    (started: CharacterOperationContext): boolean =>
      isCharacterOperationContextCurrent(
        started,
        currentOperationContext(operationRequestRef.current),
      ),
    [currentOperationContext],
  );

  const refreshIfOperationStale = useCallback(
    async (started: CharacterOperationContext): Promise<boolean> => {
      if (operationIsCurrent(started)) {
        return false;
      }
      try {
        await projectStateChangedRef.current();
      } catch {
        // Reload still gives the current Source a chance to recover.
      }
      await reload();
      return true;
    },
    [operationIsCurrent, reload],
  );

  const generate = useCallback(async () => {
    if (selectedSource === null || running || mutating) {
      return;
    }
    const operationContext = currentOperationContext(
      ++operationRequestRef.current,
    );
    setRunning(true);
    setProblemCode(null);
    setInvalidation(null);
    try {
      const result = await window.staticComic.runCharacterDesigns({
        sourceId: selectedSource.id,
        expectedSourceSha256: selectedSource.sha256,
      });
      if (
        (await refreshIfOperationStale(operationContext)) ||
        !operationIsCurrent(operationContext)
      ) {
        return;
      }
      if (!result.ok) {
        setProblemCode(result.problem.code);
        return;
      }
      presentSnapshot(result.value);
      await refreshProject();
    } catch {
      if (
        !(await refreshIfOperationStale(operationContext)) &&
        operationIsCurrent(operationContext)
      ) {
        setProblemCode("character_designs.run_failed");
      }
    } finally {
      setRunning(false);
    }
  }, [
    currentOperationContext,
    mutating,
    presentSnapshot,
    operationIsCurrent,
    refreshIfOperationStale,
    refreshProject,
    running,
    selectedSource,
  ]);

  const createManual = useCallback(
    async (draft: ManualCharacterDesignDraft) => {
      if (
        selectedSource === null ||
        visibleSnapshot?.status !== "empty" ||
        running ||
        mutating
      ) {
        return;
      }
      const operationContext = currentOperationContext(
        ++operationRequestRef.current,
      );
      setMutating(true);
      setProblemCode(null);
      setInvalidation(null);
      try {
        const result = await createManualCharacterDesign(window.staticComic, {
          sourceId: selectedSource.id,
          draft,
        });
        if (
          (await refreshIfOperationStale(operationContext)) ||
          !operationIsCurrent(operationContext)
        ) {
          return;
        }
        if (!result.ok) {
          setProblemCode(result.problem.code);
          return;
        }
        presentSnapshot(result.value.snapshot);
        setInvalidation(result.value.invalidation);
        await refreshProject();
      } catch {
        if (
          !(await refreshIfOperationStale(operationContext)) &&
          operationIsCurrent(operationContext)
        ) {
          setProblemCode("character_designs.manual_create_failed");
        }
      } finally {
        setMutating(false);
      }
    },
    [
      currentOperationContext,
      mutating,
      operationIsCurrent,
      presentSnapshot,
      refreshIfOperationStale,
      refreshProject,
      running,
      selectedSource,
      visibleSnapshot?.status,
    ],
  );

  const change = useCallback(
    async (catalogChange: CharacterDesignCatalogChange) => {
      const catalog = visibleSnapshot?.catalog;
      if (
        catalog === null ||
        catalog === undefined ||
        catalog.sourceId !== workspaceContextRef.current.sourceId ||
        running ||
        mutating
      ) {
        return;
      }
      const operationContext = currentOperationContext(
        ++operationRequestRef.current,
      );
      setMutating(true);
      setProblemCode(null);
      try {
        const result = await commitCharacterDesignChange(window.staticComic, {
          sourceId: catalog.sourceId,
          expectedCatalogRevision: catalog.revision,
          change: catalogChange,
        });
        if (
          (await refreshIfOperationStale(operationContext)) ||
          !operationIsCurrent(operationContext)
        ) {
          return;
        }
        if (!result.ok) {
          setProblemCode(result.problem.code);
          return;
        }
        presentSnapshot(result.value.snapshot);
        setInvalidation(result.value.invalidation);
        await refreshProject();
      } catch {
        if (
          !(await refreshIfOperationStale(operationContext)) &&
          operationIsCurrent(operationContext)
        ) {
          setProblemCode("character_designs.change_failed");
        }
      } finally {
        setMutating(false);
      }
    },
    [
      currentOperationContext,
      mutating,
      operationIsCurrent,
      presentSnapshot,
      refreshIfOperationStale,
      refreshProject,
      running,
      visibleSnapshot?.catalog,
    ],
  );

  const importReference = useCallback(
    async (characterDesignId: string) => {
      const catalog = visibleSnapshot?.catalog;
      if (
        catalog === null ||
        catalog === undefined ||
        catalog.sourceId !== workspaceContextRef.current.sourceId ||
        running ||
        mutating
      ) {
        return;
      }
      const operationContext = currentOperationContext(
        ++operationRequestRef.current,
      );
      setMutating(true);
      setProblemCode(null);
      try {
        const result = await importCharacterReference(window.staticComic, {
          sourceId: catalog.sourceId,
          characterDesignId,
          expectedCatalogRevision: catalog.revision,
        });
        if (
          (await refreshIfOperationStale(operationContext)) ||
          !operationIsCurrent(operationContext)
        ) {
          return;
        }
        if (!result.ok) {
          setProblemCode(result.problem.code);
          return;
        }
        if (result.value !== null) {
          presentSnapshot(result.value.snapshot);
          setInvalidation(result.value.invalidation);
          await refreshProject();
        }
      } catch {
        if (
          !(await refreshIfOperationStale(operationContext)) &&
          operationIsCurrent(operationContext)
        ) {
          setProblemCode("character_reference.import_failed");
        }
      } finally {
        setMutating(false);
      }
    },
    [
      currentOperationContext,
      mutating,
      operationIsCurrent,
      presentSnapshot,
      refreshIfOperationStale,
      refreshProject,
      running,
      visibleSnapshot?.catalog,
    ],
  );

  const runReferenceGeneration = useCallback(
    async (
      characterDesignId: string,
      action: "generate" | "continue" | "abandon",
    ) => {
      const catalog = visibleSnapshot?.catalog;
      if (
        catalog === null ||
        catalog === undefined ||
        catalog.sourceId !== workspaceContextRef.current.sourceId ||
        running ||
        mutating
      ) {
        return;
      }
      const operationContext = currentOperationContext(
        ++operationRequestRef.current,
      );
      setMutating(true);
      setProblemCode(null);
      setInvalidation(null);
      try {
        const request = {
          sourceId: catalog.sourceId,
          characterDesignId,
          expectedCatalogRevision: catalog.revision,
        };
        const result =
          action === "generate"
            ? await generateCharacterReference(window.staticComic, request)
            : action === "continue"
              ? await continueCharacterReference(window.staticComic, request)
              : await abandonCharacterReference(window.staticComic, request);
        if (
          (await refreshIfOperationStale(operationContext)) ||
          !operationIsCurrent(operationContext)
        ) {
          return;
        }
        if (!result.ok) {
          setProblemCode(result.problem.code);
          return;
        }
        presentSnapshot(result.value);
        await refreshProject();
      } catch {
        if (
          !(await refreshIfOperationStale(operationContext)) &&
          operationIsCurrent(operationContext)
        ) {
          setProblemCode(
            action === "generate"
              ? "character_reference.generate_failed"
              : action === "continue"
                ? "character_reference.continue_failed"
                : "character_reference.abandon_failed",
          );
        }
      } finally {
        setMutating(false);
      }
    },
    [
      currentOperationContext,
      mutating,
      operationIsCurrent,
      presentSnapshot,
      refreshIfOperationStale,
      refreshProject,
      running,
      visibleSnapshot?.catalog,
    ],
  );

  const generateReference = useCallback(
    (characterDesignId: string) =>
      runReferenceGeneration(characterDesignId, "generate"),
    [runReferenceGeneration],
  );

  const continueReference = useCallback(
    (characterDesignId: string) =>
      runReferenceGeneration(characterDesignId, "continue"),
    [runReferenceGeneration],
  );

  const abandonReference = useCallback(
    (characterDesignId: string) =>
      runReferenceGeneration(characterDesignId, "abandon"),
    [runReferenceGeneration],
  );

  return {
    snapshot: visibleSnapshot,
    loading,
    running,
    mutating,
    problemCode,
    invalidation,
    selectedIdentity,
    referencePreviews,
    reload,
    generate,
    createManual,
    change,
    importReference,
    generateReference,
    continueReference,
    abandonReference,
    retryReferencePreviews: () =>
      setPreviewRetryRevision((current) => current + 1),
    selectIdentity: setSelectedIdentity,
  };
}
