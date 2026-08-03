import { createHash, randomUUID } from "node:crypto";

import type {
  BatchAgentRunRequest,
  BatchAgentRunResult,
  BatchAgentRunner,
  BatchAgentRuntimeIdentity,
} from "../agents/batch-agent-runner";
import {
  buildBatchAgentPrompt,
  serializeBatchAgentTask,
} from "../agents/batch-agent-task";
import type {
  CharacterDesignInputHashes,
  PreparedCharacterDesignInput,
  ProjectStore,
} from "../project-store/project-store";
import type {
  AgentRunDocument,
  AgentRunProblem,
  AgentRunUsage,
} from "../shared/agent-run-contract";
import {
  assertValidCharacterDesignCatalog,
  assertValidCharacterDesignerOutput,
  CHARACTER_DESIGNER_OUTPUT_SCHEMA_ID,
  CharacterDesignContractProblem,
  CHARACTER_DESIGN_LIMITS,
  characterDesignCatalogStatus,
  createCharacterDesignCatalog,
  hydrateCharacterDesignerCanonicalFields,
  type CharacterDesign,
  type CharacterDesignCatalogDocument,
  type CharacterDesignsSnapshot,
  type ManualCharacterDesignDraft,
  type Protagonist,
  type ProtagonistState,
  type TextIdentity,
} from "../shared/character-design-contract";
import { extractScriptStructure } from "../shared/script-analysis-contract";
import { ProductionProblem } from "../engine/production-engine";
import {
  EmptyCharacterDesignInvalidationAdapter,
  type CharacterDesignInvalidationAdapter,
} from "./character-design-invalidation-adapter";
import type {
  CharacterDesignCatalogChange,
  CharacterIdentityInvalidationImpact,
} from "../shared/character-design-contract";
import type { CharacterReferenceGenerationProjection } from "../shared/character-reference-generation-contract";

const contractId = "character-designs/v1";
const contractSha256 = sha256Text(contractId);
const manualCharacterDesignContractId = "character-designs/manual/v1";
const manualCharacterDesignContractSha256 = sha256Text(
  manualCharacterDesignContractId,
);
const manualCharacterDesignProfileSha256 = sha256Text(
  "character-designs/manual/profile/v1",
);
const manualCharacterDesignSchemaSha256 = sha256Text(
  "character-designs/manual/schema/v1",
);
const manualCharacterDesignRuntimeSha256 = sha256Text(
  "character-designs/manual/runtime/v1",
);

export interface CharacterDesignRunInput {
  sourceId: string;
  expectedSourceSha256: string;
}

export interface CreateManualCharacterDesignInput {
  sourceId: string;
  expectedProjectRevision: string;
  draft: ManualCharacterDesignDraft;
}

export interface ImportLibraryCharacterDesignInput extends CreateManualCharacterDesignInput {
  expectedCatalogRevision: number | null;
  libraryEntryId: string;
}

export class CharacterDesignCoordinator {
  constructor(
    private readonly projectStore: ProjectStore,
    private readonly agentRunner: BatchAgentRunner | undefined,
    private readonly emit: (type: string, sourceId: string) => void = () => {},
    private readonly invalidationAdapter: CharacterDesignInvalidationAdapter = new EmptyCharacterDesignInvalidationAdapter(),
    private readonly referenceGenerationInspector: (
      sourceId: string,
      catalog: CharacterDesignCatalogDocument | null,
    ) => Promise<CharacterReferenceGenerationProjection[]> = async () => [],
  ) {}

  async inspect(sourceId: string): Promise<CharacterDesignsSnapshot> {
    const catalog =
      await this.projectStore.readCharacterDesignCatalog(sourceId);
    const dag =
      await this.projectStore.inspectCharacterDesignDagState(sourceId);
    const status =
      dag.status === "running"
        ? "running"
        : dag.status === "failed" || dag.status === "cancelled"
          ? "failed"
          : dag.status === "stale"
            ? "stale"
            : catalog === null
              ? "empty"
              : characterDesignCatalogStatus(catalog);
    const referenceGenerations = await this.referenceGenerationInspector(
      sourceId,
      catalog,
    );
    return {
      sourceId,
      status,
      catalog,
      problem: dag.problem,
      ...(referenceGenerations.length === 0 ? {} : { referenceGenerations }),
    };
  }

