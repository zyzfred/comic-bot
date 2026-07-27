import { afterEach, expect, test, vi } from "vitest";

const pty = vi.hoisted(() => ({
  onExit: null as null | ((event: { exitCode: number; signal?: number }) => void),
  write: vi.fn(),
  spawn: vi.fn()
}));

vi.mock("node-pty", () => ({
  spawn: pty.spawn
}));

import { startPtySession } from "../../src/agents/pty-session";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  pty.onExit = null;
  pty.write.mockReset();
  pty.spawn.mockReset();
});

test("cancel still escalates to the owned process group when the best-effort Ctrl-C write throws", async () => {
  vi.useFakeTimers();
  pty.write.mockImplementation(() => {
    throw new Error("native PTY write failed");
  });
  pty.spawn.mockReturnValue({
    pid: 42_424,
    write: pty.write,
    resize: vi.fn(),
    kill: vi.fn(),
    onData: vi.fn(() => ({ dispose: vi.fn() })),
    onExit: vi.fn(
      (listener: (event: { exitCode: number; signal?: number }) => void) => {
        pty.onExit = listener;
        return { dispose: vi.fn() };
      }
    )
  });
  const kill = vi
    .spyOn(process, "kill")
    .mockImplementation(() => true);
  const session = startPtySession(
    {
      executable: "/bin/cat",
      args: [],
      cwd: "/tmp",
      environment: { PATH: "/usr/bin:/bin" },
      redactionValues: [],
      columns: 80,
      rows: 24
    },
    { onData: vi.fn() }
  );

  const cancellation = session.cancel();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(kill).toHaveBeenCalledWith(-42_424, "SIGTERM");

  pty.onExit?.({ exitCode: 143, signal: 15 });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(kill).toHaveBeenCalledWith(-42_424, "SIGKILL");
  await vi.advanceTimersByTimeAsync(100);

  await expect(cancellation).resolves.toBeUndefined();
  await expect(session.completed).resolves.toMatchObject({
    reason: "cancelled"
  });
});
