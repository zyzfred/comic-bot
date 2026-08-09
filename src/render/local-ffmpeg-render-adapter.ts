import { createHash } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import {
  constants as fileSystemConstants,
  fstatSync,
  type BigIntStats,
} from "node:fs";
import {
  access,
  link,
  lstat,
  mkdir,
  open,
  realpath,
  stat,
  unlink,
} from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import { readBoundedRegularFileBytes } from "../node/bounded-regular-file";
import { executableSearchDirectories } from "../node/executable-search-paths";
import {
  assertStableDirectoryChain,
  captureStableDirectoryChain,
} from "../node/stable-directory-chain";
import {
  RenderAdapterProblem,
  type RenderAdapter,
  type RenderIntermediate,
  type RenderMotion,
  type RenderNormalizedCrop,
  type RenderOutput,
  type RenderOutputVerificationRequest,
  type RenderRequest,
  type RenderShotInput,
} from "./render-adapter";

const processOutputLimitBytes = 64 * 1024;
const defaultDiscoveryTimeoutMs = 3_000;
const defaultOperationTimeoutMs = 10 * 60 * 1_000;
const maximumImageBytes = 32 * 1024 * 1024;
const maximumAudioBytes = 512 * 1024 * 1024;
const maximumSubtitleBytes = 8 * 1024 * 1024;
const maximumRenderedBytes = 16 * 1024 * 1024 * 1024;
const maximumDurationFrames = 30 * 60 * 60 * 12;
const maximumShots = 4_096;
const geometryTolerance = 1e-6;
const sourceDimensionRoundingTolerancePixels = 0.5;
const workDirectoryRelativePath = "render-work";
const intermediateDirectoryRelativePath = "render-intermediates";
const concatRelativePath = "render-segments.ffconcat";
const subtitleRelativePath = `${workDirectoryRelativePath}/subtitles.srt`;
const finalPartialRelativePath = `${workDirectoryRelativePath}/output.partial.mp4`;
const motionPrecisionScale = 4;

export interface LocalFfmpegRenderDiscoveryOptions {
  readonly environment?: NodeJS.ProcessEnv;
  readonly searchDirectories?: readonly string[];
  readonly workingDirectory?: string;
  readonly preflightTimeoutMs?: number;
  readonly operationTimeoutMs?: number;
  readonly signal?: AbortSignal;
}

interface LocalFfmpegToolset {
  readonly ffmpegPath: string;
  readonly ffprobePath: string;
  readonly fingerprint: string;
}

interface LocalFfmpegRenderAdapterOptions {
  readonly tools: LocalFfmpegToolset;
  readonly environment: NodeJS.ProcessEnv;
  readonly operationTimeoutMs: number;
  readonly signal?: AbortSignal;
}

interface FileDigest {
  readonly bytes: number;
  readonly sha256: string;
}

interface ProbeStream {
  readonly codec_name?: unknown;
  readonly codec_type?: unknown;
  readonly width?: unknown;
  readonly height?: unknown;
  readonly avg_frame_rate?: unknown;
  readonly r_frame_rate?: unknown;
  readonly nb_frames?: unknown;
  readonly nb_read_frames?: unknown;
  readonly duration?: unknown;
  readonly duration_ts?: unknown;
  readonly time_base?: unknown;
  readonly sample_rate?: unknown;
  readonly channels?: unknown;
}

interface ProbeDocument {
  readonly streams: readonly ProbeStream[];
  readonly format: Readonly<Record<string, unknown>>;
}

export class LocalFfmpegRenderAdapter implements RenderAdapter {
  readonly renderVersion: string;
  readonly #tools: LocalFfmpegToolset;
  readonly #environment: NodeJS.ProcessEnv;
  readonly #operationTimeoutMs: number;
  readonly #externalSignal: AbortSignal | undefined;
  readonly #lifetimeController = new AbortController();

  private constructor(options: LocalFfmpegRenderAdapterOptions) {
    this.#tools = options.tools;
    this.#environment = options.environment;
    this.#operationTimeoutMs = options.operationTimeoutMs;
    this.#externalSignal = options.signal;
    this.renderVersion = `local-ffmpeg-render-v3-smooth-motion+${options.tools.fingerprint}`;
  }