  async run(input: CharacterDesignRunInput): Promise<void> {
    if (this.agentRunner === undefined) {
      throw new ProductionProblem(
        "agent.batch_unavailable",
        "No batch Agent runner is available.",
        { retryable: true },
      );
    }
    const prepared = await this.projectStore.prepareCharacterDesignInput(
      input.sourceId,
      input.expectedSourceSha256,
    );
    const openProject = this.projectStore.inspect();
    const profileId = openProject.manifest.agentProfileRefs.characterDesigner;
    const projectIdentity = await this.projectStore.inspectRuntimeIdentity();
    const resolveRequest = {
      profileId,
      projectPath: openProject.packagePath,
      expectedProjectIdentity: projectIdentity,
    };
    this.emit("character_designs.started", prepared.source.id);
    let activeRun: { id: string; startedAt: string } | null = null;
    let terminalAuditAttempted = false;
    let usage: AgentRunUsage | undefined;
    let dagInputHashes: CharacterDesignInputHashes | null = null;
    let dagRunStarted = false;
    try {
      const initialRuntime = await this.agentRunner.resolve(resolveRequest);
      const executionProfile =
        await this.projectStore.inspectCharacterDesignerExecutionProfile();
      const runtime = await this.agentRunner.resolve(resolveRequest);
      if (!sameRuntime(initialRuntime, runtime)) {
        throw new ProductionProblem(
          "agent.batch_configuration_changed",
          "The Agent configuration changed while Character Designs were prepared.",
          { retryable: true },
        );
      }
      const cacheKey = characterDesignCacheKey({
        sourceSha256: prepared.source.sha256,
        analysisSha256: prepared.analysisSha256,
        profileSha256: executionProfile.profileSha256,
        outputSchemaSha256: executionProfile.outputSchemaSha256,
        runtime,
      });
      dagInputHashes = {
        source_sha256: prepared.source.sha256,
        analysis_sha256: prepared.analysisSha256,
        agent_profile_sha256: executionProfile.profileSha256,
        output_schema_sha256: executionProfile.outputSchemaSha256,
        runtime_execution_fingerprint: runtime.executionFingerprint,
        contract_version: contractSha256,
      };
      const previousAttempt = await this.projectStore.findAgentRunRetry({
        sourceId: prepared.source.id,
        profileId,
        cacheFingerprint: cacheKey,
      });
      let stored: CharacterDesignCatalogDocument | null = null;
      try {
        stored = await this.projectStore.readCharacterDesignCatalog(
          prepared.source.id,
        );
      } catch (error) {
        if (
          !(error instanceof ProductionProblem) ||
          error.code !== "character_designs.invalid"
        ) {
          throw error;
        }
      }
      const previousAgentOutput =
        previousAttempt?.status === "succeeded"
          ? await this.projectStore.readCharacterDesignerAgentOutput(
              previousAttempt,
            )
          : null;
      const activeCatalogReference = openProject.manifest.sources.find(
        ({ id }) => id === prepared.source.id,
      );
      if (
        stored !== null &&
        previousAttempt?.status === "succeeded" &&
        previousAgentOutput !== null &&
        previousAttempt.id === stored.agentRunId &&
        activeCatalogReference?.characterDesignsPath !== undefined &&
        activeCatalogReference.characterDesignsSha256 !== undefined
      ) {
        assertValidCharacterDesignCatalog(stored, {
          projectId: prepared.projectId,
          sourceId: prepared.source.id,
          sourceSha256: prepared.source.sha256,
          analysisSha256: prepared.analysisSha256,
        });
        await this.projectStore.markCharacterDesignsSucceeded(
          prepared.source.id,
          dagInputHashes,
          {
            relativePath: activeCatalogReference.characterDesignsPath,
            sha256: activeCatalogReference.characterDesignsSha256,
          },
        );
        this.emit("character_designs.cache_reused", prepared.source.id);
        this.emit("character_designs.completed", prepared.source.id);
        return;
      }

      const runId = `agent_run_${randomUUID()}`;
      const structure = extractScriptStructure(prepared.sourceText);
      const runRequest: BatchAgentRunRequest = {
        ...resolveRequest,
        runId,
        expectedOutputSchemaSha256: executionProfile.outputSchemaSha256,
        expectedRuntimeIdentity: runtime,
        source: prepared.source,
        sourceText: prepared.sourceText,
        structure,
        taskContext: {
          kind: "character_design",
          analysisSha256: prepared.analysisSha256,
          scriptAnalysis: prepared.analysis,
        },
      };
      const attempt = (previousAttempt?.attempt ?? 0) + 1;
      if (attempt > 10_000) {
        throw new ProductionProblem(
          "agent.retry_limit_exceeded",
          "The Agent Run retry limit was reached.",
          { retryable: false },
        );
      }
      const promptSha256 = sha256Text(
        buildBatchAgentPrompt(
          executionProfile.profile.promptTemplate,
          executionProfile.profile.skills,
        ),
      );
      const observedStartedAt = new Date().toISOString();
      const startedAt =
        previousAttempt?.finishedAt !== undefined &&
        Date.parse(observedStartedAt) < Date.parse(previousAttempt.finishedAt)
          ? previousAttempt.finishedAt
          : observedStartedAt;
      const running: AgentRunDocument = {
        schemaVersion: 2,
        id: runId,
        projectId: prepared.projectId,
        sourceId: prepared.source.id,
        ...(previousAttempt === null
          ? {}
          : { retryOfRunId: previousAttempt.id }),
        profileId,
        role: "character_designer",
        attempt,
        status: "running",
        startedAt,
        profileSha256: executionProfile.profileSha256,
        outputSchemaSha256: executionProfile.outputSchemaSha256,
        promptSha256,
        runner: {
          kind: runtime.kind,
          installationId: runtime.installationId,
          version: runtime.version,
          adapterVersion: runtime.adapterVersion,
          executionFingerprint: runtime.executionFingerprint,
          argumentsRedacted: [],
        },
        model: runtime.model,
        ...(executionProfile.profile.model.reasoningEffort === undefined
          ? {}
          : {
              reasoningEffort: executionProfile.profile.model.reasoningEffort,
            }),
        skills: executionProfile.profile.skills.map(({ id, sha256 }) => ({
          id,
          sha256,
        })),
        inputHashes: {
          source: prepared.source.sha256,
          analysis: prepared.analysisSha256,
          structure: sha256Text(JSON.stringify(structure)),
          task: sha256Text(serializeBatchAgentTask(runRequest)),
          profile: executionProfile.profileSha256,
          outputSchema: executionProfile.outputSchemaSha256,
          prompt: promptSha256,
          runtime: runtime.executionFingerprint,
          cache: cacheKey,
          contract: contractSha256,
        },
        eventsPath: `agents/runs/${runId}.events.jsonl`,
        secretSlotIds: [...executionProfile.profile.secretSlotIds],
      };
      await this.projectStore.beginAgentRun(running);
      activeRun = { id: runId, startedAt };
      await this.projectStore.markCharacterDesignsRunning(
        prepared.source.id,
        dagInputHashes,
      );
      dagRunStarted = true;
      const result = await this.agentRunner.run(runRequest);
      usage = sanitizeUsage(result.usage);
      const output = assertValidCharacterDesignerOutput(
        hydrateCharacterDesignerCanonicalFields(result.structuredOutput, {
          sourceId: prepared.source.id,
          sourceSha256: prepared.source.sha256,
          analysisSha256: prepared.analysisSha256,
          agentRunId: runId,
          structure,
        }),
        {
          sourceId: prepared.source.id,
          sourceSha256: prepared.source.sha256,
          analysisSha256: prepared.analysisSha256,
          agentRunId: runId,
          sourceTextLength: prepared.sourceText.length,
        },
      );
      const agentOutputArtifact =
        await this.projectStore.persistCharacterDesignerOutput(output, runId);
      const generatedCatalog = createCharacterDesignCatalog(
        output,
        prepared.projectId,
      );
      const catalog =
        stored === null
          ? generatedCatalog
          : mergeUserOwnedCharacterCatalog(stored, generatedCatalog);
      assertValidCharacterDesignCatalog(catalog, {
        projectId: prepared.projectId,
        sourceId: prepared.source.id,
        sourceSha256: prepared.source.sha256,
        analysisSha256: prepared.analysisSha256,
      });
      const artifact =
        await this.projectStore.persistCharacterDesignCatalog(catalog);
      terminalAuditAttempted = true;
      await this.projectStore.finishAgentRun(runId, {
        status: "succeeded",
        finishedAt: terminalTimestamp(startedAt),
        output: {
          ...agentOutputArtifact,
          schemaId: CHARACTER_DESIGNER_OUTPUT_SCHEMA_ID,
          valid: true,
        },
        ...(usage === undefined ? {} : { usage }),
      });
      await this.projectStore.markCharacterDesignsSucceeded(
        prepared.source.id,
        dagInputHashes,
        artifact,
      );
      this.emit("character_designs.completed", prepared.source.id);
    } catch (error) {
      const problem = asCharacterDesignProblem(error);
      if (activeRun !== null && !terminalAuditAttempted) {
        terminalAuditAttempted = true;
        try {
          await this.projectStore.finishAgentRun(activeRun.id, {
            status:
              problem.code === "agent.batch_cancelled" ? "cancelled" : "failed",
            finishedAt: terminalTimestamp(activeRun.startedAt),
            problem: agentRunProblem(problem),
            ...(problem.code === "agent.batch_cancelled" || usage === undefined
              ? {}
              : { usage }),
          });
        } catch (auditError) {
          throw asCharacterDesignProblem(auditError);
        }
      }
      if (dagRunStarted) {
        try {
          await this.projectStore.markCharacterDesignsFailed(
            prepared.source.id,
            agentRunProblem(problem),
          );
        } catch (dagError) {
          throw asCharacterDesignProblem(dagError);
        }
      }
      this.emit("character_designs.failed", prepared.source.id);
      throw problem;
    }
  }

