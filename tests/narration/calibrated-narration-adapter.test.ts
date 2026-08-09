import { expect, test, vi } from "vitest";

import {
  CalibratedNarrationAdapter,
  type ProviderSpeedResolver,
} from "../../src/narration/calibrated-narration-adapter";
import type {
  NarrationAdapter,
  NarrationDownloadedArtifact,
  NarrationSynthesisRequest,
  NarrationVoiceCatalogAdapter,
} from "../../src/narration/narration-adapter";
import {
  isNarrationVoiceCatalogAdapter,
  NarrationAdapterProblem,
} from "../../src/narration/narration-adapter";

test("speed calibration preserves the narration voice catalog capability", async () => {
  const voices = [
    {
      id: "Chinese (Mandarin)_Reliable_Executive",
      name: "沉稳高管",
      gender: "male" as const,
      origin: "system" as const,
    },
    {
      id: "my_clone_001",
      name: "my_clone_001",
      gender: null,
      origin: "cloned" as const,
    },
  ];
  const listVoices = vi.fn(async () => voices);
  const preview = vi.fn();
  const adapter = new CalibratedNarrationAdapter(() =>
    ({
      preview,
      async submit() {
        return { taskId: "task_unused" };
      },
      async query(taskId) {
        return { taskId, status: "processing" };
      },
      async download() {
        throw new Error("unused");
      },
      listVoices,
    }) satisfies NarrationAdapter & NarrationVoiceCatalogAdapter,
  );
  const controller = new AbortController();

  expect(isNarrationVoiceCatalogAdapter(adapter)).toBe(true);
  await expect(
    adapter.listVoices({ signal: controller.signal }),
  ).resolves.toEqual(voices);
  expect(listVoices).toHaveBeenCalledWith({ signal: controller.signal });
  expect(preview).not.toHaveBeenCalled();
});

test("calibration measures speed one before mapping Chinese CPM for preview and generation", async () => {
  const observedSpeeds: number[] = [];
  let submitted = 0;
  const adapter = new CalibratedNarrationAdapter((resolveSpeed) =>
    fixtureAdapter(resolveSpeed, observedSpeeds, () => {
      submitted += 1;
    }),
  );
  const request = narrationRequest();

  await adapter.preview(request);
  await adapter.submit(request);

  expect(observedSpeeds).toHaveLength(3);
  expect(observedSpeeds[0]).toBe(1);
  expect(observedSpeeds[1]).toBeCloseTo(0.8, 5);
  expect(observedSpeeds[2]).toBeCloseTo(0.8, 5);
  expect(submitted).toBe(1);
});

test("cancelling one consumer does not abort a shared voice calibration still needed by another Source", async () => {
  let finishCalibration!: (artifact: NarrationDownloadedArtifact) => void;
  let calibrationSignal: AbortSignal | undefined;
  let calibrationCalls = 0;
  const adapter = new CalibratedNarrationAdapter((resolveSpeed) => ({
    async preview(request, options = {}) {
      const speed = await resolveSpeed({
        model: request.model,
        voiceId: request.voiceId,
        charactersPerMinute: request.charactersPerMinute,
      });
      if (request.pausesSeconds.intraSentence !== 0) {
        return narrationArtifact(3_000);
      }
      expect(speed).toBe(1);
      calibrationCalls += 1;
      calibrationSignal = options.signal;
      return new Promise<NarrationDownloadedArtifact>((resolve, reject) => {
        finishCalibration = resolve;
        options.signal?.addEventListener(
          "abort",
          () => reject(new NarrationAdapterProblem("narration.request_cancelled", true)),
          { once: true },
        );
      });
    },
    async submit(request) {
      const speed = await resolveSpeed({
        model: request.model,
        voiceId: request.voiceId,
        charactersPerMinute: request.charactersPerMinute,
      });
      expect(speed).toBeCloseTo(0.8, 5);
      return { taskId: "task_second_source" };
    },
    async query(taskId) {
      return { taskId, status: "processing" };
    },
    async download() {
      throw new Error("unused");
    },
    async listVoices() {
      return [];
    },
  }));
  const firstController = new AbortController();
  const first = adapter.preview(narrationRequest(), {
    signal: firstController.signal,
  });
  await vi.waitFor(() => expect(calibrationCalls).toBe(1));
  const second = adapter.submit(narrationRequest());

  firstController.abort();

  await expect(first).rejects.toMatchObject({
    code: "narration.request_cancelled",
  });
  expect(calibrationSignal?.aborted).toBe(false);
  finishCalibration(narrationArtifact(30_000));
  await expect(second).resolves.toEqual({ taskId: "task_second_source" });
  expect(calibrationCalls).toBe(1);
});

function fixtureAdapter(
  resolveSpeed: ProviderSpeedResolver,
  observedSpeeds: number[],
  onSubmit: () => void,
): NarrationAdapter & NarrationVoiceCatalogAdapter {
  return {
    async preview(request) {
      const speed = await resolveSpeed({
        model: request.model,
        voiceId: request.voiceId,
        charactersPerMinute: request.charactersPerMinute,
      });
      if (speed === null) {
        throw new Error("missing calibration");
      }
      observedSpeeds.push(speed);
      const calibrationSample = request.pausesSeconds.intraSentence === 0;
      return {
        audioBytes: Uint8Array.of(1),
        mediaType: "audio/mpeg",
        // 200 speakable characters / 30 seconds = 400 CPM at speed 1.
        durationMilliseconds: calibrationSample ? 30_000 : 3_000,
        sampleRateHz: 32_000,
        channels: 1,
        sentenceTimings: [],
      };
    },
    async submit(request) {
      const speed = await resolveSpeed({
        model: request.model,
        voiceId: request.voiceId,
        charactersPerMinute: request.charactersPerMinute,
      });
      if (speed === null) {
        throw new Error("missing calibration");
      }
      observedSpeeds.push(speed);
      onSubmit();
      return { taskId: "task_fixture" };
    },
    async query(taskId) {
      return { taskId, status: "processing" };
    },
    async download() {
      throw new Error("unused");
    },
    async listVoices() {
      return [];
    },
  };
}

function narrationRequest(): NarrationSynthesisRequest {
  return {
    text: "山".repeat(300),
    model: "speech-2.8-hd",
    voiceId: "Chinese (Mandarin)_Gentleman",
    language: "zh-CN",
    charactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
    audio: {
      format: "mp3",
      sampleRateHz: 32_000,
      bitrateBitsPerSecond: 128_000,
      channels: 1,
    },
  };
}

function narrationArtifact(
  durationMilliseconds: number,
): NarrationDownloadedArtifact {
  return {
    audioBytes: Uint8Array.of(1),
    mediaType: "audio/mpeg",
    durationMilliseconds,
    sampleRateHz: 32_000,
    channels: 1,
    sentenceTimings: [],
  };
}
