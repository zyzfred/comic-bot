export type RenderKind = "preview" | "final";

export type RenderPrimaryAspectRatio = "9:16" | "16:9";

export type RenderMotionType =
  "slow_push_in" | "slow_pull_out" | "pan_horizontal" | "pan_vertical";

export type RenderMotionEasing = "linear" | "ease_in_out";

export interface RenderNormalizedCrop {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface RenderMotion {
  readonly type: RenderMotionType;
  readonly startCrop: RenderNormalizedCrop;
  readonly endCrop: RenderNormalizedCrop;
  readonly easing: RenderMotionEasing;
}

export interface RenderImageInput {
  readonly relativePath: string;
  readonly sha256: string;
  readonly mediaType: string;
  readonly width: number;
  readonly height: number;
}

export interface RenderShotInput {
  readonly shotId: string;
  /** Upstream authority shared by RenderManifest and resume checkpoints. */
  readonly inputIdentity: string;
  readonly startFrame: number;
  readonly endFrame: number;
  readonly image: RenderImageInput;
  readonly motion: RenderMotion;
}

export interface RenderAudioInput {
  readonly relativePath: string;
  readonly sha256: string;
  readonly mediaType: string;
}

export interface RenderSubtitleInput {
  readonly relativePath: string;
  readonly sha256: string;
}

/** A content-addressed, fully probed Shot video that can be resumed safely. */
export interface RenderIntermediate {
  readonly kind: "shot";
  readonly shotId: string;
  readonly inputIdentity: string;
  readonly relativePath: string;
  readonly mediaType: "video/mp4";
  readonly bytes: number;
  readonly sha256: string;
  readonly width: number;
  readonly height: number;
  readonly fps: 30;
  readonly durationFrames: number;
  readonly videoCodec: "h264";
}

export interface RenderRequest {
  readonly kind: RenderKind;
  readonly stagingDirectory: string;
  readonly outputRelativePath: string;
  readonly fps: 30;
  readonly primaryAspectRatio: RenderPrimaryAspectRatio;
  readonly width: number;
  readonly height: number;
  readonly durationFrames: number;
  readonly audio: RenderAudioInput;
  readonly subtitles: RenderSubtitleInput;
  readonly shots: readonly RenderShotInput[];
  readonly reusableIntermediates: readonly RenderIntermediate[];
  readonly onIntermediate?: (
    artifact: Readonly<RenderIntermediate>,
  ) => Promise<void>;
}

export interface RenderOutput {
  readonly kind: RenderKind;
  readonly relativePath: string;
  readonly mediaType: "video/mp4";
  readonly bytes: number;
  readonly sha256: string;
  readonly width: number;
  readonly height: number;
  readonly fps: 30;
  readonly durationFrames: number;
  readonly videoCodec: "h264";
  readonly audioCodec: "aac";
  readonly subtitleCodec: "mov_text";
  readonly hasAudio: true;
  readonly hasSubtitles: true;
  readonly intermediates: readonly RenderIntermediate[];
}

export interface RenderOutputVerificationRequest {
  /**
   * A read-only descriptor for the already-opened and independently verified
   * render authority. The verifier must never resolve the Project path again.
   */
  readonly fileDescriptor: number;
  readonly width: number;
  readonly height: number;
  readonly fps: 30;
  readonly durationFrames: number;
}

export interface RenderOutputVerifier {
  verifyOutput(
    request: Readonly<RenderOutputVerificationRequest>,
    signal?: AbortSignal,
  ): Promise<void>;
}

export interface RenderAdapter {
  readonly renderVersion: string;
  /** False while a refreshable runtime has no verified renderer to fingerprint. */
  readonly runtimeAuthorityAvailable?: boolean;
  render(request: RenderRequest, signal?: AbortSignal): Promise<RenderOutput>;
  verifyOutput?(
    request: Readonly<RenderOutputVerificationRequest>,
    signal?: AbortSignal,
  ): Promise<void>;
  cancel(): void;
}

export type RenderAdapterProblemCode =
  | "render.tools_missing"
  | "render.request_invalid"
  | "render.input_invalid"
  | "render.failed"
  | "render.output_invalid"
  | "render.aborted"
  | "render.timeout"
  | "render.output_limit";

export class RenderAdapterProblem extends Error {
  constructor(
    readonly code: RenderAdapterProblemCode,
    readonly retryable: boolean,
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = "RenderAdapterProblem";
  }
}
