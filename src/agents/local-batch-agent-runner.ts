import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  opendir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

import {
  BoundedRegularFileProblem,
  type BoundedRegularFileIdentity,
  readBoundedRegularFileBytes,
  readBoundedRegularFileBytesWithIdentity,
  sameBoundedRegularFileIdentity,
} from "../node/bounded-regular-file";
import { hashProjectSkillPackage as hashCanonicalAgentSkillPackage } from "../project-store/project-skill-package";
import type { CliInstallationCapability } from "./cli-installation-store";
import type { AgentSkillBinding } from "../shared/agent-profile-contract";
import { AGENT_SKILL_PACKAGE_LIMITS } from "../shared/agent-skill-contract";
import type {
  BatchAgentResolveRequest,
  BatchAgentProjectIdentity,
  BatchAgentRunRequest,
  BatchAgentRunResult,
  BatchAgentRunner,
  BatchAgentRuntimeIdentity,
} from "./batch-agent-runner";
import { isBatchAgentTaskContext } from "./batch-agent-runner";
import {
  buildBatchAgentPrompt,
  serializeBatchAgentTask,
} from "./batch-agent-task";
import {
  BatchProviderAdapterProblem,
  compileBatchProviderOutputSchema,
  createBatchProviderAdapter,
  type BatchProviderFailureDiagnosticStage,
  type BatchProviderFailureClass,
  type BatchProviderModel,
  type BatchProviderProtocol,
  type BatchProviderTerminalState,
} from "./batch-provider-adapters";
import { StreamingRedactor } from "./streaming-redactor";

const defaultLimits = {
  maximumStdoutBytes: 16 * 1024 * 1024,
  maximumJsonlLineBytes: 1024 * 1024,
  maximumJsonlRecords: 100_000,
  maximumStderrBytes: 1024 * 1024,
  maximumResultBytes: 8 * 1024 * 1024,
  maximumSchemaBytes: 8 * 1024 * 1024,
  maximumTaskBytes: 16 * 1024 * 1024,
  processGroupSettleTimeoutMs: 1_500,
  killGracePeriodMs: 100,
} as const;
const maximumStagedSkillEntries = 4_096;
const maximumStagedSkillBytes = 64 * 1024 * 1024;
const maximumStagedSkillFileBytes = 16 * 1024 * 1024;
const authoritativeResultProbeIntervalMs = 50;
const authoritativeResultStabilityMs = 250;
const skillIdPattern = /^(?=.{1,128}$)[A-Za-z0-9][A-Za-z0-9_-]*$/u;
const agentRunIdPattern = /^agent_run_[A-Za-z0-9_-]{1,150}$/u;

export interface LocalBatchAgentRuntime {
  identity: BatchAgentRuntimeIdentity;
  protocol: BatchProviderProtocol;
  executablePath: string;
  executableArguments?: readonly string[];
  capabilities: readonly CliInstallationCapability[];
  model: BatchProviderModel;
  promptTemplate: string;
  outputSchemaPath: string;
  skillDirectories?: readonly string[];
  skillBindings?: readonly AgentSkillBinding[];
  filesystem?: "read_only" | "stage_workspace_write";
  environment: Readonly<Record<string, string>>;
  secretValues: readonly string[];
  timeoutMs: number;
}

export interface LocalBatchAgentRuntimeResolver {
  resolve(request: BatchAgentResolveRequest): Promise<LocalBatchAgentRuntime>;
}

export type LocalBatchAgentRunnerLimits = {
  -readonly [Name in keyof typeof defaultLimits]: number;
};

export interface LocalBatchAgentDiagnostics {
  report(diagnostic: LocalBatchAgentFailureDiagnostic): void;
  flush(): Promise<void>;
}

export interface LocalBatchAgentRunnerOptions {
  diagnostics?: LocalBatchAgentDiagnostics;
  limits?: Partial<LocalBatchAgentRunnerLimits>;
}

export type LocalBatchAgentProtocolStage = BatchProviderFailureDiagnosticStage;

export type LocalBatchAgentExitSignal =
  "none" | "SIGINT" | "SIGTERM" | "SIGKILL" | "other";

export interface LocalBatchAgentFailureDiagnostic {
  schemaVersion: 1;
  runId: string;
  exitCode: number | null;
  signal: LocalBatchAgentExitSignal;
  protocolStage: LocalBatchAgentProtocolStage;
  failureClass: BatchProviderFailureClass;
}

export type LocalBatchAgentProblemCode =
  | "agent.cli_production_unavailable"
  | "agent.batch_configuration_invalid"
  | "agent.batch_run_conflict"
  | "agent.batch_spawn_failed"
  | "agent.batch_stream_invalid"
  | "agent.batch_output_limit"
  | "agent.batch_timed_out"
  | "agent.batch_cancelled"
  | "agent.batch_authentication_required"
  | "agent.batch_process_failed"
  | "agent.batch_result_invalid"
  | "agent.batch_secret_detected";

export class LocalBatchAgentProblem extends Error {
  constructor(
    readonly code: LocalBatchAgentProblemCode,
    readonly retryable: boolean,
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = "LocalBatchAgentProblem";
  }
}

interface ActiveRun {
  cancelRequested: boolean;
  interrupt?: () => void;
  settled: Promise<void>;
  markSettled: () => void;
}

interface BatchProcessOptions {
  executable: string;
  args: readonly string[];
  cwd: string;
  environment: NodeJS.ProcessEnv;
  timeoutMs: number;
  secrets: readonly string[];
  limits: LocalBatchAgentRunnerLimits;
  acceptRecord: (record: unknown) => void;
  terminalStateProbe?: (() => Promise<BatchProviderTerminalState>) | undefined;
}

interface BatchProcessOutcome {
  exitCode: number | null;
  exitSignal: NodeJS.Signals | null;
  interruption: LocalBatchAgentProblem | null;
  providerTerminalState: BatchProviderTerminalState;
}

