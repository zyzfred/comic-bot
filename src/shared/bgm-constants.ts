export const BGM_FPS = 30 as const;
export const DEFAULT_BGM_SNAP_TOLERANCE_FRAMES = 9;
export const MAXIMUM_BGM_SNAP_TOLERANCE_FRAMES = 90;
export const MAXIMUM_BGM_TRACKS = 32;
export const MAXIMUM_BGM_BEATS_PER_TRACK = 100_000;
export const MAXIMUM_BGM_SECTIONS_PER_TRACK = 10_000;
export const MINIMUM_BGM_WAVEFORM_POINTS = 2;
export const MAXIMUM_BGM_WAVEFORM_POINTS = 512;
export const MAXIMUM_BGM_CLIPS = 128;
export const MAXIMUM_BGM_CLIP_ID_LENGTH = 160;

export type BgmEnergyBand = "low" | "medium" | "high";

export const BGM_ENERGY_BAND_LABEL_COPY_KEYS = {
  low: "rhythm.energy.low",
  medium: "rhythm.energy.medium",
  high: "rhythm.energy.high",
} as const satisfies Record<BgmEnergyBand, string>;

export function bgmEnergyBandFor(energy: number): BgmEnergyBand {
  if (energy < 0.55) {
    return "low";
  }
  return energy < 0.8 ? "medium" : "high";
}