  static async discover(
    options: LocalFfmpegRenderDiscoveryOptions = {},
  ): Promise<LocalFfmpegRenderAdapter> {
    const environment = minimumToolEnvironment(options.environment ?? process.env);
    const searchDirectories = executableSearchDirectories(
      environment.PATH ?? "",
      options.searchDirectories,
    );
    const workingDirectory = options.workingDirectory ?? process.cwd();
    const preflightTimeoutMs = normalizeTimeout(
      options.preflightTimeoutMs,
      defaultDiscoveryTimeoutMs,
    );
    const operationTimeoutMs = normalizeTimeout(
      options.operationTimeoutMs,
      defaultOperationTimeoutMs,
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
      return new LocalFfmpegRenderAdapter({
        tools: {
          ffmpegPath,
          ffprobePath,
          fingerprint: sha256Text(`${ffmpegVersion}\u0000${ffprobeVersion}`).slice(
            0,
            16,
          ),
        },
        environment,
        operationTimeoutMs,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
    } catch (error) {
      if (options.signal?.aborted === true) {
        throw new RenderAdapterProblem("render.aborted", true, { cause: error });
      }
      throw new RenderAdapterProblem("render.tools_missing", false, {
        cause: error,
      });
    }
  }

  cancel(): void {
    this.#lifetimeController.abort();
  }

  async verifyOutput(
    request: Readonly<RenderOutputVerificationRequest>,
    signal?: AbortSignal,
  ): Promise<void> {
    const operationSignal = this.#operationSignal(signal);
    try {
      operationSignal.throwIfAborted();
      validateOutputVerificationRequest(request);
      const before = inspectOpenRenderFile(request.fileDescriptor);
      const probe = await this.#probeOpenedFile(
        request.fileDescriptor,
        true,
        operationSignal,
      );
      const after = inspectOpenRenderFile(request.fileDescriptor);
      if (
        !sameFileIdentity(before, after) ||
        !sameFileSnapshot(before, after)
      ) {
        throw new RenderAdapterProblem("render.output_invalid", false);
      }
      assertFinalMetadata(probe, request, false);
    } catch (error) {
      throw mapRenderProblem(error, operationSignal);
    }
  }

  async render(
    request: RenderRequest,
    signal?: AbortSignal,
  ): Promise<RenderOutput> {
    const operationSignal = this.#operationSignal(signal);
    const ownedWorkFiles = new Set<string>([
      concatRelativePath,
      subtitleRelativePath,
      finalPartialRelativePath,
    ]);
    let stagingRoot = "";
    try {
      operationSignal.throwIfAborted();
      validateRenderRequest(request);
      stagingRoot = await resolveStagingRoot(request.stagingDirectory);
      await ensureOwnedDirectory(stagingRoot, workDirectoryRelativePath);
      await ensureOwnedDirectory(stagingRoot, intermediateDirectoryRelativePath);

      const intermediates: RenderIntermediate[] = [];
      for (const [index, shot] of request.shots.entries()) {
        operationSignal.throwIfAborted();
        const inputIdentity = shot.inputIdentity;
        const intermediateRelativePath = intermediatePath(index, inputIdentity);
        const reusable = reusableIntermediateFor(
          request.reusableIntermediates,
          shot,
          inputIdentity,
        );
        if (reusable !== undefined) {
          await this.#verifyReusableIntermediate({
            root: stagingRoot,
            request,
            shot,
            expectedRelativePath: intermediateRelativePath,
            artifact: reusable,
            signal: operationSignal,
          });
          intermediates.push(reusable);
          continue;
        }

        const stagedImageRelativePath = stagedImagePath(index, shot.image.mediaType);
        const segmentPartialRelativePath = segmentPartialPath(index);
        ownedWorkFiles.add(stagedImageRelativePath);
        ownedWorkFiles.add(segmentPartialRelativePath);
        const imageBytes = await readVerifiedInput(
          stagingRoot,
          shot.image.relativePath,
          shot.image.sha256,
          maximumImageBytes,
          operationSignal,
        );
        await writeOwnedFile(
          stagingRoot,
          stagedImageRelativePath,
          imageBytes,
          operationSignal,
        );
        await this.#assertStagedImageMetadata(
          stagingRoot,
          stagedImageRelativePath,
          shot,
          operationSignal,
        );
        await clearOwnedRegularFile(stagingRoot, segmentPartialRelativePath);
        await this.#renderShotIntermediate({
          root: stagingRoot,
          request,
          shot,
          stagedImageRelativePath,
          outputRelativePath: segmentPartialRelativePath,
          signal: operationSignal,
        });
        const artifact = await this.#verifyNewIntermediate({
          root: stagingRoot,
          request,
          shot,
          inputIdentity,
          partialRelativePath: segmentPartialRelativePath,
          publishedRelativePath: intermediateRelativePath,
          signal: operationSignal,
        });
        await publishExclusive(
          stagingRoot,
          segmentPartialRelativePath,
          intermediateRelativePath,
        );
        if (request.onIntermediate !== undefined) {
          await request.onIntermediate(artifact);
        }
        intermediates.push(artifact);
      }

      await writeOwnedFile(
        stagingRoot,
        concatRelativePath,
        Buffer.from(concatDocument(intermediates), "utf8"),
        operationSignal,
      );
      await verifyInputDigest(
        stagingRoot,
        request.audio.relativePath,
        request.audio.sha256,
        maximumAudioBytes,
        operationSignal,
      );
      const subtitleBytes = await readVerifiedInput(
        stagingRoot,
        request.subtitles.relativePath,
        request.subtitles.sha256,
        maximumSubtitleBytes,
        operationSignal,
      );
      assertSrtBytes(subtitleBytes);
      await writeOwnedFile(
        stagingRoot,
        subtitleRelativePath,
        subtitleBytes,
        operationSignal,
      );

      await clearOwnedRegularFile(stagingRoot, finalPartialRelativePath);
      await this.#renderFinal({
        root: stagingRoot,
        request,
        outputRelativePath: finalPartialRelativePath,
        signal: operationSignal,
      });
      const digest = await digestRegularFile(
        resolveRelativePath(stagingRoot, finalPartialRelativePath),
        maximumRenderedBytes,
        operationSignal,
      );
      await this.#assertFinalMetadata(
        stagingRoot,
        finalPartialRelativePath,
        request,
        operationSignal,
      );
      await publishExclusive(
        stagingRoot,
        finalPartialRelativePath,
        request.outputRelativePath,
      );
      return {
        kind: request.kind,
        relativePath: request.outputRelativePath,
        mediaType: "video/mp4",
        bytes: digest.bytes,
        sha256: digest.sha256,
        width: request.width,
        height: request.height,
        fps: 30,
        durationFrames: request.durationFrames,
        videoCodec: "h264",
        audioCodec: "aac",
        subtitleCodec: "mov_text",
        hasAudio: true,
        hasSubtitles: true,
        intermediates,
      };
    } catch (error) {
      throw mapRenderProblem(error, operationSignal);
    } finally {
      if (stagingRoot.length > 0) {
        await cleanupOwnedFiles(stagingRoot, ownedWorkFiles);
      }
    }
  }

  #operationSignal(signal: AbortSignal | undefined): AbortSignal {
    const signals = [
      this.#lifetimeController.signal,
      this.#externalSignal,
      signal,
    ].filter((candidate): candidate is AbortSignal => candidate !== undefined);
    return signals.length === 1 ? signals[0]! : AbortSignal.any(signals);
  }

  async #assertStagedImageMetadata(
    root: string,
    relativePath: string,
    shot: RenderShotInput,
    signal: AbortSignal,
  ): Promise<void> {
    const probe = await this.#probe(root, relativePath, false, signal);
    if (
      probe.streams.length !== 1 ||
      probe.streams[0]?.codec_type !== "video" ||
      parsePositiveInteger(probe.streams[0].width) !== shot.image.width ||
      parsePositiveInteger(probe.streams[0].height) !== shot.image.height
    ) {
      throw new RenderAdapterProblem("render.input_invalid", false);
    }
  }

  async #renderShotIntermediate(options: {
    root: string;
    request: RenderRequest;
    shot: RenderShotInput;
    stagedImageRelativePath: string;
    outputRelativePath: string;
    signal: AbortSignal;
  }): Promise<void> {
    const durationFrames = options.shot.endFrame - options.shot.startFrame;
    await this.#runFfmpeg(
      options.root,
      [
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-loop",
        "1",
        "-framerate",
        "30",
        "-i",
        options.stagedImageRelativePath,
        "-map",
        "0:v:0",
        "-vf",
        shotFilter(options.request, options.shot),
        "-an",
        "-frames:v",
        String(durationFrames),
        ...deterministicH264Arguments(options.request.fps),
        "-movflags",
        "+faststart",
        "-map_metadata",
        "-1",
        "-n",
        options.outputRelativePath,
      ],
      options.signal,
    );
  }

  async #verifyNewIntermediate(options: {
    root: string;
    request: RenderRequest;
    shot: RenderShotInput;
    inputIdentity: string;
    partialRelativePath: string;
    publishedRelativePath: string;
    signal: AbortSignal;
  }): Promise<RenderIntermediate> {
    const durationFrames = options.shot.endFrame - options.shot.startFrame;
    await this.#assertIntermediateMetadata(
      options.root,
      options.partialRelativePath,
      options.request,
      durationFrames,
      options.signal,
    );
    const digest = await digestRegularFile(
      resolveRelativePath(options.root, options.partialRelativePath),
      maximumRenderedBytes,
      options.signal,
    );
    return {
      kind: "shot",
      shotId: options.shot.shotId,
      inputIdentity: options.inputIdentity,
      relativePath: options.publishedRelativePath,
      mediaType: "video/mp4",
      bytes: digest.bytes,
      sha256: digest.sha256,
      width: options.request.width,
      height: options.request.height,
      fps: 30,
      durationFrames,
      videoCodec: "h264",
    };
  }

  async #verifyReusableIntermediate(options: {
    root: string;
    request: RenderRequest;
    shot: RenderShotInput;
    expectedRelativePath: string;
    artifact: RenderIntermediate;
    signal: AbortSignal;
  }): Promise<void> {
    const expectedFrames = options.shot.endFrame - options.shot.startFrame;
    if (
      options.artifact.relativePath !== options.expectedRelativePath ||
      options.artifact.kind !== "shot" ||
      options.artifact.mediaType !== "video/mp4" ||
      options.artifact.width !== options.request.width ||
      options.artifact.height !== options.request.height ||
      options.artifact.fps !== 30 ||
      options.artifact.durationFrames !== expectedFrames ||
      options.artifact.videoCodec !== "h264" ||
      !isSha256(options.artifact.sha256) ||
      !Number.isSafeInteger(options.artifact.bytes) ||
      options.artifact.bytes <= 0
    ) {
      throw new RenderAdapterProblem("render.output_invalid", false);
    }
    const digest = await digestRegularFile(
      resolveRelativePath(options.root, options.artifact.relativePath),
      maximumRenderedBytes,
      options.signal,
    );
    if (
      digest.bytes !== options.artifact.bytes ||
      digest.sha256 !== options.artifact.sha256
    ) {
      throw new RenderAdapterProblem("render.output_invalid", false);
    }
    await this.#assertIntermediateMetadata(
      options.root,
      options.artifact.relativePath,
      options.request,
      expectedFrames,
      options.signal,
    );
  }

  async #assertIntermediateMetadata(
    root: string,
    relativePath: string,
    request: RenderRequest,
    durationFrames: number,
    signal: AbortSignal,
  ): Promise<void> {
    const probe = await this.#probe(root, relativePath, true, signal);
    if (probe.streams.length !== 1) {
      throw new RenderAdapterProblem("render.output_invalid", false);
    }
    assertVideoStream(
      probe.streams[0],
      request.width,
      request.height,
      request.fps,
      durationFrames,
    );
    assertFormatDuration(probe, durationFrames, request.fps);
  }

  async #renderFinal(options: {
    root: string;
    request: RenderRequest;
    outputRelativePath: string;
    signal: AbortSignal;
  }): Promise<void> {
    const durationSeconds = decimalSeconds(
      options.request.durationFrames,
      options.request.fps,
    );
    const videoFilter = [
      `[0:v]setpts=N/(${options.request.fps}*TB)`,
      `subtitles=filename='${subtitleRelativePath}'`,
      `fps=${options.request.fps}`,
      "format=yuv420p[v]",
    ].join(",");
    await this.#runFfmpeg(
      options.root,
      [
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "concat",
        "-safe",
        "1",
        "-i",
        concatRelativePath,
        "-i",
        options.request.audio.relativePath,
        "-f",
        "srt",
        "-i",
        subtitleRelativePath,
        "-filter_complex",
        videoFilter,
        "-map",
        "[v]",
        "-map",
        "1:a:0",
        "-map",
        "2:s:0",
        "-frames:v",
        String(options.request.durationFrames),
        ...deterministicH264Arguments(options.request.fps),
        "-af",
        `atrim=end=${durationSeconds},asetpts=PTS-STARTPTS`,
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-flags:a",
        "+bitexact",
        "-c:s",
        "mov_text",
        "-metadata:s:s:0",
        "language=zho",
        "-t",
        durationSeconds,
        "-movflags",
        "+faststart",
        "-map_metadata",
        "-1",
        "-n",
        options.outputRelativePath,
      ],
      options.signal,
    );
  }

  async #assertFinalMetadata(
    root: string,
    relativePath: string,
    request: Readonly<
      Pick<
        RenderOutputVerificationRequest,
        "width" | "height" | "fps" | "durationFrames"
      >
    >,
    signal: AbortSignal,
  ): Promise<void> {
    const probe = await this.#probe(root, relativePath, true, signal);
    assertFinalMetadata(probe, request, true);
  }

  async #probeOpenedFile(
    fileDescriptor: number,
    countFrames: boolean,
    signal: AbortSignal,
  ): Promise<ProbeDocument> {
    const output = await runSuccessfulProcess({
      executable: this.#tools.ffprobePath,
      args: [
        "-v",
        "error",
        ...(countFrames ? ["-count_frames"] : []),
        "-show_entries",
        "stream=codec_name,codec_type,width,height,avg_frame_rate,r_frame_rate,nb_frames,nb_read_frames,duration,duration_ts,time_base,sample_rate,channels:format=format_name,duration,size",
        "-of",
        "json",
        "pipe:3",
      ],
      environment: this.#environment,
      timeoutMs: this.#operationTimeoutMs,
      outputLimitBytes: processOutputLimitBytes,
      signal,
      inheritedFileDescriptor: fileDescriptor,
    });
    return parseProbeDocument(output);
  }

  async #probe(
    root: string,
    relativePath: string,
    countFrames: boolean,
    signal: AbortSignal,
  ): Promise<ProbeDocument> {
    const output = await runSuccessfulProcess({
      executable: this.#tools.ffprobePath,
      args: [
        "-v",
        "error",
        ...(countFrames ? ["-count_frames"] : []),
        "-show_entries",
        "stream=codec_name,codec_type,width,height,avg_frame_rate,r_frame_rate,nb_frames,nb_read_frames,duration,duration_ts,time_base,sample_rate,channels:format=format_name,duration,size",
        "-of",
        "json",
        relativePath,
      ],
      environment: this.#environment,
      workingDirectory: root,
      timeoutMs: this.#operationTimeoutMs,
      outputLimitBytes: processOutputLimitBytes,
      signal,
    });
    return parseProbeDocument(output);
  }

  async #runFfmpeg(
    root: string,
    args: readonly string[],
    signal: AbortSignal,
  ): Promise<void> {
    await runSuccessfulProcess({
      executable: this.#tools.ffmpegPath,
      args,
      environment: this.#environment,
      workingDirectory: root,
      timeoutMs: this.#operationTimeoutMs,
      outputLimitBytes: processOutputLimitBytes,
      signal,
    });
  }
}

