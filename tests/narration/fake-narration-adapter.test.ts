import { expect, test } from "vitest";

import { FakeAsyncNarrationAdapter } from "../../src/narration/fake-narration-adapter";

test("the deterministic narration adapter exposes an asynchronous artifact with real timing gaps", async () => {
  const adapter = new FakeAsyncNarrationAdapter([
    {
      taskId: "task_fixture_001",
      fileId: "file_fixture_001",
      processingQueries: 1,
      artifact: {
        audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
        mediaType: "audio/mpeg",
        durationMilliseconds: 2_800,
        sampleRateHz: 32_000,
        channels: 1,
        sentenceTimings: [
          {
            id: "sentence_001",
            text: "山门夜雨。",
            startMilliseconds: 0,
            endMilliseconds: 1_100
          },
          {
            id: "sentence_002",
            text: "少年归来。",
            startMilliseconds: 1_300,
            endMilliseconds: 2_600
          }
        ]
      }
    }
  ]);

  const submission = await adapter.submit({
    text: "山门夜雨。少年归来。",
    model: "speech-2.8-hd",
    voiceId: "male-fantasy-fixture",
    language: "zh-CN",
    charactersPerMinute: 300,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.2,
      paragraph: 0.3
    },
    audio: {
      format: "mp3",
      sampleRateHz: 32_000,
      bitrateBitsPerSecond: 128_000,
      channels: 1
    }
  });

  expect(submission).toEqual({ taskId: "task_fixture_001" });
  expect(adapter.submittedRequests()).toEqual([
    {
      text: "山门夜雨。少年归来。",
      model: "speech-2.8-hd",
      voiceId: "male-fantasy-fixture",
      language: "zh-CN",
      charactersPerMinute: 300,
      pausesSeconds: {
        intraSentence: 0.1,
        interSentence: 0.2,
        paragraph: 0.3
      },
      audio: {
        format: "mp3",
        sampleRateHz: 32_000,
        bitrateBitsPerSecond: 128_000,
        channels: 1
      }
    }
  ]);
  await expect(adapter.query(submission.taskId)).resolves.toEqual({
    taskId: "task_fixture_001",
    status: "processing"
  });
  await expect(adapter.query(submission.taskId)).resolves.toEqual({
    taskId: "task_fixture_001",
    status: "succeeded",
    fileId: "file_fixture_001"
  });
  await expect(adapter.download("file_fixture_001")).resolves.toEqual({
    audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
    mediaType: "audio/mpeg",
    durationMilliseconds: 2_800,
    sampleRateHz: 32_000,
    channels: 1,
    sentenceTimings: [
      {
        id: "sentence_001",
        text: "山门夜雨。",
        startMilliseconds: 0,
        endMilliseconds: 1_100
      },
      {
        id: "sentence_002",
        text: "少年归来。",
        startMilliseconds: 1_300,
        endMilliseconds: 2_600
      }
    ]
  });
});
