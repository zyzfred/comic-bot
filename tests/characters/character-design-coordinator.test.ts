import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import type {
  BatchAgentResolveRequest,
  BatchAgentRunRequest,
  BatchAgentRunResult,
  BatchAgentRunner,
} from "../../src/agents/batch-agent-runner";
import { createProductionEngine } from "../../src/engine/create-production-engine";
import type { CharacterDesignCatalogChange } from "../../src/shared/character-design-contract";

type TestEngine = ReturnType<typeof createProductionEngine>;

const temporaryRoots: string[] = [];
const engines: TestEngine[] = [];
const validReferencePng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
let commandOrdinal = 0;

afterEach(async () => {
  await Promise.all(
    engines.splice(0).map(async (engine) => {
      try {
        await engine.execute({
          type: "project.close",
          commandId: nextCommandId("cleanup"),
        });
      } catch {
        // A test may already have closed this Project.
      }
    }),
  );
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((rootPath) => rm(rootPath, { recursive: true, force: true })),
  );
});

test("runtime-stale regeneration preserves user-owned Character catalog fields while refreshing Agent fields", async () => {
  const fixture = await createGeneratedProject();
  let expectedCatalogRevision = 1;

  await changeCatalog(
    fixture.engine,
    fixture.source.id,
    expectedCatalogRevision++,
    {
      type: "character_design.set",
      characterDesignId: "character_design_young",
      identityPrompt: "用户确认的高束发少年，深青短衫",
      negativePrompt: "现代服饰",
      approvalStatus: "approved",
    },
  );
  await changeCatalog(
    fixture.engine,
    fixture.source.id,
    expectedCatalogRevision++,
    {
      type: "text_identity.set",
      textIdentityId: "identity_guard",
      description: "用户确认的年迈守门人，左眉有疏",
      negativeDescription: "盔甲",
      approvalStatus: "approved",
    },
  );
  await changeCatalog(
    fixture.engine,
    fixture.source.id,
    expectedCatalogRevision++,
    {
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
        identityPrompt: "用户新增的披甲青年阿青",
        localReferences: [],
        approvalStatus: "unapproved",
        userEdited: true,
      },
    },
  );
  await changeCatalog(
    fixture.engine,
    fixture.source.id,
    expectedCatalogRevision++,
    {
      type: "character_design.set",
      characterDesignId: "character_design_armored",
      approvalStatus: "approved",
    },
  );

  const referencePath = join(fixture.rootPath, "young-reference.png");
  await writeFile(referencePath, validReferencePng);
  const projectBeforeImport = await fixture.engine.inspect({
    type: "project.snapshot",
  });
  await fixture.engine.execute({
    type: "characters.reference.import",
    commandId: nextCommandId("import_reference"),
    input: {
      sourceId: fixture.source.id,
      characterDesignId: "character_design_young",
      sourcePath: referencePath,
      expectedProjectRevision: projectBeforeImport.revision,
      expectedCatalogRevision: expectedCatalogRevision++,
    },
  });
  await changeCatalog(
    fixture.engine,
    fixture.source.id,
    expectedCatalogRevision++,
    {
      type: "character_design.set",
      characterDesignId: "character_design_young",
      approvalStatus: "approved",
    },
  );

  const beforeRestart = await fixture.engine.inspect({
    type: "source.character_designs",
    input: { sourceId: fixture.source.id },
  });
  expect(beforeRestart).toMatchObject({
    status: "ready",
    catalog: { revision: 7 },
  });
  const priorRunId = beforeRestart.catalog!.agentRunId;
  const localReference = beforeRestart.catalog!.characterDesigns.find(
    ({ id }) => id === "character_design_young",
  )!.localReferences[0]!;

  await fixture.engine.execute({
    type: "project.close",
    commandId: nextCommandId("close_before_runtime_change"),
  });
  fixture.runner.executionFingerprint = "b".repeat(64);
  fixture.runner.characterVariant = "refreshed";
  const reopened = createProductionEngine({ agentRunner: fixture.runner });
  engines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: nextCommandId("reopen_after_runtime_change"),
    input: { packagePath: fixture.packagePath },
  });
  await expect(
    reopened.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({ status: "stale", catalog: { revision: 7 } });

  await reopened.execute({
    type: "production.run",
    commandId: nextCommandId("regenerate_stale_characters"),
    input: {
      target: { kind: "character_designs", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
    },
  });

  const regenerated = await reopened.inspect({
    type: "source.character_designs",
    input: { sourceId: fixture.source.id },
  });
  expect(regenerated).toMatchObject({
    status: "ready",
    catalog: {
      revision: 8,
      protagonists: [
        {
          id: "character_hero",
          name: "阿青（Agent 更新）",
          aliases: ["青崽"],
          states: [
            {
              id: "character_state_young",
              label: "青年",
              triggerDescription: "守城三年后",
              ageDescription: "十八岁",
              characterDesignId: "character_design_young",
            },
            {
              id: "character_state_armored",
              label: "披甲",
              triggerDescription: "进入边城以后",
              clothingDescription: "深色轻甲",
              characterDesignId: "character_design_armored",
            },
          ],
        },
      ],
      characterDesigns: [
        {
          id: "character_design_young",
          identityPrompt: "用户确认的高束发少年，深青短衫",
          negativePrompt: "现代服饰",
          approvalStatus: "approved",
          userEdited: true,
          localReferences: [localReference],
        },
        {
          id: "character_design_armored",
          identityPrompt: "用户新增的披甲青年阿青",
          approvalStatus: "approved",
          userEdited: true,
          localReferences: [],
        },
      ],
      textIdentities: [
        {
          id: "identity_guard",
          name: "老门房",
          aliases: ["守门老人"],
          description: "用户确认的年迈守门人，左眉有疏",
          negativeDescription: "盔甲",
          approvalStatus: "approved",
          userEdited: true,
        },
      ],
    },
  });
  expect(regenerated.catalog!.agentRunId).not.toBe(priorRunId);
  expect(fixture.runner.characterRunCount).toBe(2);
  expect(localReference.sha256).toBe(
    createHash("sha256").update(validReferencePng).digest("hex"),
  );
});

