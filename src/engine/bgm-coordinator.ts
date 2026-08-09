import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  BgmAdapterProblem,
  MissingBgmToolsAdapter,
  type BgmAdapter,
} from "../bgm/bgm-adapter";
import {
  ProjectStore,
  type PreparedEpisodeBgmRoughMix,
  type StagedEpisodeBgmTrack,
} from "../project-store/project-store";
import {
  assertBgmRoughMixArtifact,
  assertBgmTrackAnalysis,
  DEFAULT_BGM_SNAP_TOLERANCE_FRAMES,
  isNarrationLedBeatMap,
  type EpisodeBgmWorkspaceSnapshot,
  type BgmBeatMapDocument,
} from "../shared/bgm-contract";
import {
  ProductionProblem,
  type EpisodeBgmAudioReference,
} from "./production-engine";

export class BgmCoordinator {
  constructor(
    private readonly projectStore: ProjectStore,
    private readonly adapter: BgmAdapter = new MissingBgmToolsAdapter(),
    private readonly emit: (type: string, sourceId?: string) => void = () => undefined,
    private readonly defaultBgmSourcePath?: string,
  ) {}

  async ensureDefault(input: {
    episodeId: string;
    expectedProjectRevision: string;
    expectedTimelineRevision: number;
  }): Promise<void> {
    const state = await this.projectStore.inspectEpisodeBgmState(input.episodeId);
    if (state.beatMap !== null) {
      return;
    }
    if (this.defaultBgmSourcePath === undefined) {
      throw new ProductionProblem(
        "bgm.default_missing",
        "The packaged default BGM is unavailable.",
        { retryable: false },
      );
    }
    await this.importTrack({
      ...input,
      sourcePath: this.defaultBgmSourcePath,
    });
  }

  async importTrack(input: {
    episodeId: string;
    sourcePath: string;
    expectedProjectRevision: string;
    expectedTimelineRevision: number;
  }): Promise<void> {
    this.emit("episode_bgm.analysis_started");
    let staged: StagedEpisodeBgmTrack | null = null;
    let executionStarted = false;
    try {
      staged = await this.projectStore.stageEpisodeBgmTrack(input);
      if (!(this.adapter instanceof MissingBgmToolsAdapter)) {
        await this.projectStore.beginEpisodeBgmAnalysis(
          staged,
          this.adapter.analysisVersion,
        );
        executionStarted = true;
      }
      const analysis = assertBgmTrackAnalysis(
        await this.adapter.analyze({
          inputPath: staged.absolutePath,
          fps: 30,
          storageAuthority: staged.storageAuthority,
        }),
      );
      await this.projectStore.persistEpisodeBgmTrackAnalysis({
        staged,
        analysisVersion: this.adapter.analysisVersion,
        analysis,
      });
      this.emit("episode_bgm.analysis_completed");
    } catch (error) {
      const problem = bgmProductionProblem(error, "analysis");
      if (
        staged !== null &&
        error instanceof BgmAdapterProblem &&
        error.code === "bgm.tools_missing"
      ) {
        await this.projectStore.markEpisodeBgmAnalysisWaitingForTools(
          staged,
          this.adapter.analysisVersion,
        );
      } else if (staged !== null && executionStarted) {
        await this.projectStore.failEpisodeBgmAnalysis(
          staged,
          this.adapter.analysisVersion,
          {
            code: problem.code,
            retryable: problem.retryable ?? true,
          },
        );
      }
      this.emit("episode_bgm.analysis_failed");
      throw problem;
    }
  }

