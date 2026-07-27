import { BrowserWindow } from "electron";
import type { IpcMainInvokeEvent } from "electron";

export function isTrustedMainFrame(event: IpcMainInvokeEvent): boolean {
  return (
    event.senderFrame !== null &&
    event.senderFrame === event.sender.mainFrame &&
    BrowserWindow.getAllWindows().some(
      (window) => !window.isDestroyed() && window.webContents === event.sender
    )
  );
}