  async createManual(
    input: CreateManualCharacterDesignInput,
  ): Promise<CharacterIdentityInvalidationImpact> {
    const openProject = this.projectStore.inspect();
    if (openProject.revision !== input.expectedProjectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed before a manual Character Design could be created.",
      );
    }
    const source = openProject.manifest.sources.find(
      ({ id }) => id === input.sourceId,
    );
    if (source === undefined) {
      throw new ProductionProblem(
        "source.not_found",
        "The selected Source Script is unavailable for Character Designs.",
      );
    }
    const prepared = await this.projectStore.prepareCharacterDesignInput(
      input.sourceId,
      source.sha256,
    );
    if (
      (await this.projectStore.readCharacterDesignCatalog(
        prepared.source.id,
      )) !== null
    ) {
      throw new ProductionProblem(
        "character_designs.already_exists",
        "A Character Design catalog already exists for this Source Script.",
        { retryable: false },
      );
    }

    const catalog = createManualCharacterDesignCatalog(prepared, input.draft);
    assertValidCharacterDesignCatalog(catalog, {
      projectId: prepared.projectId,
      sourceId: prepared.source.id,
      sourceSha256: prepared.source.sha256,
      analysisSha256: prepared.analysisSha256,
    });
    const artifact = await this.projectStore.persistCharacterDesignCatalog(
      catalog,
      input.expectedProjectRevision,
    );
    await this.projectStore.markCharacterDesignsSucceeded(
      prepared.source.id,
      manualCharacterDesignInputHashes(prepared),
      artifact,
    );
    this.emit("character_designs.manually_created", prepared.source.id);
    return emptyInvalidation();
  }

  async importLibrary(
    input: ImportLibraryCharacterDesignInput,
  ): Promise<CharacterIdentityInvalidationImpact> {
    assertCharacterLibraryEntryId(input.libraryEntryId);
    const openProject = this.projectStore.inspect();
    if (openProject.revision !== input.expectedProjectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed before a Character Library entry could be imported.",
      );
    }
    const source = openProject.manifest.sources.find(
      ({ id }) => id === input.sourceId,
    );
    if (source === undefined) {
      throw new ProductionProblem(
        "source.not_found",
        "The selected Source Script is unavailable for Character Library import.",
      );
    }
    const prepared = await this.projectStore.prepareCharacterDesignInput(
      input.sourceId,
      source.sha256,
    );
    const current = await this.projectStore.readCharacterDesignCatalog(
      prepared.source.id,
    );
    if (current === null) {
      if (input.expectedCatalogRevision !== null) {
        throw new ProductionProblem(
          "character_designs.revision_stale",
          "Character Designs changed before the Character Library entry could be imported.",
        );
      }
      const catalog = createManualCharacterDesignCatalog(
        prepared,
        input.draft,
        input.libraryEntryId,
      );
      assertValidCharacterDesignCatalog(catalog, {
        projectId: prepared.projectId,
        sourceId: prepared.source.id,
        sourceSha256: prepared.source.sha256,
        analysisSha256: prepared.analysisSha256,
      });
      const artifact = await this.projectStore.persistCharacterDesignCatalog(
        catalog,
        input.expectedProjectRevision,
      );
      await this.projectStore.markCharacterDesignsSucceeded(
        prepared.source.id,
        manualCharacterDesignInputHashes(prepared),
        artifact,
      );
      this.emit("character_designs.library_imported", prepared.source.id);
      return emptyInvalidation();
    }
    if (input.expectedCatalogRevision !== current.revision) {
      throw new ProductionProblem(
        "character_designs.revision_stale",
        "Character Designs changed before the Character Library entry could be imported.",
      );
    }
    if (
      current.characterDesigns.some(
        ({ libraryEntryId }) => libraryEntryId === input.libraryEntryId,
      )
    ) {
      return emptyInvalidation();
    }
    if (current.protagonists.length >= CHARACTER_DESIGN_LIMITS.protagonists) {
      throw new ProductionProblem(
        "character_designs.resource_limit",
        "The Project already has the maximum number of Character Library protagonists.",
        { retryable: false },
      );
    }
    const addition = createManualCharacterDesignCatalog(
      prepared,
      input.draft,
      input.libraryEntryId,
    );
    const catalog = structuredClone(current);
    catalog.revision += 1;
    catalog.protagonists.push(addition.protagonists[0]!);
    catalog.characterDesigns.push(addition.characterDesigns[0]!);
    assertValidCharacterDesignCatalog(catalog, {
      projectId: prepared.projectId,
      sourceId: prepared.source.id,
      sourceSha256: prepared.source.sha256,
      analysisSha256: prepared.analysisSha256,
    });
    const artifact = await this.projectStore.persistCharacterDesignCatalog(
      catalog,
      input.expectedProjectRevision,
    );
    await this.projectStore.refreshCharacterDesignArtifact(
      prepared.source.id,
      artifact,
    );
    this.emit("character_designs.library_imported", prepared.source.id);
    return emptyInvalidation();
  }

  async change(input: {
    sourceId: string;
    expectedProjectRevision: string;
    expectedCatalogRevision: number;
    change: CharacterDesignCatalogChange;
  }): Promise<CharacterIdentityInvalidationImpact> {
    const dependencies = await this.invalidationAdapter.dependencies(
      input.sourceId,
    );
    const result = await this.projectStore.updateCharacterDesignCatalog(
      input,
      dependencies,
      async (impact) => {
        if (hasInvalidation(impact)) {
          await this.invalidationAdapter.invalidate(impact);
        }
      },
    );
    this.emit("character_designs.changed", input.sourceId);
    return result.invalidation;
  }

  async importReference(input: {
    sourceId: string;
    characterDesignId: string;
    sourcePath: string;
    expectedProjectRevision: string;
    expectedCatalogRevision: number;
  }): Promise<CharacterIdentityInvalidationImpact> {
    const dependencies = await this.invalidationAdapter.dependencies(
      input.sourceId,
    );
    const result = await this.projectStore.importCharacterReference(
      input,
      dependencies,
      async (impact) => {
        if (hasInvalidation(impact)) {
          await this.invalidationAdapter.invalidate(impact);
        }
      },
    );
    this.emit("character_designs.reference_imported", input.sourceId);
    return result.invalidation;
  }
}

