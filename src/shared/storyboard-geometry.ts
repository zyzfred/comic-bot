export type StoryboardPrimaryAspectRatio = "9:16" | "16:9";
export type StoryboardSourceRatio =
  | "9:16"
  | "16:9"
  | "21:9"
  | "3:4"
  | "4:3";
export type StoryboardMotionType =
  | "slow_push_in"
  | "slow_pull_out"
  | "pan_horizontal"
  | "pan_vertical";
export type StoryboardMotionEasing = "linear" | "ease_in_out";

export interface StoryboardNormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StoryboardMotion {
  type: StoryboardMotionType;
  startCrop: StoryboardNormalizedRect;
  endCrop: StoryboardNormalizedRect;
  easing: StoryboardMotionEasing;
}

/** Tight absolute tolerance for physical aspect ratios and normalized motion geometry. */
export const STORYBOARD_CROP_GEOMETRY_TOLERANCE = 1e-6;

export function storyboardSourceRatioMatchesPrimaryAspectRatio(
  primaryAspectRatio: StoryboardPrimaryAspectRatio,
  sourceRatio: StoryboardSourceRatio,
): boolean {
  if (sourceRatio === "4:3") return true;
  return primaryAspectRatio === "9:16"
    ? sourceRatio === "9:16" || sourceRatio === "3:4"
    : sourceRatio === "16:9" || sourceRatio === "21:9";
}

export function storyboardSourceRatiosForPrimaryAspectRatio(
  primaryAspectRatio: StoryboardPrimaryAspectRatio,
  sourceRatios: readonly StoryboardSourceRatio[],
): StoryboardSourceRatio[] {
  return sourceRatios.filter((sourceRatio) =>
    storyboardSourceRatioMatchesPrimaryAspectRatio(
      primaryAspectRatio,
      sourceRatio,
    ),
  );
}

export function storyboardCropMatchesPrimaryAspectRatio(
  crop: StoryboardNormalizedRect,
  sourceRatio: StoryboardSourceRatio,
  primaryAspectRatio: StoryboardPrimaryAspectRatio,
): boolean {
  const cropAspectRatio =
    aspectRatioValue(sourceRatio) * (crop.width / crop.height);
  return (
    Math.abs(cropAspectRatio - aspectRatioValue(primaryAspectRatio)) <=
    STORYBOARD_CROP_GEOMETRY_TOLERANCE
  );
}

export function createCropSafeStoryboardMotion(
  primaryAspectRatio: StoryboardPrimaryAspectRatio,
  sourceRatio: StoryboardSourceRatio,
  type: StoryboardMotionType,
  easing: StoryboardMotionEasing = "ease_in_out",
): StoryboardMotion {
  const normalizedCropAspectRatio =
    aspectRatioValue(primaryAspectRatio) / aspectRatioValue(sourceRatio);
  const maximumCrop = canonicalCrop(
    normalizedCropAspectRatio <= 1
      ? {
          x: (1 - normalizedCropAspectRatio) / 2,
          y: 0,
          width: normalizedCropAspectRatio,
          height: 1,
        }
      : {
          x: 0,
          y: (1 - 1 / normalizedCropAspectRatio) / 2,
          width: 1,
          height: 1 / normalizedCropAspectRatio,
        },
  );
  const zoomedCrop = scaleCropAboutCenter(maximumCrop, 0.8);
  if (type === "slow_push_in") {
    return { type, startCrop: maximumCrop, endCrop: zoomedCrop, easing };
  }
  if (type === "slow_pull_out") {
    return { type, startCrop: zoomedCrop, endCrop: maximumCrop, easing };
  }

  const panCrop = scaleCropAboutCenter(maximumCrop, 0.9);
  if (type === "pan_horizontal") {
    return {
      type,
      startCrop: canonicalCrop({ ...panCrop, x: 0 }),
      endCrop: canonicalCrop({ ...panCrop, x: 1 - panCrop.width }),
      easing,
    };
  }
  return {
    type,
    startCrop: canonicalCrop({ ...panCrop, y: 0 }),
    endCrop: canonicalCrop({ ...panCrop, y: 1 - panCrop.height }),
    easing,
  };
}

export function storyboardRectFitsCanvas(
  rect: StoryboardNormalizedRect,
): boolean {
  return (
    rect.x >= 0 &&
    rect.y >= 0 &&
    rect.width > 0 &&
    rect.height > 0 &&
    rect.x + rect.width <= 1 &&
    rect.y + rect.height <= 1
  );
}

export function storyboardMotionHasCoherentGeometry(
  motion: StoryboardMotion,
): boolean {
  const startArea = motion.startCrop.width * motion.startCrop.height;
  const endArea = motion.endCrop.width * motion.endCrop.height;
  if (motion.type === "slow_push_in") {
    return endArea < startArea - STORYBOARD_CROP_GEOMETRY_TOLERANCE;
  }
  if (motion.type === "slow_pull_out") {
    return endArea > startArea + STORYBOARD_CROP_GEOMETRY_TOLERANCE;
  }
  if (motion.type === "pan_horizontal") {
    return (
      !nearlyEqual(motion.startCrop.x, motion.endCrop.x) &&
      nearlyEqual(motion.startCrop.y, motion.endCrop.y) &&
      nearlyEqual(motion.startCrop.width, motion.endCrop.width) &&
      nearlyEqual(motion.startCrop.height, motion.endCrop.height)
    );
  }
  return (
    nearlyEqual(motion.startCrop.x, motion.endCrop.x) &&
    !nearlyEqual(motion.startCrop.y, motion.endCrop.y) &&
    nearlyEqual(motion.startCrop.width, motion.endCrop.width) &&
    nearlyEqual(motion.startCrop.height, motion.endCrop.height)
  );
}

function aspectRatioValue(
  ratio: StoryboardSourceRatio | StoryboardPrimaryAspectRatio,
): number {
  const [width, height] = ratio.split(":").map(Number);
  return width! / height!;
}

function scaleCropAboutCenter(
  crop: StoryboardNormalizedRect,
  scale: number,
): StoryboardNormalizedRect {
  const width = crop.width * scale;
  const height = crop.height * scale;
  return canonicalCrop({
    x: crop.x + (crop.width - width) / 2,
    y: crop.y + (crop.height - height) / 2,
    width,
    height,
  });
}

function canonicalCrop(
  crop: StoryboardNormalizedRect,
): StoryboardNormalizedRect {
  return {
    x: canonicalNormalizedNumber(crop.x),
    y: canonicalNormalizedNumber(crop.y),
    width: canonicalNormalizedNumber(crop.width),
    height: canonicalNormalizedNumber(crop.height),
  };
}

function canonicalNormalizedNumber(value: number): number {
  const rounded = Number(value.toFixed(12));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function nearlyEqual(left: number, right: number): boolean {
  return Math.abs(left - right) <= STORYBOARD_CROP_GEOMETRY_TOLERANCE;
}
