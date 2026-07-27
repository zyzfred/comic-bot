#!/usr/bin/env node

import { spawn } from "node:child_process";

const mode = process.argv[2] ?? "interactive";

if (mode === "--version") {
  process.stdout.write("fixture-agent 1.0.0\n");
  process.exit(0);
}

if (mode !== "interactive" || !process.stdin.isTTY) {
  process.stderr.write("fixture requires an interactive PTY\n");
  process.exit(2);
}

process.stdout.write("READY\r\n");
process.stdin.setRawMode?.(true);
process.stdin.resume();
let input = "";

process.on("SIGWINCH", () => {
  process.stdout.write(
    `RESIZED ${process.stdout.columns ?? 0}x${process.stdout.rows ?? 0}\r\n`
  );
});

process.stdin.on("data", (chunk) => {
  input += String(chunk);
  input = input.replaceAll("\u001b[A", () => {
    process.stdout.write("ARROW_UP\r\n");
    return "";
  });
  input = input.replaceAll("\u0003", () => {
    process.stdout.write("CTRL_C\r\n");
    return "";
  });
  const lines = input.split(/\r\n|\r|\n/u);
  input = lines.pop() ?? "";
  for (const line of lines) {
    handleLine(line);
  }
});

function handleLine(line) {
  if (line === "PING") {
    process.stdout.write("PONG\r\n");
    return;
  }
  if (line === "ECHO_SECRET") {
    const secret = process.env.STATIC_COMIC_FIXTURE_SECRET ?? "";
    const split = Math.max(1, Math.floor(secret.length / 2));
    process.stdout.write(secret.slice(0, split));
    setTimeout(() => process.stdout.write(`${secret.slice(split)}\r\n`), 10);
    return;
  }
  if (line === "SPAWN_CHILD" || line === "SPAWN_CHILD_AND_EXIT") {
    const child = spawn(
      process.execPath,
      [
        "-e",
        "process.on('SIGINT',()=>{});process.on('SIGTERM',()=>{});process.on('SIGHUP',()=>{});setInterval(()=>{},1000)"
      ],
      { stdio: "ignore" }
    );
    process.stdout.write(`CHILD_PID ${child.pid}\r\n`);
    if (line === "SPAWN_CHILD_AND_EXIT") {
      setTimeout(() => process.exit(0), 20);
    }
  }
}

process.on("SIGINT", () => undefined);