function createManualCharacterDesignCatalog(
  prepared: PreparedCharacterDesignInput,
  draft: ManualCharacterDesignDraft,
  libraryEntryId?: string,
): CharacterDesignCatalogDocument {
  const protagonistId = `character_${randomUUID()}`;
  const stateId = `character_state_${randomUUID()}`;
  const designId = `character_design_${randomUUID()}`;
  return {
    schemaVersion: 1,
    projectId: prepared.projectId,
    sourceId: prepared.source.id,
    sourceSha256: prepared.source.sha256,
    analysisSha256: prepared.analysisSha256,
    revision: 1,
    protagonists: [
      {
        id: protagonistId,
        name: draft.name,
        aliases: [],
        states: [
          {
            id: stateId,
            label: draft.stateLabel,
            triggerDescription: draft.triggerDescription,
            ...(draft.ageDescription === undefined
              ? {}
              : { ageDescription: draft.ageDescription }),
            ...(draft.clothingDescription === undefined
              ? {}
              : { clothingDescription: draft.clothingDescription }),
            ...(draft.formDescription === undefined
              ? {}
              : { formDescription: draft.formDescription }),
            characterDesignId: designId,
          },
        ],
      },
    ],
    characterDesigns: [
      {
        id: designId,
        stateId,
        ...(libraryEntryId === undefined ? {} : { libraryEntryId }),
        identityPrompt: draft.identityPrompt,
        ...(draft.referencePrompt === undefined
          ? {}
          : { referencePrompt: draft.referencePrompt }),
        ...(draft.negativePrompt === undefined
          ? {}
          : { negativePrompt: draft.negativePrompt }),
        localReferences: [],
        approvalStatus: "unapproved",
        userEdited: true,
      },
    ],
    textIdentities: [],
  };
}