interface BatchProcessController {
  completion: Promise<BatchProcessOutcome>;
  interrupt: (problem: LocalBatchAgentProblem) => void;
}

interface ObservedAuthoritativeResult {
  identity: BoundedRegularFileIdentity;
  text: string;
}

export class LocalBatchAgentRunner implements BatchAgentRunner {
  readonly #activeRuns = new Map<string, ActiveRun>();
  readonly #limits: LocalBatchAgentRunnerLimits;
  readonly #diagnostics: LocalBatchAgentDiagnostics | undefined;

  constructor(
    private readonly runtimeResolver: LocalBatchAgentRuntimeResolver,
    options: LocalBatchAgentRunnerOptions = {},
  ) {
    this.#limits = resolveLimits(options.limits ?? {});
    this.#diagnostics = options.diagnostics;
  }

  async resolve(
    request: BatchAgentResolveRequest,
  ): Promise<BatchAgentRuntimeIdentity> {
    const runtime = await this.#resolveRuntime(request);
    return { ...runtime.identity };
  }

  async run(request: BatchAgentRunRequest): Promise<BatchAgentRunResult> {
    validateRunRequest(request);
    if (this.#activeRuns.has(request.runId)) {
      throw new LocalBatchAgentProblem("agent.batch_run_conflict", false);
    }

    const activeRun = createActiveRun();
    this.#activeRuns.set(request.runId, activeRun);
    let stagePath: string | undefined;
    try {
      assertNotCancelled(activeRun);
      const runtime = await this.#resolveRuntime({
        profileId: request.profileId,
        projectPath: request.projectPath,
        expectedProjectIdentity: request.expectedProjectIdentity,
      });
      if (
        !sameRuntimeIdentity(runtime.identity, request.expectedRuntimeIdentity)
      ) {
        throw new LocalBatchAgentProblem(
          "agent.batch_configuration_invalid",
          false,
        );
      }
      assertNotCancelled(activeRun);

