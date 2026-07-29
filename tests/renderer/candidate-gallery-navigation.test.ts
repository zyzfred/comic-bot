import { expect, test } from "vitest";

import type { CandidateGalleryShot } from "../../src/renderer/candidate-gallery-model";
import { candidateGalleryKeyboardAction } from "../../src/renderer/candidate-gallery-navigation";
import type { CandidateImageShotProjection } from "../../src/shared/candidate-image-api";

function galleryShot(
  index: number,
  ordinals: readonly (1 | 2 | 3 | 4)[],
): CandidateGalleryShot {
  const shotId = `shot-${index}`;
  return {
    index,
    shot: {
      shotId,
      prompt: shotId,
      negativePrompt: "",
      model: "jimeng-4.6",
      sourceRatio: "9:16",
      generationInputSha256: "a".repeat(64),
      status: "ready",
      attempts: 1,
      candidates: ordinals.map((ordinal) => ({
        id: `${shotId}-candidate-${ordinal}`,
        ordinal,
        sha256: String(ordinal).repeat(64),
        mediaType: "image/png" as const,
        bytes: 128,
        width: 1_024,
        height: 1_536,
      })),
      failedOrdinals: [],
      selection: null,
      problem: null,
    } satisfies CandidateImageShotProjection,
  };
}

const shots = [
  galleryShot(0, [1, 4]),
  galleryShot(1, [2, 4]),
  galleryShot(2, [1, 4]),
] as const;

test("方向键只移动局部浏览焦点，Return 才请求持久选择", () => {
  const current = { shotId: "shot-0", candidateId: "shot-0-candidate-4" };

  expect(
    candidateGalleryKeyboardAction({
      key: "ArrowLeft",
      view: "list",
      shots,
      current,
    }),
  ).toEqual({
    kind: "focus",
    target: { shotId: "shot-0", candidateId: "shot-0-candidate-1" },
  });
  expect(
    candidateGalleryKeyboardAction({
      key: "ArrowDown",
      view: "list",
      shots,
      current,
    }),
  ).toEqual({
    kind: "focus",
    target: { shotId: "shot-1", candidateId: "shot-1-candidate-4" },
  });
  expect(
    candidateGalleryKeyboardAction({
      key: "ArrowDown",
      view: "grid",
      shots,
      current,
    }),
  ).toEqual({
    kind: "focus",
    target: { shotId: "shot-2", candidateId: "shot-2-candidate-4" },
  });
  expect(
    candidateGalleryKeyboardAction({
      key: "Enter",
      view: "grid",
      shots,
      current,
    }),
  ).toEqual({ kind: "select", target: current });
  expect(
    candidateGalleryKeyboardAction({
      key: " ",
      view: "list",
      shots,
      current,
    }),
  ).toBeNull();
  expect(
    candidateGalleryKeyboardAction({
      key: "ArrowPageDown",
      view: "list",
      shots,
      current,
    }),
  ).toBeNull();
});

test("上下方向键跳过没有候选图的镜头", () => {
  const shotsWithGap = [
    galleryShot(0, [1]),
    galleryShot(1, []),
    galleryShot(2, [2]),
  ] as const;

  expect(
    candidateGalleryKeyboardAction({
      key: "ArrowDown",
      view: "list",
      shots: shotsWithGap,
      current: { shotId: "shot-0", candidateId: "shot-0-candidate-1" },
    }),
  ).toEqual({
    kind: "focus",
    target: { shotId: "shot-2", candidateId: "shot-2-candidate-2" },
  });
});
