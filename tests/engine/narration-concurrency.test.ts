import { expect, test, vi } from "vitest";

import { NarrationCoordinator } from "../../src/engine/narration-coordinator";
import { NarrationAdapterProblem } from "../../src/narration/narration-adapter";
import type {
  NarrationAdapter,
  NarrationDownloadedArtifact,
  NarrationOperationOptions,
} from "../../src/narration/narration-adapter";
import type { ProjectStore } from "../../src/project-store/project-store";
import type { NarrationGenerationCheckpoint } from "../../src/shared/narration-production-contract";

test("resume classifies ten thousand interrupted submissions with two bounded project-store mutations", async () => {
  const sourceIds = Array.from(
    { length: 10_000 },
    (_, index) => `source_submitting_${index + 1}`,
  );
  const markInterruptedNarrationSubmissions = vi.fn(
    async (
      _sourceIds: readonly string[],
      _problem: { code: string; retryable: boolean },
    ): Promise<void> => undefined,
  );
  const markNarrationFailed = vi.fn(async () => {
    throw new Error("resume must not rewrite the DAG once per source");
  });
  const projectStore = {
    inspectResumableNarrationTasks: vi.fn(async () =>
      sourceIds.map((sourceId, index) => ({
        sourceId,
        checkpoint:
          index % 2 === 0
            ? submittingCheckpoint(
                `narration_generation_submitting_${index + 1}`,
              )
            : null,
      })),
    ),
    markInterruptedNarrationSubmissions,
    markNarrationFailed,
  } as unknown as ProjectStore;
  const coordinator = new NarrationCoordinator(projectStore, {
    adapter: new BlockingResumeNarrationAdapter(),
  });

  await coordinator.resume();

  expect(markInterruptedNarrationSubmissions).toHaveBeenCalledTimes(2);
  const [uncertainSourceIds, uncertainProblem] =
    markInterruptedNarrationSubmissions.mock.calls[0]!;
  expect(uncertainSourceIds).toEqual(
    sourceIds.filter((_, index) => index % 2 === 0),
  );
  expect(uncertainProblem).toEqual({
    code: "narration.submission_uncertain",
    retryable: false,
  });
  const [missingCheckpointSourceIds, missingCheckpointProblem] =
    markInterruptedNarrationSubmissions.mock.calls[1]!;
  expect(missingCheckpointSourceIds).toEqual(
    sourceIds.filter((_, index) => index % 2 === 1),
  );
  expect(missingCheckpointProblem).toEqual({
    code: "narration.checkpoint_invalid",
    retryable: false,
  });
  expect(markNarrationFailed).not.toHaveBeenCalled();
});

test("resumed formal narration honors the one global TTS slot and queued work is cancellable", async () => {
  const sourceIds = Array.from(
    { length: 10_000 },
    (_, index) => `source_${index + 1}`,
  );
  const statuses = new Map(sourceIds.map((sourceId) => [sourceId, "running"]));
  const checkpoints = new Map(
    sourceIds.map((sourceId, index) => [
      sourceId,
      checkpoint(`narration_generation_${index + 1}`, `task_${index + 1}`),
    ]),
  );
  const markNarrationCancelled = vi.fn(async (sourceId: string) => {
    statuses.set(sourceId, "cancelled");
  });
  const inspectResumableNarrationTasks = vi.fn(async () =>
    sourceIds.map((sourceId) => ({
      sourceId,
      checkpoint: checkpoints.get(sourceId)!,
    })),
  );
  const projectStore = {
    inspect: () => ({
      manifest: {
        sources: sourceIds.map((id) => ({ id })),
      },
    }),
    inspectNarrationState: async (sourceId: string) => ({
      synthesis: { status: statuses.get(sourceId) },
      lock: null,
      checkpoint: checkpoints.get(sourceId),
      master: null,
    }),
    prepareNarrationInput: async () => ({
      sourceSha256: "a".repeat(64),
      analysisSha256: "b".repeat(64),
      spokenTextSha256: "c".repeat(64),
    }),
    inspectResumableNarrationTasks,
    markNarrationCancelled,
    markNarrationFailed: vi.fn(async (sourceId: string) => {
      statuses.set(sourceId, "failed");
    }),
  } as unknown as ProjectStore;
  const adapter = new BlockingResumeNarrationAdapter();
  const coordinator = new NarrationCoordinator(projectStore, {
    adapter,
    pollIntervalMs: 1,
  });

  await coordinator.resume();
  await vi.waitFor(() => expect(adapter.queries).toHaveLength(1));
  expect(inspectResumableNarrationTasks).toHaveBeenCalledOnce();
  expect(adapter.peakActive).toBe(1);

  await coordinator.cancel("source_3");
  expect(adapter.queries).toHaveLength(1);
  expect(markNarrationCancelled).toHaveBeenCalledWith("source_3", {
    code: "narration.request_cancelled",
    retryable: true,
  });

  await coordinator.stop();
  expect(adapter.queries).toEqual(["task_1"]);
  expect(adapter.active).toBe(0);
  expect(adapter.peakActive).toBe(1);
});

