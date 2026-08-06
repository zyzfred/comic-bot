import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import { afterEach, expect, test } from "vitest";

import type {
  BatchAgentResolveRequest,
  BatchAgentRunRequest,
  BatchAgentRunner,
} from "../../src/agents/batch-agent-runner";
import { createProductionEngine } from "../../src/engine/create-production-engine";
import type { CharacterDesignInvalidationAdapter } from "../../src/characters/character-design-invalidation-adapter";
import type {
  BrowserImageGenerator,
  BrowserImageGenerationRequest,
} from "../../src/images/browser-image-generator";
import { BrowserImageGeneratorProblem } from "../../src/images/browser-image-generator";
import { ProjectStore } from "../../src/project-store/project-store";
import { AgentRunStore } from "../../src/project-store/agent-run-store";
import {
  characterDesignerPromptTemplate,
  defaultAgentSchemaFiles,
  defaultProjectSkillFiles,
} from "../../src/shared/agent-profile-contract";
import type {
  AgentProfile,
  AgentProfilesDocument,
} from "../../src/shared/agent-profile-contract";

const temporaryRoots: string[] = [];
const helperEngines: Array<ReturnType<typeof createProductionEngine>> = [];
const validReferencePng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const validReferenceWebp = Buffer.from(
  "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
  "base64",
);

function webpWithMetadata(bytes: Buffer, text: string): Buffer {
  const metadata = Buffer.from(text, "utf8");
  const chunk = Buffer.alloc(8 + metadata.byteLength + (metadata.byteLength % 2));
  chunk.write("XMP ", 0, "ascii");
  chunk.writeUInt32LE(metadata.byteLength, 4);
  metadata.copy(chunk, 8);
  const next = Buffer.concat([bytes, chunk]);
  next.writeUInt32LE(next.byteLength - 8, 4);
  return next;
}

afterEach(async () => {
  await Promise.all(
    helperEngines.splice(0).map(async (engine) => {
      try {
        await engine.execute({
          type: "project.close",
          commandId: "command_test_cleanup",
        });
      } catch {
        // The test may already have closed the fixture Project.
      }
    }),
  );
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((rootPath) => rm(rootPath, { recursive: true, force: true })),
  );
});

test("Character Designer turns the current Script Analysis into a portable unapproved catalog and reuses it after reopen", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-characters-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "角色设计.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(
    sourcePath,
    "【正文】：\n十五岁的阿青穿着青布短衫走进城门，左眉有疏的守门人拦住了他。",
    "utf8",
  );
  const runner = new CharacterFixtureRunner();
  const invalidation = new FixtureCharacterInvalidationAdapter();
  let engine = createProductionEngine({
    agentRunner: runner,
    characterDesignInvalidationAdapter: invalidation,
  });

  await engine.execute({
    type: "project.create",
    commandId: "command_create_character_project",
    input: { packagePath, title: "角色设计", primaryAspectRatio: "9:16" },
  });
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_character_source",
    input: { sourcePath, expectedProjectRevision: project.revision },
  });
  const source = (await engine.inspect({ type: "project.sources" }))
    .sources[0]!;
  await engine.execute({
    type: "production.run",
    commandId: "command_analyze_character_source",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });

  await expect(
    engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    stageStates: {
      "stage.characters": "ready",
      "stage.storyboard": "notStarted",
    },
  });

  await engine.execute({
    type: "production.run",
    commandId: "command_extract_character_designs",
    input: {
      target: { kind: "character_designs", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });

  const generated = await engine.inspect({
    type: "source.character_designs",
    input: { sourceId: source.id },
  });
  await expect(
    engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    stageStates: { "stage.characters": "waiting" },
  });
  expect(generated).toMatchObject({
    sourceId: source.id,
    status: "unapproved",
    problem: null,
    catalog: {
      projectId: project.project.id,
      sourceId: source.id,
      sourceSha256: source.sha256,
      revision: 1,
      protagonists: [
        {
          id: "character_hero",
          states: [
            {
              id: "character_state_young",
              characterDesignId: "character_design_young",
            },
          ],
        },
      ],
      characterDesigns: [
        {
          id: "character_design_young",
          approvalStatus: "unapproved",
          localReferences: [],
          userEdited: false,
        },
      ],
      textIdentities: [
        {
          id: "identity_guard",
          kind: "supporting_character",
          approvalStatus: "unapproved",
          userEdited: false,
        },
      ],
    },
  });
  expect(generated.referenceGenerations).toEqual([
    expect.objectContaining({
      characterDesignId: "character_design_young",
      model: "jimeng-5.0-lite",
      inputMatchesCurrent: true,
      status: "not_started",
      attempts: 0,
      generatedReferenceCount: 0,
      interaction: null,
      problem: null,
    }),
  ]);
  expect(runner.characterRunCount).toBe(1);
  expect(runner.lastCharacterRequest?.taskContext).toMatchObject({
    kind: "character_design",
    analysisSha256: generated.catalog!.analysisSha256,
    scriptAnalysis: { sourceId: source.id, sourceSha256: source.sha256 },
  });

  const manifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    sources: Array<{
      characterDesignsPath?: string;
      characterDesignsSha256?: string;
    }>;
  };
  const reference = manifest.sources[0]!;
  expect(reference.characterDesignsPath).toBe(
    `characters/${source.id}.${source.sha256}.${reference.characterDesignsSha256}.character-designs.json`,
  );
  await expect(
    readFile(join(packagePath, reference.characterDesignsPath!), "utf8"),
  ).resolves.toContain('"character_design_young"');

  await engine.execute({ type: "project.close", commandId: "command_close" });
  engine = createProductionEngine({
    agentRunner: runner,
    characterDesignInvalidationAdapter: invalidation,
  });
  await engine.execute({
    type: "project.open",
    commandId: "command_reopen",
    input: { packagePath },
  });
  await expect(
    engine.inspect({
      type: "source.character_designs",
      input: { sourceId: source.id },
    }),
  ).resolves.toEqual(generated);

  await engine.execute({
    type: "production.run",
    commandId: "command_reuse_character_designs",
    input: {
      target: { kind: "character_designs", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  expect(runner.characterRunCount).toBe(1);

  const beforeEdit = await engine.inspect({ type: "project.snapshot" });
  const receipt = await engine.execute({
    type: "characters.catalog.change",
    commandId: "command_edit_young_design",
    input: {
      sourceId: source.id,
      expectedProjectRevision: beforeEdit.revision,
      expectedCatalogRevision: 1,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        identityPrompt: "清瘦少年，高束发，深青短衫",
      },
    },
  });
  expect(receipt.characterDesignInvalidation).toEqual({
    promptIds: ["prompt_young"],
    imageJobIds: ["image_job_young"],
    candidateSelectionIds: ["selection_young"],
    renderIds: ["render_episode_01"],
  });
  expect(invalidation.invalidated).toEqual([
    {
      promptIds: ["prompt_young"],
      imageJobIds: ["image_job_young"],
      candidateSelectionIds: ["selection_young"],
      renderIds: ["render_episode_01"],
    },
  ]);
  await expect(
    engine.inspect({
      type: "source.character_designs",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    status: "unapproved",
    catalog: {
      revision: 2,
      characterDesigns: [
        {
          id: "character_design_young",
          identityPrompt: "清瘦少年，高束发，深青短衫",
          userEdited: true,
        },
      ],
    },
  });

  const referenceSourcePath = join(rootPath, "hero-reference.png");
  const referenceBytes = validReferencePng;
  await writeFile(referenceSourcePath, referenceBytes);
  const afterEditProject = await engine.inspect({ type: "project.snapshot" });
  const importedReference = await engine.execute({
    type: "characters.reference.import",
    commandId: "command_import_young_reference",
    input: {
      sourceId: source.id,
      characterDesignId: "character_design_young",
      sourcePath: referenceSourcePath,
      expectedProjectRevision: afterEditProject.revision,
      expectedCatalogRevision: 2,
    },
  });
  expect(importedReference.characterDesignInvalidation).toEqual({
    promptIds: ["prompt_young"],
    imageJobIds: ["image_job_young"],
    candidateSelectionIds: ["selection_young"],
    renderIds: ["render_episode_01"],
  });
  const afterReference = await engine.inspect({
    type: "source.character_designs",
    input: { sourceId: source.id },
  });
  expect(afterReference.catalog).toMatchObject({
    revision: 3,
    characterDesigns: [
      {
        id: "character_design_young",
        approvalStatus: "unapproved",
        userEdited: true,
        localReferences: [
          {
            mediaType: "image/png",
            sha256: createHash("sha256").update(referenceBytes).digest("hex"),
          },
        ],
      },
    ],
  });
  const localReference =
    afterReference.catalog!.characterDesigns[0]!.localReferences[0]!;
  await expect(
    readFile(join(packagePath, localReference.relativePath)),
  ).resolves.toEqual(referenceBytes);
  const manifestAfterReference = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    sources: Array<{ characterDesignsSha256?: string }>;
  };
  const dagAfterReference = JSON.parse(
    await readFile(join(packagePath, "dag/state.json"), "utf8"),
  ) as {
    nodes: Array<{
      type: string;
      status: string;
      attempts: number;
      outputs: Array<{ sha256: string }>;
    }>;
  };
  const characterNode = dagAfterReference.nodes.find(
    ({ type }) => type === "characters.extract",
  )!;
  expect(characterNode.status).toBe("succeeded");
  expect(characterNode.attempts).toBe(1);
  expect(characterNode.outputs).toEqual([
    expect.objectContaining({
      sha256: manifestAfterReference.sources[0]!.characterDesignsSha256,
    }),
  ]);
  await engine.execute({ type: "project.close", commandId: "command_done" });

  await writeFile(
    join(packagePath, localReference.relativePath),
    Buffer.from("not the imported reference"),
  );
  engine = createProductionEngine({ agentRunner: runner });
  await engine.execute({
    type: "project.open",
    commandId: "command_reopen_corrupt_reference",
    input: { packagePath },
  });
  await expect(
    engine.inspect({
      type: "source.character_designs",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    status: "unapproved",
    catalog: {
      revision: 3,
      characterDesigns: [
        {
          identityPrompt: "清瘦少年，高束发，深青短衫",
          localReferences: [{ id: localReference.id }],
        },
      ],
    },
  });
  await engine.execute({
    type: "project.close",
    commandId: "command_close_corrupt_reference",
  });
});

test("a confirmed Character Design uses the selected Project image model and defaults to its first successful Local Reference", async () => {
  const generatedReferenceDirectory = await mkdtemp(
    join(tmpdir(), "static-comic-character-reference-generation-"),
  );
  temporaryRoots.push(generatedReferenceDirectory);
  const generatedReferenceBytes = [
    validReferenceWebp,
    webpWithMetadata(validReferenceWebp, "candidate-2"),
    webpWithMetadata(validReferenceWebp, "candidate-3"),
    webpWithMetadata(validReferenceWebp, "candidate-4"),
  ];
  const generatedReferencePaths = generatedReferenceBytes.map(
    (_bytes, index) => join(generatedReferenceDirectory, `阿青-${index + 1}.webp`),
  );
  await Promise.all(
    generatedReferencePaths.map((path, index) =>
      writeFile(path, generatedReferenceBytes[index]!),
    ),
  );
  const generatedSha256s = generatedReferenceBytes.map((bytes) =>
    createHash("sha256").update(bytes).digest("hex"),
  );
  const requests: BrowserImageGenerationRequest[] = [];
  const releasedStagingTokens: string[] = [];
  const browser: BrowserImageGenerator = {
    adapterVersion: "jimeng-browser/v1",
    open: async () => ({ status: "ready" }),
    acknowledgeHumanTakeover: async () => ({ status: "ready" }),
    generate: async (request, checkpoint) => {
      requests.push(structuredClone(request));
      if (checkpoint === undefined) {
        return {
          status: "submitting",
          checkpoint: {
            adapterVersion: "jimeng-browser/v1",
            phase: "submitting",
            shotId: request.shotId,
            generationInputSha256: request.generationInputSha256,
            baselineSubmissionIds: [],
            startedAt: "2026-08-03T00:00:00.000Z",
          },
        };
      }
      if (checkpoint.phase === "submitting") {
        return {
          status: "submitted",
          checkpoint: {
            adapterVersion: "jimeng-browser/v1",
            phase: "submitted",
            shotId: request.shotId,
            generationInputSha256: request.generationInputSha256,
            submissionId: "submission_character_reference_001",
          },
        };
      }
      return {
        status: "completed",
        submissionId: checkpoint.submissionId,
        candidates: ([1, 2, 3, 4] as const).map((ordinal, index) => ({
          ordinal,
          stagingToken: `image_stage_character_reference_00${index + 1}`,
          stagingPath: generatedReferencePaths[index]!,
          byteLength: generatedReferenceBytes[index]!.byteLength,
          sha256: generatedSha256s[index]!,
          mediaType: "image/webp" as const,
          width: 1,
          height: 1,
        })),
        failedOrdinals: [],
      };
    },
    releaseStagedCandidate: async (stagingToken) => {
      releasedStagingTokens.push(stagingToken);
    },
    close: async () => {},
  };
  const fixture = await createGeneratedCharacterProject(
    "角色参考图生成",
    undefined,
    undefined,
    browser,
  );
  let project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "project.image_generation.model.update",
    commandId: "command_select_jimeng_5_lite_for_character_reference",
    input: {
      expectedProjectRevision: project.revision,
      model: "jimeng-5.0-lite",
    },
  });
  project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_approve_character_for_reference_generation",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 1,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        approvalStatus: "approved",
      },
    },
  });
  project = await fixture.engine.inspect({ type: "project.snapshot" });

  await fixture.engine.execute({
    type: "characters.reference.generate",
    commandId: "command_generate_character_reference",
    input: {
      sourceId: fixture.source.id,
      characterDesignId: "character_design_young",
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 2,
    },
  });

  expect(requests).toHaveLength(3);
  expect(requests[0]).toMatchObject({
    model: "jimeng-5.0-lite",
    quality: "2k",
    sourceRatio: "9:16",
    requestedCandidates: 4,
    referenceArtifacts: [],
    prompt: expect.stringContaining("纯白无纹理背景"),
  });
  expect(Object.keys(requests[0]!.projectIdentity).sort()).toEqual([
    "device",
    "inode",
    "projectId",
  ]);
  expect(JSON.stringify(requests[0])).not.toContain("packagePath");
  const completedReferenceSnapshot = await fixture.engine.inspect({
    type: "source.character_designs",
    input: { sourceId: fixture.source.id },
  });
  expect(completedReferenceSnapshot).toMatchObject({
    catalog: {
      revision: 6,
      characterDesigns: [
        {
          id: "character_design_young",
          localReferences: generatedSha256s.map((sha256) => ({
            sha256,
            mediaType: "image/webp",
          })),
        },
      ],
    },
    referenceGenerations: [
      {
        characterDesignId: "character_design_young",
        status: "succeeded",
        model: "jimeng-5.0-lite",
        generatedReferenceCount: 4,
      },
    ],
  });
  const generatedDesign =
    completedReferenceSnapshot.catalog!.characterDesigns.find(
      ({ id }) => id === "character_design_young",
    )!;
  expect(generatedDesign.selectedLocalReferenceId).toBe(
    generatedDesign.localReferences[0]!.id,
  );
  expect(generatedDesign.localReferences).toHaveLength(4);
  await Promise.all(
    generatedDesign.localReferences.map((reference, index) =>
      expect(readFile(join(fixture.packagePath, reference.relativePath))).resolves.toEqual(
        generatedReferenceBytes[index],
      ),
    ),
  );
  expect(releasedStagingTokens).toEqual([
    "image_stage_character_reference_001",
    "image_stage_character_reference_002",
    "image_stage_character_reference_003",
    "image_stage_character_reference_004",
  ]);
  await expect(readdir(join(fixture.packagePath, "episodes"))).resolves.toEqual(
    [],
  );
  const generationDirectory = join(
    fixture.packagePath,
    "characters/reference-generations",
    fixture.source.id,
  );
  const generationStateName = (await readdir(generationDirectory))[0]!;
  const generationState = await readFile(
    join(generationDirectory, generationStateName),
    "utf8",
  );
  expect(generationState).not.toContain("白色背景");
  for (const generatedReferencePath of generatedReferencePaths) {
    expect(generationState).not.toContain(generatedReferencePath);
  }
  expect(generationState).not.toContain("stagingToken");
});

