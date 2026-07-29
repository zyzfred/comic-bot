import { buildNarrationAlignment } from "../episodes/build-narration-alignment";
import { compileEpisodeTimelines } from "../episodes/compile-episode-timelines";
import { renderEpisodeSrt } from "../episodes/srt";
import type {
  EpisodeTimelineReviewSnapshot,
  ProjectEpisodeIndexSnapshot,
  SaveEpisodeSubtitleInput,
} from "../shared/episode-timeline-api";
import type {
  CompileEpisodeTimelinesResult,
  EpisodeTimelineDocument,
} from "../shared/episode-timeline-contract";
import { ProjectStore } from "../project-store/project-store";
import type { StoredEpisodeBundle } from "../project-store/episode-timeline-store";
import { ProductionProblem } from "./production-engine";

export class EpisodeTimelineCoordinator {
  constructor(
    private readonly projectStore: ProjectStore,
    private readonly emit: (type: string, sourceId?: string) => void = () => undefined,
  ) {}

  async run(input: {
    sourceId: string;
    expectedSourceSha256: string;
    expectedProjectRevision?: string;
  }): Promise<void> {
    const prepared = await this.projectStore.prepareEpisodeTimelineInput(
      input.sourceId,
      input.expectedSourceSha256,
    );
    if (
      input.expectedProjectRevision !== undefined &&
      input.expectedProjectRevision !== prepared.projectRevision
    ) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed before Episode generation started.",
      );
    }
    const lifecycleInputHashes =
      await this.projectStore.beginEpisodeTimelineCompilation({
        sourceId: input.sourceId,
        expectedProjectRevision: prepared.projectRevision,
        expectedSourceSha256: prepared.sourceSha256,
        expectedAnalysisSha256: prepared.analysis.sha256,
        expectedSpokenTextSha256:
          prepared.narrationMaster.spokenTextSha256,
        expectedNarrationMasterSha256: prepared.narrationMaster.sha256,
      });
    this.emit("episode_timelines.started", input.sourceId);
    try {
      const alignment = buildNarrationAlignment({
        spokenText: prepared.spokenText,
        analysis: prepared.analysis,
        narrationMaster: prepared.narrationMaster,
      });
      let compiled = compileEpisodeTimelines({
        projectId: prepared.projectId,
        primaryAspectRatio: prepared.primaryAspectRatio,
        minimumStoryCompleteness: prepared.minimumStoryCompleteness,
        spokenText: prepared.spokenText,
        analysis: prepared.analysis,
        narrationMaster: prepared.narrationMaster,
        alignment,
      });
      compiled = await this.preserveSubtitleEdits(
        input.sourceId,
        prepared.narrationMaster.sha256,
        compiled,
      );
      await this.projectStore.persistEpisodeTimelineCompilation({
        sourceId: input.sourceId,
        expectedProjectRevision: prepared.projectRevision,
        expectedSourceSha256: prepared.sourceSha256,
        expectedAnalysisSha256: prepared.analysis.sha256,
        expectedNarrationMasterSha256: prepared.narrationMaster.sha256,
        alignment,
        compiledEpisodes: compiled.episodes,
      });
      this.emit("episode_timelines.completed", input.sourceId);
    } catch (error) {
      let reportedProblem = episodeTimelineProductionProblem(error);
      try {
        await this.projectStore.failEpisodeTimelineCompilation(
          input.sourceId,
          lifecycleInputHashes,
          {
            code: reportedProblem.code,
            retryable: reportedProblem.retryable ?? true,
          },
        );
      } catch (stateError) {
        reportedProblem = new ProductionProblem(
          reportedProblem.code,
          reportedProblem.message,
          {
            cause: new AggregateError(
              [reportedProblem, stateError],
              "Episode Timeline compilation failed and its lifecycle state could not be saved.",
            ),
            ...(reportedProblem.retryable === undefined
              ? {}
              : { retryable: reportedProblem.retryable }),
          },
        );
      }
      this.emit("episode_timelines.failed", input.sourceId);
      throw reportedProblem;
    }
  }

  async inspectIndex(): Promise<ProjectEpisodeIndexSnapshot> {
    return this.projectStore.inspectEpisodeTimelineIndex();
  }

  async inspectEpisode(
    episodeId: string,
  ): Promise<EpisodeTimelineReviewSnapshot> {
    const bundle = await this.projectStore.readEpisodeTimelineBundle(episodeId);
    const manifest = await this.projectStore.inspectEpisodeTimelineManifest();
    const source = manifest.sources.find(
      ({ id }) => id === bundle.reference.sourceId,
    );
    if (source === undefined) {
      throw new ProductionProblem(
        "episode_timeline.artifact_invalid",
        "The Episode Source could not be found.",
      );
    }
    const narrationSegmentById = new Map(
      bundle.timeline.narrationSegments.map((segment) => [segment.id, segment]),
    );
    return {
      projectRevision: manifest.revision,
      timelineRevision: bundle.timeline.revision,
      narrationMasterSha256: bundle.timeline.narrationMaster.sha256,
      fps: 30,
      episode: {
        id: bundle.episode.id,
        sourceId: bundle.episode.sourceId,
        sourceLabel: source.originalFilename,
        ordinal: bundle.episode.ordinal,
        status: bundle.reference.status,
        actualDurationFrames: bundle.episode.actualDurationFrames,
        manualPaddingFrames: bundle.episode.manualPaddingFrames,
        sourceStartFrame: bundle.episode.sourceStartFrame,
        sourceEndFrame: bundle.episode.sourceEndFrame,
      },
      boundaries: bundle.timeline.markers
        .filter(({ kind }) => kind === "story_boundary")
        .map((marker) => ({
          id: marker.label,
          frame: marker.frame,
          storyCompleteness:
            typeof marker.data?.storyCompleteness === "number"
              ? marker.data.storyCompleteness
              : 0,
        })),
      narrationSegments: bundle.timeline.narrationSegments.map((segment) => ({
        id: segment.id,
        spokenText: segment.spokenText,
        startFrame: segment.startFrame,
        endFrame: segment.endFrame,
      })),
      subtitles: bundle.timeline.subtitleEvents.map((subtitle) => ({
        id: subtitle.id,
        displayText: subtitle.displayText,
        spokenText: subtitle.narrationSegmentIds
          .map((id) => narrationSegmentById.get(id)?.spokenText ?? "")
          .join(""),
        startFrame: subtitle.startFrame,
        endFrame: subtitle.endFrame,
        edited: subtitle.edited,
        timingEdited: subtitleTimingIsEdited(
          subtitle,
          narrationSegmentById,
        ),
      })),
      problem: null,
    };
  }

  async saveSubtitle(
    input: SaveEpisodeSubtitleInput,
  ): Promise<void> {
    const updated = await this.projectStore.saveEpisodeSubtitle(input);
    this.emit("episode_subtitle.saved", updated.episode.sourceId);
  }

  async resume(): Promise<void> {
    // ProjectStore.open already reconciles manifest/DAG authority. Episode and
    // Timeline bodies stay lazy so reopening a large portable Project is bounded.
    await this.projectStore.inspectEpisodeTimelineManifest();
  }

  private async preserveSubtitleEdits(
    sourceId: string,
    narrationMasterSha256: string,
    compiled: CompileEpisodeTimelinesResult,
  ): Promise<CompileEpisodeTimelinesResult> {
    const manifest = await this.projectStore.inspectEpisodeTimelineManifest();
    const editedDisplayByTimingId = new Map<string, string>();
    const editedTimingByTimingId = new Map<
      string,
      { sourceStartFrame: number; sourceEndFrame: number }
    >();
    const nextRevisionByEpisodeId = new Map<string, number>();
    for (const reference of manifest.episodes.filter(
      (episode) => episode.sourceId === sourceId,
    )) {
      try {
        const previous = await this.projectStore.readEpisodeTimelineBundle(
          reference.id,
        );
        if (
          previous.episode.narrationMasterSha256 !== narrationMasterSha256
        ) {
          continue;
        }
        if (previous.timeline.revision >= Number.MAX_SAFE_INTEGER) {
          throw new ProductionProblem(
            "episode_timeline.revision_exhausted",
            "The Episode Timeline revision can no longer be incremented safely.",
          );
        }
        nextRevisionByEpisodeId.set(
          previous.episode.id,
          previous.timeline.revision + 1,
        );
        const narrationById = new Map(
          previous.timeline.narrationSegments.map((segment) => [
            segment.id,
            segment,
          ]),
        );
        for (const subtitle of previous.timeline.subtitleEvents) {
          if (subtitle.narrationSegmentIds.length !== 1) {
            continue;
          }
          const narration = narrationById.get(
            subtitle.narrationSegmentIds[0]!,
          );
          if (narration !== undefined) {
            if (subtitle.edited) {
              editedDisplayByTimingId.set(
                narration.timingSegmentId,
                subtitle.displayText,
              );
            }
            if (
              subtitle.startFrame !== narration.startFrame ||
              subtitle.endFrame !== narration.endFrame
            ) {
              editedTimingByTimingId.set(narration.timingSegmentId, {
                sourceStartFrame:
                  previous.timeline.sourceStartFrame + subtitle.startFrame,
                sourceEndFrame:
                  previous.timeline.sourceStartFrame + subtitle.endFrame,
              });
            }
          }
        }
      } catch (error) {
        if (
          error instanceof ProductionProblem &&
          error.code === "episode_timeline.revision_exhausted"
        ) {
          throw error;
        }
        // A new valid compilation can supersede an unreadable derived generation.
      }
    }
    if (
      editedDisplayByTimingId.size === 0 &&
      editedTimingByTimingId.size === 0 &&
      nextRevisionByEpisodeId.size === 0
    ) {
      return compiled;
    }
    return {
      episodes: compiled.episodes.map((entry) => {
        const narrationById = new Map(
          entry.timeline.narrationSegments.map((segment) => [
            segment.id,
            segment,
          ]),
        );
        const subtitleEvents = entry.timeline.subtitleEvents.map((subtitle) => {
          if (subtitle.narrationSegmentIds.length !== 1) {
            return subtitle;
          }
          const narration = narrationById.get(subtitle.narrationSegmentIds[0]!);
          const displayText =
            narration === undefined
              ? undefined
              : editedDisplayByTimingId.get(narration.timingSegmentId);
          const timing =
            narration === undefined
              ? undefined
              : editedTimingByTimingId.get(narration.timingSegmentId);
          const timingFitsEpisode =
            timing !== undefined &&
            timing.sourceStartFrame >= entry.timeline.sourceStartFrame &&
            timing.sourceEndFrame <= entry.timeline.sourceEndFrame;
          return {
            ...subtitle,
            ...(displayText === undefined
              ? {}
              : { displayText, edited: true }),
            ...(timingFitsEpisode
              ? {
                  startFrame:
                    timing.sourceStartFrame - entry.timeline.sourceStartFrame,
                  endFrame:
                    timing.sourceEndFrame - entry.timeline.sourceStartFrame,
                }
              : {}),
          };
        });
        const timeline: EpisodeTimelineDocument = {
          ...entry.timeline,
          revision:
            nextRevisionByEpisodeId.get(entry.episode.id) ??
            entry.timeline.revision,
          subtitleEvents,
        };
        return {
          ...entry,
          timeline,
          srt: renderEpisodeSrt(
            subtitleEvents.map(({ startFrame, endFrame, displayText }) => ({
              startFrame,
              endFrame,
              text: displayText,
            })),
          ),
        };
      }),
    };
  }
}

function episodeTimelineProductionProblem(error: unknown): ProductionProblem {
  if (error instanceof ProductionProblem) {
    return error;
  }
  return new ProductionProblem(
    "episode_timeline.compile_failed",
    "The Episode Timeline could not be generated from the locked narration.",
    { cause: error, retryable: true },
  );
}

function subtitleTimingIsEdited(
  subtitle: EpisodeTimelineDocument["subtitleEvents"][number],
  narrationSegmentById: ReadonlyMap<
    string,
    EpisodeTimelineDocument["narrationSegments"][number]
  >,
): boolean {
  const segments = subtitle.narrationSegmentIds
    .map((id) => narrationSegmentById.get(id))
    .filter(
      (
        segment,
      ): segment is EpisodeTimelineDocument["narrationSegments"][number] =>
        segment !== undefined,
    );
  return (
    segments.length === 0 ||
    subtitle.startFrame !== segments[0]!.startFrame ||
    subtitle.endFrame !== segments.at(-1)!.endFrame
  );
}