function assertCharacterLibraryEntryId(value: string): void {
  if (
    !/^character_library_entry_[A-Za-z0-9][A-Za-z0-9._-]{0,92}$/u.test(value)
  ) {
    throw new ProductionProblem(
      "character_designs.change_invalid",
      "The Character Library entry is unavailable.",
      { retryable: false },
    );
  }
}

function mergeUserOwnedCharacterCatalog(
  previous: CharacterDesignCatalogDocument,
  generated: CharacterDesignCatalogDocument,
): CharacterDesignCatalogDocument {
  if (
    !Number.isSafeInteger(previous.revision) ||
    previous.revision >= Number.MAX_SAFE_INTEGER
  ) {
    throw characterCatalogMergeConflict();
  }
  const merged = structuredClone(generated);
  merged.revision = previous.revision + 1;

  const previousDesigns = new Map(
    previous.characterDesigns.map((design) => [design.id, design]),
  );
  const previousStates = new Map(
    previous.protagonists.flatMap((protagonist) =>
      protagonist.states.map(
        (state) => [state.id, { protagonist, state }] as const,
      ),
    ),
  );
  const mergedStates = new Map(
    merged.protagonists.flatMap((protagonist) =>
      protagonist.states.map(
        (state) => [state.id, { protagonist, state }] as const,
      ),
    ),
  );
  const mergedDesignIds = new Set(merged.characterDesigns.map(({ id }) => id));
  for (const previousProtagonist of previous.protagonists) {
    const protagonist = merged.protagonists.find(
      ({ id }) => id === previousProtagonist.id,
    );
    for (const state of previousProtagonist.states) {
      const design = previousDesigns.get(state.characterDesignId);
      if (design === undefined || !characterDesignHasUserAuthority(design)) {
        continue;
      }
      const matchedState = mergedStates.get(state.id);
      if (matchedState !== undefined) {
        if (
          matchedState.protagonist.id !== previousProtagonist.id ||
          matchedState.state.characterDesignId !== design.id
        ) {
          throw characterCatalogMergeConflict();
        }
        continue;
      }
      if (protagonist === undefined || mergedDesignIds.has(design.id)) {
        throw characterCatalogMergeConflict();
      }
      protagonist.states.push(structuredClone(state));
      merged.characterDesigns.push(structuredClone(design));
      mergedStates.set(state.id, {
        protagonist,
        state: protagonist.states.at(-1)!,
      });
      mergedDesignIds.add(design.id);
    }
  }

  for (const design of merged.characterDesigns) {
    const prior = previousDesigns.get(design.id);
    if (prior === undefined) {
      continue;
    }
    if (
      characterDesignHasUserAuthority(prior) &&
      design.stateId !== prior.stateId
    ) {
      throw characterCatalogMergeConflict();
    }
    preserveCharacterDesignAuthority(
      design,
      prior,
      sameCharacterDesignApprovalSubject(
        design,
        prior,
        mergedStates.get(design.stateId),
        previousStates.get(prior.stateId),
      ),
    );
  }

  const previousTextIdentities = new Map(
    previous.textIdentities.map((identity) => [identity.id, identity]),
  );
  const mergedTextIdentities = new Map(
    merged.textIdentities.map((identity) => [identity.id, identity]),
  );
  for (const identity of previous.textIdentities) {
    if (!textIdentityHasUserAuthority(identity)) {
      continue;
    }
    const matched = mergedTextIdentities.get(identity.id);
    if (matched === undefined || matched.kind !== identity.kind) {
      throw characterCatalogMergeConflict();
    }
  }
  for (const identity of merged.textIdentities) {
    const prior = previousTextIdentities.get(identity.id);
    if (prior === undefined) {
      continue;
    }
    preserveTextIdentityAuthority(identity, prior);
  }
  return merged;
}

