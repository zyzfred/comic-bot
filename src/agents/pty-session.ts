import { isAbsolute } from "node:path";

import { spawn } from "node-pty";
import type { IDisposable, IPty } from "node-pty";

import { PtySessionProblem } from "./pty-session-contract";
import type {
  PtySession,
  PtySessionCompletion,
  PtySessionObserver,
  PtySessionOptions
} from "./pty-session-contract";
import { StreamingRedactor } from "./streaming-redactor";

const gracefulInterruptDelayMs = 2_000;
const terminateDelayMs = 1_000;
const processGroupSettleDelayMs = 100;

export function startPtySession(
  options: PtySessionOptions,
  observer: PtySessionObserver
): PtySession {
  validateOptions(options);
  const redactor = new StreamingRedactor(options.redactionValues);
  let terminal: IPty;
  try {
    terminal = spawn(options.executable, [...options.args], {
      name: "xterm-256color",
      cols: options.columns,
      rows: options.rows,
      cwd: options.cwd,
      env: { ...options.environment },
      encoding: "utf8"
    });
  } catch {
    throw new PtySessionProblem("agent.terminal_start_failed");
  }

  let leaderExited = false;
  let finalized = false;
  let exitCompletion: PtySessionCompletion | null = null;
  let cancellationRequested = false;
  let cancellation: Promise<void> | null = null;
  let resolveCompletion!: (completion: PtySessionCompletion) => void;
  const completed = new Promise<PtySessionCompletion>((resolve) => {
    resolveCompletion = resolve;
  });
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const subscriptions: IDisposable[] = [];

  const finalize = (completion: PtySessionCompletion) => {
    if (finalized) {
      return;
    }
    finalized = true;
    for (const timer of timers) {
      clearTimeout(timer);
    }
    timers.clear();
    emitVisible(redactor.flush());
    for (const subscription of subscriptions) {
      subscription.dispose();
    }
    resolveCompletion(completion);
  };

  const emitVisible = (chunk: string) => {
    if (chunk.length === 0) {
      return;
    }
    try {
      observer.onData(chunk);
    } catch {
      // Consumer failures must not leave the child process unowned.
    }
  };

  subscriptions.push(
    terminal.onData((chunk) => emitVisible(redactor.push(chunk))),
    terminal.onExit(({ exitCode, signal }) => {
      if (leaderExited) {
        return;
      }
      leaderExited = true;
      exitCompletion = {
        reason: cancellationRequested ? "cancelled" : "exited",
        exitCode,
        signal: signal ?? null
      };
      if (!ownedProcessGroupIsAlive(terminal.pid)) {
        finalize(exitCompletion);
        return;
      }
      if (!cancellationRequested) {
        try {
          killOwnedProcessGroup(terminal, "SIGKILL");
        } catch {
          // The last descendant may exit between the liveness check and kill.
        }
        const settleTimer = setTimeout(() => {
          timers.delete(settleTimer);
          if (exitCompletion !== null) {
            finalize(exitCompletion);
          }
        }, processGroupSettleDelayMs);
        timers.add(settleTimer);
      }
    })
  );

  return {
    completed,
    write(data) {
      if (leaderExited || typeof data !== "string" || data.length === 0) {
        return;
      }
      terminal.write(data);
    },
    resize(columns, rows) {
      if (leaderExited) {
        return;
      }
      validateDimensions(columns, rows);
      terminal.resize(columns, rows);
    },
    cancel() {
      if (cancellation !== null) {
        return cancellation;
      }
      cancellationRequested = true;
      if (!leaderExited) {
        try {
          terminal.write("\u0003");
        } catch {
          // Escalation timers below still own the process group.
        }
      }
      if (!finalized) {
        scheduleOwnedSignal(
          terminal,
          timers,
          "SIGTERM",
          gracefulInterruptDelayMs,
          () => {
            if (
              exitCompletion !== null &&
              !ownedProcessGroupIsAlive(terminal.pid)
            ) {
              finalize(exitCompletion);
            }
          }
        );
        scheduleOwnedSignal(
          terminal,
          timers,
          "SIGKILL",
          gracefulInterruptDelayMs + terminateDelayMs,
          () => {
            const settleTimer = setTimeout(() => {
              timers.delete(settleTimer);
              if (exitCompletion !== null) {
                finalize(exitCompletion);
              }
            }, processGroupSettleDelayMs);
            timers.add(settleTimer);
          }
        );
      }
      cancellation = completed.then(() => undefined);
      return cancellation;
    }
  };
}

function scheduleOwnedSignal(
  terminal: IPty,
  timers: Set<ReturnType<typeof setTimeout>>,
  signal: "SIGTERM" | "SIGKILL",
  delayMs: number,
  afterSignal: () => void
): void {
  const timer = setTimeout(() => {
    timers.delete(timer);
    try {
      killOwnedProcessGroup(terminal, signal);
    } catch {
      // The PTY may have exited between the timer and this signal.
    }
    afterSignal();
  }, delayMs);
  timers.add(timer);
}

function killOwnedProcessGroup(
  terminal: IPty,
  signal: "SIGTERM" | "SIGKILL"
): void {
  if (process.platform === "win32") {
    terminal.kill(signal);
    return;
  }
  process.kill(-terminal.pid, signal);
}

function ownedProcessGroupIsAlive(pid: number): boolean {
  if (process.platform === "win32") {
    return false;
  }
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function validateOptions(options: PtySessionOptions): void {
  if (
    !isAbsolute(options.executable) ||
    !isAbsolute(options.cwd) ||
    options.args.some((argument) => typeof argument !== "string") ||
    Object.entries(options.environment).some(
      ([name, value]) =>
        !/^[A-Z_][A-Z0-9_]*$/u.test(name) || typeof value !== "string"
    )
  ) {
    throw new PtySessionProblem("agent.terminal_request_rejected");
  }
  validateDimensions(options.columns, options.rows);
}

function validateDimensions(columns: number, rows: number): void {
  if (
    !Number.isInteger(columns) ||
    !Number.isInteger(rows) ||
    columns < 2 ||
    columns > 500 ||
    rows < 1 ||
    rows > 200
  ) {
    throw new PtySessionProblem("agent.terminal_request_rejected");
  }
}
