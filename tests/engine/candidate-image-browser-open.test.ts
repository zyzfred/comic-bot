import { expect, test, vi } from "vitest";

import { createProductionEngine } from "../../src/engine/create-production-engine";
import {
  ProductionProblem,
} from "../../src/engine/production-engine";
import {
  BrowserImageGeneratorProblem,
  type BrowserImageGenerator,
} from "../../src/images/browser-image-generator";
import type { ProjectStore } from "../../src/project-store/project-store";

const input = {
  episodeId: "episode_browser_open_001",
  expectedProjectRevision: "a".repeat(64),
  expectedPromptManifestRevision: 3,
};

test("the Production Engine opens Chrome only after read-only Project and Prompt authority validation", async () => {
  const prepare = vi.fn().mockResolvedValue({});
  const inspectStoryboardDag = vi.fn().mockResolvedValue({
    promptCompilation: { status: "succeeded" },
  });
  const projectStore = readOnlyCandidateAuthorityStore({
    prepare,
    inspectStoryboardDag,
  });
  const browser = fixtureBrowser();
  const engine = createProductionEngine({
    projectStore,
    browserImageGenerator: browser,
  });

  await expect(
    engine.execute({
      type: "episode.images.browser.open",
      commandId: "command_open_candidate_image_browser",
      input,
    }),
  ).resolves.toEqual({
    commandId: "command_open_candidate_image_browser",
    status: "accepted",
  });

  expect(inspectStoryboardDag).toHaveBeenCalledWith(input.episodeId);
  expect(prepare).toHaveBeenCalledWith(
    input.episodeId,
    input.expectedProjectRevision,
    input.expectedPromptManifestRevision,
  );
  expect(browser.open).toHaveBeenCalledOnce();
  expect(browser.generate).not.toHaveBeenCalled();
  expect(browser.acknowledgeHumanTakeover).not.toHaveBeenCalled();
});

test("opening the image browser preserves a stable Chinese Production problem", async () => {
  const engine = createProductionEngine({
    projectStore: readOnlyCandidateAuthorityStore(),
    browserImageGenerator: fixtureBrowser({
      open: vi.fn().mockRejectedValue(
        new BrowserImageGeneratorProblem("browser.page_unavailable", true),
      ),
    }),
  });

  await expect(
    engine.execute({
      type: "episode.images.browser.open",
      commandId: "command_open_changed_candidate_image_page",
      input,
    }),
  ).rejects.toMatchObject({
    code: "images.page_changed",
    message: "即梦页面暂时无法打开，请在 Chrome 中检查页面后重试。",
    retryable: true,
  });
});

test("an unavailable browser boundary is mapped without exposing an internal error", async () => {
  const engine = createProductionEngine({
    projectStore: readOnlyCandidateAuthorityStore(),
  });

  await expect(
    engine.execute({
      type: "episode.images.browser.open",
      commandId: "command_open_unavailable_candidate_image_browser",
      input,
    }),
  ).rejects.toMatchObject({
    code: "images.browser_open_failed",
    message: "无法打开图像生成浏览器，请确认 Chrome 可用后重试。",
    retryable: true,
  });
});

test("stale Candidate authority prevents Chrome from opening", async () => {
  const browser = fixtureBrowser();
  const engine = createProductionEngine({
    projectStore: readOnlyCandidateAuthorityStore({
      prepare: vi.fn().mockRejectedValue(
        new ProductionProblem(
          "project.revision_stale",
          "Project revision changed.",
        ),
      ),
    }),
    browserImageGenerator: browser,
  });

  await expect(
    engine.execute({
      type: "episode.images.browser.open",
      commandId: "command_reject_stale_candidate_image_browser",
      input,
    }),
  ).rejects.toMatchObject({ code: "project.revision_stale" });
  expect(browser.open).not.toHaveBeenCalled();
});

