import { expect, test } from "vitest";

import {
  candidateGalleryModel,
  type CandidateGalleryFilter,
} from "../../src/renderer/candidate-gallery-model";
import type { CandidateImageShotProjection } from "../../src/shared/candidate-image-api";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

function shot(
  shotId: string,
  status: CandidateImageShotProjection["status"],
  mode: NonNullable<CandidateImageShotProjection["selection"]>["mode"] | null,
): CandidateImageShotProjection {
  return {
    shotId,
    prompt: `Prompt for ${shotId}`,
    negativePrompt: "",
    model: "jimeng-4.1",
    sourceRatio: "16:9",
    generationInputSha256: SHA_A,
    status,
    attempts: 1,
    candidates:
      mode === null
        ? []
        : [
            {
              id: `${shotId}_candidate_1`,
              ordinal: 1,
              sha256: SHA_B,
              mediaType: "image/png",
              bytes: 128,
              width: 1_920,
              height: 1_080,
            },
          ],
    failedOrdinals: status === "failed" ? [1, 2, 3, 4] : [],
    selection:
      mode === null
        ? null
        : {
            candidateId: `${shotId}_candidate_1`,
            ordinal: 1,
            sha256: SHA_B,
            mode,
          },
    problem:
      status === "failed"
        ? { code: "candidate_generation_failed", retryable: true }
        : null,
  };
}

const shots = [
  shot("shot_missing", "not_started", null),
  shot("shot_failed", "failed", "manual"),
  shot("shot_default", "ready", "default"),
  shot("shot_partial_default", "partial", "default"),
  shot("shot_manual", "ready", "manual"),
  shot("shot_partial_missing", "partial", null),
] as const;

test("一次构建互斥计数，失败优先于残留选择且 partial 只按实际选择归类", () => {
  const result = candidateGalleryModel(shots, "all");

  expect(result.counts).toEqual({
    all: 6,
    missing: 2,
    failed: 1,
    default: 2,
    manual: 1,
  });
  expect(result.shots.map(({ index, shot: item }) => [index, item.shotId])).toEqual(
    [
      [0, "shot_missing"],
      [1, "shot_failed"],
      [2, "shot_default"],
      [3, "shot_partial_default"],
      [4, "shot_manual"],
      [5, "shot_partial_missing"],
    ],
  );
});

test.each<{
  filter: CandidateGalleryFilter;
  expected: Array<[number, string]>;
}>([
  {
    filter: "all",
    expected: [
      [0, "shot_missing"],
      [1, "shot_failed"],
      [2, "shot_default"],
      [3, "shot_partial_default"],
      [4, "shot_manual"],
      [5, "shot_partial_missing"],
    ],
  },
  {
    filter: "missing",
    expected: [
      [0, "shot_missing"],
      [5, "shot_partial_missing"],
    ],
  },
  { filter: "failed", expected: [[1, "shot_failed"]] },
  {
    filter: "default",
    expected: [
      [2, "shot_default"],
      [3, "shot_partial_default"],
    ],
  },
  { filter: "manual", expected: [[4, "shot_manual"]] },
])("$filter 筛选保持 Shot 原序和原索引", ({ filter, expected }) => {
  const result = candidateGalleryModel(shots, filter);

  expect(result.shots.map(({ index, shot: item }) => [index, item.shotId])).toEqual(
    expected,
  );
});

test("无匹配结果仍返回完整计数且不修改输入", () => {
  const input = [shot("shot_only_missing", "not_started", null)] as const;
  const before = structuredClone(input);

  const result = candidateGalleryModel(input, "manual");

  expect(result).toEqual({
    counts: { all: 1, missing: 1, failed: 0, default: 0, manual: 0 },
    shots: [],
  });
  expect(input).toEqual(before);
});