function preserveCharacterDesignAuthority(
  target: CharacterDesign,
  previous: CharacterDesign,
  sameApprovalSubject: boolean,
): void {
  const generatedContentWasApproved =
    previous.approvalStatus === "approved" && sameApprovalSubject;
  target.userEdited = previous.userEdited;
  target.localReferences = structuredClone(previous.localReferences);
  if (previous.selectedLocalReferenceId === undefined) {
    delete target.selectedLocalReferenceId;
  } else {
    target.selectedLocalReferenceId = previous.selectedLocalReferenceId;
  }
  if (!previous.userEdited) {
    target.approvalStatus = generatedContentWasApproved
      ? "approved"
      : "unapproved";
    return;
  }
  target.identityPrompt = previous.identityPrompt;
  if (previous.negativePrompt === undefined) {
    delete target.negativePrompt;
  } else {
    target.negativePrompt = previous.negativePrompt;
  }
  target.approvalStatus = previous.approvalStatus;
}

function preserveTextIdentityAuthority(
  target: TextIdentity,
  previous: TextIdentity,
): void {
  const generatedContentWasApproved =
    previous.approvalStatus === "approved" &&
    sameTextIdentityContent(target, previous);
  target.userEdited = previous.userEdited;
  if (!previous.userEdited) {
    target.approvalStatus = generatedContentWasApproved
      ? "approved"
      : "unapproved";
    return;
  }
  target.description = previous.description;
  if (previous.negativeDescription === undefined) {
    delete target.negativeDescription;
  } else {
    target.negativeDescription = previous.negativeDescription;
  }
  target.approvalStatus = previous.approvalStatus;
}

