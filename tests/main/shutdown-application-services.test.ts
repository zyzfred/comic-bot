import { expect, test, vi } from "vitest";

import { shutdownApplicationServices } from "../../src/main/shutdown-application-services";

test("Utility suspension settles before the narration file stager is stopped", async () => {
  let finishUtility!: () => void;
  const utilityPending = new Promise<void>((resolve) => {
    finishUtility = resolve;
  });
  const productionEngine = { shutdown: vi.fn(() => utilityPending) };
  const narrationFileStager = {
    shutdown: vi.fn(async () => undefined),
  };

  const shutdown = shutdownApplicationServices({
    productionEngine,
    agentTerminal: null,
    batchAgentRunner: null,
    narrationFileStager,
  });
  await Promise.resolve();
  expect(productionEngine.shutdown).toHaveBeenCalledOnce();
  expect(narrationFileStager.shutdown).not.toHaveBeenCalled();

  finishUtility();
  await shutdown;
  expect(narrationFileStager.shutdown).toHaveBeenCalledOnce();
});

test("the narration stager still closes when Utility shutdown throws synchronously", async () => {
  const narrationFileStager = {
    shutdown: vi.fn(async () => undefined),
  };

  await shutdownApplicationServices({
    productionEngine: {
      shutdown: vi.fn(() => {
        throw new Error("utility unavailable");
      }),
    },
    agentTerminal: null,
    batchAgentRunner: null,
    narrationFileStager,
  });

  expect(narrationFileStager.shutdown).toHaveBeenCalledOnce();
});
