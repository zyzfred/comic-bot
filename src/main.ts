import { constants as fileSystemConstants } from "node:fs";
import { access, lstat, realpath } from "node:fs/promises";
import { join } from "node:path";

import copy from "../docs/copy.zh-CN.json";
import { LocalBatchAgentRunner } from "./agents/local-batch-agent-runner";
import { ProjectBatchAgentRuntimeResolver } from "./main/project-batch-agent-runtime-resolver";
import { BatchAgentDiagnosticStore } from "./main/batch-agent-diagnostic-store";
import {
  startDesktopApplication,
  type DesktopProductionServices,
  type DesktopProductionServicesContext,
} from "./main/desktop-application-host";
import { BrowserImageGeneratorProblem } from "./images/browser-image-generator";
import { createProductionJimengBrowserImageGenerator } from "./images/jimeng-browser-adapter";
import { CalibratedNarrationAdapter } from "./narration/calibrated-narration-adapter";
import { MiniMaxAsyncNarrationAdapter } from "./narration/minimax-narration-adapter";
import { MiniMaxNarrationFileStager } from "./narration/minimax-narration-file-stager";
import { decodeMiniMaxDownloadedOutput } from "./narration/minimax-output-decoder";
import { WorkerMiniMaxNarrationFileDecoder } from "./narration/worker-minimax-narration-file-decoder";
import { minimaxBaseUrlForRegion } from "./shared/settings-contract";

const trustedChromeExecutableCandidates = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
] as const;

startDesktopApplication({
  applicationName: copy["app.name"],
  createProductionServices,
});

async function createProductionServices(
  context: Readonly<DesktopProductionServicesContext>,
): Promise<DesktopProductionServices> {
  const batchAgentDiagnosticStore = new BatchAgentDiagnosticStore(
    context.applicationSupportDirectory,
  );
  const localBatchAgentRunner = new LocalBatchAgentRunner(
    new ProjectBatchAgentRuntimeResolver({
      homePath: context.homeDirectory,
      pathValue: process.env.PATH ?? "",
      installationStore: context.installationStore,
      synchronizeCliInstallations: context.synchronizeCliInstallations,
    }),
    {
      diagnostics: {
        flush: () => batchAgentDiagnosticStore.flush(),
        report: batchAgentDiagnosticStore.createSink(),
      },
    },
  );
  const fileDecoder = new WorkerMiniMaxNarrationFileDecoder(
    join(__dirname, "minimax-narration-decoder-worker.js"),
  );
  const fileStager = new MiniMaxNarrationFileStager({
    stagingRoot: join(
      context.applicationSupportDirectory,
      "runtime",
      "narration-staging",
    ),
    decodeFile: (request, signal) => fileDecoder.decodeFile(request, signal),
  });
  // A poisoned runtime staging directory disables formal provider downloads,
  // but must not prevent the local Project UI from opening for recovery.
  await fileStager.initialize().catch(() => undefined);
  const narrationAdapter = new CalibratedNarrationAdapter(
    (resolveProviderSpeed) =>
      new MiniMaxAsyncNarrationAdapter({
        resolveApiKey: () =>
          context.secretStore.get("secret_slot_minimax_api_key"),
        resolveBaseUrl: async () =>
          minimaxBaseUrlForRegion(
            await context.secretStore.getMiniMaxApiRegion(),
          ),
        resolveProviderSpeed,
        decodeDownloadedOutput: decodeMiniMaxDownloadedOutput,
        stageDownloadedOutput: (input) =>
          fileStager.stageDownloadedOutput(input),
        releaseStagedOutput: (token) =>
          fileStager.releaseStagedOutput(token),
      }),
  );

  return {
    batchAgentRunner: localBatchAgentRunner,
    narrationAdapter,
    browserImageAutomationFactory: async () =>
      createProductionJimengBrowserImageGenerator({
        applicationSupportDirectory: context.applicationSupportDirectory,
        trustedChromeExecutablePath: await discoverTrustedChromeExecutable(),
      }),
    narrationFileStager: fileStager,
  };
}

async function discoverTrustedChromeExecutable(): Promise<string> {
  for (const candidate of trustedChromeExecutableCandidates) {
    try {
      const before = await lstat(candidate, { bigint: true });
      if (
        before.isSymbolicLink() ||
        !before.isFile() ||
        (before.mode & 0o111n) === 0n
      ) {
        continue;
      }
      const canonical = await realpath(candidate);
      if (canonical !== candidate) {
        continue;
      }
      await access(candidate, fileSystemConstants.X_OK);
      const after = await lstat(candidate, { bigint: true });
      if (
        after.isSymbolicLink() ||
        !after.isFile() ||
        after.dev !== before.dev ||
        after.ino !== before.ino ||
        after.ctimeNs !== before.ctimeNs ||
        after.mode !== before.mode
      ) {
        continue;
      }
      return canonical;
    } catch {
      // Continue through the fixed application-owned discovery list.
    }
  }
  throw new BrowserImageGeneratorProblem("browser.chrome_unavailable", true);
}
