import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RemoteNarrationAdapter } from "../../src/narration/remote-narration-adapter";
import { productionUtilityProtocolVersion } from "../../src/engine/utility-transport";
import type { NarrationSynthesisRequest } from "../../src/narration/narration-adapter";

describe("RemoteNarrationAdapter", () => {
  it("round-trips every provider-neutral operation without transporting credentials", async () => {
    const postMessage = vi.fn();
    const adapter = new RemoteNarrationAdapter(postMessage);

    const voices = adapter.listVoices();
    const voicesRequest = lastRequest(postMessage);
    expect(voicesRequest).toMatchObject({
      kind: "narration-adapter-request",
      protocolVersion: productionUtilityProtocolVersion,
      operation: "list_voices",
      payload: {}
    });
    adapter.receive({
      kind: "narration-adapter-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: voicesRequest.id,
      ok: true,
      value: [
        {
          id: "Chinese (Mandarin)_Gentleman",
          name: "Gentleman",
          gender: "male",
          origin: "system",
          providerDescription: "must-not-enter-utility"
        },
        {
          id: "my_clone_001",
          name: "my_clone_001",
          gender: null,
          origin: "cloned"
        }
      ]
    });
    await expect(voices).resolves.toEqual([
      {
        id: "Chinese (Mandarin)_Gentleman",
        name: "Gentleman",
        gender: "male",
        origin: "system"
      },
      {
        id: "my_clone_001",
        name: "my_clone_001",
        gender: null,
        origin: "cloned"
      }
    ]);

    const preview = adapter.preview(fixtureRequest());
    const previewRequest = lastRequest(postMessage);
    expect(previewRequest).toMatchObject({
      kind: "narration-adapter-request",
      protocolVersion: productionUtilityProtocolVersion,
      operation: "preview",
      payload: fixtureRequest()
    });
    expect(JSON.stringify(previewRequest)).not.toMatch(
      /api[-_]?key|authorization|bearer|secret|https?:\/\//iu
    );
    adapter.receive({
      kind: "narration-adapter-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: previewRequest.id,
      ok: true,
      value: fixtureArtifact([])
    });
    await expect(preview).resolves.toEqual(fixtureArtifact([]));

    const submission = adapter.submit(fixtureRequest());
    const submitRequest = lastRequest(postMessage);
    adapter.receive({
      kind: "narration-adapter-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: submitRequest.id,
      ok: true,
      value: { taskId: "task_1", secret: "must-not-enter-utility" }
    });
    await expect(submission).resolves.toEqual({ taskId: "task_1" });

    const query = adapter.query("task_1");
    const queryRequest = lastRequest(postMessage);
    expect(queryRequest).toMatchObject({
      operation: "query",
      payload: { taskId: "task_1" }
    });
    adapter.receive({
      kind: "narration-adapter-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: queryRequest.id,
      ok: true,
      value: {
        taskId: "task_1",
        status: "succeeded",
        fileId: "file_1",
        providerUrl: "must-not-enter-utility"
      }
    });
    await expect(query).resolves.toEqual({
      taskId: "task_1",
      status: "succeeded",
      fileId: "file_1"
    });

    const download = adapter.download("file_1");
    const downloadRequest = lastRequest(postMessage);
    expect(downloadRequest).toMatchObject({
      operation: "download",
      payload: { fileId: "file_1" }
    });
    adapter.receive({
      kind: "narration-adapter-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: downloadRequest.id,
      ok: true,
      value: { ...fixtureArtifact(), rawProviderResponse: "must-not-cross" }
    });
    await expect(download).resolves.toEqual(fixtureArtifact());
  });

  it("preserves a local narration-service configuration problem across the Utility boundary", async () => {
    const postMessage = vi.fn();
    const adapter = new RemoteNarrationAdapter(postMessage);
    const submission = adapter.submit(fixtureRequest());
    const request = lastRequest(postMessage);

    adapter.receive({
      kind: "narration-adapter-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: request.id,
      ok: false,
      problem: {
        code: "narration.configuration_unavailable",
        message: "narration.configuration_unavailable",
        retryable: false,
      },
    });

    await expect(submission).rejects.toMatchObject({
      code: "narration.configuration_unavailable",
      retryable: false,
    });
  });

  it("cancels an in-flight parent request through AbortSignal and ignores its late result", async () => {
    const postMessage = vi.fn();
    const adapter = new RemoteNarrationAdapter(postMessage);
    const controller = new AbortController();
    const query = adapter.query("task_1", { signal: controller.signal });
    const request = lastRequest(postMessage);

    controller.abort();

    await expect(query).rejects.toMatchObject({
      code: "narration.request_cancelled",
      retryable: true
    });
    expect(postMessage).toHaveBeenLastCalledWith({
      kind: "narration-adapter-cancel",
      protocolVersion: productionUtilityProtocolVersion,
      id: request.id
    });
    adapter.receive({
      kind: "narration-adapter-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: request.id,
      ok: true,
      value: { taskId: "task_1", status: "processing" }
    });
    await expect(adapter.query("task_2", { signal: abortedSignal() })).rejects.toMatchObject({
      code: "narration.request_cancelled"
    });
  });

  it("releases a staged artifact that arrives after local cancellation", async () => {
    const postMessage = vi.fn();
    const adapter = new RemoteNarrationAdapter(postMessage);
    const controller = new AbortController();
    const download = adapter.download("file_1", { signal: controller.signal });
    const request = lastRequest(postMessage);

    controller.abort();
    await expect(download).rejects.toMatchObject({
      code: "narration.request_cancelled",
    });
    adapter.receive({
      kind: "narration-adapter-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: request.id,
      ok: true,
      value: {
        audioFile: {
          token: "narration_staging_late_fixture",
          path: "/private/tmp/late-narration.audio.mp3",
          sha256: "a".repeat(64),
          byteLength: 4,
        },
        mediaType: "audio/mpeg",
        durationMilliseconds: 1_000,
        sampleRateHz: 32_000,
        channels: 1,
        sentenceTimings: [
          {
            id: "sentence_1",
            text: "正文。",
            startMilliseconds: 0,
            endMilliseconds: 1_000,
          },
        ],
      },
    });

    expect(postMessage).toHaveBeenLastCalledWith({
      kind: "narration-staged-artifact-release",
      protocolVersion: productionUtilityProtocolVersion,
      token: "narration_staging_late_fixture",
    });
  });

  it("treats a lost submit response across the Utility boundary as uncertain", async () => {
    const postMessage = vi.fn();
    const adapter = new RemoteNarrationAdapter(postMessage);
    const pendingSubmission = adapter.submit(fixtureRequest());
    const request = lastRequest(postMessage);

    adapter.close();

    await expect(pendingSubmission).rejects.toMatchObject({
      code: "narration.submission_uncertain",
      retryable: false,
    });
    expect(postMessage).toHaveBeenLastCalledWith({
      kind: "narration-adapter-cancel",
      protocolVersion: productionUtilityProtocolVersion,
      id: request.id,
    });

    const malformedPostMessage = vi.fn();
    const malformedAdapter = new RemoteNarrationAdapter(malformedPostMessage);
    const malformedSubmission = malformedAdapter.submit(fixtureRequest());
    const malformedRequest = lastRequest(malformedPostMessage);
    malformedAdapter.receive({
      kind: "narration-adapter-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: malformedRequest.id,
      ok: true,
      value: {},
    });
    await expect(malformedSubmission).rejects.toMatchObject({
      code: "narration.submission_uncertain",
      retryable: false,
    });
  });

  it("materializes a verified Main-owned staging file in Utility and releases it in finally", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-remote-narration-"));
    const path = join(rootPath, "narration.audio.mp3");
    const audioBytes = Uint8Array.from([0x49, 0x44, 0x33, 0x04]);
    await writeFile(path, audioBytes, { mode: 0o600 });
    const postMessage = vi.fn();
    const adapter = new RemoteNarrationAdapter(postMessage);

    try {
      const download = adapter.download("file_1");
      const request = lastRequest(postMessage);
      adapter.receive({
        kind: "narration-adapter-response",
        protocolVersion: productionUtilityProtocolVersion,
        id: request.id,
        ok: true,
        value: {
          audioFile: {
            token: "narration_staging_fixture",
            path,
            sha256: createHash("sha256").update(audioBytes).digest("hex"),
            byteLength: audioBytes.byteLength
          },
          mediaType: "audio/mpeg",
          durationMilliseconds: 1_000,
          sampleRateHz: 32_000,
          channels: 1,
          sentenceTimings: [
            {
              id: "sentence_1",
              text: "第一句。",
              startMilliseconds: 0,
              endMilliseconds: 1_000
            }
          ]
        }
      });

      await expect(download).resolves.toEqual({
        audioBytes,
        mediaType: "audio/mpeg",
        durationMilliseconds: 1_000,
        sampleRateHz: 32_000,
        channels: 1,
        sentenceTimings: [
          {
            id: "sentence_1",
            text: "第一句。",
            startMilliseconds: 0,
            endMilliseconds: 1_000
          }
        ]
      });
      expect(postMessage).toHaveBeenLastCalledWith({
        kind: "narration-staged-artifact-release",
        protocolVersion: productionUtilityProtocolVersion,
        token: "narration_staging_fixture"
      });
    } finally {
      adapter.close();
      await rm(rootPath, { recursive: true, force: true });
    }
  });

  it("keeps staged-file verification cancellable after the descriptor arrives", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-remote-cancel-"));
    const path = join(rootPath, "narration.audio.mp3");
    const audioBytes = Uint8Array.from([0x49, 0x44, 0x33, 0x04]);
    await writeFile(path, audioBytes, { mode: 0o600 });
    const postMessage = vi.fn();
    const adapter = new RemoteNarrationAdapter(postMessage);
    const controller = new AbortController();

    try {
      const download = adapter.download("file_1", {
        signal: controller.signal,
      });
      const request = lastRequest(postMessage);
      adapter.receive({
        kind: "narration-adapter-response",
        protocolVersion: productionUtilityProtocolVersion,
        id: request.id,
        ok: true,
        value: {
          audioFile: {
            token: "narration_staging_cancel_during_read",
            path,
            sha256: createHash("sha256").update(audioBytes).digest("hex"),
            byteLength: audioBytes.byteLength,
          },
          mediaType: "audio/mpeg",
          durationMilliseconds: 1_000,
          sampleRateHz: 32_000,
          channels: 1,
          sentenceTimings: [
            {
              id: "sentence_1",
              text: "第一句。",
              startMilliseconds: 0,
              endMilliseconds: 1_000,
            },
          ],
        },
      });
      controller.abort();

      await expect(download).rejects.toMatchObject({
        code: "narration.request_cancelled",
      });
      await vi.waitFor(() =>
        expect(postMessage).toHaveBeenCalledWith({
          kind: "narration-staged-artifact-release",
          protocolVersion: productionUtilityProtocolVersion,
          token: "narration_staging_cancel_during_read",
        }),
      );
    } finally {
      adapter.close();
      await rm(rootPath, { recursive: true, force: true });
    }
  });

  it("rejects malformed parent results and drains pending work when the boundary closes", async () => {
    const postMessage = vi.fn();
    const adapter = new RemoteNarrationAdapter(postMessage);
    const malformed = adapter.download("file_1");
    const malformedRequest = lastRequest(postMessage);
    adapter.receive({
      kind: "narration-adapter-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: malformedRequest.id,
      ok: true,
      value: { ...fixtureArtifact(), audioBytes: new Uint8Array() }
    });
    await expect(malformed).rejects.toMatchObject({
      code: "narration.provider_result_invalid",
      retryable: false
    });

    const pending = adapter.query("task_2");
    const pendingRequest = lastRequest(postMessage);
    adapter.close();
    await expect(pending).rejects.toMatchObject({
      code: "narration.provider_unavailable",
      retryable: true
    });
    expect(postMessage).toHaveBeenLastCalledWith({
      kind: "narration-adapter-cancel",
      protocolVersion: productionUtilityProtocolVersion,
      id: pendingRequest.id
    });
    await expect(adapter.submit(fixtureRequest())).rejects.toMatchObject({
      code: "narration.provider_unavailable"
    });
  });
});

