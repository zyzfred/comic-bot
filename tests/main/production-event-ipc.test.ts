import { expect, test, vi } from "vitest";

import type {
  ProductionEngine,
  ProductionEvent
} from "../../src/engine/production-engine";
import { registerProductionEventIpc } from "../../src/main/production-event-ipc";
import { desktopChannels } from "../../src/shared/desktop-api";

const electronBoundary = vi.hoisted(() => ({
  getAllWindows: vi.fn(),
  send: vi.fn()
}));

vi.mock("electron", () => ({
  BrowserWindow: {
    getAllWindows: electronBoundary.getAllWindows
  }
}));

test("Production Events reach live desktop windows and the bridge can be released", async () => {
  const event: ProductionEvent = {
    cursor: 4,
    type: "script.analysis.progress",
    projectId: "project_fixture",
    sourceId: "source_fixture",
    runId: "agent_run_fixture",
    phase: "validating",
    occurredAt: "2026-07-28T00:00:00.000Z"
  };
  const never = new Promise<IteratorResult<ProductionEvent>>(() => undefined);
  const iterator = {
    next: vi
      .fn<() => Promise<IteratorResult<ProductionEvent>>>()
      .mockResolvedValueOnce({ done: false, value: event })
      .mockImplementation(() => never),
    return: vi
      .fn<() => Promise<IteratorResult<ProductionEvent>>>()
      .mockResolvedValue({ done: true, value: undefined })
  };
  const events = vi.fn(() => ({
    [Symbol.asyncIterator]: () => iterator
  }));
  const engine = { events } as unknown as ProductionEngine;
  electronBoundary.getAllWindows.mockReturnValue([
    {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        send: electronBoundary.send
      }
    },
    {
      isDestroyed: () => true,
      webContents: {
        isDestroyed: () => false,
        send: electronBoundary.send
      }
    },
    {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => true,
        send: electronBoundary.send
      }
    }
  ]);

  const dispose = registerProductionEventIpc(engine);

  await vi.waitFor(() => {
    expect(electronBoundary.send).toHaveBeenCalledWith(
      desktopChannels.productionEvent,
      event
    );
  });
  expect(events).toHaveBeenCalledWith({});
  expect(electronBoundary.send).toHaveBeenCalledTimes(1);

  dispose();

  await vi.waitFor(() => expect(iterator.return).toHaveBeenCalledOnce());
});