test.each([
  [
    "a malformed pre-submit result",
    "browser.result_invalid",
    "character_reference.result_invalid",
  ],
  [
    "a rejected pre-submit request",
    "browser.request_invalid",
    "character_reference.browser_request_invalid",
  ],
] as const)(
  "a failed Character Reference submits again only after an explicit new generate command: %s",
  async (_label, browserProblemCode, expectedProblemCode) => {
  let submissions = 0;
  const browser: BrowserImageGenerator = {
    adapterVersion: "jimeng-browser/v1",
    open: async () => ({ status: "ready" }),
    acknowledgeHumanTakeover: async () => ({ status: "ready" }),
    generate: async () => {
      submissions += 1;
      throw new BrowserImageGeneratorProblem(browserProblemCode, false);
    },
    releaseStagedCandidate: async () => {},
    close: async () => {},
  };
  const fixture = await createGeneratedCharacterProject(
    "角色参考图手动重新生成",
    undefined,
    undefined,
    browser,
  );
  let project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_approve_character_for_reference_regeneration",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 1,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        approvalStatus: "approved",
      },
    },
  });
  project = await fixture.engine.inspect({ type: "project.snapshot" });
  const input = {
    sourceId: fixture.source.id,
    characterDesignId: "character_design_young",
    expectedProjectRevision: project.revision,
    expectedCatalogRevision: 2,
  };

  await fixture.engine.execute({
    type: "characters.reference.generate",
    commandId: "command_generate_failed_character_reference",
    input,
  });
  expect(submissions).toBe(1);
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    referenceGenerations: [
      {
        characterDesignId: "character_design_young",
        status: "failed",
        attempts: 1,
        problem: {
          code: expectedProblemCode,
          retryable: false,
        },
      },
    ],
  });

  await fixture.engine.execute({
    type: "characters.reference.generate",
    commandId: "command_regenerate_failed_character_reference",
    input,
  });
  expect(submissions).toBe(2);
  },
);

test("a Character Reference failure that may have reached JiMeng never submits a second task", async () => {
  let submissions = 0;
  const browser: BrowserImageGenerator = {
    adapterVersion: "jimeng-browser/v1",
    open: async () => ({ status: "ready" }),
    acknowledgeHumanTakeover: async () => ({ status: "ready" }),
    generate: async () => {
      submissions += 1;
      throw new BrowserImageGeneratorProblem("browser.generation_failed", true);
    },
    releaseStagedCandidate: async () => {},
    close: async () => {},
  };
  const fixture = await createGeneratedCharacterProject(
    "角色参考图可能已提交",
    undefined,
    undefined,
    browser,
  );
  let project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_approve_character_for_uncertain_reference",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 1,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        approvalStatus: "approved",
      },
    },
  });
  project = await fixture.engine.inspect({ type: "project.snapshot" });
  const input = {
    sourceId: fixture.source.id,
    characterDesignId: "character_design_young",
    expectedProjectRevision: project.revision,
    expectedCatalogRevision: 2,
  };

  await fixture.engine.execute({
    type: "characters.reference.generate",
    commandId: "command_generate_uncertain_character_reference",
    input,
  });
  expect(submissions).toBe(1);

  await expect(
    fixture.engine.execute({
      type: "characters.reference.generate",
      commandId: "command_do_not_resubmit_uncertain_character_reference",
      input,
    }),
  ).rejects.toMatchObject({ code: "character_reference.already_started" });
  expect(submissions).toBe(1);
});

test("a submitted Character Reference keeps only its fixed recovery stage", async () => {
  let calls = 0;
  const browser: BrowserImageGenerator = {
    adapterVersion: "jimeng-browser/v1",
    open: async () => ({ status: "ready" }),
    acknowledgeHumanTakeover: async () => ({ status: "ready" }),
    generate: async (request, checkpoint) => {
      calls += 1;
      if (checkpoint === undefined) {
        return {
          status: "submitting",
          checkpoint: {
            adapterVersion: "jimeng-browser/v1",
            phase: "submitting",
            shotId: request.shotId,
            generationInputSha256: request.generationInputSha256,
            baselineSubmissionIds: [],
            startedAt: "2026-08-04T00:00:00.000Z",
          },
        };
      }
      if (checkpoint.phase === "submitting") {
        return {
          status: "submitted",
          checkpoint: {
            adapterVersion: "jimeng-browser/v1",
            phase: "submitted",
            shotId: request.shotId,
            generationInputSha256: request.generationInputSha256,
            submissionId: "submission_character_reference_stage_001",
          },
        };
      }
      throw new BrowserImageGeneratorProblem("browser.generation_failed", true, {
        recoveryStage: "candidate_collection",
      });
    },
    releaseStagedCandidate: async () => {},
    close: async () => {},
  };
  const fixture = await createGeneratedCharacterProject(
    "角色参考图安全恢复阶段",
    undefined,
    undefined,
    browser,
  );
  let project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_approve_character_for_safe_recovery_stage",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 1,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        approvalStatus: "approved",
      },
    },
  });
  project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.reference.generate",
    commandId: "command_generate_character_for_safe_recovery_stage",
    input: {
      sourceId: fixture.source.id,
      characterDesignId: "character_design_young",
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 2,
    },
  });

  expect(calls).toBe(3);
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    referenceGenerations: [
      {
        status: "waiting_for_user",
        interaction: "recovery_required",
        recoveryStage: "candidate_collection",
      },
    ],
  });
  const generationDirectory = join(
    fixture.packagePath,
    "characters/reference-generations",
    fixture.source.id,
  );
  const generationStateName = (await readdir(generationDirectory))[0]!;
  const generationState = JSON.parse(
    await readFile(join(generationDirectory, generationStateName), "utf8"),
  ) as Record<string, unknown>;
  expect(generationState).toMatchObject({
    status: "waiting_for_user",
    interaction: "recovery_required",
    recoveryStage: "candidate_collection",
  });
  expect(Object.keys(generationState).sort()).toEqual(
    expect.arrayContaining(["recoveryStage"]),
  );
});

test("completed Character Reference candidates classify a Project persistence failure", async () => {
  let calls = 0;
  const browser: BrowserImageGenerator = {
    adapterVersion: "jimeng-browser/v1",
    open: async () => ({ status: "ready" }),
    acknowledgeHumanTakeover: async () => ({ status: "ready" }),
    generate: async (request, checkpoint) => {
      calls += 1;
      if (checkpoint === undefined) {
        return {
          status: "submitting",
          checkpoint: {
            adapterVersion: "jimeng-browser/v1",
            phase: "submitting",
            shotId: request.shotId,
            generationInputSha256: request.generationInputSha256,
            baselineSubmissionIds: [],
            startedAt: "2026-08-04T00:00:00.000Z",
          },
        };
      }
      if (checkpoint.phase === "submitting") {
        return {
          status: "submitted",
          checkpoint: {
            adapterVersion: "jimeng-browser/v1",
            phase: "submitted",
            shotId: request.shotId,
            generationInputSha256: request.generationInputSha256,
            submissionId: "submission_character_reference_persist_001",
          },
        };
      }
      return {
        status: "completed",
        submissionId: checkpoint.submissionId,
        candidates: [
          {
            ordinal: 1,
            stagingToken: "staging_character_reference_persist_001",
            stagingPath: "/fixture/generated-reference.png",
            byteLength: validReferencePng.byteLength,
            sha256: createHash("sha256").update(validReferencePng).digest("hex"),
            mediaType: "image/png",
            width: 1,
            height: 1,
          },
        ],
        failedOrdinals: [],
      };
    },
    releaseStagedCandidate: async () => {},
    close: async () => {},
  };
  const fixture = await createGeneratedCharacterProject(
    "角色参考图项目写入分类",
    undefined,
    new FailGeneratedReferenceImportProjectStore(),
    browser,
  );
  let project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_approve_character_for_persist_stage",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 1,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        approvalStatus: "approved",
      },
    },
  });
  project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.reference.generate",
    commandId: "command_generate_character_for_persist_stage",
    input: {
      sourceId: fixture.source.id,
      characterDesignId: "character_design_young",
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 2,
    },
  });

  expect(calls).toBe(3);
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    referenceGenerations: [
      {
        status: "waiting_for_user",
        interaction: "recovery_required",
        recoveryStage: "project_persistence",
      },
    ],
  });
});

test("an unclaimed Character Reference recovery can be explicitly ended without submitting again", async () => {
  let browserCalls = 0;
  const browser: BrowserImageGenerator = {
    adapterVersion: "jimeng-browser/v1",
    open: async () => ({ status: "ready" }),
    acknowledgeHumanTakeover: async () => ({ status: "ready" }),
    generate: async (request, checkpoint) => {
      browserCalls += 1;
      if (checkpoint === undefined) {
        return {
          status: "submitting",
          checkpoint: {
            adapterVersion: "jimeng-browser/v1",
            phase: "submitting",
            shotId: request.shotId,
            generationInputSha256: request.generationInputSha256,
            baselineSubmissionIds: [],
            startedAt: "2026-08-03T00:00:00.000Z",
          },
        };
      }
      if (checkpoint.phase !== "submitting") {
        throw new Error("expected the pre-click recovery checkpoint");
      }
      return { status: "recovery_required", checkpoint };
    },
    releaseStagedCandidate: async () => {},
    close: async () => {},
  };
  const fixture = await createGeneratedCharacterProject(
    "结束未认领角色图任务",
    undefined,
    undefined,
    browser,
  );
  let project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_approve_character_before_abandon",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 1,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        approvalStatus: "approved",
      },
    },
  });
  project = await fixture.engine.inspect({ type: "project.snapshot" });
  const input = {
    sourceId: fixture.source.id,
    characterDesignId: "character_design_young",
    expectedProjectRevision: project.revision,
    expectedCatalogRevision: 2,
  };

  await fixture.engine.execute({
    type: "characters.reference.generate",
    commandId: "command_generate_unclaimed_character_reference",
    input,
  });
  expect(browserCalls).toBe(2);
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    referenceGenerations: [
      {
        characterDesignId: "character_design_young",
        status: "waiting_for_user",
        interaction: "recovery_required",
      },
    ],
  });

  project = await fixture.engine.inspect({ type: "project.snapshot" });
  const abandonCommand = {
    type: "characters.reference.abandon" as const,
    commandId: "command_abandon_unclaimed_character_reference",
    input: {
      ...input,
      expectedProjectRevision: project.revision,
    },
  };
  await fixture.engine.execute(abandonCommand);

  expect(browserCalls).toBe(2);
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    referenceGenerations: [
      {
        characterDesignId: "character_design_young",
        status: "failed",
        interaction: null,
        problem: {
          code: "character_reference.interrupted",
          retryable: false,
        },
      },
    ],
  });
  const generationDirectory = join(
    fixture.packagePath,
    "characters/reference-generations",
    fixture.source.id,
  );
  const stateName = (await readdir(generationDirectory))[0]!;
  const abandonedState = JSON.parse(
    await readFile(join(generationDirectory, stateName), "utf8"),
  ) as Record<string, unknown>;
  expect(abandonedState).toMatchObject({
    status: "failed",
    checkpoint: { phase: "submitting" },
    problem: {
      code: "character_reference.interrupted",
      retryable: false,
    },
  });
  expect(abandonedState).not.toHaveProperty("interaction");

  await expect(fixture.engine.execute(abandonCommand)).rejects.toMatchObject({
    code: "character_reference.takeover_not_required",
  });
  expect(browserCalls).toBe(2);

  project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_change_character_after_abandon",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 2,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        referencePrompt: "新的角色图提示词，保留白色背景与全身站姿。",
      },
    },
  });
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    referenceGenerations: [
      {
        characterDesignId: "character_design_young",
        inputMatchesCurrent: true,
        status: "not_started",
        attempts: 0,
      },
    ],
  });
});