      stagePath = await mkdtemp(join(tmpdir(), "static-comic-batch-agent-"));
      const schemaPath = join(stagePath, "OUTPUT_SCHEMA.json");
      const resultPath = join(stagePath, "RESULT.json");
      const taskPath = join(stagePath, "TASK.json");
      const stagedSkillDirectories = await this.#prepareStage(
        runtime,
        request,
        taskPath,
        schemaPath,
        stagePath,
      );
      const stagedRuntime = await this.#resolveRuntime({
        profileId: request.profileId,
        projectPath: request.projectPath,
        expectedProjectIdentity: request.expectedProjectIdentity,
      });
      if (!sameRuntimePlan(stagedRuntime, runtime)) {
        throw new LocalBatchAgentProblem(
          "agent.batch_configuration_invalid",
          false,
        );
      }
      assertNotCancelled(activeRun);

      const provider = createBatchProviderAdapter({
        protocol: stagedRuntime.protocol,
        executableArguments: stagedRuntime.executableArguments ?? [],
        model: stagedRuntime.model,
        prompt: buildBatchAgentPrompt(
          stagedRuntime.promptTemplate,
          stagedRuntime.skillBindings ?? [],
        ),
        stagePath,
        schemaPath,
        resultPath,
        skillDirectories: stagedSkillDirectories,
        filesystem: stagedRuntime.filesystem ?? "stage_workspace_write",
      });
      const finishProvider = (authoritativeFileText?: string) => {
        let result: BatchAgentRunResult;
        try {
          result = provider.finish(authoritativeFileText);
        } catch (error) {
          if (error instanceof BatchProviderAdapterProblem) {
            throw new LocalBatchAgentProblem(
              "agent.batch_result_invalid",
              false,
              { cause: error },
            );
          }
          throw error;
        }
        assertResultBudget(result, this.#limits.maximumResultBytes);
        assertNoSecret(result, stagedRuntime.secretValues);
        return result;
      };
      const currentProviderTerminalState = (): BatchProviderTerminalState =>
        provider.terminalState;
      let previousResultObservation: ObservedAuthoritativeResult | undefined;
      let previousResultObservedAt = 0;
      let acceptedProviderResult: BatchAgentRunResult | undefined;
      const processController = startBatchProcess({
        executable: stagedRuntime.executablePath,
        args: provider.args,
        cwd: stagePath,
        environment: buildEnvironment(stagedRuntime.environment),
        timeoutMs: stagedRuntime.timeoutMs,
        secrets: stagedRuntime.secretValues,
        limits: this.#limits,
        acceptRecord: (record) => {
          assertNoSecret(record, stagedRuntime.secretValues);
          provider.acceptRecord(record);
        },
        terminalStateProbe:
          stagedRuntime.protocol === "codex"
            ? async () => {
                if (currentProviderTerminalState() === "failed") {
                  return "failed";
                }
                const observation = await this.#observeResult(resultPath);
                if (currentProviderTerminalState() === "failed") {
                  return "failed";
                }
                if (observation === undefined) {
                  previousResultObservation = undefined;
                  previousResultObservedAt = 0;
                  return "pending";
                }
                if (
                  previousResultObservation === undefined ||
                  !sameBoundedRegularFileIdentity(
                    observation.identity,
                    previousResultObservation.identity,
                  ) ||
                  observation.text !== previousResultObservation.text
                ) {
                  previousResultObservation = observation;
                  previousResultObservedAt = Date.now();
                  return "pending";
                }
                if (
                  Date.now() - previousResultObservedAt <
                  authoritativeResultStabilityMs
                ) {
                  return "pending";
                }
                const result = finishProvider(observation.text);
                if (currentProviderTerminalState() === "failed") {
                  return "failed";
                }
                acceptedProviderResult = result;
                return "succeeded";
              }
            : undefined,
      });
      activeRun.interrupt = () => {
        processController.interrupt(
          new LocalBatchAgentProblem("agent.batch_cancelled", false),
        );
      };
      if (activeRun.cancelRequested) {
        activeRun.interrupt();
      }

      const outcome = await processController.completion;
      if (
        outcome.providerTerminalState !== "succeeded" &&
        hasFailedProcessExit(outcome) &&
        provider.failureDiagnosticStage !== undefined &&
        provider.failureDiagnosticClass !== undefined
      ) {
        this.#reportFailureDiagnostic({
          schemaVersion: 1,
          runId: request.runId,
          exitCode: outcome.exitCode,
          signal: normalizeExitSignal(outcome.exitSignal),
          protocolStage: provider.failureDiagnosticStage,
          failureClass: provider.failureDiagnosticClass,
        });
      }
      if (outcome.interruption !== null) {
        throw outcome.interruption;
      }
      if (
        outcome.providerTerminalState === "failed" ||
        (outcome.providerTerminalState === "pending" && outcome.exitCode !== 0)
      ) {
        if (
          stagedRuntime.protocol === "codex" &&
          provider.failureDiagnosticClass === "authentication"
        ) {
          throw new LocalBatchAgentProblem(
            "agent.batch_authentication_required",
            true,
          );
        }
        throw new LocalBatchAgentProblem(
          "agent.batch_process_failed",
          stagedRuntime.protocol === "kimi" && outcome.exitCode === 75,
        );
      }

      let authoritativeFileText: string | undefined;
      if (stagedRuntime.protocol === "codex") {
        if (outcome.providerTerminalState === "succeeded") {
          if (acceptedProviderResult === undefined) {
            throw new LocalBatchAgentProblem(
              "agent.batch_result_invalid",
              false,
            );
          }
          return acceptedProviderResult;
        }
        authoritativeFileText = await this.#readResult(resultPath);
      }
      return finishProvider(authoritativeFileText);
    } finally {
      try {
        if (stagePath !== undefined) {
          await rm(stagePath, { recursive: true, force: true });
        }
      } finally {
        if (this.#activeRuns.get(request.runId) === activeRun) {
          this.#activeRuns.delete(request.runId);
        }
        activeRun.markSettled();
      }
    }
  }

  async cancel(runId: string): Promise<boolean> {
    const activeRun = this.#activeRuns.get(runId);
    if (activeRun === undefined) {
      return false;
    }
    activeRun.cancelRequested = true;
    activeRun.interrupt?.();
    return true;
  }

  async shutdown(): Promise<void> {
    const activeRuns = [...this.#activeRuns.values()];
    for (const activeRun of activeRuns) {
      activeRun.cancelRequested = true;
      activeRun.interrupt?.();
    }
    await Promise.all(activeRuns.map(({ settled }) => settled));
    try {
      await this.#diagnostics?.flush();
    } catch {
      // Bounded diagnostic flushing is best-effort during desktop shutdown.
    }
  }

  #reportFailureDiagnostic(diagnostic: LocalBatchAgentFailureDiagnostic): void {
    try {
      this.#diagnostics?.report(diagnostic);
    } catch {
      // Local diagnostics are best-effort and never replace the production error.
    }
  }

  async #resolveRuntime(
    request: BatchAgentResolveRequest,
  ): Promise<LocalBatchAgentRuntime> {
    let runtime: LocalBatchAgentRuntime;
    try {
      runtime = await this.runtimeResolver.resolve(request);
    } catch (error) {
      if (error instanceof LocalBatchAgentProblem) {
        throw error;
      }
      throw new LocalBatchAgentProblem(
        "agent.batch_configuration_invalid",
        false,
        { cause: error },
      );
    }
    validateRuntime(runtime, request.projectPath);
    await validateResolvedRuntimePaths(runtime, request.projectPath);
    return runtime;
  }

  async #prepareStage(
    runtime: LocalBatchAgentRuntime,
    request: BatchAgentRunRequest,
    taskPath: string,
    schemaPath: string,
    stagePath: string,
  ): Promise<readonly string[]> {
    let schemaBytes: Buffer;
    try {
      schemaBytes = await readBoundedRegularFileBytes(
        runtime.outputSchemaPath,
        this.#limits.maximumSchemaBytes,
      );
    } catch (error) {
      throw new LocalBatchAgentProblem(
        "agent.batch_configuration_invalid",
        false,
        { cause: error },
      );
    }
    try {
      const schemaText = decodeUtf8(schemaBytes);
      const schema = JSON.parse(schemaText) as unknown;
      if (!isRecord(schema)) {
        throw new Error("schema must be an object");
      }
      if (
        createHash("sha256").update(schemaBytes).digest("hex") !==
        request.expectedOutputSchemaSha256
      ) {
        throw new Error("schema hash does not match the execution contract");
      }
      schemaBytes = compileBatchProviderOutputSchema(
        runtime.protocol,
        schema,
        schemaBytes,
        { scriptStructure: request.structure },
      );
      if (schemaBytes.byteLength > this.#limits.maximumSchemaBytes) {
        throw new Error("provider schema exceeds its byte budget");
      }
    } catch (error) {
      throw new LocalBatchAgentProblem(
        "agent.batch_configuration_invalid",
        false,
        { cause: error },
      );
    }

    const taskBytes = Buffer.from(serializeBatchAgentTask(request), "utf8");
    if (taskBytes.byteLength > this.#limits.maximumTaskBytes) {
      throw new LocalBatchAgentProblem("agent.batch_output_limit", false);
    }
    await Promise.all([
      writeFile(schemaPath, schemaBytes, { mode: 0o600, flag: "wx" }),
      writeFile(taskPath, taskBytes, { mode: 0o600, flag: "wx" }),
    ]);
    let stagedSchemaBytes: Buffer;
    try {
      stagedSchemaBytes = await readBoundedRegularFileBytes(
        schemaPath,
        this.#limits.maximumSchemaBytes,
        { requireSingleLink: true },
      );
    } catch (error) {
      throw new LocalBatchAgentProblem(
        "agent.batch_configuration_invalid",
        false,
        { cause: error },
      );
    }
    if (!stagedSchemaBytes.equals(schemaBytes)) {
      throw new LocalBatchAgentProblem(
        "agent.batch_configuration_invalid",
        false,
      );
    }
    return stageSkillDirectories(
      runtime.skillDirectories ?? [],
      runtime.skillBindings ?? [],
      stagePath,
    );
  }

  async #readResult(path: string): Promise<string> {
    try {
      return decodeUtf8(
        await readBoundedRegularFileBytes(
          path,
          this.#limits.maximumResultBytes,
        ),
      );
    } catch (error) {
      if (
        error instanceof BoundedRegularFileProblem &&
        error.reason === "too_large"
      ) {
        throw new LocalBatchAgentProblem("agent.batch_output_limit", false);
      }
      if (error instanceof LocalBatchAgentProblem) {
        throw error;
      }
      throw new LocalBatchAgentProblem("agent.batch_result_invalid", false, {
        cause: error,
      });
    }
  }

  async #observeResult(
    path: string,
  ): Promise<ObservedAuthoritativeResult | undefined> {
    try {
      const observation = await readBoundedRegularFileBytesWithIdentity(
        path,
        this.#limits.maximumResultBytes,
      );
      return {
        identity: observation.identity,
        text: decodeUtf8(observation.bytes),
      };
    } catch (error) {
      if (error instanceof BoundedRegularFileProblem) {
        if (
          error.reason === "missing" ||
          error.reason === "changed" ||
          error.reason === "unavailable"
        ) {
          return undefined;
        }
        if (error.reason === "too_large") {
          throw new LocalBatchAgentProblem("agent.batch_output_limit", false);
        }
      }
      throw new LocalBatchAgentProblem("agent.batch_result_invalid", false, {
        cause: error,
      });
    }
  }
}