function assertFinalMetadata(
  probe: ProbeDocument,
  request: Readonly<
    Pick<
      RenderOutputVerificationRequest,
      "width" | "height" | "fps" | "durationFrames"
    >
  >,
  requireReportedFileSize: boolean,
): void {
  const videos = probe.streams.filter(({ codec_type }) => codec_type === "video");
  const audios = probe.streams.filter(({ codec_type }) => codec_type === "audio");
  const subtitles = probe.streams.filter(
    ({ codec_type }) => codec_type === "subtitle",
  );
  if (
    probe.streams.length !== 3 ||
    videos.length !== 1 ||
    audios.length !== 1 ||
    subtitles.length !== 1
  ) {
    throw new RenderAdapterProblem("render.output_invalid", false);
  }
  assertVideoStream(
    videos[0],
    request.width,
    request.height,
    request.fps,
    request.durationFrames,
  );
  if (
    audios[0]?.codec_name !== "aac" ||
    parsePositiveInteger(audios[0].sample_rate) !== 48_000 ||
    parsePositiveInteger(audios[0].channels) !== 2 ||
    subtitles[0]?.codec_name !== "mov_text"
  ) {
    throw new RenderAdapterProblem("render.output_invalid", false);
  }
  assertFormatDuration(
    probe,
    request.durationFrames,
    request.fps,
    requireReportedFileSize,
  );
}

