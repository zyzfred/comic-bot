import { expect, test } from "vitest";

import {
  evaluateProductionAgentAdmission,
  productionAgentUnavailableProblemCode,
  productionBatchCapability,
} from "./production-agent-admission";

test("production admission depends only on the application-issued capability", () => {
  expect(
    evaluateProductionAgentAdmission({
      capabilities: ["interactive", productionBatchCapability],
    }),
  ).toEqual({ admitted: true });
  expect(
    evaluateProductionAgentAdmission({ capabilities: ["interactive"] }),
  ).toEqual({
    admitted: false,
    problemCode: productionAgentUnavailableProblemCode,
  });
  expect(evaluateProductionAgentAdmission(null)).toEqual({
    admitted: false,
    problemCode: productionAgentUnavailableProblemCode,
  });
});