function startBatchProcess(
  options: BatchProcessOptions,
): BatchProcessController {
  const ownsProcessGroup = process.platform !== "win32";
  let child: ChildProcess;
  let resolveCompletion!: (outcome: BatchProcessOutcome) => void;
  const completion = new Promise<BatchProcessOutcome>((resolve) => {
    resolveCompletion = resolve;
  });
  let interruption: LocalBatchAgentProblem | null = null;
  let timeout: NodeJS.Timeout | undefined;
  let terminateTimeout: NodeJS.Timeout | undefined;
  let forceKillTimeout: NodeJS.Timeout | undefined;
  let terminalStateProbeTimeout: NodeJS.Timeout | undefined;
  let closed = false;
  let providerTerminalState: BatchProviderTerminalState = "pending";
  let observedExitCode: number | null | undefined;
  let observedExitSignal: NodeJS.Signals | null | undefined;
  const parser = new StrictJsonlParser(
    options.limits.maximumStdoutBytes,
    options.limits.maximumJsonlLineBytes,
    options.limits.maximumJsonlRecords,
    options.acceptRecord,
  );
  const stderrDecoder = new TextDecoder("utf-8");
  const stderrRedactor = new StreamingRedactor(options.secrets);
  let stderrBytes = 0;

  const beginTermination = () => {
    terminateOwnedProcess(child, ownsProcessGroup, "SIGINT");
    terminateTimeout = setTimeout(() => {
      terminateOwnedProcess(child, ownsProcessGroup, "SIGTERM");
      forceKillTimeout = setTimeout(() => {
        terminateOwnedProcess(child, ownsProcessGroup, "SIGKILL");
      }, options.limits.killGracePeriodMs);
    }, options.limits.killGracePeriodMs);
  };

  const interrupt = (problem: LocalBatchAgentProblem) => {
    if (
      interruption !== null ||
      providerTerminalState !== "pending" ||
      closed
    ) {
      return;
    }
    interruption = problem;
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
    beginTermination();
  };

  try {
    child = spawn(options.executable, [...options.args], {
      cwd: options.cwd,
      detached: ownsProcessGroup,
      env: options.environment,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return {
      completion: Promise.resolve({
        exitCode: null,
        exitSignal: null,
        interruption: new LocalBatchAgentProblem(
          "agent.batch_spawn_failed",
          true,
        ),
        providerTerminalState: "pending",
      }),
      interrupt: () => {},
    };
  }

  child.stdout?.on("data", (chunk: Buffer) => {
    if (interruption !== null) {
      return;
    }
    try {
      parser.push(chunk);
    } catch (error) {
      interrupt(mapStreamProblem(error));
    }
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    if (interruption !== null) {
      return;
    }
    stderrBytes += chunk.byteLength;
    if (stderrBytes > options.limits.maximumStderrBytes) {
      interrupt(new LocalBatchAgentProblem("agent.batch_output_limit", false));
      return;
    }
    // Provider diagnostics never cross this adapter. Streaming redaction still
    // ensures a future bounded diagnostic sink cannot expose split secrets.
    stderrRedactor.push(stderrDecoder.decode(chunk, { stream: true }));
  });
  child.once("error", () => {
    interrupt(new LocalBatchAgentProblem("agent.batch_spawn_failed", true));
  });
  child.once("exit", (exitCode, exitSignal) => {
    observedExitCode = exitCode;
    observedExitSignal = exitSignal;
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
    if (ownsProcessGroup) {
      terminateOwnedProcess(child, true, "SIGKILL");
    }
  });
  child.once("close", async (exitCode, exitSignal) => {
    closed = true;
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
    if (forceKillTimeout !== undefined) {
      clearTimeout(forceKillTimeout);
    }
    if (terminateTimeout !== undefined) {
      clearTimeout(terminateTimeout);
    }
    if (terminalStateProbeTimeout !== undefined) {
      clearTimeout(terminalStateProbeTimeout);
    }
    stderrRedactor.push(stderrDecoder.decode());
    stderrRedactor.flush();

    if (interruption === null && providerTerminalState === "pending") {
      try {
        parser.finish();
      } catch (error) {
        interruption = mapStreamProblem(error);
      }
    }
    if (ownsProcessGroup && child.pid !== undefined) {
      terminateOwnedProcess(child, true, "SIGKILL");
      if (
        !(await waitForProcessGroupExit(
          child.pid,
          options.limits.processGroupSettleTimeoutMs,
        )) &&
        interruption === null
      ) {
        interruption = new LocalBatchAgentProblem(
          "agent.batch_process_failed",
          true,
        );
      }
    }
    resolveCompletion({
      exitCode: observedExitCode === undefined ? exitCode : observedExitCode,
      exitSignal:
        observedExitSignal === undefined ? exitSignal : observedExitSignal,
      interruption,
      providerTerminalState,
    });
  });
  timeout = setTimeout(() => {
    interrupt(new LocalBatchAgentProblem("agent.batch_timed_out", true));
  }, options.timeoutMs);

  const probeTerminalState = async () => {
    if (
      closed ||
      interruption !== null ||
      providerTerminalState !== "pending" ||
      options.terminalStateProbe === undefined
    ) {
      return;
    }
    try {
      const observedTerminalState = await options.terminalStateProbe();
      if (observedTerminalState !== "pending") {
        if (closed || interruption !== null) {
          return;
        }
        providerTerminalState = observedTerminalState;
        if (timeout !== undefined) {
          clearTimeout(timeout);
        }
        beginTermination();
        return;
      }
    } catch (error) {
      interrupt(
        error instanceof LocalBatchAgentProblem
          ? error
          : new LocalBatchAgentProblem("agent.batch_result_invalid", false, {
              cause: error,
            }),
      );
      return;
    }
    terminalStateProbeTimeout = setTimeout(
      probeTerminalState,
      authoritativeResultProbeIntervalMs,
    );
  };
  if (options.terminalStateProbe !== undefined) {
    terminalStateProbeTimeout = setTimeout(
      probeTerminalState,
      authoritativeResultProbeIntervalMs,
    );
  }

  return { completion, interrupt };
}

class StrictJsonlParser {
  #pending = Buffer.alloc(0);
  #totalBytes = 0;
  #records = 0;

  constructor(
    private readonly maximumTotalBytes: number,
    private readonly maximumLineBytes: number,
    private readonly maximumRecords: number,
    private readonly acceptRecord: (record: unknown) => void,
  ) {}

  push(chunk: Buffer): void {
    this.#totalBytes += chunk.byteLength;
    if (this.#totalBytes > this.maximumTotalBytes) {
      throw new StreamLimitProblem();
    }
    this.#pending = Buffer.concat([this.#pending, chunk]);
    let newlineIndex = this.#pending.indexOf(0x0a);
    while (newlineIndex >= 0) {
      this.#acceptLine(this.#pending.subarray(0, newlineIndex));
      this.#pending = this.#pending.subarray(newlineIndex + 1);
      newlineIndex = this.#pending.indexOf(0x0a);
    }
    if (this.#pending.byteLength > this.maximumLineBytes) {
      throw new StreamLimitProblem();
    }
  }

  finish(): void {
    if (this.#pending.byteLength > 0) {
      this.#acceptLine(this.#pending);
      this.#pending = Buffer.alloc(0);
    }
  }

  #acceptLine(line: Buffer): void {
    if (line.byteLength === 0) {
      throw new StreamSyntaxProblem();
    }
    if (line.byteLength > this.maximumLineBytes) {
      throw new StreamLimitProblem();
    }
    this.#records += 1;
    if (this.#records > this.maximumRecords) {
      throw new StreamLimitProblem();
    }
    let record: unknown;
    try {
      record = JSON.parse(decodeUtf8(line)) as unknown;
    } catch (error) {
      if (error instanceof StreamLimitProblem) {
        throw error;
      }
      throw new StreamSyntaxProblem();
    }
    this.acceptRecord(record);
  }
}

class StreamSyntaxProblem extends Error {}
class StreamLimitProblem extends Error {}

function mapStreamProblem(error: unknown): LocalBatchAgentProblem {
  if (error instanceof LocalBatchAgentProblem) {
    return error;
  }
  return error instanceof StreamLimitProblem
    ? new LocalBatchAgentProblem("agent.batch_output_limit", false)
    : new LocalBatchAgentProblem("agent.batch_stream_invalid", false);
}

async function stageSkillDirectories(
  sourceDirectories: readonly string[],
  skillBindings: readonly AgentSkillBinding[],
  stagePath: string,
): Promise<readonly string[]> {
  if (sourceDirectories.length === 0) {
    return [];
  }
  const destinationRoot = join(stagePath, ".agents", "skills");
  await mkdir(destinationRoot, { recursive: true, mode: 0o700 });
  const budget = { entries: 0, bytes: 0 };
  const skillIds = new Set<string>();
  try {
    if (!validSkillBindings(skillBindings, sourceDirectories)) {
      throw new Error("Skill bindings do not match Skill directories");
    }
    const bindingById = new Map(
      skillBindings.map((binding) => [binding.id, binding]),
    );
    for (const sourceDirectory of sourceDirectories) {
      const skillId = basename(sourceDirectory);
      const binding = bindingById.get(skillId);
      if (
        !skillIdPattern.test(skillId) ||
        skillIds.has(skillId) ||
        binding === undefined
      ) {
        throw new Error("invalid or duplicate skill ID");
      }
      skillIds.add(skillId);
      const metadata = await lstat(sourceDirectory);
      if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
        throw new Error("skill root is not a real directory");
      }
      const destinationDirectory = join(destinationRoot, skillId);
      await mkdir(destinationDirectory, { mode: 0o700 });
      await copySkillDirectory(
        sourceDirectory,
        destinationDirectory,
        0,
        budget,
      );
      const stagedEntryPoint = await lstat(
        join(destinationDirectory, "SKILL.md"),
      );
      if (stagedEntryPoint.isSymbolicLink() || !stagedEntryPoint.isFile()) {
        throw new Error("skill package has no regular SKILL.md");
      }
      const stagedSha256 = await hashCanonicalAgentSkillPackage({
        agentsDirectory: dirname(destinationRoot),
        packagePath: stagePath,
        skillDirectory: destinationDirectory,
        skillsDirectory: destinationRoot,
      });
      if (stagedSha256 !== binding.sha256) {
        throw new Error("staged Skill does not match its binding");
      }
    }
    if (skillIds.size !== bindingById.size) {
      throw new Error("Skill bindings do not match Skill directories");
    }
  } catch (error) {
    throw new LocalBatchAgentProblem(
      "agent.batch_configuration_invalid",
      false,
      { cause: error },
    );
  }
  return [destinationRoot];
}