test("runtime-stale regeneration fails closed when a user-owned design ID is remapped to another state design", async () => {
  const fixture = await createGeneratedProject();
  await changeCatalog(fixture.engine, fixture.source.id, 1, {
    type: "character_design.set",
    characterDesignId: "character_design_young",
    identityPrompt: "用户锁定的少年身份",
    approvalStatus: "approved",
  });
  await fixture.engine.execute({
    type: "project.close",
    commandId: nextCommandId("close_before_conflict"),
  });
  fixture.runner.executionFingerprint = "c".repeat(64);
  fixture.runner.characterVariant = "conflicting";
  const reopened = createProductionEngine({ agentRunner: fixture.runner });
  engines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: nextCommandId("reopen_before_conflict"),
    input: { packagePath: fixture.packagePath },
  });

  await expect(
    reopened.execute({
      type: "production.run",
      commandId: nextCommandId("regenerate_conflicting_characters"),
      input: {
        target: { kind: "character_designs", sourceId: fixture.source.id },
        expectedSourceSha256: fixture.source.sha256,
      },
    }),
  ).rejects.toMatchObject({
    code: "character_designs.merge_conflict",
    retryable: false,
  });
  await expect(
    reopened.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    status: "failed",
    catalog: {
      revision: 2,
      characterDesigns: [
        {
          id: "character_design_young",
          identityPrompt: "用户锁定的少年身份",
          approvalStatus: "approved",
          userEdited: true,
        },
      ],
    },
  });
});

test("runtime-stale regeneration revokes approvals for refreshed Agent-owned identity fields", async () => {
  const fixture = await createGeneratedProject();
  await changeCatalog(fixture.engine, fixture.source.id, 1, {
    type: "character_design.set",
    characterDesignId: "character_design_young",
    approvalStatus: "approved",
  });
  await changeCatalog(fixture.engine, fixture.source.id, 2, {
    type: "text_identity.set",
    textIdentityId: "identity_guard",
    approvalStatus: "approved",
  });
  await expect(
    fixture.engine.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    status: "ready",
    catalog: {
      characterDesigns: [{ userEdited: false, approvalStatus: "approved" }],
      textIdentities: [{ userEdited: false, approvalStatus: "approved" }],
    },
  });

  await fixture.engine.execute({
    type: "project.close",
    commandId: nextCommandId("close_before_metadata_refresh"),
  });
  fixture.runner.executionFingerprint = "d".repeat(64);
  fixture.runner.characterVariant = "metadata_refreshed";
  const reopened = createProductionEngine({ agentRunner: fixture.runner });
  engines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: nextCommandId("reopen_before_metadata_refresh"),
    input: { packagePath: fixture.packagePath },
  });
  await reopened.execute({
    type: "production.run",
    commandId: nextCommandId("regenerate_metadata"),
    input: {
      target: { kind: "character_designs", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
    },
  });

  await expect(
    reopened.inspect({
      type: "source.character_designs",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({
    status: "unapproved",
    catalog: {
      revision: 4,
      protagonists: [
        {
          name: "阿青（Agent 更新）",
          aliases: ["青崽"],
          states: [
            {
              id: "character_state_young",
              label: "青年",
              triggerDescription: "守城三年后",
              ageDescription: "十八岁",
            },
          ],
        },
      ],
      characterDesigns: [
        {
          id: "character_design_young",
          identityPrompt: "清瘦少年，束发，青布短衫",
          approvalStatus: "unapproved",
          userEdited: false,
        },
      ],
      textIdentities: [
        {
          id: "identity_guard",
          name: "老门房",
          aliases: ["守门老人"],
          description: "年长守卫，左眉有疏",
          approvalStatus: "unapproved",
          userEdited: false,
        },
      ],
    },
  });
});

async function changeCatalog(
  engine: TestEngine,
  sourceId: string,
  expectedCatalogRevision: number,
  change: CharacterDesignCatalogChange,
): Promise<void> {
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "characters.catalog.change",
    commandId: nextCommandId("change_catalog"),
    input: {
      sourceId,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision,
      change,
    },
  });
}

