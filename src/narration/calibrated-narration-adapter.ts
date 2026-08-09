import {
  NarrationAdapterProblem,
  isStagingNarrationAdapter,
  throwIfNarrationCancelled,
  type NarrationAdapter,
  type NarrationDownloadedArtifact,
  type NarrationOperationOptions,
  type NarrationStagedDownloadedArtifact,
  type NarrationSynthesisRequest,
  type NarrationTaskStatus,
  type NarrationTaskSubmission,
  type NarrationVoiceCatalogAdapter,
  type NarrationVoiceCatalogItem,
} from "./narration-adapter";
import { countNarrationCharacters } from "../shared/narration-policy";

export interface ProviderSpeedCalibrationRequest {
  model: string;
  voiceId: string;
  charactersPerMinute: number;
}

export type ProviderSpeedResolver = (
  request: ProviderSpeedCalibrationRequest,
) => Promise<number | null>;

export type CalibratedNarrationAdapterFactory = (
  resolveProviderSpeed: ProviderSpeedResolver,
) => NarrationAdapter & NarrationVoiceCatalogAdapter;

interface CalibrationTask {
  controller: AbortController;
  promise: Promise<void>;
  consumers: number;
}

const calibrationSampleCharacters = 200;
const minimumMeasuredCharactersPerMinute = 30;
const maximumMeasuredCharactersPerMinute = 2_000;

/**
 * Measures each model/voice at provider speed 1 before converting the
 * product's Chinese-characters-per-minute setting into provider speed.
 * The cache deliberately contains measurements, never credentials.
 */
