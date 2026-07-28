import {
  BgmContractProblem,
  type BgmBeatMapDocument,
  type BgmRoughMixOutput,
  type BgmTrackAnalysis,
  type BgmTrackDocument,
} from "../shared/bgm-contract";
import type { StableDirectoryIdentity } from "../node/stable-directory-chain";

export interface BgmArtifactStorageAuthority {
  readonly projectRootPath: string;
  readonly directoryChain: readonly StableDirectoryIdentity[];
}

export interface BgmAnalyzeRequest {
  inputPath: string;
  fps: 30;
  storageAuthority: BgmArtifactStorageAuthority;
}

export interface BgmRoughMixRequest {
  narration: {
    path: string;
    sha256: string;
    sourceStartFrame: number;
    sourceEndFrame: number;
    storageAuthority: BgmArtifactStorageAuthority;
  };
  speechRanges: Array<{ startFrame: number; endFrame: number }>;
  durationFrames: number;
  fps: 30;
  tracks: Array<{
    artifactId: string;
    inputPath: string;
    expectedByteLength: number;
    expectedSha256: string;
    expectedMediaType: BgmTrackDocument["mediaType"];
    expectedDurationFrames: number;
    expectedSampleRateHz: number;
    expectedChannels: number;
    storageAuthority: BgmArtifactStorageAuthority;
  }>;
  mixPlan: BgmBeatMapDocument["mixPlan"];
  outputPath: string;
}

export interface BgmAdapter {
  readonly analysisVersion: string;
  analyze(request: BgmAnalyzeRequest): Promise<BgmTrackAnalysis>;
  renderRoughMix(request: BgmRoughMixRequest): Promise<BgmRoughMixOutput>;
}

export class BgmAdapterProblem extends Error {
  constructor(
    readonly code:
      | "bgm.tools_missing"
      | "bgm.input_invalid"
      | "bgm.analysis_failed"
      | "bgm.mix_failed"
      | "bgm.resource_limit",
    readonly retryable: boolean,
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = "BgmAdapterProblem";
  }
}

export class MissingBgmToolsAdapter implements BgmAdapter {
  readonly analysisVersion = "unavailable";

  async analyze(): Promise<BgmTrackAnalysis> {
    throw new BgmAdapterProblem("bgm.tools_missing", false);
  }

  async renderRoughMix(): Promise<BgmRoughMixOutput> {
    throw new BgmAdapterProblem("bgm.tools_missing", false);
  }
}

export function bgmAdapterProblem(error: unknown): BgmAdapterProblem {
  if (error instanceof BgmAdapterProblem) {
    return error;
  }
  if (error instanceof BgmContractProblem) {
    return new BgmAdapterProblem(
      error.code === "bgm.analysis_invalid"
        ? "bgm.analysis_failed"
        : "bgm.mix_failed",
      false,
      { cause: error },
    );
  }
  return new BgmAdapterProblem("bgm.analysis_failed", true, { cause: error });
}
