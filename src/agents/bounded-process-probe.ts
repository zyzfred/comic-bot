import { spawn, type ChildProcess } from "node:child_process";

const processGroupSettleTimeoutMs = 1_000;
const processGroupPollIntervalMs = 10;

export interface BoundedProcessProbeOptions {
  executable: string;
  args: readonly string[];
  environment: NodeJS.ProcessEnv;
  workingDirectory: string;
  timeoutMs: number;
  outputLimitBytes: number;
}

export type BoundedProcessProbeResult =
  | { status: "completed"; exitCode: number | null; output: string }
  | { status: "failed" | "timed_out" | "output_limited"; output: "" };

type InterruptedProbeResult = Exclude<
  BoundedProcessProbeResult,
  { status: "completed" }
>;

export function runBoundedProcessProbe(
  options: BoundedProcessProbeOptions
): Promise<BoundedProcessProbeResult> {
  return new Promise((resolveResult) => {
    const ownsProcessGroup = process.platform !== "win32";
    let child: ChildProcess;
    try {
      child = spawn(options.executable, [...options.args], {
        cwd: options.workingDirectory,
        detached: ownsProcessGroup,
        env: options.environment,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"]
      });
    } catch {
      resolveResult({ status: "failed", output: "" });
      return;
    }

    let outputBytes = 0;
    const chunks: Buffer[] = [];
    let interruptedResult: InterruptedProbeResult | null = null;
    let timeout: NodeJS.Timeout | undefined;

    const interrupt = (result: InterruptedProbeResult) => {
      if (interruptedResult !== null) {
        return;
      }
      interruptedResult = result;
      chunks.length = 0;
      if (timeout !== undefined) {
        clearTimeout(timeout);
      }
      terminateOwnedProcess(child, ownsProcessGroup);
    };

    const collect = (chunk: Buffer) => {
      if (interruptedResult !== null) {
        return;
      }
      outputBytes += chunk.byteLength;
      if (outputBytes > options.outputLimitBytes) {
        interrupt({ status: "output_limited", output: "" });
        return;
      }
      chunks.push(Buffer.from(chunk));
    };

    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    child.once("error", () => {
      interrupt({ status: "failed", output: "" });
    });
    child.once("exit", () => {
      if (interruptedResult === null && ownsProcessGroup) {
        // A successful CLI probe is still responsible for background children
        // created by that invocation.
        terminateOwnedProcess(child, true);
      }
    });
    child.once("close", async (exitCode) => {
      if (timeout !== undefined) {
        clearTimeout(timeout);
      }
      if (interruptedResult !== null) {
        if (ownsProcessGroup && child.pid !== undefined) {
          await waitForProcessGroupExit(child.pid);
        }
        resolveResult(interruptedResult);
        return;
      }
      if (ownsProcessGroup && child.pid !== undefined) {
        terminateOwnedProcess(child, true);
        if (!(await waitForProcessGroupExit(child.pid))) {
          resolveResult({ status: "failed", output: "" });
          return;
        }
      }
      resolveResult({
        status: "completed",
        exitCode,
        output: Buffer.concat(chunks).toString("utf8")
      });
    });
    timeout = setTimeout(() => {
      interrupt({ status: "timed_out", output: "" });
    }, options.timeoutMs);
  });
}

function terminateOwnedProcess(
  child: ChildProcess,
  ownsProcessGroup: boolean
): void {
  try {
    if (ownsProcessGroup && child.pid !== undefined) {
      process.kill(-child.pid, "SIGKILL");
      return;
    }
    child.kill("SIGKILL");
  } catch {
    // ESRCH means the owned process or group already exited. Other platform
    // errors are contained at this adapter boundary and the close event remains
    // the lifecycle authority.
  }
}

async function waitForProcessGroupExit(
  processGroupId: number
): Promise<boolean> {
  const deadline = Date.now() + processGroupSettleTimeoutMs;
  while (Date.now() < deadline && processGroupExists(processGroupId)) {
    await new Promise<void>((resolveDelay) => {
      setTimeout(resolveDelay, processGroupPollIntervalMs);
    });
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