test("a Character Reference waits for explicit dedicated-browser takeover before and after verification", async () => {
  const receivedCheckpoints: Array<string | null> = [];
  let browserReady = false;
  const browser: BrowserImageGenerator = {
    adapterVersion: "jimeng-browser/v1",
    open: async () => ({
      status: browserReady ? ("ready" as const) : ("login_required" as const),
    }),
    acknowledgeHumanTakeover: async () => {
      browserReady = true;
      return { status: "ready" as const };
    },
    generate: async (request, checkpoint) => {
      receivedCheckpoints.push(checkpoint?.phase ?? null);
      return {
        status: "verification_required",
        checkpoint: {
          adapterVersion: "jimeng-browser/v1",
          phase: "submitting",
          shotId: request.shotId,
          generationInputSha256: request.generationInputSha256,
          baselineSubmissionIds: [],
          startedAt: "2026-08-03T00:00:00.000Z",
        },
      };
    },
    releaseStagedCandidate: async () => {},
    close: async () => {},
  };
  const fixture = await createGeneratedCharacterProject(
    "角色参考图浏览器接管",
    undefined,
    undefined,
    browser,
  );
  let project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_approve_character_for_browser_takeover",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 1,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        approvalStatus: "approved",
      },
    },
  });
  project = await fixture.engine.inspect({ type: "project.snapshot" });
  const input = {
    sourceId: fixture.source.id,
    characterDesignId: "character_design_young",
    expectedProjectRevision: project.revision,
    expectedCatalogRevision: 2,
  };

  await fixture.engine.execute({
    type: "characters.reference.generate",
    commandId: "command_wait_for_reference_browser_login",
    input,
  });
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    referenceGenerations: [
      {
        characterDesignId: "character_design_young",
        status: "waiting_for_user",
        interaction: "login_required",
        attempts: 1,
      },
    ],
  });
  expect(receivedCheckpoints).toEqual([]);

  await fixture.engine.execute({
    type: "characters.reference.continue",
    commandId: "command_continue_reference_browser_takeover",
    input,
  });
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    referenceGenerations: [
      {
        characterDesignId: "character_design_young",
        status: "waiting_for_user",
        interaction: "verification_required",
        attempts: 1,
      },
    ],
  });
  expect(receivedCheckpoints).toEqual([null]);
});

test("a busy dedicated browser leaves the confirmed role waiting for an explicit continuation", async () => {
  let attempts = 0;
  let acknowledgements = 0;
  const browser: BrowserImageGenerator = {
    adapterVersion: "jimeng-browser/v1",
    open: async () => ({ status: "ready" }),
    acknowledgeHumanTakeover: async () => {
      acknowledgements += 1;
      return { status: "ready" };
    },
    generate: async (request) => {
      attempts += 1;
      if (attempts === 1) {
        throw new BrowserImageGeneratorProblem(
          "browser.operation_in_progress",
          true,
        );
      }
      return {
        status: "verification_required",
        checkpoint: {
          adapterVersion: "jimeng-browser/v1",
          phase: "submitting",
          shotId: request.shotId,
          generationInputSha256: request.generationInputSha256,
          baselineSubmissionIds: [],
          startedAt: "2026-08-03T00:00:00.000Z",
        },
      };
    },
    releaseStagedCandidate: async () => {},
    close: async () => {},
  };
  const fixture = await createGeneratedCharacterProject(
    "角色参考图浏览器繁忙",
    undefined,
    undefined,
    browser,
  );
  let project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_approve_busy_reference_character",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 1,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        approvalStatus: "approved",
      },
    },
  });
  project = await fixture.engine.inspect({ type: "project.snapshot" });
  const input = {
    sourceId: fixture.source.id,
    characterDesignId: "character_design_young",
    expectedProjectRevision: project.revision,
    expectedCatalogRevision: 2,
  };

  await fixture.engine.execute({
    type: "characters.reference.generate",
    commandId: "command_wait_for_busy_reference_browser",
    input,
  });
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    referenceGenerations: [
      {
        characterDesignId: "character_design_young",
        status: "waiting_for_user",
        interaction: "recovery_required",
        attempts: 1,
      },
    ],
  });
  expect(attempts).toBe(1);

  await fixture.engine.execute({
    type: "characters.reference.continue",
    commandId: "command_continue_busy_reference_browser",
    input,
  });
  expect(attempts).toBe(2);
  expect(acknowledgements).toBe(0);
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    referenceGenerations: [
      {
        characterDesignId: "character_design_young",
        status: "waiting_for_user",
        interaction: "verification_required",
        attempts: 1,
      },
    ],
  });
});

test("a submitted Character Reference checkpoint that cannot be saved waits for manual recovery instead of submitting again", async () => {
  const projectStore = new ProjectStore();
  const saveGenerationState =
    projectStore.writeCharacterReferenceGeneration.bind(projectStore);
  let failSubmittedCheckpointSave = false;
  projectStore.writeCharacterReferenceGeneration = async (document) => {
    if (
      failSubmittedCheckpointSave &&
      document.status === "running" &&
      document.checkpoint?.phase === "submitted"
    ) {
      failSubmittedCheckpointSave = false;
      throw new Error("simulated checkpoint persistence interruption");
    }
    await saveGenerationState(document);
  };
  const checkpoints: Array<"submitting" | "submitted" | null> = [];
  let acknowledgements = 0;
  const browser: BrowserImageGenerator = {
    adapterVersion: "jimeng-browser/v1",
    open: async () => ({ status: "ready" }),
    acknowledgeHumanTakeover: async () => {
      acknowledgements += 1;
      return { status: "ready" };
    },
    generate: async (request, checkpoint) => {
      checkpoints.push(checkpoint?.phase ?? null);
      if (checkpoint === undefined) {
        return {
          status: "submitting",
          checkpoint: {
            adapterVersion: "jimeng-browser/v1",
            phase: "submitting",
            shotId: request.shotId,
            generationInputSha256: request.generationInputSha256,
            baselineSubmissionIds: [],
            startedAt: "2026-08-03T00:00:00.000Z",
          },
        };
      }
      if (checkpoints.length === 2) {
        return {
          status: "submitted",
          checkpoint: {
            adapterVersion: "jimeng-browser/v1",
            phase: "submitted",
            shotId: request.shotId,
            generationInputSha256: request.generationInputSha256,
            submissionId: "submission_character_reference_checkpoint_001",
          },
        };
      }
      return {
        status: "verification_required",
        checkpoint,
      };
    },
    releaseStagedCandidate: async () => {},
    close: async () => {},
  };
  const fixture = await createGeneratedCharacterProject(
    "角色参考图检查点恢复",
    undefined,
    projectStore,
    browser,
  );
  let project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_approve_checkpoint_recovery_character",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 1,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        approvalStatus: "approved",
      },
    },
  });
  project = await fixture.engine.inspect({ type: "project.snapshot" });
  const input = {
    sourceId: fixture.source.id,
    characterDesignId: "character_design_young",
    expectedProjectRevision: project.revision,
    expectedCatalogRevision: 2,
  };
  failSubmittedCheckpointSave = true;

  await fixture.engine.execute({
    type: "characters.reference.generate",
    commandId: "command_generate_checkpoint_recovery_reference",
    input,
  });
  expect(checkpoints).toEqual([null, "submitting"]);
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    referenceGenerations: [
      {
        characterDesignId: "character_design_young",
        status: "waiting_for_user",
        interaction: "recovery_required",
      },
    ],
  });

  await fixture.engine.execute({
    type: "characters.reference.continue",
    commandId: "command_continue_checkpoint_recovery_reference",
    input,
  });
  expect(checkpoints).toEqual([null, "submitting", "submitting"]);
  expect(acknowledgements).toBe(0);
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    referenceGenerations: [
      {
        characterDesignId: "character_design_young",
        status: "waiting_for_user",
        interaction: "verification_required",
      },
    ],
  });
});

test("manual Character Design creates the portable catalog without starting the Character Designer Agent", async () => {
  const fixture = await createAnalyzedCharacterProject("手工角色设计");
  const before = await fixture.engine.inspect({ type: "project.snapshot" });

  const receipt = await fixture.engine.execute({
    type: "characters.catalog.create_manual",
    commandId: "command_create_manual_character",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: before.revision,
      draft: {
        name: "阿青",
        stateLabel: "初入江湖",
        triggerDescription: "第一集至拜入宗门前",
        ageDescription: "十六岁",
        clothingDescription: "靛青短衫与竹剑",
        identityPrompt: "清瘦少年，黑色束发，眉眼坚定，背负竹剑",
        referencePrompt:
          "2D 中国仙侠风，十六岁清瘦少年，靛青短衫与竹剑；白色背景，正面，全身站姿，完整脚部，人物居中，无文字，无水印",
      },
    },
  });

  expect(receipt.characterDesignInvalidation).toEqual({
    promptIds: [],
    imageJobIds: [],
    candidateSelectionIds: [],
    renderIds: [],
  });
  expect(fixture.runner.characterRunCount).toBe(0);
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    status: "unapproved",
    catalog: {
      sourceId: fixture.source.id,
      revision: 1,
      protagonists: [
        {
          name: "阿青",
          states: [
            {
              label: "初入江湖",
              triggerDescription: "第一集至拜入宗门前",
            },
          ],
        },
      ],
      characterDesigns: [
        {
          identityPrompt: "清瘦少年，黑色束发，眉眼坚定，背负竹剑",
          approvalStatus: "unapproved",
          userEdited: true,
          localReferences: [],
        },
      ],
    },
  });
  await expect(
    fixture.engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    stageStates: { "stage.characters": "waiting" },
  });

  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_manual_character",
  });
  const reopened = createProductionEngine();
  helperEngines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_manual_character",
    input: { packagePath: fixture.packagePath },
  });
  await expect(
    reopened.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({ status: "unapproved", problem: null });
});

test("a library Character Design adds portable role provenance and accepts materialized Local References", async () => {
  const fixture = await createAnalyzedCharacterProject("角色库导入");
  const beforeImport = await fixture.engine.inspect({
    type: "project.snapshot",
  });

  await fixture.engine.execute({
    type: "characters.catalog.import_library",
    commandId: "command_import_library_character",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: beforeImport.revision,
      expectedCatalogRevision: null,
      libraryEntryId: "character_library_entry_aqing_young",
      draft: {
        name: "阿青",
        stateLabel: "初入江湖",
        triggerDescription: "第一集至拜入宗门前",
        ageDescription: "十六岁",
        clothingDescription: "靛青短衫与竹剑",
        identityPrompt: "清瘦少年，黑色束发，眉眼坚定，背负竹剑",
        referencePrompt:
          "2D 中国仙侠风，白色背景，正面，全身站姿，完整脚部，人物居中，无文字，无水印",
      },
    },
  });

  const imported = await fixture.engine.inspect({
    type: "source.character_designs",
    input: { sourceId: fixture.source.id },
  });
  const design = imported.catalog!.characterDesigns[0]!;
  expect(imported).toMatchObject({
    status: "unapproved",
    catalog: {
      revision: 1,
      characterDesigns: [
        {
          id: design.id,
          libraryEntryId: "character_library_entry_aqing_young",
          userEdited: true,
          localReferences: [],
        },
      ],
    },
  });

  const libraryReference = join(fixture.rootPath, "library-copy.png");
  await writeFile(libraryReference, validReferencePng);
  const beforeReference = await fixture.engine.inspect({
    type: "project.snapshot",
  });
  await fixture.engine.execute({
    type: "characters.reference.import",
    commandId: "command_materialize_library_reference",
    input: {
      sourceId: fixture.source.id,
      characterDesignId: design.id,
      sourcePath: libraryReference,
      expectedProjectRevision: beforeReference.revision,
      expectedCatalogRevision: imported.catalog!.revision,
    },
  });
  await rm(libraryReference);

  const withReference = await fixture.engine.inspect({
    type: "source.character_designs",
    input: { sourceId: fixture.source.id },
  });
  const localReference =
    withReference.catalog!.characterDesigns[0]!.localReferences[0]!;
  await expect(
    readFile(join(fixture.packagePath, localReference.relativePath)),
  ).resolves.toEqual(validReferencePng);

  const beforeRetry = await fixture.engine.inspect({
    type: "project.snapshot",
  });
  await fixture.engine.execute({
    type: "characters.catalog.import_library",
    commandId: "command_retry_library_character",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: beforeRetry.revision,
      expectedCatalogRevision: withReference.catalog!.revision,
      libraryEntryId: "character_library_entry_aqing_young",
      draft: {
        name: "阿青",
        stateLabel: "初入江湖",
        triggerDescription: "第一集至拜入宗门前",
        ageDescription: "十六岁",
        clothingDescription: "靛青短衫与竹剑",
        identityPrompt: "清瘦少年，黑色束发，眉眼坚定，背负竹剑",
      },
    },
  });
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    catalog: {
      revision: withReference.catalog!.revision,
      characterDesigns: [{ id: design.id }],
    },
  });
});

test("a successful Character Designer Run retains its validated raw output independently from the derived catalog across reopen", async () => {
  const fixture = await createGeneratedCharacterProject("角色原始输出审计");
  const project = await fixture.engine.inspect({ type: "project.snapshot" });
  const characterRun = (
    await new AgentRunStore().inspectAll(
      fixture.packagePath,
      project.project.id,
    )
  ).find(({ role }) => role === "character_designer")!;
  const manifest = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as {
    sources: Array<{
      characterDesignsPath: string;
      characterDesignsSha256: string;
    }>;
  };
  const catalogReference = manifest.sources[0]!;

  expect(characterRun.output).toEqual({
    relativePath: `agents/outputs/${characterRun.output!.sha256}.character-designer-output.json`,
    sha256: characterRun.output!.sha256,
    schemaId: "character-designer-output/v1",
    valid: true,
  });
  expect(characterRun.output!.relativePath).not.toBe(
    catalogReference.characterDesignsPath,
  );
  expect(characterRun.output!.sha256).not.toBe(
    catalogReference.characterDesignsSha256,
  );
  const rawOutputBytes = await readFile(
    join(fixture.packagePath, characterRun.output!.relativePath),
  );
  expect(createHash("sha256").update(rawOutputBytes).digest("hex")).toBe(
    characterRun.output!.sha256,
  );
  expect(JSON.parse(rawOutputBytes.toString("utf8"))).toMatchObject({
    agentRunId: characterRun.id,
    protagonists: [
      {
        evidence: [{ startCharacter: 6, endCharacter: 8 }],
        states: [
          {
            evidence: [{ startCharacter: 3, endCharacter: 8 }],
          },
        ],
      },
    ],
    textIdentities: [
      {
        evidence: [{ startCharacter: 20, endCharacter: 23 }],
      },
    ],
  });

  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_before_raw_output_audit",
  });
  const reopened = createProductionEngine({ agentRunner: fixture.runner });
  helperEngines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_for_raw_output_audit",
    input: { packagePath: fixture.packagePath },
  });
  const reopenedRuns = await new AgentRunStore().inspectAll(
    fixture.packagePath,
    project.project.id,
  );
  const reopenedCharacterRun = reopenedRuns.find(
    ({ id }) => id === characterRun.id,
  )!;
  await expect(
    readFile(
      join(fixture.packagePath, reopenedCharacterRun.output!.relativePath),
    ),
  ).resolves.toEqual(rawOutputBytes);
  await expect(
    reopened.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    status: "unapproved",
    catalog: { agentRunId: characterRun.id },
  });
});