function fixtureRequest(): NarrationSynthesisRequest {
  return {
    text: "第一句。\n第二句。",
    model: "speech-2.8-hd",
    voiceId: "audiobook_male_1",
    language: "zh-CN",
    charactersPerMinute: 300,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1
    },
    audio: {
      format: "mp3",
      sampleRateHz: 32_000,
      bitrateBitsPerSecond: 128_000,
      channels: 1
    }
  };
}

function fixtureArtifact(sentenceTimings = [
  {
    id: "sentence_1",
    text: "第一句。",
    startMilliseconds: 0,
    endMilliseconds: 1_000
  }
]) {
  return {
    audioBytes: Uint8Array.from([1, 2, 3]),
    mediaType: "audio/mpeg" as const,
    durationMilliseconds: 1_000,
    sampleRateHz: 32_000,
    channels: 1 as const,
    sentenceTimings
  };
}

function lastRequest(postMessage: ReturnType<typeof vi.fn>): {
  id: string;
  operation: string;
  payload: unknown;
} & Record<string, unknown> {
  const request = postMessage.mock.calls.at(-1)?.[0];
  expect(request).toBeDefined();
  return request;
}

function abortedSignal(): AbortSignal {
  const controller = new AbortController();
  controller.abort();
  return controller.signal;
}
