import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type {
  BatchAgentResolveRequest,
  BatchAgentRunRequest,
  BatchAgentRunner,
} from "../../../src/agents/batch-agent-runner";
import type { BgmAdapter } from "../../../src/bgm/bgm-adapter";
import type {
  ProductionUtilityRuntime,
  ProductionUtilityRuntimeContext,
} from "../../../src/engine/production-utility-host";
import { RemoteBrowserImageGenerator } from "../../../src/images/remote-browser-image-generator";
import { RemoteDeliverySecretScanner } from "../../../src/engine/remote-delivery-secret-scanner";
import { productionUtilityProtocolVersion } from "../../../src/engine/utility-transport";
import type {
  BrowserImageGenerationCheckpoint,
  BrowserImageGenerationOutcome,
  BrowserImageReferenceUploadCapability,
  BrowserImageReferenceUploadGrant,
  JimengBrowserAutomation,
  JimengBrowserAutomationGenerationRequest,
} from "../../../src/images/browser-image-generator";
import type { DesktopProductionServices } from "../../../src/main/desktop-application-host";
import { FakeAsyncNarrationAdapter } from "../../../src/narration/fake-narration-adapter";
import { LocalFfmpegRenderAdapter } from "../../../src/render/local-ffmpeg-render-adapter";

const fixtureSentence = "少年踏入山门，抬头看见云海翻涌。";
const fixtureDurationFrames = 30;
const candidateFixturePng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAkAAAAQAQAAAADsM2juAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAACYktHRAAB3YoTpAAAAAd0SU1FB+oHHQAgOjjQPAYAAAAldEVYdGRhdGU6Y3JlYXRlADIwMjYtMDctMjlUMDA6MzI6NTgrMDA6MDDbDN8fAAAAJXRFWHRkYXRlOm1vZGlmeQAyMDI2LTA3LTI5VDAwOjMyOjU4KzAwOjAwqlFnowAAACh0RVh0ZGF0ZTp0aW1lc3RhbXAAMjAyNi0wNy0yOVQwMDozMjo1OCswMDowMP1ERnwAAAAMSURBVAjXY2AgDQAAADAAAceqhY4AAAAASUVORK5CYII=",
  "base64",
);
const narrationFixtureMp3 = Buffer.from(
  "SUQzBAAAAAAAIlRTU0UAAAAOAAADTGF2ZjYyLjMuMTAwAAAAAAAAAAAAAAD/+yjAAAAAAAAAAAAAAAAAAAAAAABJbmZvAAAADwAAAB0AABEEABMTExsbGyMjIyMsLCw0NDQ0PT09RUVFRU5OTlZWVlZfX19nZ2dwcHBweHh4gYGBgYmJiZGRkZGampqioqKiq6urs7OzvLy8vMTExM3Nzc3V1dXe3t7e5ubm7+/v7/f39////wAAAABMYXZjNjIuMTEAAAAAAAAAAAAAAAAkA0AAAAAAAAARBE3dV90AAAD/+xjEAAPAAAGkAAAAIAAANIAAAARMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEPYPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEewPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEuIPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/+xjEwgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVU=",
  "base64",
);

export async function createFixtureDesktopProductionServices(): Promise<
  DesktopProductionServices
> {
  return {
    browserImageAutomationFactory: () =>
      new PackagedFixtureJimengAutomation(),
  };
}