test("reopen activates a succeeded Character Designer Run from raw audit output while the DAG keeps catalog authority", async () => {
  const fixture = await createGeneratedCharacterProject("角色成功运行恢复");
  const project = await fixture.engine.inspect({ type: "project.snapshot" });
  const characterRun = (
    await new AgentRunStore().inspectAll(
      fixture.packagePath,
      project.project.id,
    )
  ).find(({ role }) => role === "character_designer")!;
  const manifest = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as {
    sources: Array<{
      characterDesignsPath: string;
      characterDesignsSha256: string;
    }>;
  };
  const catalogReference = manifest.sources[0]!;
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_before_character_success_recovery",
  });

  const dagPath = join(fixture.packagePath, "dag/state.json");
  const dag = JSON.parse(await readFile(dagPath, "utf8")) as {
    nodes: Array<{
      type: string;
      status: string;
      outputs: Array<{ sha256: string }>;
      finishedAt?: string;
    }>;
  };
  const characterNode = dag.nodes.find(
    ({ type }) => type === "characters.extract",
  )!;
  characterNode.status = "running";
  characterNode.outputs = [];
  delete characterNode.finishedAt;
  await writeFile(dagPath, `${JSON.stringify(dag, null, 2)}\n`, "utf8");

  const reopened = createProductionEngine({ agentRunner: fixture.runner });
  helperEngines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_recover_character_success",
    input: { packagePath: fixture.packagePath },
  });

  expect(fixture.runner.characterRunCount).toBe(1);
  await expect(
    reopened.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({ status: "unapproved" });
  const recoveredDag = JSON.parse(await readFile(dagPath, "utf8")) as {
    nodes: Array<{
      type: string;
      status: string;
      outputs: Array<{ sha256: string }>;
    }>;
  };
  expect(
    recoveredDag.nodes.find(({ type }) => type === "characters.extract"),
  ).toMatchObject({
    status: "succeeded",
    outputs: [{ sha256: catalogReference.characterDesignsSha256 }],
  });
  expect(characterRun.output!.sha256).not.toBe(
    catalogReference.characterDesignsSha256,
  );
});