async function copySkillDirectory(
  sourceDirectory: string,
  destinationDirectory: string,
  depth: number,
  budget: { entries: number; bytes: number },
): Promise<void> {
  if (depth > AGENT_SKILL_PACKAGE_LIMITS.maximumNestedDirectoryDepth) {
    throw new Error("skill directory is too deep");
  }
  const entries = await opendir(sourceDirectory);
  for await (const entry of entries) {
    budget.entries += 1;
    if (budget.entries > maximumStagedSkillEntries || entry.isSymbolicLink()) {
      throw new Error("skill package exceeds its entry budget");
    }
    const sourcePath = join(sourceDirectory, entry.name);
    const destinationPath = join(destinationDirectory, entry.name);
    const metadata = await lstat(sourcePath);
    if (metadata.isSymbolicLink()) {
      throw new Error("skill package contains a symbolic link");
    }
    if (metadata.isDirectory()) {
      await mkdir(destinationPath, { mode: 0o700 });
      await copySkillDirectory(sourcePath, destinationPath, depth + 1, budget);
      continue;
    }
    if (!metadata.isFile() || metadata.nlink !== 1) {
      throw new Error("skill package contains a non-regular entry");
    }
    const remainingBytes = maximumStagedSkillBytes - budget.bytes;
    if (remainingBytes < 0) {
      throw new Error("skill package exceeds its byte budget");
    }
    const contents = await readBoundedRegularFileBytes(
      sourcePath,
      Math.min(maximumStagedSkillFileBytes, remainingBytes),
      { requireSingleLink: true },
    );
    budget.bytes += contents.byteLength;
    await writeFile(destinationPath, contents, { mode: 0o600, flag: "wx" });
  }
}

