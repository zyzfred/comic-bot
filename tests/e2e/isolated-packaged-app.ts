import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { _electron as rawElectron } from "@playwright/test";

// AppKit can block app.whenReady() behind its reopen-windows modal after a
// previous E2E process is force-killed. NSArgumentDomain keeps this override
// local to the launched test process instead of changing the user's defaults.
const macOsStateRestorationArguments =
  process.platform === "darwin"
    ? ["-ApplePersistenceIgnoreState", "YES"]
    : [];

export const electron = {
  launch(
    options?: Parameters<typeof rawElectron.launch>[0],
  ): ReturnType<typeof rawElectron.launch> {
    return rawElectron.launch({
      ...options,
      args: [
        ...macOsStateRestorationArguments,
        ...(options?.args ?? []),
      ],
    });
  },
};

export async function launchIsolatedPackagedApp(executablePath: string) {
  const profilePath = await mkdtemp(
    join(tmpdir(), "static-comic-e2e-profile-"),
  );
  try {
    const electronApplication = await electron.launch({
      executablePath,
      args: [`--user-data-dir=${profilePath}`],
    });
    let closed = false;
    return {
      electronApplication,
      async close() {
        if (closed) {
          return;
        }
        closed = true;
        try {
          await electronApplication.close();
        } finally {
          await rm(profilePath, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    await rm(profilePath, { recursive: true, force: true });
    throw error;
  }
}