test("reopen migrates the exact legacy bundled Character Designer schema, Skill, and Profile before a run", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-characters-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "旧角色设计包.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(
    sourcePath,
    "【正文】：\n十五岁的阿青穿着青布短衫走进城门，左眉有疏的守门人拦住了他。",
    "utf8",
  );
  const runner = new CharacterFixtureRunner();
  let engine = createProductionEngine({ agentRunner: runner });
  helperEngines.push(engine);
  await engine.execute({
    type: "project.create",
    commandId: "command_create_legacy_character_bundle",
    input: { packagePath, title: "旧角色设计包", primaryAspectRatio: "9:16" },
  });
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_legacy_character_source",
    input: { sourcePath, expectedProjectRevision: project.revision },
  });
  const source = (await engine.inspect({ type: "project.sources" }))
    .sources[0]!;
  await engine.execute({
    type: "production.run",
    commandId: "command_analyze_legacy_character_source",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  await engine.execute({
    type: "project.close",
    commandId: "command_close_before_legacy_character_migration",
  });

  const schemaPath = join(
    packagePath,
    "agents/schemas/character-designs.schema.json",
  );
  const skillPath = join(
    packagePath,
    "agents/skills/staticcomic-character-designer/SKILL.md",
  );
  const profilesPath = join(packagePath, "agents/profiles.json");
  const legacySchema = await readFile(
    join(
      process.cwd(),
      "tests/fixtures/ticket-04-character-designs-output.schema.json",
    ),
    "utf8",
  );
  const legacySkill =
    "---\nname: staticcomic-character-designer\ndescription: 主角设计\n---\n\n# 主角设计\n\n识别一至三名主角及其状态，并为配角、场景和道具产生稳定的 Text Identity。\n";
  const legacySchemaSha256 = sha256Text(legacySchema);
  const legacySkillSha256 = sha256Text(legacySkill);
  expect(legacySchemaSha256).toBe(
    "2bfb0f3522e6a209d3cc6b9f4f06f91c100162d7283758fa76ebcc0b259973cd",
  );
  expect(legacySkillSha256).toBe(
    "d5f56ddee633453fd2d2f31fb7608380db4f0b34f4985a4de73d0d711ec9557f",
  );
  const profiles = JSON.parse(
    await readFile(profilesPath, "utf8"),
  ) as AgentProfilesDocument;
  const characterProfile = profiles.profiles.find(
    ({ id }) => id === "agent_profile_character_designer",
  )!;
  characterProfile.skills[0]!.sha256 =
    "fab398e893c51f98b42d4caa4a3ca26218163f34688ea952bb678dee1b8295b1";
  characterProfile.promptTemplate =
    "提取主角、主角状态和 Text Identity，严格按输出 Schema 返回。";
  const customProfile: AgentProfile = {
    ...structuredClone(characterProfile),
    id: "agent_profile_custom_preserved",
    label: "保留的自定义配置",
    role: "custom",
    skills: structuredClone(
      profiles.profiles.find(
        ({ id }) => id === "agent_profile_storyboard_director",
      )!.skills,
    ),
    promptTemplate: "不得被历史内置迁移改写。",
  };
  profiles.profiles.push(customProfile);
  const legacyProfiles = `${JSON.stringify(profiles, null, 2)}\n`;
  const legacyProfilesSha256 = sha256Text(legacyProfiles);
  await writeFile(schemaPath, legacySchema);
  await writeFile(skillPath, legacySkill);
  await writeFile(profilesPath, legacyProfiles);

  engine = createProductionEngine({ agentRunner: runner });
  helperEngines.push(engine);
  await engine.execute({
    type: "project.open",
    commandId: "command_migrate_legacy_character_bundle",
    input: { packagePath },
  });

  const currentSchema = defaultAgentSchemaFiles.find(
    ({ relativePath }) =>
      relativePath === "agents/schemas/character-designs.schema.json",
  )!;
  const currentSkill = defaultProjectSkillFiles.find(
    ({ relativePath }) =>
      relativePath === "agents/skills/staticcomic-character-designer/SKILL.md",
  )!;
  await expect(readFile(schemaPath, "utf8")).resolves.toBe(
    currentSchema.contents,
  );
  await expect(readFile(skillPath, "utf8")).resolves.toBe(
    currentSkill.contents,
  );
  await expect(
    readFile(`${schemaPath}.backup-${legacySchemaSha256}`, "utf8"),
  ).resolves.toBe(legacySchema);
  await expect(
    readFile(
      join(
        packagePath,
        "agents",
        `staticcomic-character-designer.SKILL.md.backup-${legacySkillSha256}`,
      ),
      "utf8",
    ),
  ).resolves.toBe(legacySkill);
  await expect(
    readFile(`${profilesPath}.backup-${legacyProfilesSha256}`, "utf8"),
  ).resolves.toBe(legacyProfiles);
  const migratedProfiles = await engine.inspect({ type: "agent.profiles" });
  const migratedSkills = await engine.inspect({ type: "agent.skills" });
  const currentCharacterSkill = migratedSkills.find(
    ({ id }) => id === "staticcomic-character-designer",
  )!;
  expect(
    migratedProfiles.profiles.find(
      ({ id }) => id === "agent_profile_character_designer",
    )?.skills,
  ).toEqual([
    {
      id: "staticcomic-character-designer",
      sha256: currentCharacterSkill.sha256,
      invocation: "explicit",
    },
  ]);
  expect(
    migratedProfiles.profiles.find(({ id }) => id === customProfile.id),
  ).toEqual(customProfile);

  await engine.execute({
    type: "production.run",
    commandId: "command_run_after_legacy_character_migration",
    input: {
      target: { kind: "character_designs", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  expect(runner.characterRunCount).toBe(1);
  await expect(
    engine.inspect({
      type: "source.character_designs",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({ status: "unapproved", catalog: { revision: 1 } });
});

test("reopen migrates the exact pre-reference-prompt Character Designer bundle", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-characters-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "角色参考图迁移.staticcomic");
  const creator = createProductionEngine();
  helperEngines.push(creator);
  await creator.execute({
    type: "project.create",
    commandId: "command_create_pre_reference_prompt_bundle",
    input: {
      packagePath,
      title: "角色参考图迁移",
      primaryAspectRatio: "9:16",
    },
  });
  await creator.execute({
    type: "project.close",
    commandId: "command_close_pre_reference_prompt_bundle",
  });

  const schemaPath = join(
    packagePath,
    "agents/schemas/character-designs.schema.json",
  );
  const skillPath = join(
    packagePath,
    "agents/skills/staticcomic-character-designer/SKILL.md",
  );
  const profilesPath = join(packagePath, "agents/profiles.json");
  const currentSchema = defaultAgentSchemaFiles.find(
    ({ relativePath }) =>
      relativePath === "agents/schemas/character-designs.schema.json",
  )!;
  const preReferenceSchema = JSON.parse(currentSchema.contents) as {
    $defs: Record<
      string,
      { required?: string[]; properties?: Record<string, unknown> }
    >;
  };
  preReferenceSchema.$defs.characterDesignDraft!.required = [
    "id",
    "identityPrompt",
  ];
  delete preReferenceSchema.$defs.characterDesignDraft!.properties!
    .visualProfile;
  delete preReferenceSchema.$defs.characterVisualProfile;
  const preReferenceSchemaContents = `${JSON.stringify(
    preReferenceSchema,
    null,
    2,
  )}\n`;
  const preReferenceSkill = [
    "---",
    "name: staticcomic-character-designer",
    "description: 主角设计",
    "---",
    "",
    "# 主角设计",
    "",
    "识别不超过三名主角及其状态，并为配角、场景和道具产生稳定的 Text Identity。",
    "",
    "必须遵守以下不变量：",
    "- 每个主角状态只描述可持续的年龄、服装或形态变化，并选择一个唯一 Character Design。",
    "- 瞬时姿势、表情、动作和镜头变化不得新建主角状态。",
    "- 配角、场景和道具只能输出 Text Identity，不得输出 Character Design 或参考图。",
    "- 所有 evidence 使用原始 sourceText 的 JavaScript UTF-16 索引，且不得越出原文。",
    "- 所有主角、状态、设计和 Text Identity 的 ID 必须唯一。",
    "",
  ].join("\n");
  expect(sha256Text(preReferenceSkill)).toBe(
    "ee0aedfd05be761c77363e73629b4e3384a5b62bdb8a780f5d17c02172afd039",
  );
  const profiles = JSON.parse(
    await readFile(profilesPath, "utf8"),
  ) as AgentProfilesDocument;
  const characterProfile = profiles.profiles.find(
    ({ id }) => id === "agent_profile_character_designer",
  )!;
  characterProfile.skills = [
    {
      id: "staticcomic-character-designer",
      sha256:
        "66100f406320c361328282ff0c86a439301b4ff4bf5b1f1fa7fda9b9a7c116fa",
      invocation: "explicit",
    },
  ];
  characterProfile.promptTemplate =
    "提取主角、主角状态和 Text Identity，严格按输出 Schema 返回。";
  const preReferenceProfiles = `${JSON.stringify(profiles, null, 2)}\n`;

  await writeFile(schemaPath, preReferenceSchemaContents, "utf8");
  await writeFile(skillPath, preReferenceSkill, "utf8");
  await writeFile(profilesPath, preReferenceProfiles, "utf8");

  const opener = createProductionEngine();
  helperEngines.push(opener);
  await opener.execute({
    type: "project.open",
    commandId: "command_migrate_pre_reference_prompt_bundle",
    input: { packagePath },
  });

  const currentSkill = defaultProjectSkillFiles.find(
    ({ relativePath }) =>
      relativePath === "agents/skills/staticcomic-character-designer/SKILL.md",
  )!;
  await expect(readFile(schemaPath, "utf8")).resolves.toBe(
    currentSchema.contents,
  );
  await expect(readFile(skillPath, "utf8")).resolves.toBe(
    currentSkill.contents,
  );
  await expect(
    readFile(
      `${schemaPath}.backup-${sha256Text(preReferenceSchemaContents)}`,
      "utf8",
    ),
  ).resolves.toBe(preReferenceSchemaContents);
  await expect(
    readFile(
      join(
        packagePath,
        "agents",
        `staticcomic-character-designer.SKILL.md.backup-${sha256Text(
          preReferenceSkill,
        )}`,
      ),
      "utf8",
    ),
  ).resolves.toBe(preReferenceSkill);
  await expect(
    readFile(
      `${profilesPath}.backup-${sha256Text(preReferenceProfiles)}`,
      "utf8",
    ),
  ).resolves.toBe(preReferenceProfiles);
  const migratedProfiles = await opener.inspect({ type: "agent.profiles" });
  expect(
    migratedProfiles.profiles.find(
      ({ id }) => id === "agent_profile_character_designer",
    ),
  ).toMatchObject({ promptTemplate: characterDesignerPromptTemplate });
});

test("reopen preserves the whole legacy Character Designer bundle when its active built-in Profile was edited", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-characters-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "自定义旧角色包.staticcomic");
  const engine = createProductionEngine();
  helperEngines.push(engine);
  await engine.execute({
    type: "project.create",
    commandId: "command_create_customized_legacy_character_bundle",
    input: {
      packagePath,
      title: "自定义旧角色包",
      primaryAspectRatio: "9:16",
    },
  });
  await engine.execute({
    type: "project.close",
    commandId: "command_close_customized_legacy_character_bundle",
  });

  const schemaPath = join(
    packagePath,
    "agents/schemas/character-designs.schema.json",
  );
  const skillPath = join(
    packagePath,
    "agents/skills/staticcomic-character-designer/SKILL.md",
  );
  const profilesPath = join(packagePath, "agents/profiles.json");
  const legacySchema = await readFile(
    join(
      process.cwd(),
      "tests/fixtures/ticket-04-character-designs-output.schema.json",
    ),
    "utf8",
  );
  const legacySkill =
    "---\nname: staticcomic-character-designer\ndescription: 主角设计\n---\n\n# 主角设计\n\n识别一至三名主角及其状态，并为配角、场景和道具产生稳定的 Text Identity。\n";
  const profiles = JSON.parse(
    await readFile(profilesPath, "utf8"),
  ) as AgentProfilesDocument;
  const characterProfile = profiles.profiles.find(
    ({ id }) => id === "agent_profile_character_designer",
  )!;
  characterProfile.skills[0]!.sha256 =
    "fab398e893c51f98b42d4caa4a3ca26218163f34688ea952bb678dee1b8295b1";
  characterProfile.promptTemplate = "用户自定义的旧版主角设计指令。";
  const customizedProfiles = `${JSON.stringify(profiles, null, 2)}\n`;
  await writeFile(schemaPath, legacySchema);
  await writeFile(skillPath, legacySkill);
  await writeFile(profilesPath, customizedProfiles);
  const schemaEntriesBefore = await readdir(dirname(schemaPath));
  const agentEntriesBefore = await readdir(dirname(profilesPath));

  const opener = createProductionEngine();
  helperEngines.push(opener);
  await opener.execute({
    type: "project.open",
    commandId: "command_preserve_customized_legacy_character_bundle",
    input: { packagePath },
  });

  await expect(readFile(schemaPath, "utf8")).resolves.toBe(legacySchema);
  await expect(readFile(skillPath, "utf8")).resolves.toBe(legacySkill);
  await expect(readFile(profilesPath, "utf8")).resolves.toBe(
    customizedProfiles,
  );
  await expect(readdir(dirname(schemaPath))).resolves.toEqual(
    schemaEntriesBefore,
  );
  await expect(readdir(dirname(profilesPath))).resolves.toEqual(
    agentEntriesBefore,
  );
});

test("legacy Character Designer migration never overwrites a Profile edited after its backup", async () => {
  const legacy =
    await prepareExactLegacyCharacterBundle("迁移期间保留用户配置");
  let reportProfileWriteReady!: () => void;
  const profileWriteReady = new Promise<void>((resolve) => {
    reportProfileWriteReady = resolve;
  });
  let releaseProfileWrite!: () => void;
  const profileWriteRelease = new Promise<void>((resolve) => {
    releaseProfileWrite = resolve;
  });
  const store = new ProjectStore({
    beforeBundledAgentMigrationWrite: async ({ phase, relativePath }) => {
      if (phase === "upgrade" && relativePath === "agents/profiles.json") {
        reportProfileWriteReady();
        await profileWriteRelease;
      }
    },
  });
  const opener = createProductionEngine({ projectStore: store });
  helperEngines.push(opener);
  const opening = opener.execute({
    type: "project.open",
    commandId: "command_open_legacy_bundle_during_profile_edit",
    input: { packagePath: legacy.packagePath },
  });

  await profileWriteReady;
  const profiles = JSON.parse(
    await readFile(legacy.profilesPath, "utf8"),
  ) as AgentProfilesDocument;
  profiles.profiles.find(
    ({ id }) => id === "agent_profile_character_designer",
  )!.promptTemplate = "迁移开始后保存的用户配置不得被覆盖。";
  const editedProfiles = `${JSON.stringify(profiles, null, 2)}\n`;
  await writeFile(legacy.profilesPath, editedProfiles, "utf8");
  releaseProfileWrite();

  await expect(opening).rejects.toMatchObject({ code: "project.open_failed" });
  await expect(readFile(legacy.profilesPath, "utf8")).resolves.toBe(
    editedProfiles,
  );
  await expect(
    readFile(`${legacy.profilesPath}.backup-${legacy.profilesSha256}`, "utf8"),
  ).resolves.toBe(legacy.serializedProfiles);
});

test("legacy Character Designer migration preserves a Profile edited at the final publish boundary", async () => {
  const legacy =
    await prepareExactLegacyCharacterBundle("迁移最终发布保留用户配置");
  const profiles = JSON.parse(
    legacy.serializedProfiles,
  ) as AgentProfilesDocument;
  profiles.profiles.find(
    ({ id }) => id === "agent_profile_character_designer",
  )!.promptTemplate = "最后一次校验后保存的用户配置。";
  const editedProfiles = `${JSON.stringify(profiles, null, 2)}\n`;
  let injected = false;
  const store = new ProjectStore({
    beforeProjectStoragePathOperation: async (access: {
      operation: string;
      phase?: string;
      relativePath: string;
    }) => {
      if (
        !injected &&
        access.operation === "rename" &&
        access.phase === "upgrade" &&
        access.relativePath === "agents/profiles.json"
      ) {
        injected = true;
        await writeFile(legacy.profilesPath, editedProfiles, "utf8");
      }
    },
  } as unknown as ConstructorParameters<typeof ProjectStore>[0]);
  const opener = createProductionEngine({ projectStore: store });
  helperEngines.push(opener);

  await expect(
    opener.execute({
      type: "project.open",
      commandId: "command_open_legacy_bundle_at_final_profile_publish",
      input: { packagePath: legacy.packagePath },
    }),
  ).rejects.toMatchObject({ code: "project.open_failed" });
  expect(injected).toBe(true);
  await expect(readFile(legacy.profilesPath, "utf8")).resolves.toBe(
    editedProfiles,
  );
});

test("legacy Character Designer backup copy rejects an exchanged Schema parent without external residue", async () => {
  const legacy = await prepareExactLegacyCharacterBundle("迁移备份父目录交换");
  const parentPath = dirname(legacy.schemaPath);
  const outsideParent = join(
    dirname(legacy.packagePath),
    "outside-schema-backup",
  );
  const expectedEntries = (await readdir(parentPath)).sort();
  let swapped = false;
  const store = new ProjectStore({
    beforeProjectStoragePathOperation: async (access) => {
      if (
        !swapped &&
        access.operation === "copy" &&
        access.purpose === "agent_migration_backup" &&
        access.phase === "backup" &&
        access.relativePath.startsWith(
          "agents/schemas/character-designs.schema.json.backup-",
        )
      ) {
        swapped = true;
        await rename(parentPath, outsideParent);
        await symlink(outsideParent, parentPath, "dir");
      }
    },
  });
  const opener = createProductionEngine({ projectStore: store });
  helperEngines.push(opener);

  try {
    await expect(
      opener.execute({
        type: "project.open",
        commandId: "command_reject_schema_backup_parent_exchange",
        input: { packagePath: legacy.packagePath },
      }),
    ).rejects.toMatchObject({ code: expect.any(String) });
    expect(swapped).toBe(true);
    await expect(readdir(outsideParent)).resolves.toEqual(expectedEntries);
    await expect(
      readFile(join(outsideParent, basename(legacy.schemaPath))),
    ).resolves.toEqual(Buffer.from(legacy.legacySchema, "utf8"));
  } finally {
    if (swapped) {
      await unlink(parentPath);
      await rename(outsideParent, parentPath);
    }
  }
});

test("legacy Character Designer migration retains a recovery guard when the published Profile is edited in place", async () => {
  const legacy =
    await prepareExactLegacyCharacterBundle("迁移发布后保留用户配置");
  const profiles = JSON.parse(
    legacy.serializedProfiles,
  ) as AgentProfilesDocument;
  profiles.profiles.find(
    ({ id }) => id === "agent_profile_character_designer",
  )!.promptTemplate = "发布后原位写入的用户配置。";
  const editedProfiles = `${JSON.stringify(profiles, null, 2)}\n`;
  let injected = false;
  const store = new ProjectStore({
    beforeProjectStoragePathOperation: async ({
      operation,
      phase,
      relativePath,
    }) => {
      if (
        !injected &&
        operation === "verify" &&
        phase === "upgrade" &&
        relativePath === "agents/profiles.json"
      ) {
        injected = true;
        await writeFile(legacy.profilesPath, editedProfiles, "utf8");
      }
    },
  });
  const opener = createProductionEngine({ projectStore: store });
  helperEngines.push(opener);

  await expect(
    opener.execute({
      type: "project.open",
      commandId: "command_retain_profile_guard_after_publish_edit",
      input: { packagePath: legacy.packagePath },
    }),
  ).rejects.toMatchObject({ code: "project.open_failed" });
  expect(injected).toBe(true);
  await expect(readFile(legacy.profilesPath, "utf8")).resolves.toBe(
    editedProfiles,
  );
  const recoveryEntries = (await readdir(dirname(legacy.profilesPath))).filter(
    (entry) => /^\.profiles\.json\.migration-recovery-/u.test(entry),
  );
  expect(recoveryEntries).toHaveLength(1);
  await expect(
    readFile(join(dirname(legacy.profilesPath), recoveryEntries[0]!), "utf8"),
  ).resolves.toBe(legacy.serializedProfiles);
});

test("legacy Character Designer cleanup never deletes a concurrent file that wins after the final ownership check", async () => {
  const legacy =
    await prepareExactLegacyCharacterBundle("迁移清理保留并发文件");
  const competitorBytes = Buffer.from("并发用户文件不得被清理。\n", "utf8");
  const competitorStagePath = join(
    dirname(legacy.packagePath),
    "concurrent-cleanup-winner.txt",
  );
  let recoveryPath = "";
  const store = new ProjectStore({
    beforeProjectStoragePathOperation: async ({
      operation,
      phase,
      relativePath,
    }) => {
      if (
        recoveryPath.length === 0 &&
        operation === "cleanup" &&
        phase === "upgrade" &&
        /\.migration-recovery-/u.test(relativePath)
      ) {
        recoveryPath = join(legacy.packagePath, relativePath);
        await writeFile(competitorStagePath, competitorBytes);
        await rename(competitorStagePath, recoveryPath);
      }
    },
  });
  const opener = createProductionEngine({ projectStore: store });
  helperEngines.push(opener);

  await expect(
    opener.execute({
      type: "project.open",
      commandId: "command_preserve_cleanup_winner",
      input: { packagePath: legacy.packagePath },
    }),
  ).rejects.toMatchObject({ code: "project.open_failed" });
  expect(recoveryPath).not.toBe("");
  await expect(readFile(recoveryPath)).resolves.toEqual(competitorBytes);
  await expect(
    readFile(
      `${legacy.schemaPath}.backup-${sha256Text(legacy.legacySchema)}`,
      "utf8",
    ),
  ).resolves.toBe(legacy.legacySchema);
});

test("legacy Character Designer cleanup retains an authority edited through an already-open file handle", async () => {
  const legacy =
    await prepareExactLegacyCharacterBundle("迁移清理保留已打开文件");
  const editedBytes = Buffer.from("已打开文件描述符写入的用户内容。\n", "utf8");
  let authorityPath = "";
  let authorityHandle: Awaited<ReturnType<typeof open>> | null = null;
  let edited = false;
  const store = new ProjectStore({
    beforeProjectStoragePathOperation: async ({
      operation,
      phase,
      relativePath,
    }) => {
      if (
        authorityHandle === null &&
        operation === "cleanup" &&
        phase === "upgrade" &&
        /\.migration-recovery-/u.test(relativePath)
      ) {
        authorityPath = join(legacy.packagePath, relativePath);
        authorityHandle = await open(authorityPath, "r+");
        return;
      }
      if (
        !edited &&
        authorityHandle !== null &&
        operation === "cleanup_verify" &&
        phase === "upgrade" &&
        join(legacy.packagePath, relativePath) === authorityPath
      ) {
        await authorityHandle.truncate(0);
        await authorityHandle.writeFile(editedBytes);
        await authorityHandle.sync();
        await authorityHandle.close();
        authorityHandle = null;
        edited = true;
      }
    },
  });
  const opener = createProductionEngine({ projectStore: store });
  helperEngines.push(opener);

  try {
    await expect(
      opener.execute({
        type: "project.open",
        commandId: "command_preserve_open_authority_handle",
        input: { packagePath: legacy.packagePath },
      }),
    ).rejects.toMatchObject({ code: "project.open_failed" });
    expect(edited).toBe(true);
    expect(authorityPath).not.toBe("");
    await expect(readFile(authorityPath)).resolves.toEqual(editedBytes);
  } finally {
    await (authorityHandle as Awaited<ReturnType<typeof open>> | null)?.close();
  }
});

test("legacy Character Designer rollback preserves a Schema edited at the final restore boundary", async () => {
  const legacy =
    await prepareExactLegacyCharacterBundle("迁移最终回滚保留用户模式");
  const editedSchema = '{"title":"回滚发布前保存的用户 Schema"}\n';
  let injected = false;
  const store = new ProjectStore({
    beforeBundledAgentMigrationWrite: ({
      phase,
      relativePath,
    }: {
      phase: "upgrade" | "rollback";
      relativePath: string;
    }) => {
      if (
        phase === "upgrade" &&
        relativePath === "agents/skills/staticcomic-character-designer/SKILL.md"
      ) {
        throw new Error("fixture stops migration after the Schema upgrade");
      }
    },
    beforeProjectStoragePathOperation: async ({
      operation,
      phase,
      relativePath,
    }: {
      operation: string;
      phase?: string;
      relativePath: string;
    }) => {
      if (
        !injected &&
        operation === "rename" &&
        phase === "rollback" &&
        relativePath === "agents/schemas/character-designs.schema.json"
      ) {
        injected = true;
        await writeFile(legacy.schemaPath, editedSchema, "utf8");
      }
    },
  } as unknown as ConstructorParameters<typeof ProjectStore>[0]);
  const opener = createProductionEngine({ projectStore: store });
  helperEngines.push(opener);

  await expect(
    opener.execute({
      type: "project.open",
      commandId: "command_open_legacy_bundle_at_final_schema_restore",
      input: { packagePath: legacy.packagePath },
    }),
  ).rejects.toMatchObject({ code: "project.open_failed" });
  expect(injected).toBe(true);
  await expect(readFile(legacy.schemaPath, "utf8")).resolves.toBe(editedSchema);
});

test.each([
  {
    label: "Schema",
    relativePath: "agents/schemas/character-designs.schema.json",
    target: (
      legacy: Awaited<ReturnType<typeof prepareExactLegacyCharacterBundle>>,
    ) => legacy.schemaPath,
  },
  {
    label: "Skill",
    relativePath: "agents/skills/staticcomic-character-designer/SKILL.md",
    target: (
      legacy: Awaited<ReturnType<typeof prepareExactLegacyCharacterBundle>>,
    ) => legacy.skillPath,
  },
  {
    label: "Profile",
    relativePath: "agents/profiles.json",
    target: (
      legacy: Awaited<ReturnType<typeof prepareExactLegacyCharacterBundle>>,
    ) => legacy.profilesPath,
  },
])(
  "legacy Character Designer $label publication restores an exchanged parent without leaving external writes",
  async ({ label, relativePath, target }) => {
    const legacy = await prepareExactLegacyCharacterBundle(
      `迁移父目录交换${label}`,
    );
    const targetPath = target(legacy);
    const parentPath = dirname(targetPath);
    const outsideParent = join(
      dirname(legacy.packagePath),
      `outside-${label.toLocaleLowerCase("en-US")}`,
    );
    const beforeBytes = await readFile(targetPath);
    let swapped = false;
    const store = new ProjectStore({
      beforeProjectStoragePathOperation: async (access) => {
        if (
          !swapped &&
          access.operation === "rename" &&
          access.phase === "upgrade" &&
          access.relativePath === relativePath
        ) {
          swapped = true;
          await rename(parentPath, outsideParent);
          await symlink(outsideParent, parentPath, "dir");
        }
      },
    });
    const opener = createProductionEngine({ projectStore: store });
    helperEngines.push(opener);

    try {
      await expect(
        opener.execute({
          type: "project.open",
          commandId: `command_reject_${label}_parent_exchange`,
          input: { packagePath: legacy.packagePath },
        }),
      ).rejects.toMatchObject({ code: expect.any(String) });
      expect(swapped).toBe(true);
      await expect(
        readFile(join(outsideParent, basename(targetPath))),
      ).resolves.toEqual(beforeBytes);
      await expect(readdir(outsideParent)).resolves.not.toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^\..+\.migration-(?:recovery|stage)-/u),
        ]),
      );
    } finally {
      if (swapped) {
        await unlink(parentPath);
        await rename(outsideParent, parentPath);
      }
    }
  },
);

