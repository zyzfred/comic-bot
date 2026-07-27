import { expect, test } from "vitest";

import { StreamingRedactor } from "../../src/agents/streaming-redactor";

test("external output redaction hides secrets split across arbitrary chunks", () => {
  const sentinel = "secret-value-crossing-chunks";
  const redactor = new StreamingRedactor([sentinel]);
  const visible = [
    redactor.push("before secret-value-"),
    redactor.push("crossing"),
    redactor.push("-chunks after"),
    redactor.flush()
  ].join("");

  expect(visible).toBe("before [已隐藏] after");
  expect(visible).not.toContain(sentinel);
});
