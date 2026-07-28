import { describe, expect, it } from "vitest";

import {
  assertPronunciationLexiconDocument,
  PronunciationLexiconContractProblem,
  serializePronunciationLexiconDocument,
  type PronunciationLexiconDocument,
} from "../../src/shared/pronunciation-lexicon-contract";

describe("pronunciation lexicon contract", () => {
  it("validates and deterministically serializes a portable pronunciation lexicon", () => {
    const document: PronunciationLexiconDocument = {
      schemaVersion: 1,
      entries: [
        { term: "韩立", pronunciation: "han2 li4" },
        { term: "掌天瓶", pronunciation: "zhang3 tian1 ping2" },
      ],
    };

    expect(assertPronunciationLexiconDocument(document)).toBe(document);
    expect(serializePronunciationLexiconDocument(document)).toBe(
      `${JSON.stringify(document, null, 2)}\n`,
    );
  });

  it("rejects canonically duplicate terms through the shared narration dictionary rules", () => {
    const document = {
      schemaVersion: 1,
      entries: [
        { term: "é", pronunciation: "ei4" },
        { term: "e\u0301", pronunciation: "yi1" },
      ],
    };

    expect(() => assertPronunciationLexiconDocument(document)).toThrowError(
      expect.objectContaining<Partial<PronunciationLexiconContractProblem>>({
        code: "pronunciation_lexicon.semantic_invalid",
        issues: ["entries"],
      }),
    );
  });

  it("rejects provider delimiters and unknown entry fields at the file boundary", () => {
    const document = {
      schemaVersion: 1,
      entries: [
        {
          term: "韩/立",
          pronunciation: "han2 li4",
          provider: "minimax",
        },
      ],
    };

    expect(() => assertPronunciationLexiconDocument(document)).toThrowError(
      expect.objectContaining<Partial<PronunciationLexiconContractProblem>>({
        code: "pronunciation_lexicon.schema_invalid",
      }),
    );
  });

  it("serializes keys canonically regardless of parsed object key order", () => {
    const document = {
      entries: [{ pronunciation: "han2 li4", term: "韩立" }],
      schemaVersion: 1,
    };

    expect(serializePronunciationLexiconDocument(document)).toBe(
      `${JSON.stringify(
        {
          schemaVersion: 1,
          entries: [{ term: "韩立", pronunciation: "han2 li4" }],
        },
        null,
        2,
      )}\n`,
    );
  });
});