test.each([
  {
    label: "Character Designer output",
    purpose: "character_designer_output" as const,
    parentRelativePath: "agents/outputs",
  },
  {
    label: "Character Design catalog",
    purpose: "character_catalog" as const,
    parentRelativePath: "characters",
  },
])(
  "$label publication removes only its staged inode after a parent exchange",
  async ({ label, purpose, parentRelativePath }) => {
    let packagePath = "";
    let outsideParent = "";
    let expectedEntries: string[] = [];
    let swapped = false;
    const store = new ProjectStore({
      beforeProjectStoragePathOperation: async (access) => {
        if (
          !swapped &&
          access.operation === "link" &&
          access.phase === "create" &&
          access.purpose === purpose
        ) {
          const parentPath = join(packagePath, parentRelativePath);
          outsideParent = join(
            dirname(packagePath),
            `outside-${purpose.replaceAll("_", "-")}`,
          );
          await rename(parentPath, outsideParent);
          await symlink(outsideParent, parentPath, "dir");
          swapped = true;
        }
      },
    });
    const fixture = await createAnalyzedCharacterProject(
      `角色发布父目录交换${label}`,
      store,
    );
    packagePath = fixture.packagePath;
    expectedEntries = (
      await readdir(join(packagePath, parentRelativePath))
    ).sort();

    try {
      await expect(
        fixture.engine.execute({
          type: "production.run",
          commandId: `command_reject_${purpose}_parent_exchange`,
          input: {
            target: {
              kind: "character_designs",
              sourceId: fixture.source.id,
            },
            expectedSourceSha256: fixture.source.sha256,
          },
        }),
      ).rejects.toMatchObject({ code: expect.any(String) });
      expect(swapped).toBe(true);
      await expect(readdir(outsideParent)).resolves.toEqual(expectedEntries);
    } finally {
      if (swapped) {
        const parentPath = join(packagePath, parentRelativePath);
        await unlink(parentPath);
        await rename(outsideParent, parentPath);
      }
    }
  },
);

test("an invalid Character Designer result is sanitized, audited, and retryable", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-characters-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "角色重试.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(
    sourcePath,
    "【正文】：\n十五岁的阿青穿着青布短衫走进城门，左眉有疏的守门人拦住了他。",
    "utf8",
  );
  const runner = new CharacterFixtureRunner();
  const engine = createProductionEngine({ agentRunner: runner });
  await engine.execute({
    type: "project.create",
    commandId: "command_create_retry_project",
    input: { packagePath, title: "角色重试", primaryAspectRatio: "9:16" },
  });
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_retry_source",
    input: { sourcePath, expectedProjectRevision: project.revision },
  });
  const source = (await engine.inspect({ type: "project.sources" }))
    .sources[0]!;
  await engine.execute({
    type: "production.run",
    commandId: "command_analyze_retry_source",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });

  runner.returnInvalidCharacter = true;
  await expect(
    engine.execute({
      type: "production.run",
      commandId: "command_invalid_character_result",
      input: {
        target: { kind: "character_designs", sourceId: source.id },
        expectedSourceSha256: source.sha256,
      },
    }),
  ).rejects.toMatchObject({
    code: "character_designer.schema_invalid",
    retryable: true,
  });
  await expect(
    engine.inspect({
      type: "source.character_designs",
      input: { sourceId: source.id },
    }),
  ).resolves.toEqual({
    sourceId: source.id,
    status: "failed",
    catalog: null,
    problem: {
      code: "character_designer.schema_invalid",
      messageKey: "character_designs.invalid",
      retryable: true,
    },
  });

  const failedRuns = await readCharacterAgentRuns(packagePath);
  expect(failedRuns).toHaveLength(1);
  expect(failedRuns[0]).toMatchObject({
    role: "character_designer",
    attempt: 1,
    status: "failed",
    problem: {
      code: "character_designer.schema_invalid",
      messageKey: "character_designs.invalid",
      retryable: true,
    },
  });
  expect(JSON.stringify(failedRuns)).not.toContain("SECRET_CHARACTER_MARKER");

  runner.returnInvalidCharacter = false;
  await engine.execute({
    type: "production.run",
    commandId: "command_retry_character_result",
    input: {
      target: { kind: "character_designs", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  const retriedRuns = await readCharacterAgentRuns(packagePath);
  expect(retriedRuns).toHaveLength(2);
  const succeeded = retriedRuns.find(({ status }) => status === "succeeded")!;
  expect(succeeded).toMatchObject({
    attempt: 2,
    retryOfRunId: failedRuns[0]!.id,
  });
  await engine.execute({
    type: "project.close",
    commandId: "command_close_retry",
  });
});

test("a Codex-style Character Designer inference result is hydrated before project persistence", async () => {
  const fixture = await createAnalyzedCharacterProject("角色推理本地补全");
  fixture.runner.returnInferenceCharacter = true;

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_hydrate_character_inference",
    input: {
      target: { kind: "character_designs", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
    },
  });

  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    status: "unapproved",
    catalog: {
      protagonists: [
        {
          id: "character_1",
          name: "阿青",
          aliases: ["青崽"],
          states: [
            {
              id: "character_state_1_1",
              label: "少年",
              ageDescription: "十五岁",
              characterDesignId: "character_design_1_1",
            },
          ],
        },
      ],
      characterDesigns: [
        {
          id: "character_design_1_1",
          stateId: "character_state_1_1",
          identityPrompt: "清瘦少年，束发，青布短衫",
        },
      ],
      textIdentities: [
        {
          id: "identity_1",
          kind: "supporting_character",
          name: "守门人",
          aliases: ["老守卫"],
          description: "年长守卫，左眉有疏。",
        },
      ],
    },
  });
  const snapshot = await fixture.engine.inspect({
    type: "source.character_designs",
    input: { sourceId: fixture.source.id },
  });
  expect(snapshot.catalog?.characterDesigns[0]).not.toHaveProperty(
    "negativePrompt",
  );
  expect(snapshot.catalog?.textIdentities[0]).not.toHaveProperty(
    "negativeDescription",
  );
  expect(fixture.runner.characterRunCount).toBe(1);
});

test("concurrent Character Design edits from one revision allow one winner without losing it", async () => {
  const fixture = await createGeneratedCharacterProject("角色并发写入");
  const before = await fixture.engine.inspect({ type: "project.snapshot" });
  const base = {
    sourceId: fixture.source.id,
    expectedProjectRevision: before.revision,
    expectedCatalogRevision: 1,
  };

  const settled = await Promise.allSettled([
    fixture.engine.execute({
      type: "characters.catalog.change",
      commandId: "command_concurrent_prompt",
      input: {
        ...base,
        change: {
          type: "character_design.set",
          characterDesignId: "character_design_young",
          identityPrompt: "并发写入后的少年身份",
        },
      },
    }),
    fixture.engine.execute({
      type: "characters.catalog.change",
      commandId: "command_concurrent_identity",
      input: {
        ...base,
        change: {
          type: "text_identity.set",
          textIdentityId: "identity_guard",
          description: "并发写入后的守门人身份",
        },
      },
    }),
  ]);

  expect(settled.filter(({ status }) => status === "fulfilled")).toHaveLength(
    1,
  );
  const rejected = settled.find(({ status }) => status === "rejected");
  expect(rejected).toMatchObject({
    status: "rejected",
    reason: {
      code: expect.stringMatching(
        /^(project\.revision_stale|character_designs\.revision_stale)$/u,
      ),
    },
  });
  const catalog = (
    await fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    })
  ).catalog!;
  expect(catalog.revision).toBe(2);
  const promptChanged =
    catalog.characterDesigns[0]!.identityPrompt === "并发写入后的少年身份";
  const identityChanged =
    catalog.textIdentities[0]!.description === "并发写入后的守门人身份";
  expect([promptChanged, identityChanged].filter(Boolean)).toHaveLength(1);
});

test("changing a Protagonist State unapproves its linked Character Design while a no-op preserves ready", async () => {
  const invalidation = new FixtureCharacterInvalidationAdapter();
  const fixture = await createGeneratedCharacterProject(
    "角色状态审批失效",
    invalidation,
  );
  let project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_approve_young_design",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 1,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        approvalStatus: "approved",
      },
    },
  });
  project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_approve_guard_identity",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 2,
      change: {
        type: "text_identity.set",
        textIdentityId: "identity_guard",
        approvalStatus: "approved",
      },
    },
  });
  const ready = await fixture.engine.inspect({
    type: "source.character_designs",
    input: { sourceId: fixture.source.id },
  });
  expect(ready).toMatchObject({
    status: "ready",
    catalog: { revision: 3 },
  });

  project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_save_unchanged_young_state",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 3,
      change: {
        type: "protagonist_state.set",
        stateId: "character_state_young",
        label: "少年",
        triggerDescription: "十五岁时",
        ageDescription: "十五岁",
        clothingDescription: null,
        formDescription: null,
      },
    },
  });
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    status: "ready",
    catalog: {
      revision: 3,
      characterDesigns: [{ approvalStatus: "approved" }],
    },
  });
  expect(invalidation.invalidated).toEqual([]);

  await fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_change_young_state",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 3,
      change: {
        type: "protagonist_state.set",
        stateId: "character_state_young",
        ageDescription: "十六岁",
        clothingDescription: "深青色短衫",
        formDescription: "左肩留有旧伤",
      },
    },
  });
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    status: "unapproved",
    catalog: {
      revision: 4,
      protagonists: [
        {
          states: [
            {
              ageDescription: "十六岁",
              clothingDescription: "深青色短衫",
              formDescription: "左肩留有旧伤",
            },
          ],
        },
      ],
      characterDesigns: [{ approvalStatus: "unapproved" }],
    },
  });
  expect(invalidation.invalidated).toEqual([
    {
      promptIds: ["prompt_young"],
      imageJobIds: ["image_job_young"],
      candidateSelectionIds: ["selection_young"],
      renderIds: ["render_episode_01"],
    },
  ]);
});

test("a Character Design edit and another Project manifest writer cannot overwrite each other", async () => {
  let releaseLexiconWrite: () => void = () => {};
  let markLexiconWriteStarted: () => void = () => {};
  const lexiconWriteStarted = new Promise<void>((resolve) => {
    markLexiconWriteStarted = resolve;
  });
  const lexiconWriteRelease = new Promise<void>((resolve) => {
    releaseLexiconWrite = resolve;
  });
  const projectStore = new ProjectStore({
    beforeSourceStorageAccess: async ({ access, relativePath }) => {
      if (
        access === "write" &&
        relativePath.includes("pronunciation-lexicon")
      ) {
        markLexiconWriteStarted();
        await lexiconWriteRelease;
      }
    },
  });
  const fixture = await createGeneratedCharacterProject(
    "角色跨域并发写入",
    new FixtureCharacterInvalidationAdapter(),
    projectStore,
  );
  const before = await fixture.engine.inspect({ type: "project.snapshot" });
  const lexiconWrite = fixture.engine.execute({
    type: "project.pronunciation_lexicon.save",
    commandId: "command_cross_domain_lexicon",
    input: {
      expectedProjectRevision: before.revision,
      entries: [{ term: "阿青", pronunciation: "a1 qing1" }],
    },
  });
  await lexiconWriteStarted;
  const characterWrite = fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_cross_domain_character",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: before.revision,
      expectedCatalogRevision: 1,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        identityPrompt: "跨域并发后的角色身份",
      },
    },
  });
  await expect(characterWrite).resolves.toMatchObject({ status: "accepted" });
  releaseLexiconWrite();
  const settled = await Promise.allSettled([lexiconWrite]);

  expect(settled.filter(({ status }) => status === "rejected")).toHaveLength(1);
  const catalog = (
    await fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    })
  ).catalog!;
  const lexicon = await fixture.engine.inspect({
    type: "project.pronunciation_lexicon",
  });
  const characterWon =
    catalog.characterDesigns[0]!.identityPrompt === "跨域并发后的角色身份";
  const lexiconWon = lexicon.entries.length === 1;
  expect([characterWon, lexiconWon].filter(Boolean)).toHaveLength(1);
});

test("a failed downstream invalidation leaves the Character Design mutation retryable", async () => {
  const invalidation = new FailOnceCharacterInvalidationAdapter();
  const fixture = await createGeneratedCharacterProject(
    "角色失效重试",
    invalidation,
  );
  const before = await fixture.engine.inspect({ type: "project.snapshot" });
  const command = {
    type: "characters.catalog.change" as const,
    commandId: "command_retryable_invalidation",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: before.revision,
      expectedCatalogRevision: 1,
      change: {
        type: "character_design.set" as const,
        characterDesignId: "character_design_young",
        identityPrompt: "失效完成后再发布的新身份",
      },
    },
  };

  await expect(fixture.engine.execute(command)).rejects.toThrow(
    "fixture downstream invalidation failed",
  );
  await expect(
    fixture.engine.inspect({ type: "project.snapshot" }),
  ).resolves.toMatchObject({ revision: before.revision });
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    catalog: {
      revision: 1,
      characterDesigns: [
        {
          id: "character_design_young",
          identityPrompt: "清瘦少年，束发，青布短衫",
        },
      ],
    },
  });

  await expect(fixture.engine.execute(command)).resolves.toMatchObject({
    status: "accepted",
  });
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    catalog: {
      revision: 2,
      characterDesigns: [
        {
          id: "character_design_young",
          identityPrompt: "失效完成后再发布的新身份",
        },
      ],
    },
  });
});

