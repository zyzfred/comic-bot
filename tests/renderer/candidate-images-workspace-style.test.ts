import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { CandidateImagesWorkspace } from "../../src/renderer/candidate-images-workspace";

test("数百 Shot 接触表为每行延迟屏外渲染并预留稳定高度", () => {
  const markup = renderToStaticMarkup(
    createElement(CandidateImagesWorkspace, {
      snapshot: {
        projectRevision: "a".repeat(64),
        episodeId: "episode_fixture",
        promptManifestRevision: 1,
        candidateManifestRevision: null,
        status: "not_started",
        requestedCandidates: 4,
        totalShotCount: 1,
        completedShotCount: 0,
        shots: [
          {
            shotId: "shot_first",
            prompt: "山口远景",
            negativePrompt: "",
            model: "jimeng-4.6",
            sourceRatio: "9:16",
            generationInputSha256: "b".repeat(64),
            status: "not_started",
            attempts: 0,
            candidates: [],
            failedOrdinals: [],
            problem: null,
          },
        ],
        interaction: null,
      },
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      loading: false,
      operation: null,
      problemCode: null,
      problemContext: null,
      onSelectEpisode: () => undefined,
      onGenerate: () => undefined,
      onOpenBrowser: () => undefined,
      onContinue: () => undefined,
      onReload: () => undefined,
      onReopenProject: () => undefined,
      onRetryShot: () => undefined,
    }),
  );

  expect(markup).toContain("content-visibility:auto");
  expect(markup).toContain("contain-intrinsic-size:0px 184px");
});
