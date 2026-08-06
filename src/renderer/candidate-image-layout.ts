import type {
  CandidateImageShotProjection,
  CandidateImageSourceRatio,
} from "../shared/candidate-image-api";
import type { CandidateGalleryShot } from "./candidate-gallery-model";
import type { CandidateGalleryView } from "./candidate-gallery-virtualizer";

const contactGap = 12;
const metadataHeight = 44;
const minimumImageWidth = 48;
const shotHorizontalChrome = 34;
const compactShotWidth = 520;
const candidatesPerShot = 4;
const galleryListRowHeight = 190;
const galleryGridRowHeight = 232;
const galleryRowGap = 8;

export interface CandidateContactLayout {
  aspectRatio: number;
  columns: number;
  gap: number;
  metadataHeight: number;
  ratioCss: string;
}

export type CandidateContactCssVariables = Readonly<{
  "--candidate-contact-columns": number;
  "--candidate-contact-gap": string;
  "--candidate-image-ratio": string;
  "--candidate-meta-height": string;
}>;

export function candidateContactLayout(
  sourceRatio: CandidateImageSourceRatio,
): CandidateContactLayout {
  const [width = 1, height = 1] = sourceRatio.split(":").map(Number);
  return {
    aspectRatio: width / height,
    columns: sourceRatio === "9:16" || sourceRatio === "3:4" ? 4 : 2,
    gap: contactGap,
    metadataHeight,
    ratioCss: `${width} / ${height}`,
  };
}

export function candidateContactCssVariables(
  sourceRatio: CandidateImageSourceRatio,
): CandidateContactCssVariables {
  const layout = candidateContactLayout(sourceRatio);
  return {
    "--candidate-contact-columns": layout.columns,
    "--candidate-contact-gap": `${layout.gap}px`,
    "--candidate-image-ratio": layout.ratioCss,
    "--candidate-meta-height": `${layout.metadataHeight}px`,
  };
}

export function candidateShotReviewHeight(
  shot: CandidateImageShotProjection,
  shotWidth: number,
): number {
  const layout = candidateContactLayout(shot.sourceRatio);
  const contentWidth = Math.max(180, shotWidth - shotHorizontalChrome);
  const imageWidth = Math.max(
    minimumImageWidth,
    (contentWidth - (layout.columns - 1) * layout.gap) / layout.columns,
  );
  const imageHeight = imageWidth / layout.aspectRatio;
  const rows = candidatesPerShot / layout.columns;
  const metadataRows = new Set(
    shot.candidates.map(({ ordinal }) =>
      Math.floor((ordinal - 1) / layout.columns),
    ),
  ).size;
  const contactStripHeight =
    rows * imageHeight +
    metadataRows * layout.metadataHeight +
    (rows - 1) * layout.gap;
  const compact = shotWidth <= compactShotWidth;
  const hasRecoveryCopy = shot.status === "failed" && shot.problem !== null;
  const chromeHeight = compact
    ? hasRecoveryCopy
      ? 196
      : 160
    : hasRecoveryCopy
      ? 136
      : 112;
  return Math.ceil(contactStripHeight + chromeHeight);
}

export function candidateGalleryShotWidth(
  view: CandidateGalleryView,
  viewportWidth: number,
): number {
  const columns = view === "list" ? 1 : 2;
  return Math.max(
    320,
    (viewportWidth - (columns - 1) * galleryRowGap) / columns,
  );
}

export function candidateShotUsesCompactLayout(shotWidth: number): boolean {
  return shotWidth <= compactShotWidth;
}

export function candidateGalleryRowHeight(
  shots: readonly CandidateGalleryShot[],
  view: CandidateGalleryView,
  viewportWidth: number,
): number {
  const fallback =
    view === "list" ? galleryListRowHeight : galleryGridRowHeight;
  if (viewportWidth <= 0 || shots.length === 0) {
    return fallback;
  }
  const shotWidth = candidateGalleryShotWidth(view, viewportWidth);
  return Math.max(
    fallback,
    ...shots.map(({ shot }) => candidateShotReviewHeight(shot, shotWidth)),
  ) + galleryRowGap;
}
