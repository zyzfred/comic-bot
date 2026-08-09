import {
  EPISODE_FPS,
  EpisodeTimelineContractProblem,
} from "../shared/episode-timeline-contract";
import { normalizeEpisodeSubtitleDisplayText } from "../shared/episode-timeline-api";

export interface SrtEvent {
  startFrame: number;
  endFrame: number;
  text: string;
}

export function renderEpisodeSrt(events: readonly SrtEvent[]): string {
  let previousEndFrame = 0;
  return events
    .map((event, index) => {
      const text = normalizeEpisodeSubtitleDisplayText(event.text);
      if (
        !Number.isSafeInteger(event.startFrame) ||
        !Number.isSafeInteger(event.endFrame) ||
        event.startFrame < previousEndFrame ||
        event.endFrame <= event.startFrame ||
        text === null
      ) {
        throw new EpisodeTimelineContractProblem(
          "episode_timeline.semantic_invalid",
          ["srt.events"],
        );
      }
      previousEndFrame = event.endFrame;
      return `${index + 1}\n${frameToSrtTimestamp(event.startFrame)} --> ${frameToSrtTimestamp(event.endFrame)}\n${text}`;
    })
    .join("\n\n");
}

export function renderPunctuationFreeSrt(source: string): string {
  const normalized = source.replace(/\r\n?/gu, "\n").replace(/\n+$/u, "");
  const blocks = normalized.split("\n\n");
  if (blocks.length < 1 || blocks.some((block) => block.length === 0)) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.semantic_invalid",
      ["srt.finalDisplay"],
    );
  }
  return blocks
    .map((block) => {
      const [index, timing, ...textLines] = block.split("\n");
      const displayLines = textLines.map((line) =>
        line.replace(/\p{P}/gu, ""),
      );
      if (
        index === undefined ||
        !/^\d+$/u.test(index) ||
        timing === undefined ||
        !/^\d{2}:\d{2}:\d{2},\d{3}\s+-->\s+\d{2}:\d{2}:\d{2},\d{3}$/u.test(
          timing,
        ) ||
        displayLines.length < 1 ||
        displayLines.some((line) => !containsVisibleBaseCharacter(line))
      ) {
        throw new EpisodeTimelineContractProblem(
          "episode_timeline.semantic_invalid",
          ["srt.finalDisplay"],
        );
      }
      return [index, timing, ...displayLines].join("\n");
    })
    .join("\n\n");
}

function containsVisibleBaseCharacter(value: string): boolean {
  return /[^\p{M}\p{Z}\p{C}]/u.test(value);
}

export function frameToMilliseconds(frame: number): number {
  if (!Number.isSafeInteger(frame) || frame < 0) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.semantic_invalid",
      ["srt.frame"],
    );
  }
  return Math.round((frame * 1_000) / EPISODE_FPS);
}

export function millisecondsToFrame(milliseconds: number): number {
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.semantic_invalid",
      ["srt.milliseconds"],
    );
  }
  return Math.round((milliseconds * EPISODE_FPS) / 1_000);
}

export function frameToSrtTimestamp(frame: number): string {
  const totalMilliseconds = frameToMilliseconds(frame);
  const milliseconds = totalMilliseconds % 1_000;
  const totalSeconds = Math.floor(totalMilliseconds / 1_000);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(seconds, 2)},${pad(milliseconds, 3)}`;
}

function pad(value: number, width: number): string {
  return value.toString().padStart(width, "0");
}