function validateRenderRequest(request: RenderRequest): void {
  const expectedOutput = request.kind === "final" ? "final.mp4" : "preview.mp4";
  const expectedDimensions =
    request.primaryAspectRatio === "16:9"
      ? { width: 2_560, height: 1_440 }
      : { width: 1_440, height: 2_560 };
  const audioIsSupported =
    (request.audio.relativePath === "rough-mix.wav" &&
      request.audio.mediaType === "audio/wav") ||
    (request.audio.relativePath === "narration.mp3" &&
      request.audio.mediaType === "audio/mpeg") ||
    (request.audio.relativePath === "narration.wav" &&
      request.audio.mediaType === "audio/wav") ||
    (request.audio.relativePath === "narration.flac" &&
      request.audio.mediaType === "audio/flac");
  if (
    (request.kind !== "final" && request.kind !== "preview") ||
    (request.primaryAspectRatio !== "16:9" &&
      request.primaryAspectRatio !== "9:16") ||
    request.outputRelativePath !== expectedOutput ||
    request.fps !== 30 ||
    request.width !== expectedDimensions.width ||
    request.height !== expectedDimensions.height ||
    !Number.isSafeInteger(request.durationFrames) ||
    request.durationFrames < 1 ||
    request.durationFrames > maximumDurationFrames ||
    request.shots.length < 1 ||
    request.shots.length > maximumShots ||
    !isSha256(request.audio.sha256) ||
    !audioIsSupported ||
    !isSha256(request.subtitles.sha256)
  ) {
    throw new RenderAdapterProblem("render.request_invalid", false);
  }
  validatePortableRelativePath(request.audio.relativePath);
  validatePortableRelativePath(request.subtitles.relativePath);
  let expectedStartFrame = 0;
  const shotIds = new Set<string>();
  for (const shot of request.shots) {
    if (
      shot.shotId.length < 1 ||
      shot.shotId.length > 256 ||
      /[\u0000-\u001f\u007f]/u.test(shot.shotId) ||
      shotIds.has(shot.shotId) ||
      !Number.isSafeInteger(shot.startFrame) ||
      !Number.isSafeInteger(shot.endFrame) ||
      shot.startFrame !== expectedStartFrame ||
      shot.endFrame <= shot.startFrame ||
      shot.endFrame > request.durationFrames ||
      !isSha256(shot.inputIdentity) ||
      !isSha256(shot.image.sha256) ||
      !isSupportedImageMediaType(shot.image.mediaType) ||
      !Number.isSafeInteger(shot.image.width) ||
      !Number.isSafeInteger(shot.image.height) ||
      shot.image.width < 1 ||
      shot.image.height < 1 ||
      shot.image.width > 32_768 ||
      shot.image.height > 32_768
    ) {
      throw new RenderAdapterProblem("render.request_invalid", false);
    }
    validatePortableRelativePath(shot.image.relativePath);
    validateMotion(shot.motion, shot, request);
    shotIds.add(shot.shotId);
    expectedStartFrame = shot.endFrame;
  }
  if (expectedStartFrame !== request.durationFrames) {
    throw new RenderAdapterProblem("render.request_invalid", false);
  }
  const reusableIdentities = new Set<string>();
  for (const artifact of request.reusableIntermediates) {
    if (
      artifact.kind !== "shot" ||
      !isSha256(artifact.inputIdentity) ||
      reusableIdentities.has(artifact.inputIdentity)
    ) {
      throw new RenderAdapterProblem("render.request_invalid", false);
    }
    validatePortableRelativePath(artifact.relativePath);
    reusableIdentities.add(artifact.inputIdentity);
  }
}

