import { LocalBgmAdapter } from "./bgm/local-bgm-adapter";
import { resolveDefaultBgmSourcePath } from "./bgm/default-bgm";
import {
  startProductionUtilityHost,
  type ProductionUtilityRuntime,
  type ProductionUtilityRuntimeContext,
} from "./engine/production-utility-host";
import { RemoteBatchAgentRunner } from "./engine/remote-batch-agent-runner";
import { RemoteDeliverySecretScanner } from "./engine/remote-delivery-secret-scanner";
import { productionUtilityProtocolVersion } from "./engine/utility-transport";
import { RemoteBrowserImageGenerator } from "./images/remote-browser-image-generator";
import { RemoteNarrationAdapter } from "./narration/remote-narration-adapter";
import { LocalNarrationRetimeAdapter } from "./narration/local-narration-retime-adapter";
import { RefreshableNarrationRetimeAdapter } from "./narration/refreshable-narration-retime-adapter";
import { LocalFfmpegRenderAdapter } from "./render/local-ffmpeg-render-adapter";
import { RefreshableRenderAdapter } from "./render/refreshable-render-adapter";

const parentPort = process.parentPort;

if (parentPort === undefined) {
  throw new Error(
    "The Production Engine must run as an Electron utility process.",
  );
}

startProductionUtilityHost({
  parentPort,
  createRuntime: createReleaseProductionUtilityRuntime,
});

async function createReleaseProductionUtilityRuntime(
  context: ProductionUtilityRuntimeContext,
): Promise<ProductionUtilityRuntime> {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string })
    .resourcesPath;
  const defaultBgmSourcePath = await resolveDefaultBgmSourcePath({
    ...(resourcesPath === undefined ? {} : { resourcesPath }),
    workingDirectory: process.cwd(),
  });
  const batchAgentRunner = new RemoteBatchAgentRunner((message) =>
    context.postMessage(message),
  );
  const narrationAdapter = new RemoteNarrationAdapter((message) =>
    context.postMessage(message),
  );
  const browserImageGenerator = new RemoteBrowserImageGenerator((message) =>
    context.postMessage(message),
  );
  const deliverySecretScanner = new RemoteDeliverySecretScanner((message) =>
    context.postMessage(message),
  );
  const renderAdapter = new RefreshableRenderAdapter();
  const renderDiscovery = LocalFfmpegRenderAdapter.discover({
    preflightTimeoutMs: 3_000,
    signal: context.signal,
  }).catch(() => null);
  const discoverNarrationRetimeAdapter = (signal: AbortSignal) =>
    LocalNarrationRetimeAdapter.discover({
      preflightTimeoutMs: 3_000,
      signal: AbortSignal.any([context.signal, signal]),
    });
  const narrationRetimeAdapter = new RefreshableNarrationRetimeAdapter(
    ({ signal }) => discoverNarrationRetimeAdapter(signal),
  );
  const narrationRetimeDiscovery = discoverNarrationRetimeAdapter(
    context.signal,
  ).catch(() => null);
  let bgmAdapter: LocalBgmAdapter;
  try {
    bgmAdapter = await LocalBgmAdapter.discover({
      preflightTimeoutMs: 3_000,
      signal: context.signal,
    });
  } catch (error) {
    if (context.signal.aborted) {
      throw error;
    }
    // PCM WAV remains available without external tools. Compressed inputs
    // surface bgm.tools_missing through the persisted P80 setup wait.
    bgmAdapter = new LocalBgmAdapter();
  }
  const [discoveredRenderAdapter, discoveredNarrationRetimeAdapter] =
    await Promise.all([renderDiscovery, narrationRetimeDiscovery]);
  if (context.signal.aborted) {
    bgmAdapter.cancel();
    discoveredRenderAdapter?.cancel();
    discoveredNarrationRetimeAdapter?.cancel();
    throw new Error("Production Utility initialization was cancelled.");
  }
  if (discoveredRenderAdapter !== null) {
    renderAdapter.replace(discoveredRenderAdapter);
  }
  if (discoveredNarrationRetimeAdapter !== null) {
    narrationRetimeAdapter.replace(discoveredNarrationRetimeAdapter);
  }

  let cancelled = false;
  const cancel = (): void => {
    if (cancelled) return;
    cancelled = true;
    bgmAdapter.cancel();
    renderAdapter.cancel();
    narrationRetimeAdapter.cancel();
    batchAgentRunner.close();
    narrationAdapter.close();
    browserImageGenerator.receive({
      kind: "browser-image-parent-close",
      protocolVersion: productionUtilityProtocolVersion,
    });
    deliverySecretScanner.receive({
      kind: "delivery-secret-scan-parent-close",
      protocolVersion: productionUtilityProtocolVersion,
    });
  };

  return {
    engineOptions: {
      agentRunner: batchAgentRunner,
      deferPostOpenRecovery: true,
      narrationAdapter,
      narrationRetimeAdapter,
      bgmAdapter,
      ...(defaultBgmSourcePath === undefined ? {} : { defaultBgmSourcePath }),
      browserImageGenerator,
      renderAdapter,
      deliverySecretScanner,
    },
    receiveParentMessage(message) {
      switch (message.kind) {
        case "batch-agent-response":
          batchAgentRunner.receive(message);
          return true;
        case "batch-agent-close":
          batchAgentRunner.close();
          return true;
        case "narration-adapter-response":
          narrationAdapter.receive(message);
          return true;
        case "narration-adapter-close":
          narrationAdapter.close();
          return true;
        case "browser-image-response":
        case "browser-image-parent-close":
          browserImageGenerator.receive(message);
          return true;
        case "delivery-secret-scan-response":
        case "delivery-secret-scan-parent-close":
          deliverySecretScanner.receive(message);
          return true;
        default:
          return false;
      }
    },
    async refreshRenderTools() {
      if (!renderAdapter.available) {
        renderAdapter.replace(
          await LocalFfmpegRenderAdapter.discover({
            preflightTimeoutMs: 3_000,
            signal: context.signal,
          }),
        );
      }
    },
    cancel,
    async close() {
      cancel();
      deliverySecretScanner.close();
      await browserImageGenerator.close().catch(() => undefined);
    },
  };
}
