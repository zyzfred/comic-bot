export interface NarrationRetimeRequest {
  audioBytes: Uint8Array;
  mediaType: "audio/mpeg" | "audio/wav" | "audio/flac";
  format: "mp3" | "wav" | "flac";
  sampleRateHz: number;
  channels: 1 | 2;
  bitrateBitsPerSecond: number;
  speedRatio: number;
}

export interface NarrationRetimeArtifact {
  audioBytes: Uint8Array;
  mediaType: NarrationRetimeRequest["mediaType"];
  durationMilliseconds: number;
  sampleRateHz: number;
  channels: 1 | 2;
}

export interface NarrationRetimeAdapter {
  retime(
    request: Readonly<NarrationRetimeRequest>,
    options: { signal: AbortSignal },
  ): Promise<NarrationRetimeArtifact>;
  cancel?(): void;
}

export class NarrationRetimeAdapterProblem extends Error {
  constructor(
    readonly code: "narration.retime_tools_missing" | "narration.retime_failed",
    readonly retryable: boolean,
    options: { cause?: unknown } = {},
  ) {
    super(code, options);
    this.name = "NarrationRetimeAdapterProblem";
  }
}
