import type { CandidateGalleryShot } from "./candidate-gallery-model";
import type { CandidateGalleryView } from "./candidate-gallery-virtualizer";

export interface CandidateGalleryFocus {
  shotId: string;
  candidateId: string;
}

export type CandidateGalleryKeyboardAction =
  | { kind: "focus"; target: CandidateGalleryFocus }
  | { kind: "select"; target: CandidateGalleryFocus };

export function candidateGalleryKeyboardAction({
  key,
  view,
  shots,
  current,
}: {
  key: string;
  view: CandidateGalleryView;
  shots: readonly CandidateGalleryShot[];
  current: CandidateGalleryFocus | null;
}): CandidateGalleryKeyboardAction | null {
  const arrowKey =
    key === "ArrowLeft" ||
    key === "ArrowRight" ||
    key === "ArrowUp" ||
    key === "ArrowDown";
  if (key !== "Enter" && !arrowKey) return null;
  if (current === null) {
    const target = firstFocus(shots);
    return target === null || !arrowKey
      ? null
      : { kind: "focus", target };
  }
  if (key === "Enter") return { kind: "select", target: current };

  const shotPosition = shots.findIndex(
    ({ shot }) => shot.shotId === current.shotId,
  );
  const currentShot = shots[shotPosition]?.shot;
  const candidatePosition = currentShot?.candidates.findIndex(
    ({ id }) => id === current.candidateId,
  );
  if (
    currentShot === undefined ||
    candidatePosition === undefined ||
    candidatePosition < 0
  ) {
    const target = firstFocus(shots);
    return target === null ? null : { kind: "focus", target };
  }

  if (key === "ArrowLeft" || key === "ArrowRight") {
    const nextCandidate =
      currentShot.candidates[
        candidatePosition + (key === "ArrowLeft" ? -1 : 1)
      ];
    return nextCandidate === undefined
      ? null
      : {
          kind: "focus",
          target: { shotId: currentShot.shotId, candidateId: nextCandidate.id },
        };
  }

  const rowDelta = view === "grid" ? 2 : 1;
  const step = key === "ArrowUp" ? -rowDelta : rowDelta;
  let nextShotPosition = shotPosition + step;
  while (
    nextShotPosition >= 0 &&
    nextShotPosition < shots.length &&
    shots[nextShotPosition]?.shot.candidates.length === 0
  ) {
    nextShotPosition += step;
  }
  const nextShot = shots[nextShotPosition]?.shot;
  if (nextShot === undefined) return null;
  const currentOrdinal = currentShot.candidates[candidatePosition]?.ordinal;
  const nextCandidate =
    nextShot.candidates.find(({ ordinal }) => ordinal === currentOrdinal) ??
    nextShot.candidates[
      Math.min(candidatePosition, nextShot.candidates.length - 1)
    ];
  return nextCandidate === undefined
    ? null
    : {
        kind: "focus",
        target: { shotId: nextShot.shotId, candidateId: nextCandidate.id },
      };
}

function firstFocus(
  shots: readonly CandidateGalleryShot[],
): CandidateGalleryFocus | null {
  for (const { shot } of shots) {
    const candidate = shot.candidates[0];
    if (candidate !== undefined) {
      return { shotId: shot.shotId, candidateId: candidate.id };
    }
  }
  return null;
}
