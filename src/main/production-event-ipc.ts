import { BrowserWindow } from "electron";

import type { ProductionEngine } from "../engine/production-engine";
import { desktopChannels } from "../shared/desktop-api";

type ProductionEventSource = Pick<ProductionEngine, "events">;

export function registerProductionEventIpc(
  engine: ProductionEventSource
): () => void {
  const iterator = engine.events({})[Symbol.asyncIterator]();
  let active = true;

  void pump().catch(() => undefined);

  return () => {
    if (!active) {
      return;
    }
    active = false;
    try {
      const closing = iterator.return?.();
      if (closing !== undefined) {
        void Promise.resolve(closing).catch(() => undefined);
      }
    } catch {
      // The Production Engine owns stream failure recovery.
    }
  };

  async function pump(): Promise<void> {
    while (active) {
      const result = await iterator.next();
      if (!active || result.done) {
        return;
      }
      for (const window of BrowserWindow.getAllWindows()) {
        if (window.isDestroyed() || window.webContents.isDestroyed()) {
          continue;
        }
        try {
          window.webContents.send(desktopChannels.productionEvent, result.value);
        } catch {
          // One closing window must not stop progress for the remaining windows.
        }
      }
    }
  }
}