async function validateResolvedRuntimePaths(
  runtime: LocalBatchAgentRuntime,
  projectPath: string,
): Promise<void> {
  try {
    const realProjectPath = await realpath(projectPath);
    const realSchemaPath = await realpath(runtime.outputSchemaPath);
    if (!isInside(realProjectPath, realSchemaPath)) {
      throw new Error("schema escapes the Project package");
    }
    for (const skillDirectory of runtime.skillDirectories ?? []) {
      const realSkillDirectory = await realpath(skillDirectory);
      if (!isInside(realProjectPath, realSkillDirectory)) {
        throw new Error("skill escapes the Project package");
      }
    }
  } catch (error) {
    throw new LocalBatchAgentProblem(
      "agent.batch_configuration_invalid",
      false,
      { cause: error },
    );
  }
}

function buildEnvironment(
  environment: Readonly<Record<string, string>>,
): NodeJS.ProcessEnv {
  return {
    ...environment,
    LANG: environment.LANG ?? "C.UTF-8",
    LC_ALL: environment.LC_ALL ?? "C.UTF-8",
  };
}

function validateRuntime(
  runtime: LocalBatchAgentRuntime,
  projectPath: string,
): void {
  const requiredCapabilities =
    runtime.protocol === "codex"
      ? (["batch_jsonl", "output_schema"] as const)
      : (["stream_json"] as const);
  const model =
    runtime.model.strategy === "pinned" ? runtime.model.model : null;
  const skills = runtime.skillDirectories ?? [];
  const skillBindings = runtime.skillBindings ?? [];
  const filesystem = runtime.filesystem ?? "stage_workspace_write";
  if (
    !isAbsolute(projectPath) ||
    !isAbsolute(runtime.executablePath) ||
    !isAbsolute(runtime.outputSchemaPath) ||
    !isInside(projectPath, runtime.outputSchemaPath) ||
    requiredCapabilities.some(
      (capability) => !runtime.capabilities.includes(capability),
    ) ||
    (model !== null && !runtime.capabilities.includes("model_selection")) ||
    (skills.length > 0 &&
      runtime.protocol === "kimi" &&
      !runtime.capabilities.includes("skill_directories")) ||
    skills.length > 32 ||
    !skills.every((path) => isAbsolute(path) && isInside(projectPath, path)) ||
    !validSkillBindings(skillBindings, skills) ||
    (filesystem !== "read_only" && filesystem !== "stage_workspace_write") ||
    !validModel(runtime.model) ||
    !validText(runtime.promptTemplate, 65_536) ||
    !Number.isSafeInteger(runtime.timeoutMs) ||
    runtime.timeoutMs < 10 ||
    runtime.timeoutMs > 7_200_000 ||
    !validIdentity(runtime.identity) ||
    (runtime.identity.kind !== "custom" &&
      runtime.identity.kind !== runtime.protocol) ||
    !validArguments(runtime.executableArguments ?? []) ||
    !validEnvironment(runtime.environment) ||
    !validSecrets(runtime.secretValues)
  ) {
    throw new LocalBatchAgentProblem(
      "agent.batch_configuration_invalid",
      false,
    );
  }
}

function validateRunRequest(request: BatchAgentRunRequest): void {
  if (
    !isAbsolute(request.projectPath) ||
    !validProjectIdentity(request.expectedProjectIdentity) ||
    request.expectedProjectIdentity.packagePath !== request.projectPath ||
    !agentRunIdPattern.test(request.runId) ||
    !/^[a-f0-9]{64}$/u.test(request.expectedOutputSchemaSha256) ||
    !validText(request.profileId, 128) ||
    typeof request.sourceText !== "string" ||
    request.sourceText.length > 2_000_000 ||
    !validIdentity(request.expectedRuntimeIdentity) ||
    (request.taskContext !== undefined &&
      !isBatchAgentTaskContext(
        request.taskContext,
        request.source,
        request.sourceText,
      ))
  ) {
    throw new LocalBatchAgentProblem(
      "agent.batch_configuration_invalid",
      false,
    );
  }
}