export async function createFixtureProductionUtilityRuntime(
  context: ProductionUtilityRuntimeContext,
): Promise<ProductionUtilityRuntime> {
  const browserImageGenerator = new RemoteBrowserImageGenerator((message) =>
    context.postMessage(message),
  );
  const renderAdapter = await LocalFfmpegRenderAdapter.discover({
    preflightTimeoutMs: 3_000,
    operationTimeoutMs: 30_000,
    signal: context.signal,
  });
  const deliverySecretScanner = new RemoteDeliverySecretScanner((message) =>
    context.postMessage(message),
  );
  const narrationAdapter = new FakeAsyncNarrationAdapter([
    {
      taskId: "task_packaged_fixture_narration",
      fileId: "file_packaged_fixture_narration",
      processingQueries: 0,
      artifact: {
        audioBytes: narrationFixtureMp3,
        mediaType: "audio/mpeg",
        durationMilliseconds: 1_000,
        sampleRateHz: 32_000,
        channels: 1,
        sentenceTimings: [
          {
            id: "sentence_packaged_fixture_1",
            text: fixtureSentence,
            startMilliseconds: 0,
            endMilliseconds: 1_000,
          },
        ],
      },
    },
  ]);
  let cancelled = false;

  const cancel = (): void => {
    if (cancelled) return;
    cancelled = true;
    renderAdapter.cancel();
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
      agentRunner: new PackagedFixtureAgentRunner(),
      narrationAdapter,
      narrationPollIntervalMs: 1,
      narrationPreviewTimeoutMs: 1_000,
      bgmAdapter: new PackagedFixtureBgmAdapter(),
      browserImageGenerator,
      renderAdapter,
      deliverySecretScanner,
    },
    receiveParentMessage(message) {
      switch (message.kind) {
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
    async refreshRenderTools() {},
    cancel,
    async close() {
      cancel();
      deliverySecretScanner.close();
      await browserImageGenerator.close().catch(() => undefined);
    },
  };
}

class PackagedFixtureAgentRunner implements BatchAgentRunner {
  async cancel(_runId: string): Promise<boolean> {
    return false;
  }

  async resolve(request: BatchAgentResolveRequest) {
    return {
      kind: "codex" as const,
      installationId: `cli_installation_fixture_${request.profileId}`,
      version: "1.0.0",
      model: "fixture-deterministic",
      adapterVersion: "packaged-fixture-agent/v1",
      executionFingerprint: "8".repeat(64),
    };
  }

  async run(request: BatchAgentRunRequest) {
    const context = request.taskContext;
    const sentence = fixtureSentenceFor(request);
    const startCharacter = request.sourceText.indexOf(sentence);
    const evidence = [
      {
        startCharacter,
        endCharacter: startCharacter + sentence.length,
      },
    ];

    if (context?.kind === "character_design") {
      return {
        structuredOutput: {
          schemaVersion: 1,
          sourceId: request.source.id,
          sourceSha256: request.source.sha256,
          analysisSha256: context.analysisSha256,
          agentRunId: request.runId,
          protagonists: [
            {
              id: "character_storyboard_hero",
              name: "少年",
              aliases: [],
              evidence,
              states: [
                {
                  id: "character_state_storyboard_hero",
                  label: "少年时期",
                  triggerDescription: "少年进入山门",
                  clothingDescription: "朴素青布短衫",
                  evidence,
                  characterDesign: {
                    id: "character_design_storyboard_hero",
                    identityPrompt: "少年，朴素青布短衫，高束发，眼神坚定",
                    negativePrompt: "现代服装，文字，水印",
                    visualProfile: {
                      height: "一米七五",
                      occupation: "外门弟子",
                      temperament: "沉静坚韧",
                      personality: "克制果决",
                      age: "十六岁",
                      facialFeatures: "眉眼清朗，黑发高束",
                      costumeAndProps: "朴素青布短衫、旧木剑",
                    },
                  },
                },
              ],
            },
          ],
          textIdentities: [
            {
              id: "identity_storyboard_gate",
              kind: "setting",
              name: "山门",
              aliases: [],
              description: "云海之间的古朴石质山门",
              negativeDescription: "现代建筑",
              evidence,
            },
          ],
        },
      };
    }

    if (context?.kind === "storyboard") {
      const narrationSegmentIds = context.timeline.narrationSegments.map(
        ({ id }) => id,
      );
      const durationFrames = context.timeline.durationFrames;
      const firstBoundary = Math.floor(durationFrames * 0.3);
      const secondBoundary = Math.floor(durationFrames * 0.8);
      const sourceRatio = context.allowedSourceRatios[0]!;
      return {
        structuredOutput: {
          schemaVersion: 1,
          projectId: context.timeline.projectId,
          sourceId: context.timeline.sourceId,
          episodeId: context.timeline.episodeId,
          timelineSha256: context.timelineSha256,
          beatMapSha256: context.beatMapSha256,
          characterDesignsSha256: context.characterDesignsSha256,
          agentRunId: request.runId,
          fps: 30,
          durationFrames,
          primaryAspectRatio: context.timeline.primaryAspectRatio,
          allowedSourceRatios: context.allowedSourceRatios,
          shots: [
            fixtureStoryboardShot(
              "shot_001",
              0,
              firstBoundary,
              narrationSegmentIds,
              sourceRatio,
              "slow_push_in",
            ),
            fixtureStoryboardShot(
              "shot_002",
              firstBoundary,
              secondBoundary,
              narrationSegmentIds,
              sourceRatio,
              "pan_horizontal",
            ),
            fixtureStoryboardShot(
              "shot_003",
              secondBoundary,
              durationFrames,
              narrationSegmentIds,
              sourceRatio,
              "slow_pull_out",
            ),
          ],
        },
      };
    }

    if (context?.kind === "prompt_compilation") {
      return {
        structuredOutput: {
          schemaVersion: 1,
          projectId: context.storyboard.projectId,
          sourceId: context.storyboard.sourceId,
          episodeId: context.storyboard.episodeId,
          storyboardSha256: context.storyboardSha256,
          characterDesignsSha256: context.characterDesignsSha256,
          imageGenerationConfigurationSha256:
            context.imageGenerationConfigurationSha256,
          agentRunId: request.runId,
          prompts: context.storyboard.shots.map((shot) => ({
            id: `prompt_${shot.id.slice("shot_".length)}`,
            shotId: shot.id,
            prompt: `仙侠写实静态漫画，${shot.id}，人物面部清晰，竖屏构图`,
            negativePrompt: "文字，水印，模糊，现代服装",
            characterStateIds: shot.characterStateIds,
            textIdentityIds: shot.textIdentityIds,
          })),
        },
      };
    }

    return {
      structuredOutput: {
        schemaVersion: 2,
        sourceId: request.source.id,
        sourceSha256: request.source.sha256,
        agentRunId: request.runId,
        sections: request.structure.sections,
        narrationText: request.structure.narrationText,
        narrationUnits: [
          {
            id: "narration_unit_packaged_fixture",
            text: sentence,
            kind: "sentence",
            sourceSpan: evidence[0],
          },
        ],
        storyBeats: [
          {
            id: "story_beat_packaged_fixture",
            summary: sentence,
            kind: "ending_hook",
            sourceSpan: evidence[0],
            importance: 0.8,
          },
        ],
        boundaryCandidates: [
          {
            id: "boundary_packaged_fixture",
            afterNarrationUnitId: "narration_unit_packaged_fixture",
            storyCompleteness: 0.9,
            reason: "叙事节点已完整",
            endsWithHook: true,
          },
        ],
        protagonistCandidates: [],
      },
    };
  }
}

class PackagedFixtureBgmAdapter implements BgmAdapter {
  readonly analysisVersion = "packaged-fixture-bgm/v1";

  async analyze() {
    return {
      durationFrames: fixtureDurationFrames,
      sampleRateHz: 8_000,
      channels: 1,
      bpm: 120,
      integratedLoudnessLufs: -18,
      waveform: [0.1, 0.6, 1, 0.4],
      beats: [
        { frame: 0, strength: 1, kind: "downbeat" as const },
        { frame: 10, strength: 0.8, kind: "beat" as const },
        { frame: 24, strength: 0.9, kind: "beat" as const },
      ],
      sections: [
        {
          startFrame: 0,
          endFrame: fixtureDurationFrames,
          energy: 0.6,
          label: "推进",
        },
      ],
    };
  }

  async renderRoughMix(request: Parameters<BgmAdapter["renderRoughMix"]>[0]) {
    await mkdir(dirname(request.outputPath), { recursive: true });
    const audioFile = await writePcmWaveFixture(
      request.outputPath,
      request.durationFrames,
      48_000,
      2,
    );
    return {
      audioFile,
      mediaType: "audio/wav" as const,
      sampleRateHz: 48_000,
      channels: 2,
      durationFrames: request.durationFrames,
      integratedLoudnessLufs: -16,
    };
  }
}

class PackagedFixtureJimengAutomation implements JimengBrowserAutomation {
  readonly adapterVersion = "jimeng-browser/v1" as const;
  private opened = false;
  private authenticated = false;
  private closed = false;
  private generationSequence = 0;
  private readonly stagedRoots = new Map<string, string>();

  async open() {
    this.opened = true;
    return {
      status: this.authenticated ? "ready" as const : "login_required" as const,
    };
  }

  async acknowledgeHumanTakeover() {
    if (!this.opened) {
      return { status: "login_required" as const };
    }
    this.authenticated = true;
    return { status: "ready" as const };
  }

  async authorizeReferenceUpload(
    grant: BrowserImageReferenceUploadGrant,
  ): Promise<BrowserImageReferenceUploadCapability> {
    return {
      adapterVersion: "jimeng-browser/v1",
      token: `reference_cap_fixture_${grant.uploadId}`,
    };
  }

  async releaseReferenceUpload(): Promise<void> {}

  async generate(
    request: JimengBrowserAutomationGenerationRequest,
    checkpoint?: BrowserImageGenerationCheckpoint,
  ): Promise<BrowserImageGenerationOutcome> {
    if (!this.authenticated) {
      return { status: "login_required" };
    }
    if (checkpoint === undefined) {
      return {
        status: "submitting",
        checkpoint: {
          adapterVersion: "jimeng-browser/v1",
          phase: "submitting",
          shotId: request.shotId,
          generationInputSha256: request.generationInputSha256,
          baselineSubmissionIds: [],
          startedAt: "2026-07-30T00:00:00.000Z",
        },
      };
    }
    if (checkpoint.phase === "submitting") {
      return {
        status: "submitted",
        checkpoint: {
          adapterVersion: "jimeng-browser/v1",
          phase: "submitted",
          shotId: request.shotId,
          generationInputSha256: request.generationInputSha256,
          submissionId: `submission_fixture_${request.shotId}`,
        },
      };
    }
    return {
      status: "completed",
      submissionId: checkpoint.submissionId,
      candidates: await Promise.all(
        ([1, 2, 3, 4] as const).map((ordinal) =>
          this.stageCandidate(request.shotId, ordinal),
        ),
      ),
      failedOrdinals: [],
    };
  }

  async releaseStagedCandidate(stagingToken: string): Promise<void> {
    const root = this.stagedRoots.get(stagingToken);
    this.stagedRoots.delete(stagingToken);
    if (root !== undefined) {
      await rm(root, { recursive: true, force: true });
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const roots = [...new Set(this.stagedRoots.values())];
    this.stagedRoots.clear();
    await Promise.all(
      roots.map((root) => rm(root, { recursive: true, force: true })),
    );
  }

  private async stageCandidate(
    shotId: string,
    ordinal: 1 | 2 | 3 | 4,
  ) {
    this.generationSequence += 1;
    const root = await mkdtemp(join(tmpdir(), "static-comic-e2e-image-"));
    const stagingToken =
      `image_stage_${shotId}_${ordinal}_${this.generationSequence}`;
    const stagingPath = join(root, `${stagingToken}.png`);
    await writeFile(stagingPath, candidateFixturePng, { mode: 0o600 });
    this.stagedRoots.set(stagingToken, root);
    return {
      ordinal,
      stagingToken,
      stagingPath,
      byteLength: candidateFixturePng.byteLength,
      sha256: sha256(candidateFixturePng),
      mediaType: "image/png" as const,
      width: 9,
      height: 16,
    };
  }
}

function fixtureSentenceFor(request: BatchAgentRunRequest): string {
  if (request.sourceText.includes(fixtureSentence)) {
    return fixtureSentence;
  }
  const narrationText = request.structure.narrationText.trim();
  return narrationText.length > 0 ? narrationText : request.sourceText;
}

function fixtureStoryboardShot(
  id: string,
  startFrame: number,
  endFrame: number,
  narrationSegmentIds: string[],
  sourceRatio: "9:16" | "16:9" | "21:9" | "3:4" | "4:3",
  motionType: "slow_push_in" | "slow_pull_out" | "pan_horizontal",
) {
  const fullCrop = { x: 0, y: 0, width: 1, height: 1 };
  const closeCrop = { x: 0.05, y: 0.05, width: 0.9, height: 0.9 };
  const motionCrops = {
    slow_push_in: { startCrop: fullCrop, endCrop: closeCrop },
    slow_pull_out: { startCrop: closeCrop, endCrop: fullCrop },
    pan_horizontal: {
      startCrop: { x: 0, y: 0.05, width: 0.9, height: 0.9 },
      endCrop: { x: 0.1, y: 0.05, width: 0.9, height: 0.9 },
    },
  } as const;
  return {
    id,
    startFrame,
    endFrame,
    narrationSegmentIds: [...narrationSegmentIds],
    narrativeBeat: "少年进入山门",
    visualDescription: `${id} 的确定性画面描述`,
    scene: "云海中的山门",
    characters: ["少年"],
    action: "少年抬头看向翻涌云海",
    expression: "沉静而坚定",
    composition: "主体居中，保留纵向裁切空间",
    lighting: "清晨柔光",
    props: [],
    characterStateIds: ["character_state_storyboard_hero"],
    textIdentityIds: ["identity_storyboard_gate"],
    sourceRatio,
    motion: {
      type: motionType,
      ...motionCrops[motionType],
      easing: "ease_in_out" as const,
    },
  };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function writePcmWaveFixture(
  path: string,
  durationFrames: number,
  sampleRateHz: number,
  channels: 1 | 2,
): Promise<{ path: string; sha256: string; byteLength: number }> {
  const bytesPerSample = 2;
  const sampleCount = Math.round((durationFrames / 30) * sampleRateHz);
  const dataBytes = sampleCount * channels * bytesPerSample;
  const header = Buffer.alloc(44);
  writePcmWaveHeader(header, dataBytes, sampleRateHz, channels);

  const file = await open(path, "w", 0o600);
  try {
    await file.writeFile(header);
    await file.truncate(header.byteLength + dataBytes);
    await file.sync();
  } finally {
    await file.close();
  }

  const hash = createHash("sha256").update(header);
  const zeros = Buffer.alloc(1024 * 1024);
  let remaining = dataBytes;
  while (remaining > 0) {
    const length = Math.min(remaining, zeros.byteLength);
    hash.update(zeros.subarray(0, length));
    remaining -= length;
  }
  return {
    path,
    sha256: hash.digest("hex"),
    byteLength: header.byteLength + dataBytes,
  };
}

function writePcmWaveHeader(
  header: Buffer,
  dataBytes: number,
  sampleRateHz: number,
  channels: 1 | 2,
): void {
  const bytesPerSample = 2;
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRateHz, 24);
  header.writeUInt32LE(sampleRateHz * channels * bytesPerSample, 28);
  header.writeUInt16LE(channels * bytesPerSample, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(dataBytes, 40);
}
