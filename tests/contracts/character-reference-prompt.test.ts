import { expect, test } from "vitest";

import { characterReferenceGenerationNegativePrompt } from "../../src/shared/character-reference-prompt";

test("Character Reference generation ignores legacy reverse prompts and submits an empty value", () => {
  expect(
    characterReferenceGenerationNegativePrompt({
      negativePrompt: "侧身、半身、复杂背景",
    }),
  ).toBe("");
  expect(characterReferenceGenerationNegativePrompt({})).toBe("");
});