test("reopen marks Character Designs stale when the active Character Designer profile changes", async () => {
  const fixture = await createGeneratedCharacterProject("角色配置变化");
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_before_profile_change",
  });
  const profilesPath = join(fixture.packagePath, "agents/profiles.json");
  const profiles = JSON.parse(await readFile(profilesPath, "utf8")) as {
    profiles: Array<{ id: string; promptTemplate: string }>;
  };
  const characterDesigner = profiles.profiles.find(
    ({ id }) => id === "agent_profile_character_designer",
  )!;
  characterDesigner.promptTemplate = `${characterDesigner.promptTemplate}\n只保留可观察的视觉特征。`;
  await writeFile(
    profilesPath,
    `${JSON.stringify(profiles, null, 2)}\n`,
    "utf8",
  );

  const reopened = createProductionEngine({ agentRunner: fixture.runner });
  helperEngines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_after_profile_change",
    input: { packagePath: fixture.packagePath },
  });
  await expect(
    reopened.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({ status: "stale" });
  await reopened.execute({
    type: "production.run",
    commandId: "command_regenerate_after_profile_change",
    input: {
      target: { kind: "character_designs", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
    },
  });
  expect(fixture.runner.characterRunCount).toBe(2);
});

test("reopen resolves the Script Editor and Character Designer runtimes once each, then stales designs when the Character Designer fingerprint changes", async () => {
  const fixture = await createGeneratedCharacterProject("角色运行环境变化");
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_before_character_runtime_change",
  });
  const resolveCountBeforeReopen = fixture.runner.resolveCount;
  fixture.runner.executionFingerprint = "b".repeat(64);

  const reopened = createProductionEngine({ agentRunner: fixture.runner });
  helperEngines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_after_character_runtime_change",
    input: { packagePath: fixture.packagePath },
  });

  // ProjectStore checks the Character Designer authority; post-open recovery
  // also checks Script Analysis before any resumable narration can continue.
  expect(fixture.runner.resolveCount - resolveCountBeforeReopen).toBe(2);
  await expect(
    reopened.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({ status: "stale" });
});

test("reopen remains available and stales Character Designs when its runtime cannot resolve", async () => {
  const fixture = await createGeneratedCharacterProject("角色运行环境不可用");
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_before_character_runtime_unavailable",
  });
  const resolveCountBeforeReopen = fixture.runner.resolveCount;
  fixture.runner.resolveFailure = new Error("fixture runtime unavailable");

  const reopened = createProductionEngine({ agentRunner: fixture.runner });
  helperEngines.push(reopened);
  await expect(
    reopened.execute({
      type: "project.open",
      commandId: "command_reopen_with_character_runtime_unavailable",
      input: { packagePath: fixture.packagePath },
    }),
  ).resolves.toMatchObject({ status: "accepted" });

  expect(fixture.runner.resolveCount - resolveCountBeforeReopen).toBe(2);
  await expect(
    reopened.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({ status: "stale" });
});

test("a deferred Project open performs bounded Script runtime revalidation before local recovery", async () => {
  const fixture = await createGeneratedCharacterProject("延后运行身份校验");
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_before_deferred_runtime_authority_open",
  });
  const resolveCountBeforeOpen = fixture.runner.resolveCount;
  const reopened = createProductionEngine({
    agentRunner: fixture.runner,
    deferPostOpenRecovery: true,
  });
  helperEngines.push(reopened);

  await reopened.execute({
    type: "project.open",
    commandId: "command_open_before_runtime_authority_resume",
    input: { packagePath: fixture.packagePath },
  });

  expect(fixture.runner.resolveCount - resolveCountBeforeOpen).toBe(0);
  await reopened.execute({
    type: "project.resume",
    commandId: "command_resume_runtime_authorities_after_identity",
  });
  expect(fixture.runner.resolveCount - resolveCountBeforeOpen).toBe(1);
});

test("a deferred Project resume does not wait indefinitely for Agent runtime reconciliation", async () => {
  const fixture = await createGeneratedCharacterProject("延后运行身份超时");
  const revisionBeforeDeferredOpen = (
    await fixture.engine.inspect({ type: "project.snapshot" })
  ).revision;
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_before_deferred_runtime_timeout",
  });
  const resolveAfterGate = fixture.runner.resolve.bind(fixture.runner);
  const runtimeGateControl: { release: () => void } = { release: () => {} };
  const runtimeGate = new Promise<void>((resolve) => {
    runtimeGateControl.release = resolve;
  });
  fixture.runner.resolve = async (request) => {
    await runtimeGate;
    return resolveAfterGate(request);
  };
  const reopened = createProductionEngine({
    agentRunner: fixture.runner,
    deferPostOpenRecovery: true,
    initialResumeRuntimeRevalidationTimeoutMs: 5,
  });
  helperEngines.push(reopened);

  await reopened.execute({
    type: "project.open",
    commandId: "command_open_before_deferred_runtime_timeout",
    input: { packagePath: fixture.packagePath },
  });
  const resume = reopened.execute({
    type: "project.resume",
    commandId: "command_resume_with_deferred_runtime_timeout",
  });

  try {
    const outcome = await Promise.race([
      resume.then(() => "resumed" as const),
      new Promise<"timed_out">((resolve) => {
        setTimeout(() => resolve("timed_out"), 100);
      }),
    ]);
    expect(outcome).toBe("resumed");
    await expect(
      reopened.inspect({ type: "project.sources" }),
    ).resolves.toMatchObject({
      sources: [{ id: fixture.source.id, analysisStatus: "complete" }],
    });
    await expect(
      reopened.inspect({ type: "project.snapshot" }),
    ).resolves.toMatchObject({ revision: revisionBeforeDeferredOpen });
  } finally {
    runtimeGateControl.release();
    await resume;
  }
});

test("reopen reconciles a user-edited catalog SHA back into the Character Designs DAG output", async () => {
  const fixture = await createGeneratedCharacterProject("角色输出对账");
  const before = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_edit_before_output_reconcile",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: before.revision,
      expectedCatalogRevision: 1,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        identityPrompt: "用户确认后的稳定角色身份",
      },
    },
  });
  const manifest = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as { sources: Array<{ characterDesignsSha256: string }> };
  const activeSha = manifest.sources[0]!.characterDesignsSha256;
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_before_output_reconcile",
  });
  const dagPath = join(fixture.packagePath, "dag/state.json");
  const dag = JSON.parse(await readFile(dagPath, "utf8")) as {
    nodes: Array<{ type: string; outputs: Array<{ sha256: string }> }>;
  };
  const characterNode = dag.nodes.find(
    ({ type }) => type === "characters.extract",
  )!;
  characterNode.outputs[0]!.sha256 = "0".repeat(64);
  await writeFile(dagPath, `${JSON.stringify(dag, null, 2)}\n`, "utf8");

  const reopened = createProductionEngine({ agentRunner: fixture.runner });
  helperEngines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_for_output_reconcile",
    input: { packagePath: fixture.packagePath },
  });
  await expect(
    reopened.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    status: "unapproved",
    catalog: { revision: 2 },
  });
  const reconciledDag = JSON.parse(await readFile(dagPath, "utf8")) as {
    nodes: Array<{ type: string; outputs: Array<{ sha256: string }> }>;
  };
  expect(
    reconciledDag.nodes.find(({ type }) => type === "characters.extract")!
      .outputs[0]!.sha256,
  ).toBe(activeSha);
});

test("rerunning Character Designs bypasses a damaged active catalog and regenerates it", async () => {
  const fixture = await createGeneratedCharacterProject("角色目录自愈");
  const manifest = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as { sources: Array<{ characterDesignsPath: string }> };
  await writeFile(
    join(fixture.packagePath, manifest.sources[0]!.characterDesignsPath),
    "damaged catalog",
    "utf8",
  );

  await expect(
    fixture.engine.execute({
      type: "production.run",
      commandId: "command_regenerate_damaged_catalog",
      input: {
        target: { kind: "character_designs", sourceId: fixture.source.id },
        expectedSourceSha256: fixture.source.sha256,
      },
    }),
  ).resolves.toMatchObject({ status: "accepted" });
  expect(fixture.runner.characterRunCount).toBe(2);
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    status: "unapproved",
    catalog: { revision: 1 },
  });
});

test("a failed Local Reference invalidation keeps the catalog import retryable", async () => {
  const invalidation = new FailOnceCharacterInvalidationAdapter();
  const fixture = await createGeneratedCharacterProject(
    "角色参考图失效重试",
    invalidation,
  );
  const referencePath = join(fixture.rootPath, "retry-reference.png");
  await writeFile(referencePath, validReferencePng);
  const before = await fixture.engine.inspect({ type: "project.snapshot" });
  const command = {
    type: "characters.reference.import" as const,
    commandId: "command_retry_reference_invalidation",
    input: {
      sourceId: fixture.source.id,
      characterDesignId: "character_design_young",
      sourcePath: referencePath,
      expectedProjectRevision: before.revision,
      expectedCatalogRevision: 1,
    },
  };

  await expect(fixture.engine.execute(command)).rejects.toMatchObject({
    code: "character_reference.import_failed",
  });
  await expect(
    fixture.engine.inspect({ type: "project.snapshot" }),
  ).resolves.toMatchObject({ revision: before.revision });
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    catalog: {
      revision: 1,
      characterDesigns: [{ localReferences: [] }],
    },
  });
  await expect(
    readdir(
      join(fixture.packagePath, "characters/references/character_design_young"),
    ),
  ).resolves.toEqual([]);
  await expect(fixture.engine.execute(command)).resolves.toMatchObject({
    status: "accepted",
  });
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    catalog: {
      revision: 2,
      characterDesigns: [{ localReferences: [{ mediaType: "image/png" }] }],
    },
  });
});

test("Local Reference import rejects a Character directory replaced during invalidation without writing outside the Project", async () => {
  let swapReferenceDirectory: () => Promise<void> = async () => {};
  const invalidation = new CallbackCharacterInvalidationAdapter(async () => {
    await swapReferenceDirectory();
  });
  const fixture = await createGeneratedCharacterProject(
    "角色参考图目录竞争",
    invalidation,
  );
  const sourceReferencePath = join(fixture.rootPath, "directory-race.png");
  await writeFile(sourceReferencePath, validReferencePng);
  const designDirectory = join(
    fixture.packagePath,
    "characters/references/character_design_young",
  );
  const displacedDirectory = `${designDirectory}.displaced`;
  const outsideDirectory = join(fixture.rootPath, "outside-reference-target");
  await mkdir(outsideDirectory);
  swapReferenceDirectory = async () => {
    await rename(designDirectory, displacedDirectory);
    await symlink(outsideDirectory, designDirectory, "dir");
  };
  const project = await fixture.engine.inspect({ type: "project.snapshot" });

  await expect(
    fixture.engine.execute({
      type: "characters.reference.import",
      commandId: "command_import_reference_after_directory_swap",
      input: {
        sourceId: fixture.source.id,
        characterDesignId: "character_design_young",
        sourcePath: sourceReferencePath,
        expectedProjectRevision: project.revision,
        expectedCatalogRevision: 1,
      },
    }),
  ).rejects.toMatchObject({ code: "character_reference.import_failed" });
  await expect(readdir(outsideDirectory)).resolves.toEqual([]);
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    catalog: { revision: 1, characterDesigns: [{ localReferences: [] }] },
  });
});

test("a failed reference catalog commit rolls back only its own immutable file and a concurrent retry wins", async () => {
  const store = new FailFirstReferenceCatalogPersistProjectStore();
  const fixture = await createGeneratedCharacterProject(
    "角色参考图并发回滚",
    new FixtureCharacterInvalidationAdapter(),
    store,
  );
  const referencePath = join(fixture.rootPath, "concurrent-reference.png");
  await writeFile(referencePath, validReferencePng);
  const before = await fixture.engine.inspect({ type: "project.snapshot" });
  const input = {
    sourceId: fixture.source.id,
    characterDesignId: "character_design_young",
    sourcePath: referencePath,
    expectedProjectRevision: before.revision,
    expectedCatalogRevision: 1,
  };

  const settled = await Promise.allSettled([
    fixture.engine.execute({
      type: "characters.reference.import",
      commandId: "command_import_reference_first",
      input,
    }),
    fixture.engine.execute({
      type: "characters.reference.import",
      commandId: "command_import_reference_second",
      input,
    }),
  ]);

  expect(settled.filter(({ status }) => status === "fulfilled")).toHaveLength(
    1,
  );
  expect(settled.filter(({ status }) => status === "rejected")).toHaveLength(1);
  const catalog = (
    await fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    })
  ).catalog!;
  expect(catalog.revision).toBe(2);
  expect(catalog.characterDesigns[0]!.localReferences).toHaveLength(1);
  const referenceFiles = await readdir(
    join(fixture.packagePath, "characters/references/character_design_young"),
  );
  expect(referenceFiles).toEqual([
    `${catalog.characterDesigns[0]!.localReferences[0]!.sha256}.png`,
  ]);
});

test("damaged Local Reference bytes stay lazy and never regenerate or discard an edited catalog", async () => {
  const fixture = await createGeneratedCharacterProject("角色参考图惰性验证");
  let project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_edit_before_reference_damage",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 1,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        identityPrompt: "用户编辑后不可丢失的角色身份",
      },
    },
  });
  const sourceReferencePath = join(fixture.rootPath, "lazy-reference.png");
  await writeFile(sourceReferencePath, validReferencePng);
  project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.reference.import",
    commandId: "command_import_before_reference_damage",
    input: {
      sourceId: fixture.source.id,
      characterDesignId: "character_design_young",
      sourcePath: sourceReferencePath,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 2,
    },
  });
  const beforeDamage = await fixture.engine.inspect({
    type: "source.character_designs",
    input: { sourceId: fixture.source.id },
  });
  const reference =
    beforeDamage.catalog!.characterDesigns[0]!.localReferences[0]!;
  await writeFile(
    join(fixture.packagePath, reference.relativePath),
    Buffer.from("not-an-image", "utf8"),
  );

  await expect(
    fixture.engine.execute({
      type: "production.run",
      commandId: "command_probe_damaged_reference_cache",
      input: {
        target: { kind: "character_designs", sourceId: fixture.source.id },
        expectedSourceSha256: fixture.source.sha256,
      },
    }),
  ).resolves.toMatchObject({ status: "accepted" });
  expect(fixture.runner.characterRunCount).toBe(1);
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    status: "unapproved",
    catalog: {
      revision: 3,
      characterDesigns: [
        {
          identityPrompt: "用户编辑后不可丢失的角色身份",
          localReferences: [{ id: reference.id }],
        },
      ],
    },
  });
});