function validateOutputVerificationRequest(
  request: Readonly<RenderOutputVerificationRequest>,
): void {
  const dimensionsAreValid =
    (request.width === 2_560 && request.height === 1_440) ||
    (request.width === 1_440 && request.height === 2_560);
  if (
    !Number.isSafeInteger(request.fileDescriptor) ||
    request.fileDescriptor < 0 ||
    !dimensionsAreValid ||
    request.fps !== 30 ||
    !Number.isSafeInteger(request.durationFrames) ||
    request.durationFrames <= 0
  ) {
    throw new RenderAdapterProblem("render.request_invalid", false);
  }
}

function validateMotion(
  motion: RenderMotion,
  shot: RenderShotInput,
  request: RenderRequest,
): void {
  if (
    ![
      "slow_push_in",
      "slow_pull_out",
      "pan_horizontal",
      "pan_vertical",
    ].includes(motion.type) ||
    (motion.easing !== "linear" && motion.easing !== "ease_in_out")
  ) {
    throw new RenderAdapterProblem("render.request_invalid", false);
  }
  validateCrop(motion.startCrop, shot, request);
  validateCrop(motion.endCrop, shot, request);
  const startArea = motion.startCrop.width * motion.startCrop.height;
  const endArea = motion.endCrop.width * motion.endCrop.height;
  if (
    (motion.type === "slow_push_in" &&
      !(endArea < startArea - geometryTolerance)) ||
    (motion.type === "slow_pull_out" &&
      !(endArea > startArea + geometryTolerance)) ||
    (motion.type === "pan_horizontal" &&
      (!different(motion.startCrop.x, motion.endCrop.x) ||
        !near(motion.startCrop.y, motion.endCrop.y) ||
        !near(motion.startCrop.width, motion.endCrop.width) ||
        !near(motion.startCrop.height, motion.endCrop.height))) ||
    (motion.type === "pan_vertical" &&
      (!near(motion.startCrop.x, motion.endCrop.x) ||
        !different(motion.startCrop.y, motion.endCrop.y) ||
        !near(motion.startCrop.width, motion.endCrop.width) ||
        !near(motion.startCrop.height, motion.endCrop.height)))
  ) {
    throw new RenderAdapterProblem("render.request_invalid", false);
  }
}

function validateCrop(
  crop: RenderNormalizedCrop,
  shot: RenderShotInput,
  request: RenderRequest,
): void {
  if (
    ![crop.x, crop.y, crop.width, crop.height].every(Number.isFinite) ||
    crop.x < 0 ||
    crop.y < 0 ||
    crop.width <= 0 ||
    crop.height <= 0 ||
    crop.x + crop.width > 1 + geometryTolerance ||
    crop.y + crop.height > 1 + geometryTolerance
  ) {
    throw new RenderAdapterProblem("render.request_invalid", false);
  }
  const outputAspect = request.width / request.height;
  const croppedWidthPixels = shot.image.width * crop.width;
  const croppedHeightPixels = shot.image.height * crop.height;
  const heightRoundingDelta = Math.abs(
    croppedHeightPixels - croppedWidthPixels / outputAspect,
  );
  const widthRoundingDelta = Math.abs(
    croppedWidthPixels - croppedHeightPixels * outputAspect,
  );
  if (
    Math.min(heightRoundingDelta, widthRoundingDelta) >
    sourceDimensionRoundingTolerancePixels + geometryTolerance
  ) {
    throw new RenderAdapterProblem("render.request_invalid", false);
  }
}

function near(left: number, right: number): boolean {
  return Math.abs(left - right) <= geometryTolerance;
}

function different(left: number, right: number): boolean {
  return !near(left, right);
}

function reusableIntermediateFor(
  artifacts: readonly RenderIntermediate[],
  shot: RenderShotInput,
  inputIdentity: string,
): RenderIntermediate | undefined {
  return artifacts.find(
    (artifact) =>
      artifact.shotId === shot.shotId && artifact.inputIdentity === inputIdentity,
  );
}

function intermediatePath(index: number, inputIdentity: string): string {
  return `${intermediateDirectoryRelativePath}/shot-${String(index + 1).padStart(
    5,
    "0",
  )}-${inputIdentity.slice(0, 24)}.mp4`;
}

function stagedImagePath(index: number, mediaType: string): string {
  const extension =
    mediaType === "image/png"
      ? "png"
      : mediaType === "image/webp"
        ? "webp"
        : "jpg";
  return `${workDirectoryRelativePath}/image-${String(index + 1).padStart(
    5,
    "0",
  )}.${extension}`;
}

function segmentPartialPath(index: number): string {
  return `${workDirectoryRelativePath}/segment-${String(index + 1).padStart(
    5,
    "0",
  )}.partial.mp4`;
}

function concatDocument(intermediates: readonly RenderIntermediate[]): string {
  return [
    "ffconcat version 1.0",
    ...intermediates.map(({ relativePath }) => `file '${relativePath}'`),
    "",
  ].join("\n");
}

