import { spawn, type ChildProcess } from "node:child_process";
import { constants as fileSystemConstants } from "node:fs";
import { access, mkdtemp, open, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { executableSearchDirectories } from "../node/executable-search-paths";
import { readBoundedRegularFileBytes } from "../node/bounded-regular-file";
import {
  NarrationRetimeAdapterProblem,
  type NarrationRetimeAdapter,
  type NarrationRetimeArtifact,
  type NarrationRetimeRequest,
} from "./narration-retime-adapter";

const maximumNarrationAudioBytes = 64 * 1024 * 1024;
const processOutputLimitBytes = 64 * 1024;
const defaultPreflightTimeoutMs = 3_000;
const defaultOperationTimeoutMs = 5 * 60 * 1_000;

interface LocalNarrationRetimeTools {
  ffmpegPath: string;
  ffprobePath: string;
}

export interface LocalNarrationRetimeDiscoveryOptions {
  environment?: NodeJS.ProcessEnv;
  searchDirectories?: readonly string[];
  workingDirectory?: string;
  preflightTimeoutMs?: number;
  operationTimeoutMs?: number;
  signal?: AbortSignal;
}

export class LocalNarrationRetimeAdapter implements NarrationRetimeAdapter {
  readonly #tools: LocalNarrationRetimeTools;
  readonly #environment: NodeJS.ProcessEnv;
  readonly #workingDirectory: string;
  readonly #timeoutMs: number;
  readonly #externalSignal: AbortSignal | undefined;
  readonly #lifetimeController = new AbortController();

  private constructor(options: {
    tools: LocalNarrationRetimeTools;
    environment: NodeJS.ProcessEnv;
    workingDirectory: string;
    timeoutMs: number;
    signal?: AbortSignal;
  }) {
    this.#tools = options.tools;
    this.#environment = options.environment;
    this.#workingDirectory = options.workingDirectory;
    this.#timeoutMs = options.timeoutMs;
    this.#externalSignal = options.signal;
  }

  static async discover(
    options: LocalNarrationRetimeDiscoveryOptions = {},
  ): Promise<LocalNarrationRetimeAdapter> {
    const environment = minimumToolEnvironment(options.environment ?? process.env);
    const workingDirectory = options.workingDirectory ?? process.cwd();
    const directories = executableSearchDirectories(
      environment.PATH ?? "",
      options.searchDirectories,
    );
    const preflightTimeoutMs = normalizeTimeout(
      options.preflightTimeoutMs,
      defaultPreflightTimeoutMs,
    );
    try {
      const [ffmpegPath, ffprobePath] = await Promise.all([
        discoverExecutable("ffmpeg", directories),
        discoverExecutable("ffprobe", directories),
      ]);
      await Promise.all([
        preflightTool(
          ffmpegPath,
          "ffmpeg version ",
          environment,
          workingDirectory,
          preflightTimeoutMs,
          options.signal,
        ),
        preflightTool(
          ffprobePath,
          "ffprobe version ",
          environment,
          workingDirectory,
          preflightTimeoutMs,
          options.signal,
        ),
      ]);
      return new LocalNarrationRetimeAdapter({
        tools: { ffmpegPath, ffprobePath },
        environment,
        workingDirectory,
        timeoutMs: normalizeTimeout(
          options.operationTimeoutMs,
          defaultOperationTimeoutMs,
        ),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
    } catch (error) {
      throw new NarrationRetimeAdapterProblem(
        "narration.retime_tools_missing",
        false,
        { cause: error },
      );
    }
  }

  cancel(): void {
    this.#lifetimeController.abort();
  }

  async retime(
    request: Readonly<NarrationRetimeRequest>,
    options: { signal: AbortSignal },
  ): Promise<NarrationRetimeArtifact> {
    const signal = AbortSignal.any([
      this.#lifetimeController.signal,
      options.signal,
      ...(this.#externalSignal === undefined ? [] : [this.#externalSignal]),
    ]);
    const stagePath = await mkdtemp(
      join(tmpdir(), "static-comic-narration-retime-"),
    );
    try {
      signal.throwIfAborted();
      if (
        request.audioBytes.byteLength === 0 ||
        request.audioBytes.byteLength > maximumNarrationAudioBytes
      ) {
        throw new TypeError("Invalid narration retime input.");
      }
      const inputPath = join(stagePath, `input.${request.format}`);
      const outputPath = join(stagePath, `output.${request.format}`);
      await writeExclusive(inputPath, request.audioBytes);
      await runSuccessfulProcess({
        executable: this.#tools.ffmpegPath,
        args: narrationRetimeFfmpegArguments(request, inputPath, outputPath),
        environment: this.#environment,
        workingDirectory: stagePath,
        timeoutMs: this.#timeoutMs,
        signal,
      });
      const audioBytes = await readBoundedRegularFileBytes(
        outputPath,
        maximumNarrationAudioBytes,
        { requireSingleLink: true, signal },
      );
      assertAudioSignature(audioBytes, request.mediaType);
      const metadata = await probeAudio(
        this.#tools.ffprobePath,
        outputPath,
        this.#environment,
        this.#workingDirectory,
        this.#timeoutMs,
        signal,
      );
      if (
        metadata.sampleRateHz !== request.sampleRateHz ||
        metadata.channels !== request.channels
      ) {
        throw new TypeError("Retimed narration metadata changed.");
      }
      return {
        audioBytes: Uint8Array.from(audioBytes),
        mediaType: request.mediaType,
        durationMilliseconds: metadata.durationMilliseconds,
        sampleRateHz: metadata.sampleRateHz,
        channels: metadata.channels,
      };
    } catch (error) {
      if (error instanceof NarrationRetimeAdapterProblem) {
        throw error;
      }
      throw new NarrationRetimeAdapterProblem(
        "narration.retime_failed",
        true,
        { cause: error },
      );
    } finally {
      await rm(stagePath, { recursive: true, force: true });
    }
  }
}

export function narrationRetimeFfmpegArguments(
  request: Readonly<NarrationRetimeRequest>,
  inputPath: string,
  outputPath: string,
): string[] {
  if (
    !Number.isFinite(request.speedRatio) ||
    request.speedRatio < 0.75 ||
    request.speedRatio > 1.25 ||
    !Number.isSafeInteger(request.sampleRateHz) ||
    (request.channels !== 1 && request.channels !== 2) ||
    !Number.isSafeInteger(request.bitrateBitsPerSecond) ||
    request.bitrateBitsPerSecond <= 0
  ) {
    throw new RangeError("Invalid narration retime request.");
  }
  const codecArguments =
    request.format === "mp3" && request.mediaType === "audio/mpeg"
      ? ["-codec:a", "libmp3lame", "-b:a", String(request.bitrateBitsPerSecond)]
      : request.format === "wav" && request.mediaType === "audio/wav"
        ? ["-codec:a", "pcm_s16le"]
        : request.format === "flac" && request.mediaType === "audio/flac"
          ? ["-codec:a", "flac"]
          : null;
  if (codecArguments === null) {
    throw new TypeError("Narration media type does not match its format.");
  }
  return [
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    inputPath,
    "-map",
    "0:a:0",
    "-vn",
    "-map_metadata",
    "-1",
    "-map_chapters",
    "-1",
    "-filter:a",
    `atempo=${String(request.speedRatio)}`,
    ...codecArguments,
    "-ar",
    String(request.sampleRateHz),
    "-ac",
    String(request.channels),
    "-n",
    outputPath,
  ];
}

async function probeAudio(
  ffprobePath: string,
  inputPath: string,
  environment: NodeJS.ProcessEnv,
  workingDirectory: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<{
  durationMilliseconds: number;
  sampleRateHz: number;
  channels: 1 | 2;
}> {
  const output = await runSuccessfulProcess({
    executable: ffprobePath,
    args: [
      "-v",
      "error",
      "-select_streams",
      "a:0",
      "-show_entries",
      "stream=sample_rate,channels,duration:format=duration",
      "-of",
      "json",
      inputPath,
    ],
    environment,
    workingDirectory,
    timeoutMs,
    signal,
  });
  const value = JSON.parse(output) as {
    streams?: Array<{ sample_rate?: string; channels?: number; duration?: string }>;
    format?: { duration?: string };
  };
  const stream = value.streams?.[0];
  const durationSeconds = Number(stream?.duration ?? value.format?.duration);
  const sampleRateHz = Number(stream?.sample_rate);
  const channels = stream?.channels;
  const durationMilliseconds = Math.round(durationSeconds * 1_000);
  if (
    !Number.isSafeInteger(durationMilliseconds) ||
    durationMilliseconds <= 0 ||
    !Number.isSafeInteger(sampleRateHz) ||
    (channels !== 1 && channels !== 2)
  ) {
    throw new TypeError("Invalid retimed narration metadata.");
  }
  return { durationMilliseconds, sampleRateHz, channels };
}

function assertAudioSignature(
  bytes: Buffer,
  mediaType: NarrationRetimeRequest["mediaType"],
): void {
  const valid =
    mediaType === "audio/mpeg"
      ? bytes.subarray(0, 3).toString("ascii") === "ID3" ||
        (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)
      : mediaType === "audio/wav"
        ? bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
          bytes.subarray(8, 12).toString("ascii") === "WAVE"
        : bytes.subarray(0, 4).toString("ascii") === "fLaC";
  if (!valid) {
    throw new TypeError("Invalid retimed narration audio signature.");
  }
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

async function discoverExecutable(
  name: "ffmpeg" | "ffprobe",
  directories: readonly string[],
): Promise<string> {
  for (const directory of directories) {
    try {
      const path = await realpath(join(directory, name));
      const metadata = await stat(path);
      if (metadata.isFile()) {
        await access(path, fileSystemConstants.X_OK);
        return path;
      }
    } catch {
      // Continue through the bounded executable candidates.
    }
  }
  throw new Error(`${name} not found`);
}

async function preflightTool(
  executable: string,
  prefix: string,
  environment: NodeJS.ProcessEnv,
  workingDirectory: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  const output = await runSuccessfulProcess({
    executable,
    args: ["-version"],
    environment,
    workingDirectory,
    timeoutMs,
    signal,
  });
  if (!(output.split(/\r?\n/u, 1)[0] ?? "").startsWith(prefix)) {
    throw new Error("Unexpected audio tool identity.");
  }
}

function runSuccessfulProcess(options: {
  executable: string;
  args: readonly string[];
  environment: NodeJS.ProcessEnv;
  workingDirectory: string;
  timeoutMs: number;
  signal: AbortSignal | undefined;
}): Promise<string> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted === true) {
      reject(options.signal.reason);
      return;
    }
    let child: ChildProcess;
    try {
      child = spawn(options.executable, [...options.args], {
        cwd: options.workingDirectory,
        env: options.environment,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      reject(error);
      return;
    }
    const stdout: Buffer[] = [];
    let outputBytes = 0;
    let settled = false;
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abort);
      if (error === undefined) {
        resolve(Buffer.concat(stdout).toString("utf8"));
      } else {
        reject(error);
      }
    };
    const collect = (chunk: Buffer, retain: boolean) => {
      outputBytes += chunk.byteLength;
      if (outputBytes > processOutputLimitBytes) {
        child.kill("SIGKILL");
        finish(new Error("Audio tool output limit exceeded."));
      } else if (retain) {
        stdout.push(Buffer.from(chunk));
      }
    };
    child.stdout?.on("data", (chunk: Buffer) => collect(chunk, true));
    child.stderr?.on("data", (chunk: Buffer) => collect(chunk, false));
    child.once("error", finish);
    child.once("close", (code) =>
      finish(code === 0 ? undefined : new Error("Audio tool failed.")),
    );
    const abort = () => {
      child.kill("SIGKILL");
      finish(options.signal?.reason ?? new Error("Audio tool aborted."));
    };
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new Error("Audio tool timed out."));
    }, options.timeoutMs);
    timeout.unref?.();
    options.signal?.addEventListener("abort", abort, { once: true });
  });
}

function normalizeTimeout(value: number | undefined, fallback: number): number {
  const timeout = value ?? fallback;
  if (!Number.isSafeInteger(timeout) || timeout < 100 || timeout > 30 * 60_000) {
    throw new RangeError("Invalid narration retime timeout.");
  }
  return timeout;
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
