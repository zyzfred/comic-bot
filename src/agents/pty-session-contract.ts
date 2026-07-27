export interface PtySessionOptions {
  executable: string;
  args: readonly string[];
  cwd: string;
  environment: Readonly<Record<string, string>>;
  redactionValues: readonly string[];
  columns: number;
  rows: number;
}

export interface PtySessionObserver {
  onData(chunk: string): void;
}

export interface PtySessionCompletion {
  reason: "exited" | "cancelled";
  exitCode: number;
  signal: number | null;
}

export interface PtySession {
  readonly completed: Promise<PtySessionCompletion>;
  write(data: string): void;
  resize(columns: number, rows: number): void;
  cancel(): Promise<void>;
}

export class PtySessionProblem extends Error {
  constructor(
    readonly code:
      | "agent.terminal_request_rejected"
      | "agent.terminal_start_failed"
  ) {
    super(code);
    this.name = "PtySessionProblem";
  }
}