function shotFilter(request: RenderRequest, shot: RenderShotInput): string {
  const durationFrames = shot.endFrame - shot.startFrame;
  const progress =
    durationFrames === 1 ? "0" : `on/${String(durationFrames - 1)}`;
  const easedProgress =
    shot.motion.easing === "linear"
      ? `(${progress})`
      : `((${progress})*(${progress})*(3-2*(${progress})))`;
  const width = interpolateExpression(
    shot.motion.startCrop.width,
    shot.motion.endCrop.width,
    easedProgress,
  );
  const height = interpolateExpression(
    shot.motion.startCrop.height,
    shot.motion.endCrop.height,
    easedProgress,
  );
  const x = interpolateExpression(
    shot.motion.startCrop.x,
    shot.motion.endCrop.x,
    easedProgress,
  );
  const y = interpolateExpression(
    shot.motion.startCrop.y,
    shot.motion.endCrop.y,
    easedProgress,
  );
  const normalizedWindow = `min((${width}),(${height}))`;
  const centeredX = `((${x})+((${width})-(${normalizedWindow}))/2)`;
  const centeredY = `((${y})+((${height})-(${normalizedWindow}))/2)`;
  const precisionWidth = request.width * motionPrecisionScale;
  const precisionHeight = request.height * motionPrecisionScale;
  return [
    `scale=w=${precisionWidth}:h=${precisionHeight}:flags=lanczos`,
    `zoompan=z='1/(${normalizedWindow})':x='iw*(${centeredX})':y='ih*(${centeredY})':d=${durationFrames}:s=${request.width}x${request.height}:fps=${request.fps}`,
    "setsar=1",
    "format=yuv420p",
  ].join(",");
}

function interpolateExpression(
  start: number,
  end: number,
  progress: string,
): string {
  return `${ffmpegNumber(start)}+(${ffmpegNumber(end - start)})*${progress}`;
}

function ffmpegNumber(value: number): string {
  const normalized = Object.is(value, -0) ? 0 : value;
  return normalized.toFixed(12).replace(/\.?0+$/u, "");
}

function deterministicH264Arguments(fps: 30): string[] {
  return [
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-r",
    String(fps),
    "-video_track_timescale",
    String(fps),
    "-g",
    String(fps),
    "-keyint_min",
    String(fps),
    "-sc_threshold",
    "0",
    "-threads",
    "1",
    "-fflags",
    "+bitexact",
    "-flags:v",
    "+bitexact",
  ];
}

async function resolveStagingRoot(stagingDirectory: string): Promise<string> {
  if (
    stagingDirectory.length < 1 ||
    stagingDirectory.includes("\u0000") ||
    !isAbsolute(stagingDirectory)
  ) {
    throw new RenderAdapterProblem("render.request_invalid", false);
  }
  try {
    const resolved = resolve(stagingDirectory);
    const metadata = await lstat(resolved);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new RenderAdapterProblem("render.request_invalid", false);
    }
    return await realpath(resolved);
  } catch (error) {
    if (error instanceof RenderAdapterProblem) {
      throw error;
    }
    throw new RenderAdapterProblem("render.request_invalid", false, {
      cause: error,
    });
  }
}

async function ensureOwnedDirectory(root: string, relativePath: string): Promise<void> {
  const path = resolveRelativePath(root, relativePath);
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (!hasErrorCode(error, "EEXIST")) {
      throw error;
    }
  }
  const metadata = await lstat(path);
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw new RenderAdapterProblem("render.input_invalid", false);
  }
}

async function readVerifiedInput(
  root: string,
  relativePath: string,
  expectedSha256: string,
  maximumBytes: number,
  signal: AbortSignal,
): Promise<Buffer> {
  const path = resolveRelativePath(root, relativePath);
  const directoryChain = await captureStableDirectoryChain(root, path);
  const bytes = await readBoundedRegularFileBytes(path, maximumBytes, {
    requireSingleLink: true,
    signal,
  });
  await assertStableDirectoryChain(directoryChain);
  signal.throwIfAborted();
  if (sha256Bytes(bytes) !== expectedSha256) {
    throw new RenderAdapterProblem("render.input_invalid", false);
  }
  return bytes;
}

async function verifyInputDigest(
  root: string,
  relativePath: string,
  expectedSha256: string,
  maximumBytes: number,
  signal: AbortSignal,
): Promise<void> {
  const path = resolveRelativePath(root, relativePath);
  const directoryChain = await captureStableDirectoryChain(root, path);
  let digest: FileDigest;
  try {
    digest = await digestRegularFile(path, maximumBytes, signal);
  } catch (error) {
    throw new RenderAdapterProblem("render.input_invalid", false, {
      cause: error,
    });
  }
  await assertStableDirectoryChain(directoryChain);
  signal.throwIfAborted();
  if (digest.sha256 !== expectedSha256) {
    throw new RenderAdapterProblem("render.input_invalid", false);
  }
}

async function writeOwnedFile(
  root: string,
  relativePath: string,
  bytes: Uint8Array,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  const path = resolveRelativePath(root, relativePath);
  await clearOwnedRegularFile(root, relativePath);
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  signal.throwIfAborted();
}

async function clearOwnedRegularFile(
  root: string,
  relativePath: string,
): Promise<void> {
  const path = resolveRelativePath(root, relativePath);
  try {
    const metadata = await lstat(path);
    if (metadata.isSymbolicLink() || !metadata.isFile()) {
      throw new RenderAdapterProblem("render.input_invalid", false);
    }
    await unlink(path);
  } catch (error) {
    if (!hasErrorCode(error, "ENOENT")) {
      throw error;
    }
  }
}

async function cleanupOwnedFiles(
  root: string,
  relativePaths: ReadonlySet<string>,
): Promise<void> {
  for (const relativePath of relativePaths) {
    try {
      await clearOwnedRegularFile(root, relativePath);
    } catch {
      // Cleanup cannot replace the authoritative render result or problem.
    }
  }
}

async function publishExclusive(
  root: string,
  sourceRelativePath: string,
  destinationRelativePath: string,
): Promise<void> {
  const sourcePath = resolveRelativePath(root, sourceRelativePath);
  const destinationPath = resolveRelativePath(root, destinationRelativePath);
  await syncRegularFile(sourcePath);
  try {
    await link(sourcePath, destinationPath);
  } catch (error) {
    throw new RenderAdapterProblem("render.failed", false, { cause: error });
  }
  await syncDirectory(resolve(destinationPath, ".."));
  await unlink(sourcePath);
  await syncDirectory(resolve(sourcePath, ".."));
}

async function syncRegularFile(path: string): Promise<void> {
  const handle = await open(path, fileSystemConstants.O_RDONLY);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, fileSystemConstants.O_RDONLY);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function resolveRelativePath(root: string, relativePath: string): string {
  validatePortableRelativePath(relativePath);
  const path = resolve(root, relativePath);
  const fromRoot = relative(root, path);
  if (
    fromRoot.length === 0 ||
    fromRoot === ".." ||
    fromRoot.startsWith(`..${sep}`) ||
    isAbsolute(fromRoot)
  ) {
    throw new RenderAdapterProblem("render.request_invalid", false);
  }
  return path;
}

