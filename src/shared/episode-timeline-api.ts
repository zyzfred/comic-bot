export type EpisodeTimelineSourceStatus =
  | "not_ready"
  | "running"
  | "ready"
  | "stale"
  | "failed";

export interface EpisodeIndexEntry {
  id: string;
  sourceId: string;
  ordinal: number;
  status: "draft" | "processing" | "needs_attention" | "ready" | "exported";
  actualDurationFrames: number;
  manualPaddingFrames: number;
  sourceStartFrame: number;
  sourceEndFrame: number;
  timelineRevision: number | null;
}

export interface EpisodeSourceIndexEntry {
  sourceId: string;
  sourceLabel: string;
  status: EpisodeTimelineSourceStatus;
  episodes: EpisodeIndexEntry[];
  problem: EpisodeTimelineProblemProjection | null;
}

export interface ProjectEpisodeIndexSnapshot {
  projectRevision: string;
  sources: EpisodeSourceIndexEntry[];
}

export interface EpisodeTimelineProblemProjection {
  code: string;
  retryable: boolean;
}

export interface EpisodeTimelineReviewSnapshot {
  projectRevision: string;
  timelineRevision: number;
  narrationMasterSha256: string;
  fps: 30;
  episode: {
    id: string;
    sourceId: string;
    sourceLabel: string;
    ordinal: number;
    status: EpisodeIndexEntry["status"];
    actualDurationFrames: number;
    manualPaddingFrames: number;
    sourceStartFrame: number;
    sourceEndFrame: number;
  };
  boundaries: Array<{
    id: string;
    frame: number;
    storyCompleteness: number;
  }>;
  narrationSegments: Array<{
    id: string;
    spokenText: string;
    startFrame: number;
    endFrame: number;
  }>;
  subtitles: Array<{
    id: string;
    displayText: string;
    spokenText: string;
    startFrame: number;
    endFrame: number;
    edited: boolean;
    timingEdited: boolean;
  }>;
  problem: EpisodeTimelineProblemProjection | null;
}

export interface SaveEpisodeSubtitleInput {
  episodeId: string;
  subtitleId: string;
  displayText: string;
  startFrame: number;
  endFrame: number;
  expectedProjectRevision: string;
  expectedTimelineRevision: number;
}

export function normalizeEpisodeSubtitleDisplayText(
  value: string,
): string | null {
  if (value.length > 4_096 || value.includes("\u0000")) {
    return null;
  }
  const normalized = value.replace(/\r\n?/gu, "\n");
  if (
    normalized.length === 0 ||
    normalized.split("\n").some((line) => line.trim().length === 0)
  ) {
    return null;
  }
  return normalized;
}