function validProjectIdentity(
  identity: unknown,
): identity is BatchAgentProjectIdentity {
  return (
    typeof identity === "object" &&
    identity !== null &&
    "schemaVersion" in identity &&
    identity.schemaVersion === 2 &&
    "projectId" in identity &&
    typeof identity.projectId === "string" &&
    /^project_[A-Za-z0-9_-]{1,153}$/u.test(identity.projectId) &&
    "packagePath" in identity &&
    typeof identity.packagePath === "string" &&
    isAbsolute(identity.packagePath) &&
    "device" in identity &&
    typeof identity.device === "string" &&
    /^\d+$/u.test(identity.device) &&
    "inode" in identity &&
    typeof identity.inode === "string" &&
    /^\d+$/u.test(identity.inode)
  );
}

function sameRuntimeIdentity(
  actual: BatchAgentRuntimeIdentity,
  expected: BatchAgentRuntimeIdentity,
): boolean {
  return (
    actual.kind === expected.kind &&
    actual.installationId === expected.installationId &&
    actual.version === expected.version &&
    actual.model === expected.model &&
    actual.adapterVersion === expected.adapterVersion &&
    actual.executionFingerprint === expected.executionFingerprint
  );
}

function sameRuntimePlan(
  actual: LocalBatchAgentRuntime,
  expected: LocalBatchAgentRuntime,
): boolean {
  return (
    sameRuntimeIdentity(actual.identity, expected.identity) &&
    actual.protocol === expected.protocol &&
    actual.executablePath === expected.executablePath &&
    equalStrings(
      actual.executableArguments ?? [],
      expected.executableArguments ?? [],
    ) &&
    equalStrings(actual.capabilities, expected.capabilities) &&
    equalModel(actual.model, expected.model) &&
    actual.promptTemplate === expected.promptTemplate &&
    actual.outputSchemaPath === expected.outputSchemaPath &&
    equalStrings(
      actual.skillDirectories ?? [],
      expected.skillDirectories ?? [],
    ) &&
    equalSkillBindings(
      actual.skillBindings ?? [],
      expected.skillBindings ?? [],
    ) &&
    (actual.filesystem ?? "stage_workspace_write") ===
      (expected.filesystem ?? "stage_workspace_write") &&
    equalEnvironment(actual.environment, expected.environment) &&
    equalStrings(actual.secretValues, expected.secretValues) &&
    actual.timeoutMs === expected.timeoutMs
  );
}

function equalStrings(
  actual: readonly string[],
  expected: readonly string[],
): boolean {
  return (
    actual.length === expected.length &&
    actual.every((value, index) => value === expected[index])
  );
}

function validSkillBindings(
  bindings: readonly AgentSkillBinding[],
  directories: readonly string[],
): boolean {
  const ids = new Set<string>();
  const directoryIds = new Set(
    directories.map((directory) => basename(directory)),
  );
  return (
    bindings.length === directories.length &&
    directoryIds.size === directories.length &&
    bindings.every((binding) => {
      if (
        !skillIdPattern.test(binding.id) ||
        binding.id.length > 128 ||
        !/^[a-f0-9]{64}$/u.test(binding.sha256) ||
        (binding.invocation !== "explicit" &&
          binding.invocation !== "implicit") ||
        ids.has(binding.id) ||
        !directoryIds.has(binding.id)
      ) {
        return false;
      }
      ids.add(binding.id);
      return true;
    })
  );
}

function equalSkillBindings(
  actual: readonly AgentSkillBinding[],
  expected: readonly AgentSkillBinding[],
): boolean {
  return (
    actual.length === expected.length &&
    actual.every(
      (binding, index) =>
        binding.id === expected[index]?.id &&
        binding.sha256 === expected[index]?.sha256 &&
        binding.invocation === expected[index]?.invocation,
    )
  );
}

function equalModel(
  actual: BatchProviderModel,
  expected: BatchProviderModel,
): boolean {
  return (
    actual.strategy === expected.strategy &&
    (actual.strategy === "provider_default" ||
      (expected.strategy === "pinned" && actual.model === expected.model)) &&
    actual.reasoningEffort === expected.reasoningEffort
  );
}

function equalEnvironment(
  actual: Readonly<Record<string, string>>,
  expected: Readonly<Record<string, string>>,
): boolean {
  const actualEntries = Object.entries(actual).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  const expectedEntries = Object.entries(expected).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  return (
    actualEntries.length === expectedEntries.length &&
    actualEntries.every(
      ([key, value], index) =>
        key === expectedEntries[index]?.[0] &&
        value === expectedEntries[index]?.[1],
    )
  );
}

function validIdentity(
  identity: unknown,
): identity is BatchAgentRuntimeIdentity {
  const candidate = identity as Record<string, unknown>;
  return (
    typeof identity === "object" &&
    identity !== null &&
    "kind" in identity &&
    (identity.kind === "codex" ||
      identity.kind === "kimi" ||
      identity.kind === "custom") &&
    "installationId" in identity &&
    typeof identity.installationId === "string" &&
    validText(identity.installationId, 128) &&
    "version" in identity &&
    typeof identity.version === "string" &&
    validText(identity.version, 128) &&
    "model" in identity &&
    typeof identity.model === "string" &&
    validText(identity.model, 128) &&
    "adapterVersion" in identity &&
    typeof identity.adapterVersion === "string" &&
    validText(identity.adapterVersion, 128) &&
    "executionFingerprint" in identity &&
    typeof identity.executionFingerprint === "string" &&
    /^[a-f0-9]{64}$/u.test(identity.executionFingerprint) &&
    (!Object.hasOwn(candidate, "legacyArtifactResume") ||
      candidate.legacyArtifactResume === undefined ||
      validLegacyArtifactResume(candidate.legacyArtifactResume))
  );
}