function sameCharacterDesignContent(
  left: CharacterDesign,
  right: CharacterDesign,
): boolean {
  return (
    left.identityPrompt === right.identityPrompt &&
    left.negativePrompt === right.negativePrompt
  );
}

function sameCharacterDesignApprovalSubject(
  generatedDesign: CharacterDesign,
  previousDesign: CharacterDesign,
  generatedLocation:
    { protagonist: Protagonist; state: ProtagonistState } | undefined,
  previousLocation:
    { protagonist: Protagonist; state: ProtagonistState } | undefined,
): boolean {
  return (
    generatedLocation !== undefined &&
    previousLocation !== undefined &&
    sameCharacterDesignContent(generatedDesign, previousDesign) &&
    generatedLocation.protagonist.name === previousLocation.protagonist.name &&
    sameStrings(
      generatedLocation.protagonist.aliases,
      previousLocation.protagonist.aliases,
    ) &&
    sameProtagonistState(generatedLocation.state, previousLocation.state)
  );
}

function sameProtagonistState(
  left: ProtagonistState,
  right: ProtagonistState,
): boolean {
  return (
    left.id === right.id &&
    left.label === right.label &&
    left.triggerDescription === right.triggerDescription &&
    left.ageDescription === right.ageDescription &&
    left.clothingDescription === right.clothingDescription &&
    left.formDescription === right.formDescription &&
    left.characterDesignId === right.characterDesignId
  );
}

function sameTextIdentityContent(
  left: TextIdentity,
  right: TextIdentity,
): boolean {
  return (
    left.kind === right.kind &&
    left.name === right.name &&
    sameStrings(left.aliases, right.aliases) &&
    left.description === right.description &&
    left.negativeDescription === right.negativeDescription
  );
}