export class CalibratedNarrationAdapter
  implements NarrationAdapter, NarrationVoiceCatalogAdapter
{
  private readonly delegate: NarrationAdapter & NarrationVoiceCatalogAdapter;
  private readonly baselines = new Map<string, number>();
  private readonly calibrationTasks = new Map<string, CalibrationTask>();
  private readonly bootstrapping = new Set<string>();

  constructor(createDelegate: CalibratedNarrationAdapterFactory) {
    this.delegate = createDelegate((request) =>
      this.resolveProviderSpeed(request),
    );
  }

  async listVoices(
    options: NarrationOperationOptions = {},
  ): Promise<readonly NarrationVoiceCatalogItem[]> {
    throwIfNarrationCancelled(options.signal);
    return this.delegate.listVoices(options);
  }

  async preview(
    request: NarrationSynthesisRequest,
    options: NarrationOperationOptions = {},
  ): Promise<NarrationDownloadedArtifact> {
    await this.ensureCalibration(request, options);
    return this.delegate.preview(request, options);
  }

  async submit(
    request: NarrationSynthesisRequest,
    options: NarrationOperationOptions = {},
  ): Promise<NarrationTaskSubmission> {
    await this.ensureCalibration(request, options);
    return this.delegate.submit(request, options);
  }

  query(
    taskId: string,
    options: NarrationOperationOptions = {},
  ): Promise<NarrationTaskStatus> {
    return this.delegate.query(taskId, options);
  }

  download(
    fileId: string,
    options: NarrationOperationOptions = {},
  ): Promise<NarrationDownloadedArtifact> {
    return this.delegate.download(fileId, options);
  }

  downloadStaged(
    fileId: string,
    options: NarrationOperationOptions = {},
  ): Promise<NarrationStagedDownloadedArtifact> {
    if (!isStagingNarrationAdapter(this.delegate)) {
      return Promise.reject(
        new NarrationAdapterProblem("narration.provider_unavailable", true),
      );
    }
    return this.delegate.downloadStaged(fileId, options);
  }

  releaseStagedArtifact(token: string): void | Promise<void> {
    if (isStagingNarrationAdapter(this.delegate)) {
      return this.delegate.releaseStagedArtifact(token);
    }
  }

  private async ensureCalibration(
    request: NarrationSynthesisRequest,
    options: NarrationOperationOptions,
  ): Promise<void> {
    throwIfNarrationCancelled(options.signal);
    const key = calibrationKey(request.model, request.voiceId);
    if (this.baselines.has(key)) {
      return;
    }
    const task =
      this.calibrationTasks.get(key) ??
      this.startCalibration(key, request);
    task.consumers += 1;
    try {
      await waitForCalibration(task.promise, options.signal);
      throwIfNarrationCancelled(options.signal);
    } finally {
      task.consumers -= 1;
      if (
        task.consumers === 0 &&
        this.calibrationTasks.get(key) === task &&
        !this.baselines.has(key)
      ) {
        this.calibrationTasks.delete(key);
        task.controller.abort();
      }
    }
  }

  private startCalibration(
    key: string,
    request: NarrationSynthesisRequest,
  ): CalibrationTask {
    const controller = new AbortController();
    const task = {
      controller,
      consumers: 0,
      promise: Promise.resolve(),
    } satisfies CalibrationTask;
    task.promise = this.measureBaseline(key, request, {
      signal: controller.signal,
    }).finally(() => {
      if (this.calibrationTasks.get(key) === task) {
        this.calibrationTasks.delete(key);
      }
    });
    this.calibrationTasks.set(key, task);
    return task;
  }

  private async measureBaseline(
    key: string,
    request: NarrationSynthesisRequest,
    options: NarrationOperationOptions,
  ): Promise<void> {
    const sampleText = calibrationText(request.text);
    const characterCount = countNarrationCharacters(sampleText);
    if (characterCount === 0) {
      throw calibrationProblem();
    }
    this.bootstrapping.add(key);
    let artifact: NarrationDownloadedArtifact;
    try {
      artifact = await this.delegate.preview(
        {
          ...request,
          text: sampleText,
          charactersPerMinute: 320,
          pausesSeconds: {
            intraSentence: 0,
            interSentence: 0,
            paragraph: 0,
          },
        },
        options,
      );
    } finally {
      this.bootstrapping.delete(key);
    }
    throwIfNarrationCancelled(options.signal);
    const measuredCharactersPerMinute =
      (characterCount / artifact.durationMilliseconds) * 60_000;
    if (
      !Number.isFinite(measuredCharactersPerMinute) ||
      measuredCharactersPerMinute < minimumMeasuredCharactersPerMinute ||
      measuredCharactersPerMinute > maximumMeasuredCharactersPerMinute
    ) {
      throw calibrationProblem();
    }
    this.baselines.set(key, measuredCharactersPerMinute);
  }

  private async resolveProviderSpeed(
    request: ProviderSpeedCalibrationRequest,
  ): Promise<number | null> {
    const key = calibrationKey(request.model, request.voiceId);
    if (this.bootstrapping.has(key)) {
      return 1;
    }
    const baseline = this.baselines.get(key);
    if (baseline === undefined) {
      return null;
    }
    const speed = request.charactersPerMinute / baseline;
    return Number.isFinite(speed) && speed >= 0.5 && speed <= 2
      ? speed
      : null;
  }
}

function calibrationText(text: string): string {
  const characters: string[] = [];
  for (const character of text) {
    if (/^[\p{L}\p{N}]$/u.test(character)) {
      characters.push(character);
      if (characters.length === calibrationSampleCharacters) {
        break;
      }
    }
  }
  return characters.join("");
}

function calibrationKey(model: string, voiceId: string): string {
  return `${model}\u0000${voiceId}`;
}

function calibrationProblem(): NarrationAdapterProblem {
  return new NarrationAdapterProblem(
    "narration.calibration_unavailable",
    false,
  );
}

function waitForCalibration(
  promise: Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  throwIfNarrationCancelled(signal);
  if (signal === undefined) {
    return promise;
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (operation: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      signal.removeEventListener("abort", abort);
      operation();
    };
    const abort = (): void => {
      finish(() =>
        reject(
          new NarrationAdapterProblem("narration.request_cancelled", true),
        ),
      );
    };
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      () => finish(resolve),
      (error: unknown) => finish(() => reject(error)),
    );
    if (signal.aborted) {
      abort();
    }
  });
}