function validatePortableRelativePath(value: string): void {
  if (
    value.length < 1 ||
    value.length > 1_024 ||
    value.includes("\u0000") ||
    value.includes("\\") ||
    value.startsWith("/") ||
    value.split("/").some((part) => part.length === 0 || part === "." || part === "..")
  ) {
    throw new RenderAdapterProblem("render.request_invalid", false);
  }
}

async function digestRegularFile(
  path: string,
  maximumBytes: number,
  signal: AbortSignal,
): Promise<FileDigest> {
  signal.throwIfAborted();
  const pathMetadata = await lstat(path, { bigint: true });
  if (pathMetadata.isSymbolicLink() || !pathMetadata.isFile()) {
    throw new RenderAdapterProblem("render.output_invalid", false);
  }
  const handle = await open(
    path,
    fileSystemConstants.O_RDONLY |
      fileSystemConstants.O_NOFOLLOW |
      fileSystemConstants.O_NONBLOCK,
  );
  try {
    const openedMetadata = await handle.stat({ bigint: true });
    if (
      !openedMetadata.isFile() ||
      openedMetadata.size < 1n ||
      openedMetadata.size > BigInt(maximumBytes) ||
      !sameFileIdentity(pathMetadata, openedMetadata)
    ) {
      throw new RenderAdapterProblem("render.output_invalid", false);
    }
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let position = 0;
    while (position < Number(openedMetadata.size)) {
      signal.throwIfAborted();
      const toRead = Math.min(buffer.byteLength, Number(openedMetadata.size) - position);
      const { bytesRead } = await handle.read(buffer, 0, toRead, position);
      if (bytesRead === 0) {
        throw new RenderAdapterProblem("render.output_invalid", false);
      }
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    const finalOpenedMetadata = await handle.stat({ bigint: true });
    const finalPathMetadata = await lstat(path, { bigint: true });
    if (
      !sameFileIdentity(openedMetadata, finalOpenedMetadata) ||
      !sameFileSnapshot(openedMetadata, finalOpenedMetadata) ||
      !sameFileIdentity(openedMetadata, finalPathMetadata) ||
      !sameFileSnapshot(openedMetadata, finalPathMetadata)
    ) {
      throw new RenderAdapterProblem("render.output_invalid", false);
    }
    return { bytes: position, sha256: hash.digest("hex") };
  } finally {
    await handle.close();
  }
}

function sameFileIdentity(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function sameFileSnapshot(left: BigIntStats, right: BigIntStats): boolean {
  return (
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs &&
    left.nlink === right.nlink &&
    right.isFile() &&
    !right.isSymbolicLink()
  );
}

function inspectOpenRenderFile(fileDescriptor: number): BigIntStats {
  try {
    const metadata = fstatSync(fileDescriptor, { bigint: true });
    if (
      !metadata.isFile() ||
      metadata.size < 1n ||
      metadata.size > BigInt(maximumRenderedBytes)
    ) {
      throw new RenderAdapterProblem("render.output_invalid", false);
    }
    return metadata;
  } catch (error) {
    if (error instanceof RenderAdapterProblem) {
      throw error;
    }
    throw new RenderAdapterProblem("render.output_invalid", false, {
      cause: error,
    });
  }
}

function parseProbeDocument(output: string): ProbeDocument {
  let value: unknown;
  try {
    value = JSON.parse(output) as unknown;
  } catch (error) {
    throw new RenderAdapterProblem("render.output_invalid", false, {
      cause: error,
    });
  }
  if (
    !isRecord(value) ||
    !Array.isArray(value.streams) ||
    !isRecord(value.format) ||
    value.streams.some((stream) => !isRecord(stream))
  ) {
    throw new RenderAdapterProblem("render.output_invalid", false);
  }
  return {
    streams: value.streams as ProbeStream[],
    format: value.format,
  };
}

function assertVideoStream(
  stream: ProbeStream | undefined,
  width: number,
  height: number,
  fps: 30,
  durationFrames: number,
): void {
  const countedFrames = parsePositiveInteger(
    stream?.nb_read_frames ?? stream?.nb_frames,
  );
  if (
    stream?.codec_type !== "video" ||
    stream.codec_name !== "h264" ||
    parsePositiveInteger(stream.width) !== width ||
    parsePositiveInteger(stream.height) !== height ||
    !rationalEquals(stream.avg_frame_rate, fps, 1) ||
    !rationalEquals(stream.r_frame_rate, fps, 1) ||
    countedFrames !== durationFrames
  ) {
    throw new RenderAdapterProblem("render.output_invalid", false);
  }
  const streamDuration = parseFiniteNumber(stream.duration);
  if (
    streamDuration !== undefined &&
    Math.abs(streamDuration - durationFrames / fps) > 1 / (fps * 1_000)
  ) {
    throw new RenderAdapterProblem("render.output_invalid", false);
  }
}

function assertFormatDuration(
  probe: ProbeDocument,
  durationFrames: number,
  fps: 30,
  requireReportedFileSize = true,
): void {
  const formatName = probe.format.format_name;
  const duration = parseFiniteNumber(probe.format.duration);
  const size = parsePositiveInteger(probe.format.size);
  if (
    typeof formatName !== "string" ||
    !formatName.split(",").includes("mp4") ||
    duration === undefined ||
    Math.abs(duration - durationFrames / fps) > 1 / (fps * 1_000) ||
    (requireReportedFileSize && size === undefined)
  ) {
    throw new RenderAdapterProblem("render.output_invalid", false);
  }
}

function parsePositiveInteger(value: unknown): number | undefined {
  if (typeof value !== "string" && typeof value !== "number") {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function parseFiniteNumber(value: unknown): number | undefined {
  if (typeof value !== "string" && typeof value !== "number") {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function rationalEquals(value: unknown, numerator: number, denominator: number): boolean {
  if (typeof value !== "string" || !/^\d+\/\d+$/u.test(value)) {
    return false;
  }
  const [actualNumeratorText, actualDenominatorText] = value.split("/");
  const actualNumerator = Number(actualNumeratorText);
  const actualDenominator = Number(actualDenominatorText);
  return (
    Number.isSafeInteger(actualNumerator) &&
    Number.isSafeInteger(actualDenominator) &&
    actualDenominator > 0 &&
    actualNumerator * denominator === numerator * actualDenominator
  );
}

function assertSrtBytes(bytes: Uint8Array): void {
  if (bytes.byteLength < 1 || bytes.includes(0)) {
    throw new RenderAdapterProblem("render.input_invalid", false);
  }
  const contents = Buffer.from(bytes).toString("utf8");
  if (
    contents.includes("\ufffd") ||
    !/^\s*\d+\s*\r?\n\d{2}:\d{2}:\d{2},\d{3}\s+-->\s+\d{2}:\d{2}:\d{2},\d{3}/u.test(
      contents,
    )
  ) {
    throw new RenderAdapterProblem("render.input_invalid", false);
  }
}

function decimalSeconds(durationFrames: number, fps: 30): string {
  return (durationFrames / fps).toFixed(12).replace(/\.?0+$/u, "");
}

function isSupportedImageMediaType(value: string): boolean {
  return (
    value === "image/png" ||
    value === "image/jpeg" ||
    value === "image/webp"
  );
}

function isSha256(value: string): boolean {
  return /^[a-f0-9]{64}$/u.test(value);
}

function sha256Text(value: string): string {
  return sha256Bytes(Buffer.from(value, "utf8"));
}

function sha256Bytes(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === code
  );
}

function normalizeTimeout(value: number | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isSafeInteger(value) || value < 100 || value > 30 * 60 * 1_000) {
    throw new RangeError("invalid local FFmpeg render timeout");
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
        // Continue through the bounded executable candidates.
      }
    }
  }
  throw new Error("render tool not found");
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
    throw new Error("unexpected render tool identity");
  }
  return firstLine;
}

function mapRenderProblem(error: unknown, signal: AbortSignal): RenderAdapterProblem {
  if (error instanceof RenderAdapterProblem) {
    return error;
  }
  if (signal.aborted) {
    return new RenderAdapterProblem("render.aborted", true, { cause: error });
  }
  if (error instanceof RenderToolProcessProblem) {
    const code =
      error.reason === "aborted"
        ? "render.aborted"
        : error.reason === "timeout"
          ? "render.timeout"
          : error.reason === "output_limit"
            ? "render.output_limit"
            : "render.failed";
    return new RenderAdapterProblem(code, true, { cause: error });
  }
  return new RenderAdapterProblem("render.failed", true, { cause: error });
}

class RenderToolProcessProblem extends Error {
  constructor(readonly reason: "aborted" | "failed" | "output_limit" | "timeout") {
    super(reason);
    this.name = "RenderToolProcessProblem";
  }
}

interface RenderToolProcessOptions {
  readonly executable: string;
  readonly args: readonly string[];
  readonly environment: NodeJS.ProcessEnv;
  readonly workingDirectory?: string;
  readonly timeoutMs: number;
  readonly outputLimitBytes: number;
  readonly signal: AbortSignal | undefined;
  readonly inheritedFileDescriptor?: number;
}

function runSuccessfulProcess(options: RenderToolProcessOptions): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (options.signal?.aborted === true) {
      rejectPromise(new RenderToolProcessProblem("aborted"));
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
        stdio:
          options.inheritedFileDescriptor === undefined
            ? ["ignore", "pipe", "pipe"]
            : ["ignore", "pipe", "pipe", options.inheritedFileDescriptor],
        windowsHide: true,
      });
    } catch {
      rejectPromise(new RenderToolProcessProblem("failed"));
      return;
    }

    const stdout: Buffer[] = [];
    let outputBytes = 0;
    let interruption: RenderToolProcessProblem | null = null;
    let settled = false;
    let forceKillTimer: NodeJS.Timeout | undefined;
    const terminate = (problem: RenderToolProcessProblem) => {
      if (interruption !== null || settled) {
        return;
      }
      interruption = problem;
      signalOwnedProcess(child, ownsProcessGroup, "SIGTERM");
      forceKillTimer = setTimeout(() => {
        signalOwnedProcess(child, ownsProcessGroup, "SIGKILL");
      }, 250);
      forceKillTimer.unref?.();
    };
    const collectOutput = (chunk: Buffer, retain: boolean) => {
      if (interruption !== null) {
        return;
      }
      outputBytes += chunk.byteLength;
      if (outputBytes > options.outputLimitBytes) {
        terminate(new RenderToolProcessProblem("output_limit"));
        return;
      }
      if (retain) {
        stdout.push(Buffer.from(chunk));
      }
    };
    child.stdout?.on("data", (chunk: Buffer) => collectOutput(chunk, true));
    child.stderr?.on("data", (chunk: Buffer) => collectOutput(chunk, false));
    child.once("error", () => terminate(new RenderToolProcessProblem("failed")));
    child.once("exit", () => {
      if (ownsProcessGroup) {
        signalOwnedProcess(child, true, "SIGKILL");
      }
    });
    const timeout = setTimeout(() => {
      terminate(new RenderToolProcessProblem("timeout"));
    }, options.timeoutMs);
    timeout.unref?.();
    const abort = () => terminate(new RenderToolProcessProblem("aborted"));
    options.signal?.addEventListener("abort", abort, { once: true });
    child.once("close", (exitCode) => {
      settled = true;
      clearTimeout(timeout);
      if (forceKillTimer !== undefined) {
        clearTimeout(forceKillTimer);
      }
      options.signal?.removeEventListener("abort", abort);
      if (interruption !== null) {
        rejectPromise(interruption);
        return;
      }
      if (exitCode !== 0) {
        rejectPromise(new RenderToolProcessProblem("failed"));
        return;
      }
      resolvePromise(Buffer.concat(stdout).toString("utf8"));
    });
  });
}

function signalOwnedProcess(
  child: ChildProcess,
  ownsProcessGroup: boolean,
  signal: NodeJS.Signals,
): void {
  try {
    if (ownsProcessGroup && child.pid !== undefined) {
      process.kill(-child.pid, signal);
    } else {
      child.kill(signal);
    }
  } catch {
    // The owned process may have already closed; close remains authoritative.
  }
}