test("the same image imported for two protagonist states receives design-bound reference IDs", async () => {
  const fixture = await createGeneratedCharacterProject("角色参考图标识");
  let project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_add_armored_state",
    input: {
      sourceId: fixture.source.id,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 1,
      change: {
        type: "protagonist_state.add",
        protagonistId: "character_hero",
        state: {
          id: "character_state_armored",
          label: "披甲",
          triggerDescription: "进入边城以后",
          clothingDescription: "深色轻甲",
          characterDesignId: "character_design_armored",
        },
        characterDesign: {
          id: "character_design_armored",
          stateId: "character_state_armored",
          identityPrompt: "披轻甲的青年阿青",
          localReferences: [],
          approvalStatus: "unapproved",
          userEdited: true,
        },
      },
    },
  });
  const referencePath = join(fixture.rootPath, "shared-reference.png");
  await writeFile(referencePath, validReferencePng);
  project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.reference.import",
    commandId: "command_import_shared_young",
    input: {
      sourceId: fixture.source.id,
      characterDesignId: "character_design_young",
      sourcePath: referencePath,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 2,
    },
  });
  project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.reference.import",
    commandId: "command_import_shared_armored",
    input: {
      sourceId: fixture.source.id,
      characterDesignId: "character_design_armored",
      sourcePath: referencePath,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: 3,
    },
  });
  const catalog = (
    await fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    })
  ).catalog!;
  const references = catalog.characterDesigns.flatMap(
    ({ localReferences }) => localReferences,
  );
  expect(references).toHaveLength(2);
  expect(new Set(references.map(({ id }) => id)).size).toBe(2);
  expect(new Set(references.map(({ sha256 }) => sha256)).size).toBe(1);
});

class CharacterFixtureRunner implements BatchAgentRunner {
  characterRunCount = 0;
  lastCharacterRequest: BatchAgentRunRequest | null = null;
  returnInferenceCharacter = false;
  returnInvalidCharacter = false;
  resolveCount = 0;
  executionFingerprint = "a".repeat(64);
  resolveFailure: Error | null = null;

  async cancel(_runId: string): Promise<boolean> {
    return false;
  }

  async resolve(_request: BatchAgentResolveRequest) {
    this.resolveCount += 1;
    if (this.resolveFailure !== null) {
      throw this.resolveFailure;
    }
    return {
      kind: "codex" as const,
      installationId: "cli_installation_codex_character_fixture",
      version: "1.0.0",
      model: "fixture-character-model",
      adapterVersion: "fixture-character/v1",
      executionFingerprint: this.executionFingerprint,
    };
  }

  async run(request: BatchAgentRunRequest) {
    if (request.profileId === "agent_profile_character_designer") {
      this.characterRunCount += 1;
      this.lastCharacterRequest = structuredClone(request);
      const context = request.taskContext;
      if (context?.kind !== "character_design") {
        throw new Error("Expected Character Designer task context.");
      }
      if (this.returnInvalidCharacter) {
        return {
          structuredOutput: {
            raw: "SECRET_CHARACTER_MARKER invalid provider result",
          },
        };
      }
      if (this.returnInferenceCharacter) {
        return {
          structuredOutput: {
            protagonists: [
              {
                name: "阿青",
                aliases: ["青崽"],
                evidenceSectionIds: ["section_1"],
                states: [
                  {
                    label: "少年",
                    stateBasis: "age",
                    stateDescription: "十五岁",
                    evidenceSectionIds: ["section_1"],
                    identityPrompt: "清瘦少年，束发，青布短衫",
                    negativePrompt: "现代服装",
                    visualProfile: {
                      height: "一米七五",
                      occupation: "外门剑修",
                      temperament: "清冷坚韧",
                      personality: "克制果决",
                      age: "十五岁",
                      facialFeatures: "左眉浅痣、眉眼清朗",
                      costumeAndProps: "青布短衫、旧木剑",
                    },
                  },
                ],
              },
            ],
            textIdentities: [
              {
                kind: "supporting_character",
                name: "守门人",
                aliases: ["老守卫"],
                description: "年长守卫，左眉有疏。",
                negativeDescription: "盔甲",
                evidenceSectionIds: ["section_1"],
              },
            ],
          },
        };
      }
      return {
        structuredOutput: {
          schemaVersion: 1,
          sourceId: request.source.id,
          sourceSha256: request.source.sha256,
          analysisSha256: context.analysisSha256,
          agentRunId: request.runId,
          protagonists: [
            {
              id: "character_hero",
              name: "阿青",
              aliases: [],
              evidence: [{ startCharacter: 6, endCharacter: 8 }],
              states: [
                {
                  id: "character_state_young",
                  label: "少年",
                  triggerDescription: "十五岁时",
                  ageDescription: "十五岁",
                  evidence: [{ startCharacter: 3, endCharacter: 8 }],
                  characterDesign: {
                    id: "character_design_young",
                    identityPrompt: "清瘦少年，束发，青布短衫",
                    visualProfile: {
                      height: "一米七五",
                      occupation: "外门剑修",
                      temperament: "清冷坚韧",
                      personality: "克制果决",
                      age: "十五岁",
                      facialFeatures: "左眉浅痣、眉眼清朗",
                      costumeAndProps: "青布短衫、旧木剑",
                    },
                  },
                },
              ],
            },
          ],
          textIdentities: [
            {
              id: "identity_guard",
              kind: "supporting_character",
              name: "守门人",
              aliases: [],
              description: "年长守卫，左眉有疏",
              evidence: [{ startCharacter: 20, endCharacter: 23 }],
            },
          ],
        },
        usage: { inputTokens: 80, outputTokens: 120 },
      };
    }

    const units = request.structure.sections.map((section, index) => ({
      id: `narration_unit_${index + 1}`,
      text: section.content,
      kind: "sentence" as const,
      sourceSpan: section.sourceSpan,
    }));
    return {
      structuredOutput: {
        schemaVersion: 2,
        sourceId: request.source.id,
        sourceSha256: request.source.sha256,
        agentRunId: request.runId,
        sections: request.structure.sections,
        narrationText: request.structure.narrationText,
        narrationUnits: units,
        storyBeats: [
          {
            id: "story_beat_1",
            summary: "阿青进城",
            kind: "setup",
            sourceSpan: request.structure.sections[0]!.sourceSpan,
            importance: 0.8,
          },
        ],
        boundaryCandidates: [
          {
            id: "boundary_1",
            afterNarrationUnitId: units.at(-1)!.id,
            storyCompleteness: 1,
            reason: "样例结束",
          },
        ],
        protagonistCandidates: [
          {
            name: "阿青",
            aliases: [],
            evidence: [{ startCharacter: 6, endCharacter: 8 }],
            confidence: 0.9,
          },
        ],
      },
    };
  }
}

async function readCharacterAgentRuns(packagePath: string) {
  const names = (await readdir(join(packagePath, "agents/runs"))).filter(
    (name) => name.endsWith(".json"),
  );
  const runs = await Promise.all(
    names.map(async (name) =>
      JSON.parse(
        await readFile(join(packagePath, "agents/runs", name), "utf8"),
      ),
    ),
  );
  return runs.filter(
    (run): run is Record<string, unknown> & { id: string; status: string } =>
      run.role === "character_designer",
  );
}

class FixtureCharacterInvalidationAdapter implements CharacterDesignInvalidationAdapter {
  invalidated: Parameters<
    CharacterDesignInvalidationAdapter["invalidate"]
  >[0][] = [];

  async dependencies() {
    return [
      {
        promptId: "prompt_young",
        characterDesignIds: ["character_design_young"],
        textIdentityIds: [],
        imageJobIds: ["image_job_young"],
        candidateSelectionIds: ["selection_young"],
        renderIds: ["render_episode_01"],
      },
      {
        promptId: "prompt_unrelated",
        characterDesignIds: ["character_design_other"],
        textIdentityIds: [],
        imageJobIds: ["image_job_unrelated"],
        candidateSelectionIds: ["selection_unrelated"],
        renderIds: ["render_episode_02"],
      },
    ];
  }

  async invalidate(
    impact: Parameters<CharacterDesignInvalidationAdapter["invalidate"]>[0],
  ) {
    this.invalidated.push(structuredClone(impact));
  }
}

class FailOnceCharacterInvalidationAdapter extends FixtureCharacterInvalidationAdapter {
  private failNext = true;

  override async invalidate(
    impact: Parameters<CharacterDesignInvalidationAdapter["invalidate"]>[0],
  ) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("fixture downstream invalidation failed");
    }
    await super.invalidate(impact);
  }
}

class CallbackCharacterInvalidationAdapter extends FixtureCharacterInvalidationAdapter {
  constructor(private readonly callback: () => Promise<void>) {
    super();
  }

  override async invalidate(
    impact: Parameters<CharacterDesignInvalidationAdapter["invalidate"]>[0],
  ) {
    await this.callback();
    await super.invalidate(impact);
  }
}

class FailFirstReferenceCatalogPersistProjectStore extends ProjectStore {
  private failReferencePersist = true;

  override async persistCharacterDesignCatalog(
    catalog: Parameters<ProjectStore["persistCharacterDesignCatalog"]>[0],
    expectedProjectRevision?: string,
  ) {
    if (
      this.failReferencePersist &&
      catalog.characterDesigns.some(
        ({ localReferences }) => localReferences.length > 0,
      )
    ) {
      this.failReferencePersist = false;
      throw new Error("fixture reference catalog persist failed");
    }
    return super.persistCharacterDesignCatalog(
      catalog,
      expectedProjectRevision,
    );
  }
}

class FailGeneratedReferenceImportProjectStore extends ProjectStore {
  override async importCharacterReference(
    ..._args: Parameters<ProjectStore["importCharacterReference"]>
  ): ReturnType<ProjectStore["importCharacterReference"]> {
    throw new Error("fixture generated reference import failed");
  }
}

async function prepareExactLegacyCharacterBundle(title: string) {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-characters-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, `${title}.staticcomic`);
  const engine = createProductionEngine();
  helperEngines.push(engine);
  await engine.execute({
    type: "project.create",
    commandId: `command_create_legacy_${title}`,
    input: { packagePath, title, primaryAspectRatio: "9:16" },
  });
  await engine.execute({
    type: "project.close",
    commandId: `command_close_legacy_${title}`,
  });

  const schemaPath = join(
    packagePath,
    "agents/schemas/character-designs.schema.json",
  );
  const skillPath = join(
    packagePath,
    "agents/skills/staticcomic-character-designer/SKILL.md",
  );
  const profilesPath = join(packagePath, "agents/profiles.json");
  const legacySchema = await readFile(
    join(
      process.cwd(),
      "tests/fixtures/ticket-04-character-designs-output.schema.json",
    ),
    "utf8",
  );
  const legacySkill =
    "---\nname: staticcomic-character-designer\ndescription: 主角设计\n---\n\n# 主角设计\n\n识别一至三名主角及其状态，并为配角、场景和道具产生稳定的 Text Identity。\n";
  const profiles = JSON.parse(
    await readFile(profilesPath, "utf8"),
  ) as AgentProfilesDocument;
  const characterProfile = profiles.profiles.find(
    ({ id }) => id === "agent_profile_character_designer",
  )!;
  characterProfile.skills[0]!.sha256 =
    "fab398e893c51f98b42d4caa4a3ca26218163f34688ea952bb678dee1b8295b1";
  characterProfile.promptTemplate =
    "提取主角、主角状态和 Text Identity，严格按输出 Schema 返回。";
  const serializedProfiles = `${JSON.stringify(profiles, null, 2)}\n`;
  await writeFile(schemaPath, legacySchema, "utf8");
  await writeFile(skillPath, legacySkill, "utf8");
  await writeFile(profilesPath, serializedProfiles, "utf8");
  return {
    packagePath,
    schemaPath,
    skillPath,
    profilesPath,
    profilesSha256: sha256Text(serializedProfiles),
    legacySchema,
    legacySkill,
    serializedProfiles,
  };
}

async function createGeneratedCharacterProject(
  title: string,
  invalidation: CharacterDesignInvalidationAdapter = new FixtureCharacterInvalidationAdapter(),
  projectStore?: ProjectStore,
  browserImageGenerator?: BrowserImageGenerator,
) {
  const fixture = await createAnalyzedCharacterProject(
    title,
    projectStore,
    invalidation,
    browserImageGenerator,
  );
  await fixture.engine.execute({
    type: "production.run",
    commandId: `command_characters_${title}`,
    input: {
      target: { kind: "character_designs", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
    },
  });
  return fixture;
}

async function createAnalyzedCharacterProject(
  title: string,
  projectStore?: ProjectStore,
  invalidation: CharacterDesignInvalidationAdapter = new FixtureCharacterInvalidationAdapter(),
  browserImageGenerator?: BrowserImageGenerator,
) {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-characters-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, `${title}.staticcomic`);
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(
    sourcePath,
    "【正文】：\n十五岁的阿青穿着青布短衫走进城门，左眉有疏的守门人拦住了他。",
    "utf8",
  );
  const runner = new CharacterFixtureRunner();
  const engine = createProductionEngine({
    ...(projectStore === undefined ? {} : { projectStore }),
    agentRunner: runner,
    characterDesignInvalidationAdapter: invalidation,
    ...(browserImageGenerator === undefined ? {} : { browserImageGenerator }),
  });
  helperEngines.push(engine);
  await engine.execute({
    type: "project.create",
    commandId: `command_create_${title}`,
    input: { packagePath, title, primaryAspectRatio: "9:16" },
  });
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: `command_import_${title}`,
    input: { sourcePath, expectedProjectRevision: project.revision },
  });
  const source = (await engine.inspect({ type: "project.sources" }))
    .sources[0]!;
  await engine.execute({
    type: "production.run",
    commandId: `command_analyze_${title}`,
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  return { rootPath, packagePath, source, runner, engine };
}

function sha256Text(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

void sha256Text;
