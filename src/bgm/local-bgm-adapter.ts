import { createHash } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { constants as fileSystemConstants } from "node:fs";
import {
  access,
  lstat,
  mkdtemp,
  open,
  realpath,
  rm,
  stat,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";

import copy from "../../docs/copy.zh-CN.json";
import { readBoundedRegularFileBytes } from "../node/bounded-regular-file";
import {
  assertStableDirectoryChain,
  captureStableDirectoryChain,
  StableDirectoryChainProblem,
} from "../node/stable-directory-chain";
import {
  assertBgmRoughMixArtifact,
  assertBgmTrackAnalysis,
  bgmEnergyBandFor,
  BGM_ENERGY_BAND_LABEL_COPY_KEYS,
  MAXIMUM_BGM_CLIPS,
  MAXIMUM_BGM_TRACKS,
  type BgmEnergyBand,
} from "../shared/bgm-contract";
import {
  BgmAdapterProblem,
  type BgmAdapter,
  type BgmAnalyzeRequest,
  type BgmArtifactStorageAuthority,
  type BgmRoughMixRequest,
} from "./bgm-adapter";
import { executableSearchDirectories } from "../node/executable-search-paths";
import {
  DEFAULT_BGM_LOOP_CROSSFADE_FRAMES,
  narrationAlignedBgmLoopProductionFrames,
  narrationAlignedBgmLoopSegments,
} from "./narration-aligned-loop";

const maximumAnalysisInputBytes = 128 * 1024 * 1024;
const outputSampleRateHz = 48_000;
const outputChannels = 2;
const maximumRoughMixBytes = 512 * 1024 * 1024;
const maximumMixPcmWorkingSetBytes = 512 * 1024 * 1024;
const maximumScheduledClipSampleWorkUnits = 256 * 1024 * 1024;
const maximumDecodedWaveContainerOverheadBytes = 4 * 1024;
// One Timeline narration segment is projected to at most one speech range.
// This mirrors the validated Script Analysis narration-unit budget.
const maximumBgmSpeechRanges = 50_000;
const processOutputLimitBytes = 64 * 1024;
const defaultDiscoveryTimeoutMs = 3_000;
const defaultToolTimeoutMs = 5 * 60 * 1_000;
const roughMixPeakCeilingDb = -1;
const roughMixLoudnessCeilingLufs = -12;
const analysisYieldIntervalSampleFrames = 48_000;
const mixYieldIntervalSampleFrames = 4_096;

export interface LocalBgmDiscoveryOptions {
  environment?: NodeJS.ProcessEnv;
  searchDirectories?: readonly string[];
  workingDirectory?: string;
  preflightTimeoutMs?: number;
  operationTimeoutMs?: number;
  /** @deprecated Use preflightTimeoutMs. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

interface LocalBgmToolset {
  ffmpegPath: string;
  ffprobePath: string;
  fingerprint: string;
}

export interface LocalBgmWorkMetrics {
  readonly sampleWorkUnits: number;
  readonly clipWorkUnits: number;
  readonly rangeWorkUnits: number;
  readonly totalWorkUnits: number;
}

interface MutableLocalBgmWorkMetrics {
  sampleWorkUnits: number;
  clipWorkUnits: number;
  rangeWorkUnits: number;
}

interface LocalBgmAdapterOptions {
  tools?: LocalBgmToolset;
  environment?: NodeJS.ProcessEnv;
  workingDirectory?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onWorkMetrics?: (metrics: Readonly<LocalBgmWorkMetrics>) => void;
}

interface PcmWave {
  channels: number;
  sampleRateHz: number;
  samples: Int16Array;
}

interface AudioSourceMetadata {
  durationFrames: number;
  durationSeconds: number;
  startTimeSeconds: number;
  sampleRateHz: number;
  channels: number;
}

interface ExpectedAudioIdentity {
  expectedByteLength?: number;
  expectedSha256?: string;
  expectedMediaType?: BgmRoughMixRequest["tracks"][number]["expectedMediaType"];
  expectedDurationFrames?: number;
  expectedSampleRateHz?: number;
  expectedChannels?: number;
}

interface PcmWorkingSetBudget {
  residentBytes: number;
  maximumBytes: number;
}

export class LocalBgmAdapter implements BgmAdapter {
  readonly analysisVersion: string;
  readonly #tools: LocalBgmToolset | null;
  readonly #environment: NodeJS.ProcessEnv;
  readonly #workingDirectory: string;
  readonly #timeoutMs: number;
  readonly #externalSignal: AbortSignal | undefined;
  readonly #onWorkMetrics:
    | ((metrics: Readonly<LocalBgmWorkMetrics>) => void)
    | undefined;
  readonly #lifetimeController = new AbortController();

  constructor(options: LocalBgmAdapterOptions = {}) {
    this.#tools = options.tools ?? null;
    this.#environment = minimumToolEnvironment(options.environment ?? process.env);
    this.#workingDirectory = options.workingDirectory ?? process.cwd();
    this.#timeoutMs = normalizeTimeout(options.timeoutMs, defaultToolTimeoutMs);
    this.#externalSignal = options.signal;
    this.#onWorkMetrics = options.onWorkMetrics;
    this.analysisVersion = this.#tools === null
      ? "local-pcm-v1"
      : `local-pcm-v1+${this.#tools.fingerprint}`;
  }

  static async discover(
    options: LocalBgmDiscoveryOptions = {},
  ): Promise<LocalBgmAdapter> {
    const environment = minimumToolEnvironment(options.environment ?? process.env);
    const searchDirectories = executableSearchDirectories(
      environment.PATH ?? "",
      options.searchDirectories,
    );
    const workingDirectory = options.workingDirectory ?? process.cwd();
    const preflightTimeoutMs = normalizeTimeout(
      options.preflightTimeoutMs ?? options.timeoutMs,
      defaultDiscoveryTimeoutMs,
    );
    const operationTimeoutMs = normalizeTimeout(
      options.operationTimeoutMs,
      defaultToolTimeoutMs,
    );
    try {
      const [ffmpegPath, ffprobePath] = await Promise.all([
        discoverExecutable("ffmpeg", searchDirectories),
        discoverExecutable("ffprobe", searchDirectories),
      ]);
      const [ffmpegVersion, ffprobeVersion] = await Promise.all([
        preflightTool({
          executable: ffmpegPath,
          expectedPrefix: "ffmpeg version ",
          environment,
          workingDirectory,
          timeoutMs: preflightTimeoutMs,
          signal: options.signal,
        }),
        preflightTool({
          executable: ffprobePath,
          expectedPrefix: "ffprobe version ",
          environment,
          workingDirectory,
          timeoutMs: preflightTimeoutMs,
          signal: options.signal,
        }),
      ]);
      return new LocalBgmAdapter({
        tools: {
          ffmpegPath,
          ffprobePath,
          fingerprint: sha256(
            Buffer.from(`${ffmpegVersion}\u0000${ffprobeVersion}`, "utf8"),
          ).slice(0, 16),
        },
        environment,
        workingDirectory,
        timeoutMs: operationTimeoutMs,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
    } catch (error) {
      throw new BgmAdapterProblem("bgm.tools_missing", false, { cause: error });
    }
  }

  cancel(): void {
    this.#lifetimeController.abort();
  }

  async analyze(request: BgmAnalyzeRequest) {
    try {
      const audio = await this.#readAudioAsPcm(
        request.inputPath,
        request.fps,
        request.storageAuthority,
        {},
        undefined,
      );
      return await analyzePcmWave(
        audio.wave,
        request.fps,
        audio.sourceMetadata,
        this.#operationSignal(),
      );
    } catch (error) {
      if (this.#operationSignal().aborted) {
        throw new BgmAdapterProblem("bgm.analysis_failed", true, {
          cause: error,
        });
      }
      if (error instanceof BgmAdapterProblem) {
        throw error;
      }
      if (error instanceof AudioToolProcessProblem) {
        throw new BgmAdapterProblem("bgm.analysis_failed", true, {
          cause: error,
        });
      }
      throw new BgmAdapterProblem("bgm.input_invalid", false, {
        cause: error,
      });
    }
  }

  async #readAudioAsPcm(
    inputPath: string,
    fps: 30,
    storageAuthority: Readonly<BgmArtifactStorageAuthority>,
    expected: ExpectedAudioIdentity = {},
    workingSet?: Readonly<PcmWorkingSetBudget>,
  ): Promise<{
    wave: PcmWave;
    sourceMetadata: AudioSourceMetadata;
    residentByteLength: number;
  }> {
    const extension = extname(inputPath).toLowerCase();
    const mediaType = mediaTypeForExtension(extension);
    if (mediaType === null) {
      throw new BgmAdapterProblem("bgm.input_invalid", false);
    }
    const inputBytes = await readArtifactBytesWithStableStorageAuthority(
      inputPath,
      maximumAnalysisInputBytes,
      storageAuthority,
      this.#operationSignal(),
    );
    if (
      (expected.expectedByteLength !== undefined &&
        inputBytes.byteLength !== expected.expectedByteLength) ||
      (expected.expectedSha256 !== undefined &&
        sha256(inputBytes) !== expected.expectedSha256) ||
      (expected.expectedMediaType !== undefined &&
        (mediaType !== expected.expectedMediaType ||
          !hasExpectedAudioSignature(inputBytes, mediaType)))
    ) {
      throw new BgmAdapterProblem("bgm.input_invalid", false);
    }
    if (extension === ".wav") {
      let directWave: PcmWave | undefined;
      try {
        directWave = parsePcmWave(inputBytes);
      } catch (error) {
        if (this.#tools === null) {
          if (error instanceof WaveCanonicalDecodeRequired) {
            throw new BgmAdapterProblem("bgm.tools_missing", false, {
              cause: error,
            });
          }
          throw error;
        }
      }
      if (directWave !== undefined && directWave.channels <= outputChannels) {
        assertPcmWorkingSetPeak(
          workingSet,
          workingSet === undefined
            ? 0
            : workingSet.residentBytes + inputBytes.byteLength,
        );
        const sourceMetadata = metadataFromPcmWave(directWave, fps);
        assertExpectedAudioMetadata(sourceMetadata, expected);
        return {
          wave: directWave,
          sourceMetadata,
          residentByteLength: inputBytes.byteLength,
        };
      }
    }
    if (this.#tools === null) {
      throw new BgmAdapterProblem("bgm.tools_missing", false);
    }

    const stagePath = await mkdtemp(join(tmpdir(), "static-comic-bgm-decode-"));
    try {
      const stagedInputPath = join(stagePath, `input${extension}`);
      const decodedPath = join(stagePath, "decoded.wav");
      await writeExclusive(stagedInputPath, inputBytes);
      const sourceMetadata = await this.#probeAudio(stagedInputPath, fps);
      assertExpectedAudioMetadata(sourceMetadata, expected);
      assertPcmWorkingSetPeak(
        workingSet,
        workingSet === undefined
          ? 0
          : workingSet.residentBytes +
            inputBytes.byteLength +
            decodedPcmWaveByteLengthUpperBound(
              sourceMetadata.durationFrames,
              fps,
            ),
      );
      await runSuccessfulProcess({
        executable: this.#tools.ffmpegPath,
        args: [
          "-nostdin",
          "-hide_banner",
          "-loglevel", "error",
          "-i", stagedInputPath,
          "-map", "0:a:0",
          "-vn",
          "-map_metadata", "-1",
          "-fflags", "+bitexact",
          "-flags:a", "+bitexact",
          "-acodec", "pcm_s16le",
          "-ar", String(outputSampleRateHz),
          "-ac", String(outputChannels),
          "-f", "wav",
          "-fs", String(maximumAnalysisInputBytes),
          "-n",
          decodedPath,
        ],
        environment: this.#environment,
        workingDirectory: stagePath,
        timeoutMs: this.#timeoutMs,
        outputLimitBytes: processOutputLimitBytes,
        signal: this.#operationSignal(),
      });
      const decodedBytes = await readBoundedRegularFileBytes(
        decodedPath,
        maximumAnalysisInputBytes,
        { requireSingleLink: true, signal: this.#operationSignal() },
      );
      assertPcmWorkingSetPeak(
        workingSet,
        workingSet === undefined
          ? 0
          : workingSet.residentBytes +
            inputBytes.byteLength +
            decodedBytes.byteLength,
      );
      const wave = parsePcmWave(decodedBytes);
      return {
        wave,
        sourceMetadata,
        residentByteLength: decodedBytes.byteLength,
      };
    } finally {
      await rm(stagePath, { force: true, recursive: true });
    }
  }

  async #probeAudio(
    inputPath: string,
    fps: 30,
  ): Promise<AudioSourceMetadata> {
    if (this.#tools === null) {
      throw new BgmAdapterProblem("bgm.tools_missing", false);
    }
    const output = await runSuccessfulProcess({
      executable: this.#tools.ffprobePath,
      args: [
        "-v", "error",
        "-select_streams", "a:0",
        "-show_entries", "stream=codec_type,sample_rate,channels,duration,start_time:format=duration,start_time",
        "-of", "json",
        inputPath,
      ],
      environment: this.#environment,
      workingDirectory: this.#workingDirectory,
      timeoutMs: this.#timeoutMs,
      outputLimitBytes: processOutputLimitBytes,
      signal: this.#operationSignal(),
    });
    return parseProbeAudioMetadata(output, fps);
  }

  #operationSignal(): AbortSignal {
    return this.#externalSignal === undefined
      ? this.#lifetimeController.signal
      : AbortSignal.any([
          this.#lifetimeController.signal,
          this.#externalSignal,
        ]);
  }

  async renderRoughMix(request: BgmRoughMixRequest) {
    try {
      const workMetrics: MutableLocalBgmWorkMetrics | undefined =
        this.#onWorkMetrics === undefined
          ? undefined
          : {
              sampleWorkUnits: 0,
              clipWorkUnits: 0,
              rangeWorkUnits: 0,
            };
      validateRoughMixRequest(request);
      const narrationAudio = await this.#readAudioAsPcm(
        request.narration.path,
        request.fps,
        request.narration.storageAuthority,
        { expectedSha256: request.narration.sha256 },
        { residentBytes: 0, maximumBytes: maximumMixPcmWorkingSetBytes },
      );
      const narration = narrationAudio.wave;
      const tracks = new Map<string, PcmWave>();
      const referencedTrackIds = new Set(
        request.mixPlan.clips.map(({ artifactId }) => artifactId),
      );
      assertMixPcmWorkingSetIsBounded(
        request,
        narrationAudio.residentByteLength,
        referencedTrackIds,
      );
      let residentPcmBytes = narrationAudio.residentByteLength;
      for (const track of request.tracks) {
        if (!referencedTrackIds.has(track.artifactId)) {
          continue;
        }
        if (tracks.has(track.artifactId)) {
          throw new BgmAdapterProblem("bgm.input_invalid", false);
        }
        const trackAudio = await this.#readAudioAsPcm(
          track.inputPath,
          request.fps,
          track.storageAuthority,
          track,
          {
            residentBytes: residentPcmBytes,
            maximumBytes: maximumMixPcmWorkingSetBytes,
          },
        );
        tracks.set(track.artifactId, trackAudio.wave);
        residentPcmBytes += trackAudio.residentByteLength;
      }

      const mixedOutput = await mixPcmToFile(
        request,
        narration,
        narrationAudio.sourceMetadata,
        tracks,
        this.#operationSignal(),
        workMetrics,
      );
      const result = {
        audioFile: {
          path: request.outputPath,
          sha256: mixedOutput.sha256,
          byteLength: mixedOutput.byteLength,
        },
        mediaType: "audio/wav" as const,
        durationFrames: request.durationFrames,
        sampleRateHz: outputSampleRateHz,
        channels: outputChannels,
        integratedLoudnessLufs: mixedOutput.integratedLoudnessLufs,
      };
      const validated = assertBgmRoughMixArtifact(
        result,
        request.durationFrames,
        request.outputPath,
      );
      if (workMetrics !== undefined) {
        this.#onWorkMetrics?.(Object.freeze({
          sampleWorkUnits: workMetrics.sampleWorkUnits,
          clipWorkUnits: workMetrics.clipWorkUnits,
          rangeWorkUnits: workMetrics.rangeWorkUnits,
          totalWorkUnits:
            workMetrics.sampleWorkUnits +
            workMetrics.clipWorkUnits +
            workMetrics.rangeWorkUnits,
        }));
      }
      return validated;
    } catch (error) {
      if (this.#operationSignal().aborted) {
        throw new BgmAdapterProblem("bgm.mix_failed", true, { cause: error });
      }
      if (error instanceof BgmAdapterProblem) {
        throw error;
      }
      throw new BgmAdapterProblem("bgm.mix_failed", true, { cause: error });
    }
  }
}

function assertMixPcmWorkingSetIsBounded(
  request: BgmRoughMixRequest,
  narrationPcmBytes: number,
  referencedTrackIds: ReadonlySet<string>,
): void {
  let residentBytes = narrationPcmBytes;
  for (const track of request.tracks) {
    if (!referencedTrackIds.has(track.artifactId)) {
      continue;
    }
    const decodedWaveBytes = decodedPcmWaveByteLengthUpperBound(
      track.expectedDurationFrames,
      request.fps,
    );
    assertPcmWorkingSetPeak(
      { residentBytes, maximumBytes: maximumMixPcmWorkingSetBytes },
      residentBytes + track.expectedByteLength + decodedWaveBytes,
    );
    residentBytes += Math.max(track.expectedByteLength, decodedWaveBytes);
  }
}

function decodedPcmWaveByteLengthUpperBound(
  durationFrames: number,
  fps: 30,
): number {
  return (
    Math.ceil(
      ((durationFrames + 1) * outputSampleRateHz) / fps,
    ) *
      outputChannels *
      2 +
    maximumDecodedWaveContainerOverheadBytes
  );
}

function assertPcmWorkingSetPeak(
  workingSet: Readonly<PcmWorkingSetBudget> | undefined,
  peakBytes: number,
): void {
  if (workingSet !== undefined && peakBytes > workingSet.maximumBytes) {
    throw new BgmAdapterProblem("bgm.resource_limit", false);
  }
}

async function readArtifactBytesWithStableStorageAuthority(
  inputPath: string,
  maximumBytes: number,
  storageAuthority: Readonly<BgmArtifactStorageAuthority>,
  signal: AbortSignal,
): Promise<Buffer> {
  try {
    await assertArtifactStorageAuthority(inputPath, storageAuthority);
    let bytes: Buffer;
    try {
      bytes = await readBoundedRegularFileBytes(inputPath, maximumBytes, {
        signal,
      });
    } catch (error) {
      await assertArtifactStorageAuthority(inputPath, storageAuthority);
      throw error;
    }
    await assertArtifactStorageAuthority(inputPath, storageAuthority);
    return bytes;
  } catch (error) {
    if (error instanceof StableDirectoryChainProblem) {
      throw new BgmAdapterProblem("bgm.input_invalid", false, { cause: error });
    }
    throw error;
  }
}

async function assertArtifactStorageAuthority(
  inputPath: string,
  storageAuthority: Readonly<BgmArtifactStorageAuthority>,
): Promise<void> {
  const observed = await captureStableDirectoryChain(
    storageAuthority.projectRootPath,
    inputPath,
  );
  if (
    observed.length !== storageAuthority.directoryChain.length ||
    observed.some((identity, index) => {
      const expected = storageAuthority.directoryChain[index];
      return (
        expected === undefined ||
        identity.path !== expected.path ||
        identity.device !== expected.device ||
        identity.inode !== expected.inode
      );
    })
  ) {
    throw new StableDirectoryChainProblem("changed");
  }
  await assertStableDirectoryChain(storageAuthority.directoryChain);
}

function validateRoughMixRequest(request: BgmRoughMixRequest): void {
  const outputSampleFrames = request.durationFrames * outputSampleRateHz / request.fps;
  if (
    request.fps !== 30 ||
    !Number.isSafeInteger(request.durationFrames) ||
    request.durationFrames < 1 ||
    !Number.isSafeInteger(request.narration.sourceStartFrame) ||
    request.narration.sourceStartFrame < 0 ||
    !Number.isSafeInteger(request.narration.sourceEndFrame) ||
    request.narration.sourceEndFrame <= request.narration.sourceStartFrame ||
    request.narration.sourceEndFrame - request.narration.sourceStartFrame !==
      request.durationFrames ||
    !/^[a-f0-9]{64}$/u.test(request.narration.sha256) ||
    !Number.isSafeInteger(outputSampleFrames) ||
    request.tracks.length === 0 ||
    request.tracks.length > MAXIMUM_BGM_TRACKS ||
    request.mixPlan.clips.length === 0 ||
    request.mixPlan.clips.length > MAXIMUM_BGM_CLIPS ||
    request.speechRanges.length > maximumBgmSpeechRanges ||
    !Number.isSafeInteger(request.mixPlan.snapToleranceFrames) ||
    request.mixPlan.snapToleranceFrames < 0 ||
    request.mixPlan.snapToleranceFrames > 90 ||
    !isFiniteInRange(request.mixPlan.ducking.targetGainDb, -60, 0) ||
    !isNonNegativeSafeInteger(request.mixPlan.ducking.attackFrames) ||
    !isNonNegativeSafeInteger(request.mixPlan.ducking.releaseFrames)
  ) {
    throw new BgmAdapterProblem("bgm.input_invalid", false);
  }
  if (
    outputSampleFrames * outputChannels * 2 + 44 > maximumRoughMixBytes
  ) {
    throw new BgmAdapterProblem("bgm.resource_limit", false);
  }
  let previousSpeechEnd = 0;
  for (const range of request.speechRanges) {
    if (
      !Number.isSafeInteger(range.startFrame) ||
      !Number.isSafeInteger(range.endFrame) ||
      range.startFrame < previousSpeechEnd ||
      range.endFrame <= range.startFrame ||
      range.endFrame > request.durationFrames
    ) {
      throw new BgmAdapterProblem("bgm.input_invalid", false);
    }
    previousSpeechEnd = range.endFrame;
  }
  const trackIds = new Set<string>();
  for (const track of request.tracks) {
    if (
      typeof track.artifactId !== "string" ||
      track.artifactId.length < 1 ||
      track.artifactId.length > 160 ||
      trackIds.has(track.artifactId) ||
      !Number.isSafeInteger(track.expectedByteLength) ||
      track.expectedByteLength < 1 ||
      track.expectedByteLength > maximumAnalysisInputBytes ||
      !/^[a-f0-9]{64}$/u.test(track.expectedSha256) ||
      (track.expectedMediaType !== "audio/mpeg" &&
        track.expectedMediaType !== "audio/wav" &&
        track.expectedMediaType !== "audio/flac") ||
      !Number.isSafeInteger(track.expectedDurationFrames) ||
      track.expectedDurationFrames < 1 ||
      !Number.isSafeInteger(track.expectedSampleRateHz) ||
      track.expectedSampleRateHz < 8_000 ||
      track.expectedSampleRateHz > 192_000 ||
      !Number.isSafeInteger(track.expectedChannels) ||
      track.expectedChannels < 1 ||
      track.expectedChannels > 8
    ) {
      throw new BgmAdapterProblem("bgm.input_invalid", false);
    }
    trackIds.add(track.artifactId);
  }
  const clipIds = new Set<string>();
  let scheduledClipProductionFrames = 0;
  for (const clip of request.mixPlan.clips) {
    const clipDurationFrames = clip.timelineEndFrame - clip.timelineStartFrame;
    if (
      clipIds.has(clip.id) ||
      !trackIds.has(clip.artifactId) ||
      !Number.isSafeInteger(clip.timelineStartFrame) ||
      !Number.isSafeInteger(clip.timelineEndFrame) ||
      clip.timelineStartFrame < 0 ||
      clip.timelineEndFrame <= clip.timelineStartFrame ||
      clip.timelineEndFrame > request.durationFrames ||
      !Number.isSafeInteger(clip.sourceStartFrame) ||
      !Number.isSafeInteger(clip.sourceEndFrame) ||
      clip.sourceStartFrame < 0 ||
      clip.sourceEndFrame <= clip.sourceStartFrame ||
      !isFiniteInRange(clip.gainDb, -60, 12) ||
      (clip.fadeInFrames !== undefined &&
        (!isNonNegativeSafeInteger(clip.fadeInFrames) ||
          clip.fadeInFrames > clipDurationFrames)) ||
      (clip.fadeOutFrames !== undefined &&
        (!isNonNegativeSafeInteger(clip.fadeOutFrames) ||
          clip.fadeOutFrames > clipDurationFrames)) ||
      (!clip.loop &&
        clipDurationFrames >
          clip.sourceEndFrame - clip.sourceStartFrame)
    ) {
      throw new BgmAdapterProblem("bgm.input_invalid", false);
    }
    clipIds.add(clip.id);
    scheduledClipProductionFrames += clip.loop
      ? narrationAlignedBgmLoopProductionFrames({
          timelineDurationFrames: clipDurationFrames,
          sourceDurationFrames: clip.sourceEndFrame - clip.sourceStartFrame,
          crossfadeFrames: DEFAULT_BGM_LOOP_CROSSFADE_FRAMES,
        })
      : clipDurationFrames;
  }
  const scheduledClipSampleWorkUnits =
    scheduledClipProductionFrames *
    (outputSampleRateHz / request.fps) *
    outputChannels *
    2;
  if (
    !Number.isSafeInteger(scheduledClipSampleWorkUnits) ||
    scheduledClipSampleWorkUnits > maximumScheduledClipSampleWorkUnits
  ) {
    throw new BgmAdapterProblem("bgm.resource_limit", false);
  }
}

function isNonNegativeSafeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function isFiniteInRange(value: number, minimum: number, maximum: number): boolean {
  return Number.isFinite(value) && value >= minimum && value <= maximum;
}

async function mixPcmToFile(
  request: BgmRoughMixRequest,
  narration: PcmWave,
  narrationSourceMetadata: AudioSourceMetadata,
  tracks: ReadonlyMap<string, PcmWave>,
  signal: AbortSignal,
  workMetrics?: MutableLocalBgmWorkMetrics,
): Promise<{
  sha256: string;
  byteLength: number;
  integratedLoudnessLufs: number;
}> {
  const sampleFramesPerProductionFrame = outputSampleRateHz / request.fps;
  const outputSampleFrames = request.durationFrames * sampleFramesPerProductionFrame;
  const narrationSampleFrames = narration.samples.length / narration.channels;
  const maximumNarrationShortfallSampleFrames =
    narration.sampleRateHz / request.fps;
  const requestedNarrationEndSampleFrame =
    request.narration.sourceEndFrame *
    (narration.sampleRateHz / request.fps);
  if (
    requestedNarrationEndSampleFrame - narrationSampleFrames >
      maximumNarrationShortfallSampleFrames &&
    !compressedPresentationTailIsWithinOneFrame(
      request.narration.sourceEndFrame,
      request.fps,
      narration,
      narrationSourceMetadata,
    )
  ) {
    throw new BgmAdapterProblem("bgm.input_invalid", false);
  }
  const preparedClips = request.mixPlan.clips.flatMap((clip, originalIndex) => {
    const track = tracks.get(clip.artifactId);
    if (track === undefined) {
      throw new BgmAdapterProblem("bgm.input_invalid", false);
    }
    const trackDurationFrames = Math.round(
      ((track.samples.length / track.channels) * request.fps) /
        track.sampleRateHz,
    );
    if (clip.sourceEndFrame > trackDurationFrames) {
      throw new BgmAdapterProblem("bgm.input_invalid", false);
    }
    const virtualSegments = clip.loop
      ? narrationAlignedBgmLoopSegments({
          timelineDurationFrames:
            clip.timelineEndFrame - clip.timelineStartFrame,
          sourceDurationFrames: clip.sourceEndFrame - clip.sourceStartFrame,
          crossfadeFrames: DEFAULT_BGM_LOOP_CROSSFADE_FRAMES,
          finalFadeOutFrames:
            clip.fadeOutFrames ?? DEFAULT_BGM_LOOP_CROSSFADE_FRAMES,
        })
      : [
          {
            timelineStartFrame: 0,
            timelineEndFrame:
              clip.timelineEndFrame - clip.timelineStartFrame,
            sourceStartFrame: 0,
            sourceEndFrame: clip.sourceEndFrame - clip.sourceStartFrame,
            fadeInFrames: clip.fadeInFrames ?? 0,
            fadeOutFrames: clip.fadeOutFrames ?? 0,
          },
        ];
    if (clip.loop && virtualSegments[0] !== undefined) {
      virtualSegments[0].fadeInFrames = Math.min(
        clip.fadeInFrames ?? 0,
        Math.floor(
          (virtualSegments[0].timelineEndFrame -
            virtualSegments[0].timelineStartFrame) /
            2,
        ),
      );
    }
    return virtualSegments.map((segment, segmentIndex) => {
      const virtualClip = {
        ...clip,
        id: `${clip.id}_loop_${segmentIndex + 1}`,
        timelineStartFrame:
          clip.timelineStartFrame + segment.timelineStartFrame,
        timelineEndFrame:
          clip.timelineStartFrame + segment.timelineEndFrame,
        sourceStartFrame: clip.sourceStartFrame + segment.sourceStartFrame,
        sourceEndFrame: clip.sourceStartFrame + segment.sourceEndFrame,
        loop: false,
        fadeInFrames: segment.fadeInFrames,
        fadeOutFrames: segment.fadeOutFrames,
      };
      return {
        clip: virtualClip,
        originalIndex,
        segmentIndex,
        track,
        startSampleFrame:
          virtualClip.timelineStartFrame * sampleFramesPerProductionFrame,
        endSampleFrame:
          virtualClip.timelineEndFrame * sampleFramesPerProductionFrame,
        sourceStartSecond: virtualClip.sourceStartFrame / request.fps,
        sourceDurationSeconds:
          (virtualClip.sourceEndFrame - virtualClip.sourceStartFrame) /
          request.fps,
      };
    });
  });
  const sortedClips = [...preparedClips].sort(
    (left, right) =>
      left.startSampleFrame - right.startSampleFrame ||
      left.originalIndex - right.originalIndex ||
      left.segmentIndex - right.segmentIndex,
  );
  const visitMixedSamples = async (
    visit: (mixed: number, outputFrame: number, channel: number) => void,
    afterChunk?: (
      chunkStartFrame: number,
      chunkSampleFrames: number,
    ) => Promise<void>,
  ): Promise<void> => {
    const activeClips: typeof preparedClips = [];
    const duckProgressAt = createDuckingProgressEvaluator(
      request.speechRanges,
      request.mixPlan.ducking,
      workMetrics,
    );
    let nextClipIndex = 0;
    for (
      let chunkStartFrame = 0;
      chunkStartFrame < outputSampleFrames;
      chunkStartFrame += mixYieldIntervalSampleFrames
    ) {
      signal.throwIfAborted();
      const chunkEndFrame = Math.min(
        outputSampleFrames,
        chunkStartFrame + mixYieldIntervalSampleFrames,
      );
      for (
        let outputFrame = chunkStartFrame;
        outputFrame < chunkEndFrame;
        outputFrame += 1
      ) {
        let activeClipsChanged = false;
        for (
          let nextClip = sortedClips[nextClipIndex];
          nextClip !== undefined && nextClip.startSampleFrame <= outputFrame;
          nextClip = sortedClips[++nextClipIndex]
        ) {
          activeClips.push(nextClip);
          if (workMetrics !== undefined) {
            workMetrics.clipWorkUnits += 1;
          }
          activeClipsChanged = true;
        }
        for (let index = activeClips.length - 1; index >= 0; index -= 1) {
          if (activeClips[index]!.endSampleFrame <= outputFrame) {
            activeClips.splice(index, 1);
            if (workMetrics !== undefined) {
              workMetrics.clipWorkUnits += 1;
            }
            activeClipsChanged = true;
          }
        }
        if (activeClipsChanged && activeClips.length > 1) {
          activeClips.sort(
            (left, right) =>
              left.originalIndex - right.originalIndex ||
              left.segmentIndex - right.segmentIndex,
          );
        }
        const productionFrame = outputFrame / sampleFramesPerProductionFrame;
        const duckProgress = duckProgressAt(productionFrame);
        const narrationSecond =
          request.narration.sourceStartFrame / request.fps +
          outputFrame / outputSampleRateHz;
        for (let channel = 0; channel < outputChannels; channel += 1) {
          const narrationSample = sampleWaveOrSilence(
            narration,
            narrationSecond,
            channel,
          );
          if (workMetrics !== undefined) {
            workMetrics.sampleWorkUnits += 1;
          }
          let bgmBus = 0;
          let bgmBusWeight = 0;
          for (const prepared of activeClips) {
            const { clip, track } = prepared;
            const clipTimeSeconds =
              (outputFrame - prepared.startSampleFrame) / outputSampleRateHz;
            const sourceOffsetSeconds = clip.loop
              ? clipTimeSeconds % prepared.sourceDurationSeconds
              : clipTimeSeconds;
            const sourceSecond =
              prepared.sourceStartSecond + sourceOffsetSeconds;
            const duckTargetGainDb = Math.min(
              clip.gainDb,
              request.mixPlan.ducking.targetGainDb,
            );
            const gainDb = clip.gainDb +
              (duckTargetGainDb - clip.gainDb) * duckProgress;
            const fade = fadeGain(
              outputFrame - prepared.startSampleFrame,
              prepared.endSampleFrame - prepared.startSampleFrame,
              clip.fadeInFrames,
              clip.fadeOutFrames,
              sampleFramesPerProductionFrame,
            );
            const trackSample = sampleWave(track, sourceSecond, channel);
            if (workMetrics !== undefined) {
              workMetrics.sampleWorkUnits += 1;
            }
            bgmBus += trackSample *
              dbToGain(gainDb) * fade;
            bgmBusWeight += fade;
          }
          const bgmHeadroom = 1 / Math.max(1, bgmBusWeight);
          if (workMetrics !== undefined) {
            workMetrics.sampleWorkUnits += 1;
          }
          visit(
            narrationSample + bgmBus * bgmHeadroom,
            outputFrame,
            channel,
          );
        }
      }
      await afterChunk?.(
        chunkStartFrame,
        chunkEndFrame - chunkStartFrame,
      );
      await yieldToEventLoop();
      signal.throwIfAborted();
    }
  };
  let peakMagnitude = 0;
  let squareSum = 0;
  await visitMixedSamples((mixed) => {
    peakMagnitude = Math.max(peakMagnitude, Math.abs(mixed));
    squareSum += mixed * mixed;
  });
  const peakCeilingSample = Math.floor(
    32_767 * dbToGain(roughMixPeakCeilingDb),
  );
  const peakGain = peakMagnitude > peakCeilingSample
    ? peakCeilingSample / peakMagnitude
    : 1;
  const normalizedMeanSquare =
    squareSum /
    (outputSampleFrames * outputChannels * 32_768 * 32_768);
  const unboundedLoudness = normalizedMeanSquare > 0
    ? 10 * Math.log10(normalizedMeanSquare) - 0.691
    : Number.NEGATIVE_INFINITY;
  const loudnessGain = unboundedLoudness > roughMixLoudnessCeilingLufs
    ? dbToGain(roughMixLoudnessCeilingLufs - unboundedLoudness)
    : 1;
  const outputGain = Math.min(1, peakGain, loudnessGain);
  const header = createPcmWaveHeader(
    outputSampleFrames,
    outputSampleRateHz,
    outputChannels,
  );
  const chunk = Buffer.alloc(
    mixYieldIntervalSampleFrames * outputChannels * 2,
  );
  const outputHash = createHash("sha256");
  outputHash.update(header);
  let outputSquareSum = 0;
  let outputSampleCount = 0;
  let handle: FileHandle | undefined;
  let createdOutputIdentity:
    | { device: bigint; inode: bigint }
    | undefined;
  try {
    handle = await open(request.outputPath, "wx", 0o600);
    const openedMetadata = await handle.stat({ bigint: true });
    if (!openedMetadata.isFile() || openedMetadata.nlink !== 1n) {
      throw new BgmAdapterProblem("bgm.mix_failed", false);
    }
    createdOutputIdentity = {
      device: openedMetadata.dev,
      inode: openedMetadata.ino,
    };
    await writeAll(handle, header, 0);
    await visitMixedSamples(
      (mixed, outputFrame, channel) => {
        const limited = Math.round(mixed * outputGain);
        const sample = Math.max(
          -peakCeilingSample,
          Math.min(peakCeilingSample, limited),
        );
        const chunkSampleFrame =
          outputFrame % mixYieldIntervalSampleFrames;
        chunk.writeInt16LE(
          sample,
          (chunkSampleFrame * outputChannels + channel) * 2,
        );
        const normalized = sample / 32_768;
        outputSquareSum += normalized * normalized;
        outputSampleCount += 1;
      },
      async (chunkStartFrame, chunkSampleFrames) => {
        const bytes = chunk.subarray(
          0,
          chunkSampleFrames * outputChannels * 2,
        );
        await writeAll(
          handle!,
          bytes,
          header.byteLength + chunkStartFrame * outputChannels * 2,
        );
        outputHash.update(bytes);
      },
    );
    await handle.sync();
    signal.throwIfAborted();
    const metadata = await handle.stat({ bigint: true });
    const byteLength = header.byteLength +
      outputSampleFrames * outputChannels * 2;
    if (
      !metadata.isFile() ||
      metadata.nlink !== 1n ||
      metadata.size !== BigInt(byteLength) ||
      metadata.dev !== createdOutputIdentity.device ||
      metadata.ino !== createdOutputIdentity.inode ||
      !(await pathMatchesCreatedOutput(
        request.outputPath,
        createdOutputIdentity,
      ))
    ) {
      throw new BgmAdapterProblem("bgm.mix_failed", false);
    }
    return {
      sha256: outputHash.digest("hex"),
      byteLength,
      integratedLoudnessLufs: loudnessFromMeanSquare(
        outputSquareSum / outputSampleCount,
      ),
    };
  } catch (error) {
    if (createdOutputIdentity !== undefined) {
      await handle?.close().catch(() => undefined);
      handle = undefined;
      await removeCreatedOutputIfUnchanged(
        request.outputPath,
        createdOutputIdentity,
      );
    }
    throw error;
  } finally {
    await handle?.close();
  }
}

function compressedPresentationTailIsWithinOneFrame(
  requestedSourceEndFrame: number,
  fps: 30,
  wave: PcmWave,
  sourceMetadata: AudioSourceMetadata,
): boolean {
  const maximumShortfallSeconds = 1 / fps;
  const requestedEndSeconds = requestedSourceEndFrame / fps;
  const decodedDurationSeconds =
    wave.samples.length / wave.channels / wave.sampleRateHz;
  const decodedPresentationEndSeconds =
    decodedDurationSeconds + sourceMetadata.startTimeSeconds;
  const maximumTimestampRoundingSeconds = 1 / wave.sampleRateHz;
  return (
    sourceMetadata.startTimeSeconds > 0 &&
    sourceMetadata.startTimeSeconds <= maximumShortfallSeconds &&
    requestedEndSeconds - sourceMetadata.durationSeconds <=
      maximumShortfallSeconds &&
    Math.abs(
      sourceMetadata.durationSeconds - decodedPresentationEndSeconds,
    ) <= maximumTimestampRoundingSeconds
  );
}

async function pathMatchesCreatedOutput(
  path: string,
  identity: { device: bigint; inode: bigint },
): Promise<boolean> {
  try {
    const metadata = await lstat(path, { bigint: true });
    return (
      metadata.isFile() &&
      metadata.nlink === 1n &&
      metadata.dev === identity.device &&
      metadata.ino === identity.inode
    );
  } catch {
    return false;
  }
}

async function removeCreatedOutputIfUnchanged(
  path: string,
  identity: { device: bigint; inode: bigint },
): Promise<void> {
  if (!(await pathMatchesCreatedOutput(path, identity))) {
    return;
  }
  await unlink(path).catch(() => undefined);
}

async function yieldToEventLoop(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function sampleWave(wave: PcmWave, second: number, outputChannel: number): number {
  const sampleFrames = wave.samples.length / wave.channels;
  const sampleFrame = Math.min(
    sampleFrames - 1,
    Math.max(0, Math.floor(second * wave.sampleRateHz)),
  );
  if (wave.channels === 1) {
    return wave.samples[sampleFrame] ?? 0;
  }
  const sourceChannel = Math.min(outputChannel, wave.channels - 1);
  return wave.samples[sampleFrame * wave.channels + sourceChannel] ?? 0;
}

function sampleWaveOrSilence(
  wave: PcmWave,
  second: number,
  outputChannel: number,
): number {
  const sampleFrames = wave.samples.length / wave.channels;
  const sampleFrame = Math.floor(second * wave.sampleRateHz);
  if (sampleFrame < 0 || sampleFrame >= sampleFrames) return 0;
  if (wave.channels === 1) {
    return wave.samples[sampleFrame] ?? 0;
  }
  const sourceChannel = Math.min(outputChannel, wave.channels - 1);
  return wave.samples[sampleFrame * wave.channels + sourceChannel] ?? 0;
}

function createDuckingProgressEvaluator(
  speechRanges: readonly { startFrame: number; endFrame: number }[],
  ducking: BgmRoughMixRequest["mixPlan"]["ducking"],
  workMetrics?: MutableLocalBgmWorkMetrics,
): (frame: number) => number {
  let nextRangeIndex = 0;
  return (frame) => {
    while (
      speechRanges[nextRangeIndex] !== undefined &&
      speechRanges[nextRangeIndex]!.startFrame <= frame
    ) {
      nextRangeIndex += 1;
      if (workMetrics !== undefined) {
        workMetrics.rangeWorkUnits += 1;
      }
    }
    const previous = speechRanges[nextRangeIndex - 1];
    if (previous !== undefined && frame < previous.endFrame) {
      return 1;
    }
    const releaseProgress =
      previous !== undefined &&
      ducking.releaseFrames > 0 &&
      frame < previous.endFrame + ducking.releaseFrames
        ? 1 - (frame - previous.endFrame) / ducking.releaseFrames
        : 0;
    const next = speechRanges[nextRangeIndex];
    const attackProgress =
      next !== undefined &&
      ducking.attackFrames > 0 &&
      frame >= next.startFrame - ducking.attackFrames
        ? (frame - (next.startFrame - ducking.attackFrames)) /
          ducking.attackFrames
        : 0;
    return Math.max(0, Math.min(1, releaseProgress, 1), Math.min(attackProgress, 1));
  };
}

function fadeGain(
  clipSampleFrame: number,
  clipSampleFrames: number,
  fadeInFrames: number | undefined,
  fadeOutFrames: number | undefined,
  sampleFramesPerProductionFrame: number,
): number {
  let gain = 1;
  const fadeInSamples = (fadeInFrames ?? 0) * sampleFramesPerProductionFrame;
  if (fadeInSamples > 0 && clipSampleFrame < fadeInSamples) {
    gain = Math.min(
      gain,
      fadeInSamples === 1 ? 0 : clipSampleFrame / (fadeInSamples - 1),
    );
  }
  const fadeOutSamples = (fadeOutFrames ?? 0) * sampleFramesPerProductionFrame;
  const fadeOutStart = clipSampleFrames - fadeOutSamples;
  if (fadeOutSamples > 0 && clipSampleFrame >= fadeOutStart) {
    gain = Math.min(
      gain,
      fadeOutSamples === 1
        ? 0
        : (clipSampleFrames - 1 - clipSampleFrame) / (fadeOutSamples - 1),
    );
  }
  return gain;
}

function createPcmWaveHeader(
  sampleFrames: number,
  sampleRateHz: number,
  channels: number,
): Buffer {
  const header = Buffer.alloc(44);
  const blockAlign = channels * 2;
  const pcmByteLength = sampleFrames * blockAlign;
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcmByteLength, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRateHz, 24);
  header.writeUInt32LE(sampleRateHz * blockAlign, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcmByteLength, 40);
  return header;
}

async function writeAll(
  handle: FileHandle,
  bytes: Buffer,
  position: number,
): Promise<void> {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const { bytesWritten } = await handle.write(
      bytes,
      offset,
      bytes.byteLength - offset,
      position + offset,
    );
    if (bytesWritten < 1) {
      throw new Error("rough mix output write made no progress");
    }
    offset += bytesWritten;
  }
}

class WaveCanonicalDecodeRequired extends Error {}

function parsePcmWave(bytes: Buffer): PcmWave {
  if (
    bytes.byteLength < 44 ||
    bytes.toString("ascii", 0, 4) !== "RIFF" ||
    bytes.toString("ascii", 8, 12) !== "WAVE" ||
    bytes.readUInt32LE(4) + 8 !== bytes.byteLength
  ) {
    throw new Error("invalid wave container");
  }

  let format: Buffer | undefined;
  let pcm: Buffer | undefined;
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = bytes.toString("ascii", offset, offset + 4);
    const chunkLength = bytes.readUInt32LE(offset + 4);
    const contentStart = offset + 8;
    const contentEnd = contentStart + chunkLength;
    if (contentEnd > bytes.byteLength) {
      throw new Error("truncated wave chunk");
    }
    if (chunkId === "fmt " && format === undefined) {
      format = bytes.subarray(contentStart, contentEnd);
    } else if (chunkId === "data" && pcm === undefined) {
      pcm = bytes.subarray(contentStart, contentEnd);
    }
    offset = contentEnd + (chunkLength % 2);
  }

  if (format === undefined || format.byteLength < 16 || pcm === undefined) {
    throw new Error("missing wave chunks");
  }
  const encoding = format.readUInt16LE(0);
  const channels = format.readUInt16LE(2);
  const sampleRateHz = format.readUInt32LE(4);
  const byteRate = format.readUInt32LE(8);
  const blockAlign = format.readUInt16LE(12);
  const bitsPerSample = format.readUInt16LE(14);
  if (
    channels < 1 ||
    channels > 8 ||
    sampleRateHz < 8_000 ||
    sampleRateHz > 192_000 ||
    blockAlign < 1 ||
    byteRate < 1 ||
    pcm.byteLength === 0 ||
    pcm.byteLength % blockAlign !== 0
  ) {
    throw new Error("unsupported wave format");
  }
  if (encoding !== 1 || bitsPerSample !== 16) {
    throw new WaveCanonicalDecodeRequired("wave requires canonical decode");
  }
  if (
    blockAlign !== channels * 2 ||
    byteRate !== sampleRateHz * blockAlign
  ) {
    throw new Error("unsupported wave format");
  }

  const samples = pcm.byteOffset % Int16Array.BYTES_PER_ELEMENT === 0
    ? new Int16Array(
        pcm.buffer,
        pcm.byteOffset,
        pcm.byteLength / Int16Array.BYTES_PER_ELEMENT,
      )
    : copyPcm16Samples(pcm);
  return { channels, sampleRateHz, samples };
}

function copyPcm16Samples(pcm: Buffer): Int16Array {
  const samples = new Int16Array(pcm.byteLength / 2);
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = pcm.readInt16LE(index * 2);
  }
  return samples;
}

function metadataFromPcmWave(
  wave: PcmWave,
  fps: 30,
): AudioSourceMetadata {
  const durationSeconds =
    wave.samples.length / wave.channels / wave.sampleRateHz;
  return {
    durationFrames: Math.round(durationSeconds * fps),
    durationSeconds,
    startTimeSeconds: 0,
    sampleRateHz: wave.sampleRateHz,
    channels: wave.channels,
  };
}

function assertExpectedAudioMetadata(
  actual: AudioSourceMetadata,
  expected: ExpectedAudioIdentity,
): void {
  if (
    (expected.expectedDurationFrames !== undefined &&
      actual.durationFrames !== expected.expectedDurationFrames) ||
    (expected.expectedSampleRateHz !== undefined &&
      actual.sampleRateHz !== expected.expectedSampleRateHz) ||
    (expected.expectedChannels !== undefined &&
      actual.channels !== expected.expectedChannels)
  ) {
    throw new BgmAdapterProblem("bgm.input_invalid", false);
  }
}

function mediaTypeForExtension(
  extension: string,
): BgmRoughMixRequest["tracks"][number]["expectedMediaType"] | null {
  switch (extension) {
    case ".mp3":
      return "audio/mpeg";
    case ".wav":
      return "audio/wav";
    case ".flac":
      return "audio/flac";
    default:
      return null;
  }
}

function hasExpectedAudioSignature(
  bytes: Buffer,
  mediaType: BgmRoughMixRequest["tracks"][number]["expectedMediaType"],
): boolean {
  if (mediaType === "audio/wav") {
    return (
      bytes.byteLength >= 44 &&
      bytes.toString("ascii", 0, 4) === "RIFF" &&
      bytes.toString("ascii", 8, 12) === "WAVE"
    );
  }
  if (mediaType === "audio/flac") {
    return bytes.byteLength >= 4 && bytes.toString("ascii", 0, 4) === "fLaC";
  }
  return (
    (bytes.byteLength >= 3 && bytes.toString("ascii", 0, 3) === "ID3") ||
    (bytes.byteLength >= 2 &&
      bytes[0] === 0xff &&
      (bytes[1]! & 0xe0) === 0xe0)
  );
}

async function analyzePcmWave(
  wave: PcmWave,
  fps: 30,
  sourceMetadata: AudioSourceMetadata,
  signal: AbortSignal,
) {
  const sampleFrames = wave.samples.length / wave.channels;
  const durationFrames = sourceMetadata.durationFrames;
  if (durationFrames < 1) {
    throw new Error("wave is shorter than one production frame");
  }

  const frameEnergy = new Array<number>(durationFrames).fill(0);
  const frameSampleCounts = new Array<number>(durationFrames).fill(0);
  const waveformPointCount = Math.min(
    512,
    Math.max(2, Math.ceil((sampleFrames * 4) / wave.sampleRateHz)),
  );
  const waveformSquares = new Array<number>(waveformPointCount).fill(0);
  const waveformSampleCounts = new Array<number>(waveformPointCount).fill(0);
  let totalSquare = 0;
  for (let sampleFrame = 0; sampleFrame < sampleFrames; sampleFrame += 1) {
    if (sampleFrame % analysisYieldIntervalSampleFrames === 0) {
      signal.throwIfAborted();
      if (sampleFrame > 0) {
        await yieldToEventLoop();
        signal.throwIfAborted();
      }
    }
    let monoSquare = 0;
    for (let channel = 0; channel < wave.channels; channel += 1) {
      const sample = wave.samples[sampleFrame * wave.channels + channel] ?? 0;
      const normalized = sample / 32_768;
      monoSquare += normalized * normalized;
    }
    monoSquare /= wave.channels;
    totalSquare += monoSquare;
    const frame = Math.min(
      durationFrames - 1,
      Math.floor((sampleFrame * fps) / wave.sampleRateHz),
    );
    frameEnergy[frame] = (frameEnergy[frame] ?? 0) + monoSquare;
    frameSampleCounts[frame] = (frameSampleCounts[frame] ?? 0) + 1;
    const waveformPoint = Math.min(
      waveformPointCount - 1,
      Math.floor((sampleFrame * waveformPointCount) / sampleFrames),
    );
    waveformSquares[waveformPoint] =
      (waveformSquares[waveformPoint] ?? 0) + monoSquare;
    waveformSampleCounts[waveformPoint] =
      (waveformSampleCounts[waveformPoint] ?? 0) + 1;
  }

  const rmsByFrame = frameEnergy.map((sum, frame) =>
    Math.sqrt(sum / Math.max(1, frameSampleCounts[frame] ?? 0)),
  );
  const maximumRms = maximumNumber(rmsByFrame);
  if (!Number.isFinite(maximumRms) || maximumRms <= 0) {
    throw new Error("wave contains no detectable beat energy");
  }
  const onsetThreshold = maximumRms * 0.35;
  const beatFrames = rmsByFrame.flatMap((energy, frame) => {
    const previous = frame === 0 ? 0 : (rmsByFrame[frame - 1] ?? 0);
    const next = rmsByFrame[frame + 1] ?? 0;
    return energy >= onsetThreshold && energy > previous && energy >= next
      ? [frame]
      : [];
  });
  if (beatFrames.length < 2) {
    throw new Error("wave does not contain a stable beat sequence");
  }

  const intervals = beatFrames.slice(1).map(
    (frame, index) => frame - (beatFrames[index] ?? frame),
  );
  const sortedIntervals = [...intervals].sort((left, right) => left - right);
  const medianInterval = sortedIntervals[Math.floor(sortedIntervals.length / 2)];
  if (medianInterval === undefined || medianInterval < 1) {
    throw new Error("wave beat interval is invalid");
  }
  const bpm = round((60 * fps) / medianInterval, 3);
  const meanSquare = totalSquare / sampleFrames;
  const integratedLoudnessLufs = loudnessFromMeanSquare(meanSquare);
  const beatStrengths = beatFrames.map(
    (frame) => (rmsByFrame[frame] ?? 0) / maximumRms,
  );
  const downbeatPhase = inferFourBeatDownbeatPhase(beatStrengths);
  const waveformRms = waveformSquares.map((sum, index) =>
    Math.sqrt(sum / Math.max(1, waveformSampleCounts[index] ?? 0)),
  );
  const maximumWaveformRms = maximumNumber(waveformRms);
  const analysis = {
    durationFrames,
    sampleRateHz: sourceMetadata.sampleRateHz,
    channels: sourceMetadata.channels,
    bpm,
    integratedLoudnessLufs,
    waveform: waveformRms.map((energy) =>
      round(energy / maximumWaveformRms, 6),
    ),
    beats: beatFrames.map((frame, index) => ({
      frame,
      strength: round(beatStrengths[index] ?? 0, 6),
      kind: downbeatPhase !== null && index % 4 === downbeatPhase
        ? "downbeat" as const
        : "beat" as const,
    })),
    sections: buildEnergySections(rmsByFrame, fps),
  };
  return assertBgmTrackAnalysis(analysis);
}

function buildEnergySections(
  rmsByFrame: readonly number[],
  fps: 30,
) {
  const windows: Array<{
    startFrame: number;
    endFrame: number;
    rms: number;
  }> = [];
  for (let startFrame = 0; startFrame < rmsByFrame.length; startFrame += fps) {
    const endFrame = Math.min(rmsByFrame.length, startFrame + fps);
    let squareSum = 0;
    for (let frame = startFrame; frame < endFrame; frame += 1) {
      const rms = rmsByFrame[frame] ?? 0;
      squareSum += rms * rms;
    }
    windows.push({
      startFrame,
      endFrame,
      rms: Math.sqrt(squareSum / (endFrame - startFrame)),
    });
  }
  const maximumWindowRms = maximumNumber(windows.map(({ rms }) => rms));
  const sections: Array<{
    startFrame: number;
    endFrame: number;
    energySum: number;
    frameCount: number;
    band: BgmEnergyBand;
  }> = [];
  for (const window of windows) {
    const energy = window.rms / maximumWindowRms;
    const band = bgmEnergyBandFor(energy);
    const frameCount = window.endFrame - window.startFrame;
    const previous = sections.at(-1);
    if (previous?.band === band) {
      previous.endFrame = window.endFrame;
      previous.energySum += energy * frameCount;
      previous.frameCount += frameCount;
    } else {
      sections.push({
        startFrame: window.startFrame,
        endFrame: window.endFrame,
        energySum: energy * frameCount,
        frameCount,
        band,
      });
    }
  }
  const singleSection = sections.length === 1;
  return sections.map((section) => ({
    startFrame: section.startFrame,
    endFrame: section.endFrame,
    energy: round(section.energySum / section.frameCount, 6),
    label: singleSection
      ? copy["rhythm.energy.stable"]
      : copy[BGM_ENERGY_BAND_LABEL_COPY_KEYS[section.band]],
  }));
}

function inferFourBeatDownbeatPhase(strengths: readonly number[]): number | null {
  if (strengths.length < 12) {
    return null;
  }
  const phaseStrengths = Array.from({ length: 4 }, () => [] as number[]);
  strengths.forEach((strength, index) => {
    phaseStrengths[index % 4]?.push(strength);
  });
  if (phaseStrengths.some((phase) => phase.length < 3)) {
    return null;
  }
  const phaseMeans = phaseStrengths.map(
    (phase) => phase.reduce((sum, strength) => sum + strength, 0) / phase.length,
  );
  const rankedPhases = phaseMeans
    .map((mean, phase) => ({ mean, phase }))
    .sort((left, right) => right.mean - left.mean);
  const strongest = rankedPhases[0];
  const runnerUp = rankedPhases[1];
  if (
    strongest === undefined ||
    runnerUp === undefined ||
    strongest.mean - runnerUp.mean < 0.15 ||
    strongest.mean < runnerUp.mean * 1.5
  ) {
    return null;
  }
  const accentFloor = minimumNumber(phaseStrengths[strongest.phase] ?? []);
  const nonAccentStrengths = phaseStrengths.flatMap(
    (phase, index) => index === strongest.phase ? [] : phase,
  );
  const nonAccentMean = nonAccentStrengths.reduce(
    (sum, strength) => sum + strength,
    0,
  ) / nonAccentStrengths.length;
  return accentFloor >= nonAccentMean * 1.35 ? strongest.phase : null;
}

function round(value: number, decimalPlaces: number): number {
  const factor = 10 ** decimalPlaces;
  return Math.round(value * factor) / factor;
}

function maximumNumber(values: readonly number[]): number {
  let maximum = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    maximum = Math.max(maximum, value);
  }
  return maximum;
}

function minimumNumber(values: readonly number[]): number {
  let minimum = Number.POSITIVE_INFINITY;
  for (const value of values) {
    minimum = Math.min(minimum, value);
  }
  return minimum;
}

function measureLoudness(wave: PcmWave): number {
  let totalSquare = 0;
  for (const sample of wave.samples) {
    const normalized = sample / 32_768;
    totalSquare += normalized * normalized;
  }
  return loudnessFromMeanSquare(totalSquare / wave.samples.length);
}

function loudnessFromMeanSquare(meanSquare: number): number {
  return round(
    Math.max(-70, Math.min(0, 10 * Math.log10(meanSquare) - 0.691)),
    3,
  );
}

function dbToGain(decibels: number): number {
  return 10 ** (decibels / 20);
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function normalizeTimeout(value: number | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isSafeInteger(value) || value < 100 || value > 30 * 60 * 1_000) {
    throw new RangeError("invalid local BGM tool timeout");
  }
  return value;
}

function minimumToolEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    PATH: environment.PATH ?? "",
    LANG: "C",
    LC_ALL: "C",
    ...(environment.PATHEXT === undefined
      ? {}
      : { PATHEXT: environment.PATHEXT }),
  };
}

async function discoverExecutable(
  name: "ffmpeg" | "ffprobe",
  searchDirectories: readonly string[],
): Promise<string> {
  const names = process.platform === "win32" ? [`${name}.exe`, name] : [name];
  for (const directory of searchDirectories) {
    for (const executableName of names) {
      try {
        const canonicalPath = await realpath(join(directory, executableName));
        const metadata = await stat(canonicalPath);
        if (!metadata.isFile()) {
          continue;
        }
        await access(canonicalPath, fileSystemConstants.X_OK);
        return canonicalPath;
      } catch {
        // Continue through the bounded PATH candidate list. A missing or
        // non-executable candidate never becomes runtime authority.
      }
    }
  }
  throw new Error("audio tool not found");
}

async function preflightTool(options: {
  executable: string;
  expectedPrefix: string;
  environment: NodeJS.ProcessEnv;
  workingDirectory: string;
  timeoutMs: number;
  signal: AbortSignal | undefined;
}): Promise<string> {
  const output = await runSuccessfulProcess({
    executable: options.executable,
    args: ["-version"],
    environment: options.environment,
    workingDirectory: options.workingDirectory,
    timeoutMs: options.timeoutMs,
    outputLimitBytes: processOutputLimitBytes,
    signal: options.signal,
  });
  const firstLine = output.split(/\r?\n/u, 1)[0] ?? "";
  if (!firstLine.startsWith(options.expectedPrefix) || firstLine.length > 512) {
    throw new Error("unexpected audio tool identity");
  }
  return firstLine;
}

function parseProbeAudioMetadata(
  output: string,
  fps: 30,
): AudioSourceMetadata {
  let value: unknown;
  try {
    value = JSON.parse(output) as unknown;
  } catch (error) {
    throw new BgmAdapterProblem("bgm.input_invalid", false, { cause: error });
  }
  if (!isRecord(value) || !Array.isArray(value.streams) || value.streams.length !== 1) {
    throw new BgmAdapterProblem("bgm.input_invalid", false);
  }
  const stream = value.streams[0];
  const format = value.format;
  if (!isRecord(stream) || !isRecord(format) || stream.codec_type !== "audio") {
    throw new BgmAdapterProblem("bgm.input_invalid", false);
  }
  const sampleRateHz = Number(stream.sample_rate);
  const channels = Number(stream.channels);
  const durationSeconds = Number(stream.duration ?? format.duration);
  const probedStartTimeSeconds = Number(
    stream.start_time ?? format.start_time ?? 0,
  );
  const startTimeSeconds =
    Number.isFinite(probedStartTimeSeconds) &&
    probedStartTimeSeconds > 0 &&
    probedStartTimeSeconds < durationSeconds
      ? probedStartTimeSeconds
      : 0;
  const durationFrames = Math.round(durationSeconds * fps);
  const maximumDecodedSeconds =
    (maximumAnalysisInputBytes - 44) / (outputSampleRateHz * outputChannels * 2);
  if (
    !Number.isSafeInteger(sampleRateHz) ||
    sampleRateHz < 8_000 ||
    sampleRateHz > 192_000 ||
    !Number.isSafeInteger(channels) ||
    channels < 1 ||
    channels > 8 ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds <= 0 ||
    durationSeconds > maximumDecodedSeconds ||
    !Number.isSafeInteger(durationFrames) ||
    durationFrames < 1
  ) {
    throw new BgmAdapterProblem("bgm.input_invalid", false);
  }
  return {
    durationFrames,
    durationSeconds,
    startTimeSeconds,
    sampleRateHz,
    channels,
  };
}

async function writeExclusive(path: string, bytes: Uint8Array): Promise<void> {
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

class AudioToolProcessProblem extends Error {
  constructor(readonly reason: "aborted" | "failed" | "output_limit" | "timeout") {
    super(reason);
    this.name = "AudioToolProcessProblem";
  }
}

interface AudioToolProcessOptions {
  executable: string;
  args: readonly string[];
  environment: NodeJS.ProcessEnv;
  workingDirectory: string;
  timeoutMs: number;
  outputLimitBytes: number;
  signal: AbortSignal | undefined;
}

function runSuccessfulProcess(options: AudioToolProcessOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted === true) {
      reject(new AudioToolProcessProblem("aborted"));
      return;
    }
    const ownsProcessGroup = process.platform !== "win32";
    let child: ChildProcess;
    try {
      child = spawn(options.executable, [...options.args], {
        cwd: options.workingDirectory,
        detached: ownsProcessGroup,
        env: options.environment,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      reject(new AudioToolProcessProblem("failed"));
      return;
    }

    const stdout: Buffer[] = [];
    let outputBytes = 0;
    let interruption: AudioToolProcessProblem | null = null;
    let settled = false;
    const interrupt = (problem: AudioToolProcessProblem) => {
      if (interruption !== null || settled) {
        return;
      }
      interruption = problem;
      terminateAudioTool(child, ownsProcessGroup);
    };
    const collectOutput = (chunk: Buffer, retain: boolean) => {
      if (interruption !== null) {
        return;
      }
      outputBytes += chunk.byteLength;
      if (outputBytes > options.outputLimitBytes) {
        interrupt(new AudioToolProcessProblem("output_limit"));
        return;
      }
      if (retain) {
        stdout.push(Buffer.from(chunk));
      }
    };
    child.stdout?.on("data", (chunk: Buffer) => collectOutput(chunk, true));
    child.stderr?.on("data", (chunk: Buffer) => collectOutput(chunk, false));
    child.once("error", () => interrupt(new AudioToolProcessProblem("failed")));
    child.once("exit", () => {
      if (ownsProcessGroup) {
        terminateAudioTool(child, true);
      }
    });
    const timeout = setTimeout(() => {
      interrupt(new AudioToolProcessProblem("timeout"));
    }, options.timeoutMs);
    timeout.unref?.();
    const abort = () => interrupt(new AudioToolProcessProblem("aborted"));
    options.signal?.addEventListener("abort", abort, { once: true });
    child.once("close", (exitCode) => {
      settled = true;
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abort);
      if (interruption !== null) {
        reject(interruption);
        return;
      }
      if (exitCode !== 0) {
        reject(new AudioToolProcessProblem("failed"));
        return;
      }
      resolve(Buffer.concat(stdout).toString("utf8"));
    });
  });
}

function terminateAudioTool(child: ChildProcess, ownsProcessGroup: boolean): void {
  try {
    if (ownsProcessGroup && child.pid !== undefined) {
      process.kill(-child.pid, "SIGKILL");
    } else {
      child.kill("SIGKILL");
    }
  } catch {
    // The owned process may already have exited; close remains authoritative.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
