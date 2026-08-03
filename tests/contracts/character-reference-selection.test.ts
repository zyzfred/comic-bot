import { expect, test } from "vitest";

import { selectedCharacterReferenceId } from "../../src/shared/character-reference-selection";
import type { CharacterDesign } from "../../src/shared/character-design-contract";

const references: CharacterDesign["localReferences"] = [
  {
    id: "local_reference_01",
    relativePath: "characters/references/role/reference-01.png",
    sha256: "1".repeat(64),
    mediaType: "image/png",
  },
  {
    id: "local_reference_02",
    relativePath: "characters/references/role/reference-02.png",
    sha256: "2".repeat(64),
    mediaType: "image/png",
  },
];

test("uses the first persisted reference by default and preserves a valid creator selection", () => {
  const design = {
    id: "character_design_fixture",
    stateId: "character_state_fixture",
    identityPrompt: "青衣修士",
    localReferences: references,
    approvalStatus: "approved",
    userEdited: false,
  } satisfies CharacterDesign;

  expect(selectedCharacterReferenceId(design)).toBe("local_reference_01");
  expect(
    selectedCharacterReferenceId({
      ...design,
      selectedLocalReferenceId: "local_reference_02",
    }),
  ).toBe("local_reference_02");
});