test("a source-scoped resume ignores an unrelated invalid narration checkpoint", async () => {
  const sourceId = "source_resume_only";
  const inspectResumableNarrationTasks = vi.fn(
    async (requestedSourceIds?: readonly string[]) => {
      if (
        requestedSourceIds?.length !== 1 ||
        requestedSourceIds[0] !== sourceId
      ) {
        throw new Error("The unrelated narration checkpoint is invalid.");
      }
      return [
        {
          sourceId,
          checkpoint: checkpoint("narration_resume_only", "task_resume_only"),
        },
      ];
    },
  );
  const projectStore = {
    inspectResumableNarrationTasks,
    prepareNarrationInput: vi.fn(async () => ({
      sourceSha256: "a".repeat(64),
      analysisSha256: "b".repeat(64),
      spokenTextSha256: "c".repeat(64),
    })),
    markNarrationFailed: vi.fn(async () => undefined),
  } as unknown as ProjectStore;
  const adapter = new BlockingResumeNarrationAdapter();
  const coordinator = new NarrationCoordinator(projectStore, {
    adapter,
    pollIntervalMs: 1,
  });

  await coordinator.resume([sourceId]);

  await vi.waitFor(() => expect(adapter.queries).toEqual(["task_resume_only"]));
  expect(inspectResumableNarrationTasks).toHaveBeenCalledWith([sourceId]);
  await coordinator.stop();
});

class BlockingResumeNarrationAdapter implements NarrationAdapter {
  readonly queries: string[] = [];
  active = 0;
  peakActive = 0;

  async preview(): Promise<NarrationDownloadedArtifact> {
    throw new Error("preview is unused");
  }

  async submit(): Promise<never> {
    throw new Error("persisted tasks must not be submitted again");
  }

  async query(
    taskId: string,
    options: NarrationOperationOptions = {},
  ): Promise<never> {
    const signal = options.signal;
    if (signal === undefined) {
      throw new Error("resumed query must be cancellable");
    }
    this.queries.push(taskId);
    this.active += 1;
    this.peakActive = Math.max(this.peakActive, this.active);
    return new Promise<never>((_resolve, reject) => {
      const abort = () => {
        signal.removeEventListener("abort", abort);
        this.active -= 1;
        reject(
          new NarrationAdapterProblem("narration.request_cancelled", true),
        );
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) {
        abort();
      }
    });
  }

  async download(): Promise<never> {
    throw new Error("download is unused while queries are blocked");
  }
}

function submittingCheckpoint(
  generationId: string,
): NarrationGenerationCheckpoint {
  const { providerTaskId: _providerTaskId, ...base } = checkpoint(
    generationId,
    "temporary_task_id",
  );
  return {
    ...base,
    phase: "submitting",
  };
}

function checkpoint(
  generationId: string,
  providerTaskId: string,
): NarrationGenerationCheckpoint {
  return {
    schemaVersion: 1,
    generationId,
    phase: "polling",
    sourceSha256: "a".repeat(64),
    analysisSha256: "b".repeat(64),
    spokenTextSha256: "c".repeat(64),
    configurationSha256: "d".repeat(64),
    providerTaskId,
    settings: {
      provider: "minimax",
      model: "speech-2.8-hd",
      voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" },
      preferredCharactersPerMinute: 320,
      charactersPerMinute: 320,
      pausesSeconds: {
        intraSentence: 0.1,
        interSentence: 0.1,
        paragraph: 0.1,
      },
      audio: {
        format: "mp3",
        mediaType: "audio/mpeg",
        sampleRateHz: 32_000,
        bitrateBitsPerSecond: 128_000,
        channels: 1,
      },
    },
  };
}
