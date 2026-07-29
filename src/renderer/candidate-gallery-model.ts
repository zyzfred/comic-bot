import type { CandidateImageShotProjection } from "../shared/candidate-image-api";

export type CandidateGalleryFilter =
  | "all"
  | "missing"
  | "failed"
  | "default"
  | "manual";

export type CandidateGalleryFilterCounts = Record<CandidateGalleryFilter, number>;

export interface CandidateGalleryShot {
  index: number;
  shot: CandidateImageShotProjection;
}

export interface CandidateGalleryModel {
  counts: CandidateGalleryFilterCounts;
  shots: CandidateGalleryShot[];
}

type CandidateGalleryShotCategory = Exclude<CandidateGalleryFilter, "all">;

export function candidateGalleryModel(
  sourceShots: readonly CandidateImageShotProjection[],
  filter: CandidateGalleryFilter,
): CandidateGalleryModel {
  const counts: CandidateGalleryFilterCounts = {
    all: 0,
    missing: 0,
    failed: 0,
    default: 0,
    manual: 0,
  };
  const shots: CandidateGalleryShot[] = [];

  sourceShots.forEach((shot, index) => {
    const category = candidateGalleryShotCategory(shot);
    counts.all += 1;
    counts[category] += 1;
    if (filter === "all" || filter === category) {
      shots.push({ index, shot });
    }
  });

  return { counts, shots };
}

function candidateGalleryShotCategory(
  shot: CandidateImageShotProjection,
): CandidateGalleryShotCategory {
  if (shot.status === "failed") {
    return "failed";
  }
  if (shot.selection !== null) {
    return shot.selection.mode;
  }
  return "missing";
}
