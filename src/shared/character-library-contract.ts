import Ajv2020 from "ajv/dist/2020.js";

import characterLibraryEntrySchema from "../../docs/schemas/character-library-entry.schema.json";
import type {
  CharacterDesign,
  ManualCharacterDesignDraft,
} from "./character-design-contract";

export interface CharacterLibraryReference {
  fileName: string;
  sha256: string;
  mediaType: "image/jpeg" | "image/png" | "image/webp";
}

export interface CharacterLibraryEntryDocument {
  schemaVersion: 1;
  id: string;
  name: string;
  characterName: string;
  stateLabel: string;
  triggerDescription: string;
  ageDescription?: string;
  clothingDescription?: string;
  formDescription?: string;
  identityPrompt: string;
  referencePrompt?: string;
  negativePrompt?: string;
  references: CharacterLibraryReference[];
}

export interface CharacterLibraryEntryProjection {
  id: string;
  name: string;
  characterName: string;
  stateLabel: string;
  referenceCount: number;
}

export interface CharacterLibrarySnapshot {
  configured: boolean;
  libraryName: string | null;
  entries: CharacterLibraryEntryProjection[];
}

export function defaultCharacterLibraryEntryName(
  characterName: string,
  stateLabel: string,
): string {
  return `${characterName.trim()}－${stateLabel.trim()}`;
}

export function characterLibraryEntryProjection(
  entry: CharacterLibraryEntryDocument,
): CharacterLibraryEntryProjection {
  return {
    id: entry.id,
    name: entry.name,
    characterName: entry.characterName,
    stateLabel: entry.stateLabel,
    referenceCount: entry.references.length,
  };
}

export function manualCharacterDesignDraftFromLibraryEntry(
  entry: CharacterLibraryEntryDocument,
): ManualCharacterDesignDraft {
  return {
    name: entry.characterName,
    stateLabel: entry.stateLabel,
    triggerDescription: entry.triggerDescription,
    ...(entry.ageDescription === undefined
      ? {}
      : { ageDescription: entry.ageDescription }),
    ...(entry.clothingDescription === undefined
      ? {}
      : { clothingDescription: entry.clothingDescription }),
    ...(entry.formDescription === undefined
      ? {}
      : { formDescription: entry.formDescription }),
    identityPrompt: entry.identityPrompt,
    ...(entry.referencePrompt === undefined
      ? {}
      : { referencePrompt: entry.referencePrompt }),
    ...(entry.negativePrompt === undefined
      ? {}
      : { negativePrompt: entry.negativePrompt }),
  };
}

export function characterLibraryEntryFromDesign(input: {
  id: string;
  name: string;
  characterName: string;
  stateLabel: string;
  triggerDescription: string;
  ageDescription?: string;
  clothingDescription?: string;
  formDescription?: string;
  design: Pick<
    CharacterDesign,
    "identityPrompt" | "referencePrompt" | "negativePrompt"
  >;
  references: CharacterLibraryReference[];
}): CharacterLibraryEntryDocument {
  return {
    schemaVersion: 1,
    id: input.id,
    name: input.name,
    characterName: input.characterName,
    stateLabel: input.stateLabel,
    triggerDescription: input.triggerDescription,
    ...(input.ageDescription === undefined
      ? {}
      : { ageDescription: input.ageDescription }),
    ...(input.clothingDescription === undefined
      ? {}
      : { clothingDescription: input.clothingDescription }),
    ...(input.formDescription === undefined
      ? {}
      : { formDescription: input.formDescription }),
    identityPrompt: input.design.identityPrompt,
    ...(input.design.referencePrompt === undefined
      ? {}
      : { referencePrompt: input.design.referencePrompt }),
    ...(input.design.negativePrompt === undefined
      ? {}
      : { negativePrompt: input.design.negativePrompt }),
    references: input.references.map((reference) => ({ ...reference })),
  };
}

export class CharacterLibraryContractProblem extends Error {
  constructor(
    readonly code: "character_library.schema_invalid" | "character_library.semantic_invalid",
  ) {
    super(code);
    this.name = "CharacterLibraryContractProblem";
  }
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateCharacterLibraryEntry =
  ajv.compile<CharacterLibraryEntryDocument>(characterLibraryEntrySchema);

export function assertValidCharacterLibraryEntry(
  value: unknown,
): CharacterLibraryEntryDocument {
  if (!validateCharacterLibraryEntry(value)) {
    throw new CharacterLibraryContractProblem("character_library.schema_invalid");
  }
  const references = new Set<string>();
  for (const reference of value.references) {
    const extension =
      reference.mediaType === "image/png"
        ? "png"
        : reference.mediaType === "image/jpeg"
          ? "jpg"
          : "webp";
    if (
      reference.fileName !== `${reference.sha256}.${extension}` ||
      references.has(reference.sha256)
    ) {
      throw new CharacterLibraryContractProblem(
        "character_library.semantic_invalid",
      );
    }
    references.add(reference.sha256);
  }
  return value;
}
