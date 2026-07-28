import Ajv2020 from "ajv/dist/2020.js";

import pronunciationLexiconSchema from "../../docs/schemas/pronunciation-lexicon.schema.json";
import {
  isNarrationPronunciationDictionary,
  type NarrationPronunciationEntry,
} from "./narration-contract";

export interface PronunciationLexiconDocument {
  schemaVersion: 1;
  entries: NarrationPronunciationEntry[];
}

export interface PronunciationLexiconSnapshot {
  revision: string;
  entries: NarrationPronunciationEntry[];
}

export type PronunciationLexiconProblemCode =
  | "pronunciation_lexicon.schema_invalid"
  | "pronunciation_lexicon.semantic_invalid";

export class PronunciationLexiconContractProblem extends Error {
  constructor(
    readonly code: PronunciationLexiconProblemCode,
    readonly issues: readonly string[] = [],
  ) {
    super(code);
    this.name = "PronunciationLexiconContractProblem";
  }
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validatePronunciationLexicon =
  ajv.compile<PronunciationLexiconDocument>(pronunciationLexiconSchema);

export function assertPronunciationLexiconDocument(
  value: unknown,
): PronunciationLexiconDocument {
  if (!validatePronunciationLexicon(value)) {
    throw new PronunciationLexiconContractProblem(
      "pronunciation_lexicon.schema_invalid",
      (validatePronunciationLexicon.errors ?? []).map(
        ({ instancePath, keyword }) => `${instancePath || "/"}:${keyword}`,
      ),
    );
  }
  if (!isNarrationPronunciationDictionary(value.entries)) {
    throw new PronunciationLexiconContractProblem(
      "pronunciation_lexicon.semantic_invalid",
      ["entries"],
    );
  }
  return value;
}

export function serializePronunciationLexiconDocument(value: unknown): string {
  const document = assertPronunciationLexiconDocument(value);
  return `${JSON.stringify(
    {
      schemaVersion: document.schemaVersion,
      entries: document.entries.map(({ term, pronunciation }) => ({
        term,
        pronunciation,
      })),
    },
    null,
    2,
  )}\n`;
}
