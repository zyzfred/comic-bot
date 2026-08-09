import { describe, expect, it } from "vitest";

import {
  assertNarrationVoiceAssetsDocument,
  NarrationVoiceAssetsContractProblem,
  serializeNarrationVoiceAssetsDocument,
  type NarrationVoiceAssetsDocument,
} from "../../src/shared/narration-voice-assets-contract";

describe("narration voice assets contract", () => {
  it("canonically stores local gender assignments and cached preview assets", () => {
    const document: NarrationVoiceAssetsDocument = {
      schemaVersion: 1,
      genderAssignments: [
        { voiceId: "clone_zhang", gender: "female" },
        { voiceId: "clone_han", gender: "male" },
      ],
      previews: [
        {
          voiceId: "clone_han",
          cacheKey: "a".repeat(64),
          relativePath: `sources/narration/voice-preview.${"b".repeat(64)}.mp3`,
          sha256: "b".repeat(64),
          byteLength: 7,
          mediaType: "audio/mpeg",
          durationMilliseconds: 2_400,
          sampleRateHz: 32_000,
          channels: 1,
        },
      ],
    };

    expect(assertNarrationVoiceAssetsDocument(document)).toBe(document);
    expect(JSON.parse(serializeNarrationVoiceAssetsDocument(document))).toEqual({
      schemaVersion: 1,
      genderAssignments: [
        { voiceId: "clone_han", gender: "male" },
        { voiceId: "clone_zhang", gender: "female" },
      ],
      previews: document.previews,
    });
  });

  it("rejects duplicate voice assignments and provider-shaped fields", () => {
    const document = {
      schemaVersion: 1,
      genderAssignments: [
        { voiceId: "clone_han", gender: "male" },
        { voiceId: "clone_han", gender: "female", provider: "minimax" },
      ],
      previews: [],
    };

    expect(() => assertNarrationVoiceAssetsDocument(document)).toThrowError(
      expect.objectContaining<Partial<NarrationVoiceAssetsContractProblem>>({
        code: "narration_voice_assets.schema_invalid",
      }),
    );
  });
});