test("the latest Candidate snapshot stays read-only when its generation DAG has not been materialized", async () => {
  const prepared = preparedCandidateAuthority();
  const engine = createProductionEngine({
    projectStore: readOnlyCandidateAuthorityStore({
      prepare: vi.fn().mockResolvedValue(prepared),
      inspect: vi.fn().mockReturnValue({
        revision: input.expectedProjectRevision,
        manifest: {
          imageGeneration: { model: "jimeng-4.0" },
          episodes: [
            {
              id: input.episodeId,
              promptManifest: {
                revision: input.expectedPromptManifestRevision,
              },
            },
          ],
        },
      }),
      inspectImageDag: vi.fn().mockResolvedValue({ shots: [] }),
    }),
    browserImageGenerator: fixtureBrowser(),
  });

  await expect(
    engine.inspect({
      type: "episode.candidate_images",
      input: { episodeId: input.episodeId },
    }),
  ).resolves.toMatchObject({
    projectRevision: input.expectedProjectRevision,
    projectImageModel: "jimeng-4.0",
    episodeId: input.episodeId,
    promptManifestRevision: input.expectedPromptManifestRevision,
    candidateManifestRevision: null,
    status: "not_started",
    totalShotCount: 1,
    completedShotCount: 0,
    shots: [
      {
        shotId: "shot_browser_open_001",
        status: "not_started",
        attempts: 0,
        candidates: [],
        failedOrdinals: [],
        problem: null,
      },
    ],
  });
});

function readOnlyCandidateAuthorityStore(
  overrides: {
    prepare?: ReturnType<typeof vi.fn>;
    inspectAuthority?: ReturnType<typeof vi.fn>;
    inspectStoryboardDag?: ReturnType<typeof vi.fn>;
    inspect?: ReturnType<typeof vi.fn>;
    inspectImageDag?: ReturnType<typeof vi.fn>;
  } = {},
): ProjectStore {
  const allowed = new Map<PropertyKey, unknown>([
    ["inspect", overrides.inspect ?? vi.fn()],
    [
      "inspectEpisodeStoryboardDagState",
      overrides.inspectStoryboardDag ??
        vi.fn().mockResolvedValue({
          promptCompilation: { status: "succeeded" },
        }),
    ],
    [
      "prepareEpisodeCandidateGeneration",
      overrides.prepare ?? vi.fn().mockResolvedValue({}),
    ],
    [
      "inspectEpisodeCandidateGenerationAuthority",
      overrides.inspectAuthority ??
        overrides.prepare ??
        vi.fn().mockResolvedValue({}),
    ],
    [
      "inspectEpisodeImageGenerationDagState",
      overrides.inspectImageDag ?? vi.fn().mockResolvedValue({ shots: [] }),
    ],
  ]);
  return new Proxy(
    {},
    {
      get(_target, property) {
        if (allowed.has(property)) return allowed.get(property);
        throw new Error(
          `Browser open attempted unexpected ProjectStore operation: ${String(property)}`,
        );
      },
    },
  ) as ProjectStore;
}

function preparedCandidateAuthority() {
  return {
    projectId: "project_browser_open",
    sourceId: "source_browser_open_001",
    episodeId: input.episodeId,
    projectRevision: input.expectedProjectRevision,
    projectIdentity: {
      projectId: "project_browser_open",
      device: "1",
      inode: "2",
    },
    promptManifest: {
      sha256: "b".repeat(64),
      relativePath: `episodes/${input.episodeId}/prompts.${"b".repeat(64)}.json`,
      document: {
        schemaVersion: 1,
        projectId: "project_browser_open",
        sourceId: "source_browser_open_001",
        episodeId: input.episodeId,
        revision: input.expectedPromptManifestRevision,
        prompts: [
          {
            shotId: "shot_browser_open_001",
            prompt: "仙侠写实漫画，少年立于云海山门前",
            negativePrompt: "文字，水印，模糊",
            imageModel: "jimeng-4.6",
            quality: "2k",
            sourceRatio: "9:16",
            localReferenceIds: [],
          },
        ],
      },
    },
    imageGenerationConfigurationSha256: "c".repeat(64),
    shotGenerationInputs: [
      {
        shotId: "shot_browser_open_001",
        inputHashes: {
          prompt_manifest_sha256: "b".repeat(64),
          generation_input_sha256: "d".repeat(64),
        },
      },
    ],
    referenceArtifactsById: {},
    candidateManifest: null,
  };
}

function fixtureBrowser(
  overrides: Partial<BrowserImageGenerator> = {},
): BrowserImageGenerator {
  return {
    adapterVersion: "jimeng-browser/v1",
    open: vi.fn().mockResolvedValue({ status: "login_required" }),
    acknowledgeHumanTakeover: vi
      .fn()
      .mockResolvedValue({ status: "login_required" }),
    generate: vi.fn(),
    releaseStagedCandidate: vi.fn(),
    close: vi.fn(),
    ...overrides,
  } as BrowserImageGenerator;
}
