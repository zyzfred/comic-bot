import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { launchIsolatedPackagedApp } from "./isolated-packaged-app";

const executablePath = join(
  process.cwd(),
  "out",
  "静态漫工作台-darwin-arm64",
  "静态漫工作台.app",
  "Contents",
  "MacOS",
  "静态漫工作台"
);

test.use({ trace: "off", screenshot: "off", video: "off" });

test("the packaged Agent terminal utility loads node-pty, redacts output, and recovers after a terminal problem", async () => {
  const { electronApplication, close } =
    await launchIsolatedPackagedApp(executablePath);

  try {
    const result = await electronApplication.evaluate(
      async ({ app, utilityProcess }) => {
        const sentinel = "packaged-agent-secret-sentinel";
        const modulePath = `${app.getAppPath()}/.vite/build/agent-utility.js`;
        const child = utilityProcess.fork(modulePath, [], {
          serviceName: "static-comic-agent-terminal",
          stdio: "pipe"
        });

        return new Promise<{
          output: string;
          secondOutput: string;
          problemCode: string;
          utilityCount: number;
        }>((resolve, reject) => {
          let output = "";
          let secondOutput = "";
          let problemCode = "";
          let diagnostic = "";
          const seenKinds: string[] = [];
          let ready = false;
          let phase: "first" | "cleanup" | "second" = "first";
          const timeout = setTimeout(() => {
            reject(
              new Error(
                `agent terminal utility timed out after ${seenKinds.join(",")}; output=${JSON.stringify(output)}; diagnostic=${diagnostic.slice(0, 2_000)}`
              )
            );
            setTimeout(() => child.kill(), 0);
          }, 12_000);
          child.stderr?.on("data", (chunk) => {
            diagnostic += String(chunk);
          });

          child.on("message", (message: unknown) => {
            if (typeof message !== "object" || message === null || !("kind" in message)) {
              return;
            }
            seenKinds.push(String(message.kind));
            if (message.kind === "ready" && !ready) {
              ready = true;
              child.postMessage({
                kind: "start",
                protocolVersion: 1,
                sessionId: "agent_session_packaged_smoke",
                invocation: {
                  executable: "/bin/cat",
                  args: [],
                  cwd: "/tmp",
                  environment: { PATH: "/usr/bin:/bin" },
                  redactionValues: [sentinel],
                  columns: 80,
                  rows: 24
                }
              });
              return;
            }
            if (message.kind === "started") {
              if (
                "sessionId" in message &&
                message.sessionId === "agent_session_packaged_smoke"
              ) {
                child.postMessage({
                  kind: "input",
                  protocolVersion: 1,
                  sessionId: "agent_session_packaged_smoke",
                  data: `PING ${sentinel}\r`
                });
              } else {
                child.postMessage({
                  kind: "input",
                  protocolVersion: 1,
                  sessionId: "agent_session_packaged_recovered",
                  data: "SECOND\r"
                });
              }
              return;
            }
            if (message.kind === "output" && "data" in message && typeof message.data === "string") {
              if (
                "sessionId" in message &&
                message.sessionId === "agent_session_packaged_recovered"
              ) {
                secondOutput += message.data;
              } else {
                output += message.data;
              }
              if (phase === "first" && output.includes("PING [已隐藏]")) {
                phase = "cleanup";
                child.postMessage({
                  kind: "resize",
                  protocolVersion: 1,
                  sessionId: "agent_session_packaged_smoke",
                  columns: 1,
                  rows: 24
                });
              } else if (phase === "second" && secondOutput.includes("SECOND")) {
                clearTimeout(timeout);
                const utilityCount = app
                  .getAppMetrics()
                  .filter(
                    (metric) =>
                      metric.type === "Utility" &&
                      metric.name === "static-comic-agent-terminal"
                  ).length;
                resolve({ output, secondOutput, problemCode, utilityCount });
                setTimeout(() => child.kill(), 0);
              }
              return;
            }
            if (message.kind === "problem") {
              if (
                phase === "cleanup" &&
                "sessionId" in message &&
                message.sessionId === "agent_session_packaged_smoke"
              ) {
                problemCode =
                  "code" in message ? String(message.code) : "unknown";
                return;
              }
              clearTimeout(timeout);
              reject(
                new Error(
                  `agent utility reported ${"code" in message ? String(message.code) : "unknown"}`
                )
              );
              setTimeout(() => child.kill(), 0);
              return;
            }
            if (message.kind === "exit") {
              if (
                phase === "cleanup" &&
                "sessionId" in message &&
                message.sessionId === "agent_session_packaged_smoke"
              ) {
                phase = "second";
                child.postMessage({
                  kind: "start",
                  protocolVersion: 1,
                  sessionId: "agent_session_packaged_recovered",
                  invocation: {
                    executable: "/bin/cat",
                    args: [],
                    cwd: "/tmp",
                    environment: { PATH: "/usr/bin:/bin" },
                    redactionValues: [],
                    columns: 80,
                    rows: 24
                  }
                });
              } else if (!output.includes("PING [已隐藏]")) {
                clearTimeout(timeout);
                reject(new Error("agent PTY exited before emitting redacted output"));
              }
            }
          });
          child.once("error", (_type, location) => {
            clearTimeout(timeout);
            reject(new Error(`agent utility failed at ${location}`));
          });
          child.once("exit", (code) => {
            if (!output.includes("PING [已隐藏]")) {
              clearTimeout(timeout);
              reject(
                new Error(
                  `agent utility exited early with ${code}: ${diagnostic.slice(0, 2_000)}`
                )
              );
            }
          });
        });
      }
    );

    expect(result.output).toContain("PING [已隐藏]");
    expect(result.output).not.toContain("packaged-agent-secret-sentinel");
    expect(result.problemCode).toBe("agent.terminal_request_rejected");
    expect(result.secondOutput).toContain("SECOND");
    expect(result.utilityCount).toBe(1);
  } finally {
    await close();
  }
});
