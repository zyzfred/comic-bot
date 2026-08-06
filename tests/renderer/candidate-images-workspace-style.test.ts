import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { CandidateImagesWorkspace } from "../../src/renderer/candidate-images-workspace";

test("500 个 Shot 的首屏只挂载可见行与两行预载范围", () => {
  const shots = Array.from({ length: 500 }, (_, index) => ({
    shotId: `shot-${index}`,
    prompt: `山口远景 ${index}`,
    negativePrompt: "",
    model: "jimeng-4.6" as const,
    sourceRatio: "9:16" as const,
    generationInputSha256: index.toString(16).padStart(64, "0"),
    status: "not_started" as const,
    attempts: 0,
    candidates: [],
    failedOrdinals: [],
    selection: null,
    problem: null,
  }));
  const markup = renderToStaticMarkup(
    createElement(CandidateImagesWorkspace, {
      snapshot: {
        projectRevision: "a".repeat(64),
        projectImageModel: "jimeng-4.6",
        projectImageStylePrefix: "水墨二次元仙侠世界",
        episodeId: "episode_fixture",
        promptManifestRevision: 1,
        candidateManifestRevision: null,
        selectionManifestRevision: null,
        status: "not_started",
        requestedCandidates: 4,
        totalShotCount: 500,
        completedShotCount: 0,
        shots,
        interaction: null,
      },
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      loading: false,
      operation: null,
      problemCode: null,
      problemContext: null,
      onSelectEpisode: () => undefined,
      onChangeProjectImageModel: () => undefined,
      onCompilePrompts: () => undefined,
      onOpenAgentSettings: () => undefined,
      onGenerate: () => undefined,
      onOpenBrowser: () => undefined,
      onContinue: () => undefined,
      onReload: () => undefined,
      onReopenProject: () => undefined,
      onRetryFailures: () => undefined,
      onRetryShot: () => undefined,
      onSelectCandidate: () => undefined,
    }),
  );

  const mountedShots = markup.match(/data-shot-status=/g) ?? [];
  expect(markup).toContain("画面风格");
  expect(markup).toContain("水墨二次元仙侠世界");
  expect(mountedShots).toHaveLength(5);
  expect(markup).toContain('data-virtual-row="0"');
  expect(markup).toContain('data-virtual-row="4"');
  expect(markup).toContain(
    'class="candidate-contact-strip" data-image-ratio="9:16"',
  );
  expect(markup).toContain("--candidate-contact-columns:4");
  expect(markup).toContain("--candidate-image-ratio:9 / 16");
  expect(markup).toContain('class="candidate-shot-cell" data-compact="true"');
  expect(markup).not.toContain('data-virtual-row="5"');
  expect(markup).not.toContain("content-visibility");
});