async function createGeneratedProject() {
  const rootPath = await mkdtemp(join(tmpdir(), "character-merge-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "runtime-stale.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(
    sourcePath,
    "【正文】：\n十五岁的阿青穿着青布短衫走进城门，左眉有疏的守门人拦住了他。",
    "utf8",
  );
  const runner = new RefreshingCharacterRunner();
  const engine = createProductionEngine({ agentRunner: runner });
  engines.push(engine);
  await engine.execute({
    type: "project.create",
    commandId: nextCommandId("create"),
    input: { packagePath, title: "角色合并", primaryAspectRatio: "9:16" },
  });
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: nextCommandId("import_source"),
    input: { sourcePath, expectedProjectRevision: project.revision },
  });
  const source = (await engine.inspect({ type: "project.sources" }))
    .sources[0]!;
  await engine.execute({
    type: "production.run",
    commandId: nextCommandId("analyze"),
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  await engine.execute({
    type: "production.run",
    commandId: nextCommandId("characters"),
    input: {
      target: { kind: "character_designs", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  return { rootPath, packagePath, source, runner, engine };
}

class RefreshingCharacterRunner implements BatchAgentRunner {
  private readonly scriptExecutionFingerprint = "a".repeat(64);
  private characterExecutionFingerprint = "a".repeat(64);
  characterVariant:
    "initial" | "refreshed" | "metadata_refreshed" | "conflicting" = "initial";
  characterRunCount = 0;

  get executionFingerprint(): string {
    return this.characterExecutionFingerprint;
  }

  set executionFingerprint(value: string) {
    this.characterExecutionFingerprint = value;
  }

  async cancel(_runId: string): Promise<boolean> {
    return false;
  }

  async resolve(request: BatchAgentResolveRequest) {
    return {
      kind: "codex" as const,
      installationId: "cli_installation_character_merge_fixture",
      version: "1.0.0",
      model: "fixture-model",
      adapterVersion: "fixture/v1",
      executionFingerprint:
        request.profileId === "agent_profile_character_designer"
          ? this.characterExecutionFingerprint
          : this.scriptExecutionFingerprint,
    };
  }

  async run(request: BatchAgentRunRequest): Promise<BatchAgentRunResult> {
    if (request.taskContext?.kind === "character_design") {
      this.characterRunCount += 1;
      const refreshed = this.characterVariant === "refreshed";
      const metadataRefreshed =
        refreshed || this.characterVariant === "metadata_refreshed";
      const conflicting = this.characterVariant === "conflicting";
      return {
        structuredOutput: {
          schemaVersion: 1,
          sourceId: request.source.id,
          sourceSha256: request.source.sha256,
          analysisSha256: request.taskContext.analysisSha256,
          agentRunId: request.runId,
          protagonists: [
            {
              id: "character_hero",
              name: metadataRefreshed ? "阿青（Agent 更新）" : "阿青",
              aliases: metadataRefreshed ? ["青崽"] : [],
              evidence: [{ startCharacter: 6, endCharacter: 8 }],
              states: [
                {
                  id: "character_state_young",
                  label: metadataRefreshed ? "青年" : "少年",
                  triggerDescription: metadataRefreshed
                    ? "守城三年后"
                    : "十五岁时",
                  ageDescription: metadataRefreshed ? "十八岁" : "十五岁",
                  evidence: [{ startCharacter: 3, endCharacter: 8 }],
                  characterDesign: {
                    id: conflicting
                      ? "character_design_reassigned"
                      : "character_design_young",
                    identityPrompt: refreshed
                      ? "Agent 新生成的青年阿青"
                      : "清瘦少年，束发，青布短衫",
                    visualProfile: {
                      height: metadataRefreshed ? "一米七八" : "一米七五",
                      occupation: "外门剑修",
                      temperament: "清冷坚韧",
                      personality: "克制果决",
                      age: metadataRefreshed ? "十八岁" : "十五岁",
                      facialFeatures: "左眉浅痣、眉眼清朗",
                      costumeAndProps: metadataRefreshed
                        ? "深青劲装、佩剑"
                        : "青布短衫、旧木剑",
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
              name: metadataRefreshed ? "老门房" : "守门人",
              aliases: metadataRefreshed ? ["守门老人"] : [],
              description: refreshed
                ? "Agent 新生成的老门房描述"
                : "年长守卫，左眉有疏",
              evidence: [{ startCharacter: 20, endCharacter: 23 }],
            },
          ],
        },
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

function nextCommandId(label: string): string {
  commandOrdinal += 1;
  return `command_${label}_${commandOrdinal}`;
}
