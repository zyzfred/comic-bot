import {
  assertNarrationRequest,
  assertNarrationTaskIdentifier,
  NarrationAdapterProblem,
  throwIfNarrationCancelled,
  validateNarrationArtifact,
  type NarrationAdapter,
  type NarrationDownloadedArtifact,
  type NarrationOperationOptions,
  type NarrationSynthesisRequest,
  type NarrationTaskStatus,
  type NarrationTaskSubmission
} from "./narration-adapter";

export interface FakeNarrationTaskFixture {
  taskId: string;
  fileId: string;
  processingQueries: number;
  artifact: NarrationDownloadedArtifact;
  terminalStatus?: "succeeded" | "failed" | "expired";
}

interface ActiveFakeTask extends FakeNarrationTaskFixture {
  remainingProcessingQueries: number;
}

export class FakeAsyncNarrationAdapter implements NarrationAdapter {
  private readonly fixtures: FakeNarrationTaskFixture[];
  private readonly tasks = new Map<string, ActiveFakeTask>();
  private readonly files = new Map<string, ActiveFakeTask>();
  private readonly requests: NarrationSynthesisRequest[] = [];
  private readonly previewArtifact: NarrationDownloadedArtifact | undefined;

  constructor(fixtures: readonly FakeNarrationTaskFixture[]) {
    this.fixtures = fixtures.map((fixture) => ({
      ...fixture,
      artifact: validateNarrationArtifact(fixture.artifact)
    }));
    this.previewArtifact = this.fixtures[0]?.artifact;
  }

  async preview(
    request: NarrationSynthesisRequest,
    options: NarrationOperationOptions = {}
  ): Promise<NarrationDownloadedArtifact> {
    throwIfNarrationCancelled(options.signal);
    assertNarrationRequest(request);
    if (this.previewArtifact === undefined) {
      throw new NarrationAdapterProblem(
        "narration.provider_unavailable",
        true
      );
    }
    return validateNarrationArtifact(
      { ...this.previewArtifact, sentenceTimings: [] },
      { requireSentenceTimings: false }
    );
  }

  async submit(
    request: NarrationSynthesisRequest,
    options: NarrationOperationOptions = {}
  ): Promise<NarrationTaskSubmission> {
    throwIfNarrationCancelled(options.signal);
    assertNarrationRequest(request);
    const fixture = this.fixtures.shift();
    if (fixture === undefined) {
      throw new NarrationAdapterProblem(
        "narration.provider_unavailable",
        true
      );
    }
    assertNarrationTaskIdentifier(fixture.taskId);
    assertNarrationTaskIdentifier(fixture.fileId);
    if (
      !Number.isSafeInteger(fixture.processingQueries) ||
      fixture.processingQueries < 0 ||
      this.tasks.has(fixture.taskId) ||
      this.files.has(fixture.fileId)
    ) {
      throw new NarrationAdapterProblem(
        "narration.provider_result_invalid",
        false
      );
    }
    const task: ActiveFakeTask = {
      ...fixture,
      remainingProcessingQueries: fixture.processingQueries
    };
    this.tasks.set(task.taskId, task);
    this.files.set(task.fileId, task);
    this.requests.push(cloneRequest(request));
    return { taskId: task.taskId };
  }

  submittedRequests(): readonly NarrationSynthesisRequest[] {
    return this.requests.map(cloneRequest);
  }

  async query(
    taskId: string,
    options: NarrationOperationOptions = {}
  ): Promise<NarrationTaskStatus> {
    throwIfNarrationCancelled(options.signal);
    assertNarrationTaskIdentifier(taskId);
    const task = this.tasks.get(taskId);
    if (task === undefined) {
      throw new NarrationAdapterProblem(
        "narration.provider_result_invalid",
        false
      );
    }
    if (task.remainingProcessingQueries > 0) {
      task.remainingProcessingQueries -= 1;
      return { taskId, status: "processing" };
    }
    const terminalStatus = task.terminalStatus ?? "succeeded";
    return terminalStatus === "succeeded"
      ? { taskId, status: terminalStatus, fileId: task.fileId }
      : { taskId, status: terminalStatus, retryable: true };
  }

  async download(
    fileId: string,
    options: NarrationOperationOptions = {}
  ): Promise<NarrationDownloadedArtifact> {
    throwIfNarrationCancelled(options.signal);
    assertNarrationTaskIdentifier(fileId);
    const task = this.files.get(fileId);
    if (task === undefined) {
      throw new NarrationAdapterProblem(
        "narration.provider_result_invalid",
        false
      );
    }
    return validateNarrationArtifact(task.artifact);
  }
}

function cloneRequest(
  request: NarrationSynthesisRequest
): NarrationSynthesisRequest {
  return {
    ...request,
    pausesSeconds: { ...request.pausesSeconds },
    ...(request.pronunciationDictionary === undefined
      ? {}
      : {
          pronunciationDictionary: request.pronunciationDictionary.map(
            ({ term, pronunciation }) => ({ term, pronunciation })
          )
        }),
    audio: { ...request.audio }
  };
}