function sameStrings(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function characterDesignHasUserAuthority(design: CharacterDesign): boolean {
  return (
    design.userEdited ||
    design.approvalStatus === "approved" ||
    design.localReferences.length > 0
  );
}

function textIdentityHasUserAuthority(identity: TextIdentity): boolean {
  return identity.userEdited || identity.approvalStatus === "approved";
}

function characterCatalogMergeConflict(): ProductionProblem {
  return new ProductionProblem(
    "character_designs.merge_conflict",
    "The regenerated Character Designs conflict with user-owned identities.",
    { retryable: false },
  );
}

function characterDesignCacheKey(input: {
  sourceSha256: string;
  analysisSha256: string;
  profileSha256: string;
  outputSchemaSha256: string;
  runtime: BatchAgentRuntimeIdentity;
}): string {
  return sha256Text(JSON.stringify({ contract: contractId, ...input }));
}

function sameRuntime(
  left: BatchAgentRuntimeIdentity,
  right: BatchAgentRuntimeIdentity,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function sanitizeUsage(
  value: BatchAgentRunResult["usage"],
): AgentRunUsage | undefined {
  if (value === undefined) {
    return undefined;
  }
  const tokens: AgentRunUsage = {};
  for (const key of [
    "inputTokens",
    "cachedInputTokens",
    "outputTokens",
  ] as const) {
    const count = value[key];
    if (Number.isSafeInteger(count) && (count as number) >= 0) {
      tokens[key] = count as number;
    }
  }
  if (
    typeof value.providerCost === "number" &&
    Number.isFinite(value.providerCost) &&
    value.providerCost >= 0 &&
    typeof value.currency === "string" &&
    /^[A-Z]{3}$/u.test(value.currency)
  ) {
    return {
      ...tokens,
      providerCost: value.providerCost,
      currency: value.currency,
    };
  }
  return Object.keys(tokens).length === 0 ? undefined : tokens;
}

function asCharacterDesignProblem(error: unknown): ProductionProblem {
  if (error instanceof ProductionProblem) {
    return error;
  }
  if (error instanceof CharacterDesignContractProblem) {
    return new ProductionProblem(
      error.code,
      "The Agent result did not match the Character Design contract.",
      {
        cause: error,
        retryable: !error.code.endsWith("resource_limit"),
      },
    );
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    error.code.startsWith("agent.")
  ) {
    return new ProductionProblem(
      error.code,
      "The configured Agent could not complete Character Designs.",
      {
        cause: error,
        retryable:
          "retryable" in error && typeof error.retryable === "boolean"
            ? error.retryable
            : true,
      },
    );
  }
  return new ProductionProblem(
    "character_designs.failed",
    "Character Designs could not be completed.",
    { cause: error, retryable: true },
  );
}

function agentRunProblem(problem: ProductionProblem): AgentRunProblem {
  return {
    code: /^[a-z][a-z0-9_.-]{0,127}$/u.test(problem.code)
      ? problem.code
      : "character_designs.failed",
    messageKey:
      problem.code === "agent.batch_cancelled"
        ? "character_designs.cancelled"
        : problem.code.endsWith("resource_limit")
          ? "character_designs.resource_limit"
          : problem.code.includes("invalid")
            ? "character_designs.invalid"
            : "character_designs.failed",
    retryable: problem.retryable ?? true,
  };
}

function sha256Text(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function terminalTimestamp(startedAt: string): string {
  const current = new Date().toISOString();
  return Date.parse(current) < Date.parse(startedAt) ? startedAt : current;
}

function hasInvalidation(value: CharacterIdentityInvalidationImpact): boolean {
  return (
    value.promptIds.length > 0 ||
    value.imageJobIds.length > 0 ||
    value.candidateSelectionIds.length > 0 ||
    value.renderIds.length > 0
  );
}

function manualCharacterDesignInputHashes(input: {
  source: { sha256: string };
  analysisSha256: string;
}): CharacterDesignInputHashes {
  return {
    source_sha256: input.source.sha256,
    analysis_sha256: input.analysisSha256,
    agent_profile_sha256: manualCharacterDesignProfileSha256,
    output_schema_sha256: manualCharacterDesignSchemaSha256,
    runtime_execution_fingerprint: manualCharacterDesignRuntimeSha256,
    contract_version: manualCharacterDesignContractSha256,
  };
}

function emptyInvalidation(): CharacterIdentityInvalidationImpact {
  return {
    promptIds: [],
    imageJobIds: [],
    candidateSelectionIds: [],
    renderIds: [],
  };
}
