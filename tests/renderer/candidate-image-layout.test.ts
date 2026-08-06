import { expect, test } from "vitest";

import type { CandidateImageShotProjection } from "../../src/shared/candidate-image-api";
import {
  candidateContactLayout,
  candidateShotReviewHeight,
} from "../../src/renderer/candidate-image-layout";

test("稀疏横图候选按实际序号占用两行元数据高度", () => {
  const contiguous = shot([1, 2]);
  const sparse = shot([1, 3]);

  expect(candidateShotReviewHeight(sparse, 597)).toBe(
    candidateShotReviewHeight(contiguous, 597) +
      candidateContactLayout("16:9").metadataHeight,
  );
});

test.each([
  ["9:16", 4, 9 / 16],
  ["3:4", 4, 3 / 4],
  ["16:9", 2, 16 / 9],
  ["4:3", 2, 4 / 3],
  ["21:9", 2, 21 / 9],
] as const)("%s 使用预期列数和原始比例", (sourceRatio, columns, aspectRatio) => {
  expect(candidateContactLayout(sourceRatio)).toMatchObject({
    columns,
    aspectRatio,
  });
});

function shot(
  ordinals: readonly (1 | 2 | 3 | 4)[],
): CandidateImageShotProjection {
  return {
    shotId: "shot_sparse",
    prompt: "二次元仙侠世界，延续上一个画面，少年回望山门。",
    negativePrompt: "",
    model: "jimeng-5.0-lite",
    sourceRatio: "16:9",
    generationInputSha256: "a".repeat(64),
    status: "partial",
    attempts: 1,
    candidates: ordinals.map((ordinal) => ({
      id: `candidate_${ordinal}`,
      ordinal,
      sha256: String(ordinal).repeat(64),
      mediaType: "image/webp",
      bytes: 1_024,
      width: 1_600,
      height: 900,
    })),
    failedOrdinals: [],
    selection: null,
    problem: null,
  };
}