  async generateRoughMix(input: {
    episodeId: string;
    expectedProjectRevision: string;
    expectedTimelineRevision: number;
    snapToleranceFrames: number;
  }): Promise<void> {
    this.emit("episode_bgm.rough_mix_started");
    const stagingRoot = await mkdtemp(join(tmpdir(), "static-comic-bgm-mix-"));
    const outputPath = join(stagingRoot, "rough-mix.wav");
    let prepared: PreparedEpisodeBgmRoughMix | null = null;
    let executionStarted = false;
    try {
      prepared = await this.projectStore.prepareEpisodeBgmRoughMix(input);
      await this.projectStore.beginEpisodeBgmRoughMix(prepared);
      executionStarted = true;
      const output = assertBgmRoughMixArtifact(
        await this.adapter.renderRoughMix({
          narration: prepared.narration,
          speechRanges: prepared.speechRanges,
          durationFrames: prepared.episodeDurationFrames,
          fps: 30,
          tracks: prepared.tracks,
          mixPlan: prepared.beatMap.mixPlan,
          outputPath,
        }),
        prepared.episodeDurationFrames,
        outputPath,
      );
      await this.projectStore.persistEpisodeBgmRoughMix({ prepared, output });
      this.emit("episode_bgm.rough_mix_completed");
    } catch (error) {
      const problem = bgmProductionProblem(error, "mix");
      if (prepared !== null && executionStarted) {
        await this.projectStore.failEpisodeBgmRoughMix(prepared, {
          code: problem.code,
          retryable: problem.retryable ?? true,
        });
      }
      this.emit("episode_bgm.rough_mix_failed");
      throw problem;
    } finally {
      await rm(stagingRoot, { recursive: true, force: true });
    }
  }

  async generateNarrationLedBeatMap(input: {
    episodeId: string;
    expectedProjectRevision: string;
    expectedTimelineRevision: number;
  }): Promise<void> {
    this.emit("episode_bgm.narration_led_started");
    try {
      await this.projectStore.createNarrationLedEpisodeBeatMap(input);
      this.emit("episode_bgm.narration_led_completed");
    } catch (error) {
      this.emit("episode_bgm.narration_led_failed");
      throw bgmProductionProblem(error, "analysis");
    }
  }

  async savePlan(input: {
    episodeId: string;
    expectedProjectRevision: string;
    expectedTimelineRevision: number;
    plan: BgmBeatMapDocument["mixPlan"];
  }): Promise<void> {
    try {
      await this.projectStore.saveEpisodeBgmPlan(input);
      this.emit("episode_bgm.plan_saved");
    } catch (error) {
      throw bgmProductionProblem(error, "analysis");
    }
  }

  async inspect(episodeId: string): Promise<EpisodeBgmWorkspaceSnapshot> {
    const state = await this.projectStore.inspectEpisodeBgmState(episodeId);
    const beatMap = state.beatMap;
    return {
      projectRevision: state.projectRevision,
      timelineRevision: state.timelineRevision,
      episodeId: state.episodeId,
      status:
        beatMap === null
          ? "empty"
          : isNarrationLedBeatMap(beatMap)
            ? "ready"
            : state.roughMix === null
            ? "selected"
            : "ready",
      fps: 30,
      snapToleranceFrames:
        beatMap?.mixPlan.snapToleranceFrames ??
        DEFAULT_BGM_SNAP_TOLERANCE_FRAMES,
      ducking: beatMap?.mixPlan.ducking ?? {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 12,
      },
      tracks:
        beatMap?.tracks.map(({ relativePath: _path, ...track }) => track) ?? [],
      clips: beatMap?.mixPlan.clips.map((clip) => ({ ...clip })) ?? [],
      roughMix:
        state.roughMix === null
          ? null
          : {
              sha256: state.roughMix.sha256,
              mediaType: state.roughMix.mediaType,
              durationFrames: state.roughMix.durationFrames,
              sampleRateHz: state.roughMix.sampleRateHz,
              channels: state.roughMix.channels,
              integratedLoudnessLufs:
                state.roughMix.integratedLoudnessLufs,
            },
      problem:
        state.problem === null ? null : { ...state.problem },
    };
  }

  async inspectAudio(
    episodeId: string,
    target:
      | { kind: "track"; artifactId: string }
      | { kind: "rough_mix" },
  ): Promise<EpisodeBgmAudioReference> {
    return this.projectStore.inspectEpisodeBgmAudioReference(
      episodeId,
      target,
    );
  }
}

function bgmProductionProblem(
  error: unknown,
  operation: "analysis" | "mix",
): ProductionProblem {
  if (error instanceof ProductionProblem) {
    return error;
  }
  if (error instanceof BgmAdapterProblem) {
    return new ProductionProblem(error.code, error.message, {
      cause: error,
      retryable: error.retryable,
    });
  }
  return new ProductionProblem(
    operation === "analysis" ? "bgm.analysis_failed" : "bgm.mix_failed",
    operation === "analysis"
      ? "The selected BGM could not be analyzed."
      : "The narration-led rough mix could not be generated.",
    { cause: error, retryable: true },
  );
}