function validLegacyArtifactResume(value: unknown): value is {
  priorAdapterVersions: readonly string[];
} {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).length === 1 &&
    "priorAdapterVersions" in value &&
    Array.isArray(value.priorAdapterVersions) &&
    value.priorAdapterVersions.length > 0 &&
    value.priorAdapterVersions.length <= 16 &&
    value.priorAdapterVersions.every(
      (version) => typeof version === "string" && validText(version, 128),
    ) &&
    new Set(value.priorAdapterVersions).size ===
      value.priorAdapterVersions.length
  );
}

function validModel(model: BatchProviderModel): boolean {
  if (model.strategy === "pinned" && !validText(model.model, 128)) {
    return false;
  }
  return (
    model.reasoningEffort === undefined ||
    ["low", "medium", "high", "xhigh", "max", "provider_default"].includes(
      model.reasoningEffort,
    )
  );
}

function validArguments(argumentsPrefix: readonly string[]): boolean {
  return (
    argumentsPrefix.length <= 32 &&
    argumentsPrefix.every(
      (argument) => argument.length <= 4_096 && !/[\u0000\r\n]/u.test(argument),
    )
  );
}

function validEnvironment(
  environment: Readonly<Record<string, string>>,
): boolean {
  const entries = Object.entries(environment);
  return (
    entries.length <= 256 &&
    entries.every(
      ([key, value]) =>
        /^[A-Za-z_][A-Za-z0-9_]*$/u.test(key) &&
        typeof value === "string" &&
        value.length <= 1024 * 1024 &&
        !value.includes("\u0000"),
    )
  );
}

function validSecrets(secrets: readonly string[]): boolean {
  return (
    secrets.length <= 32 &&
    secrets.every((secret) => secret.length > 0 && secret.length <= 64 * 1024)
  );
}

function validText(value: string, maximumLength: number): boolean {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maximumLength &&
    value === value.trim() &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)
  );
}

function isInside(rootPath: string, candidatePath: string): boolean {
  const relativePath = relative(rootPath, candidatePath);
  return (
    relativePath.length > 0 &&
    !relativePath.startsWith(`..${sep}`) &&
    relativePath !== ".." &&
    !isAbsolute(relativePath)
  );
}

function assertNotCancelled(activeRun: ActiveRun): void {
  if (activeRun.cancelRequested) {
    throw new LocalBatchAgentProblem("agent.batch_cancelled", false);
  }
}

function assertNoSecret(value: unknown, secrets: readonly string[]): void {
  if (secrets.length === 0) {
    return;
  }
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  let visited = 0;
  while (pending.length > 0) {
    visited += 1;
    if (visited > 250_000) {
      throw new LocalBatchAgentProblem("agent.batch_output_limit", false);
    }
    const current = pending.pop();
    if (typeof current === "string") {
      if (secrets.some((secret) => current.includes(secret))) {
        throw new LocalBatchAgentProblem("agent.batch_secret_detected", false);
      }
      continue;
    }
    if (typeof current !== "object" || current === null || seen.has(current)) {
      continue;
    }
    seen.add(current);
    if (Array.isArray(current)) {
      pending.push(...current);
      continue;
    }
    for (const [key, child] of Object.entries(current)) {
      pending.push(key, child);
    }
  }
}

function assertResultBudget(
  result: BatchAgentRunResult,
  maximumBytes: number,
): void {
  let serialized: string;
  try {
    serialized = JSON.stringify(result.structuredOutput);
  } catch (error) {
    throw new LocalBatchAgentProblem("agent.batch_result_invalid", false, {
      cause: error,
    });
  }
  if (Buffer.byteLength(serialized, "utf8") > maximumBytes) {
    throw new LocalBatchAgentProblem("agent.batch_output_limit", false);
  }
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new StreamSyntaxProblem();
  }
}

function createActiveRun(): ActiveRun {
  let markSettled!: () => void;
  const settled = new Promise<void>((resolve) => {
    markSettled = resolve;
  });
  return { cancelRequested: false, settled, markSettled };
}

function terminateOwnedProcess(
  child: ChildProcess,
  ownsProcessGroup: boolean,
  signal: NodeJS.Signals,
): void {
  try {
    if (ownsProcessGroup && child.pid !== undefined) {
      process.kill(-child.pid, signal);
      return;
    }
    child.kill(signal);
  } catch {
    // ESRCH means the owned process or group has already exited. No provider
    // error is allowed to escape the adapter boundary with raw diagnostics.
  }
}

async function waitForProcessGroupExit(
  processGroupId: number,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && processGroupExists(processGroupId)) {
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  return !processGroupExists(processGroupId);
}

function processGroupExists(processGroupId: number): boolean {
  try {
    process.kill(-processGroupId, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function resolveLimits(
  limitOverrides: Partial<LocalBatchAgentRunnerLimits>,
): LocalBatchAgentRunnerLimits {
  const limits = { ...defaultLimits, ...limitOverrides };
  if (
    !Object.values(limits).every(
      (value) => Number.isSafeInteger(value) && value > 0,
    )
  ) {
    throw new RangeError("Batch Agent limits must be positive safe integers.");
  }
  return limits;
}

function normalizeExitSignal(
  signal: NodeJS.Signals | null,
): LocalBatchAgentExitSignal {
  switch (signal) {
    case null:
      return "none";
    case "SIGINT":
    case "SIGTERM":
    case "SIGKILL":
      return signal;
    default:
      return "other";
  }
}

function hasFailedProcessExit(outcome: BatchProcessOutcome): boolean {
  return (
    (outcome.exitCode !== null && outcome.exitCode !== 0) ||
    outcome.exitSignal !== null
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
