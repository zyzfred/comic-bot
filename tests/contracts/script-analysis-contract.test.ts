import { expect, test } from "vitest";

import {
  ScriptAnalysisContractProblem,
  assertValidScriptAnalysis,
  extractScriptStructure,
  type ScriptAnalysisDocument,
} from "../../src/shared/script-analysis-contract";

test("script structure removes standalone headings while preserving ordered paragraphs and dialogue", () => {
  const sourceText = [
    "【爆款 Hook】:  ",
    "第一段。",
    "",
    "【改写后小说内容】：",
    "正文一。",
    "",
    "“对白不应被改写。”",
    "",
    "【结尾钩子】",
    "结尾。",
  ].join("\r\n");

  expect(extractScriptStructure(sourceText)).toEqual({
    sections: [
      {
        id: "section_1",
        kind: "hook",
        heading: "【爆款 Hook】:",
        headingNarrated: false,
        content: "第一段。",
        sourceSpan: { startCharacter: 14, endCharacter: 18 },
      },
      {
        id: "section_2",
        kind: "body",
        heading: "【改写后小说内容】：",
        headingNarrated: false,
        content: "正文一。\n\n“对白不应被改写。”",
        sourceSpan: { startCharacter: 34, endCharacter: 52 },
      },
      {
        id: "section_3",
        kind: "ending_hook",
        heading: "【结尾钩子】",
        headingNarrated: false,
        content: "结尾。",
        sourceSpan: { startCharacter: 64, endCharacter: 67 },
      },
    ],
    narrationText: "第一段。\n\n正文一。\n\n“对白不应被改写。”\n\n结尾。",
  });
});

test.each([
  [
    "missing",
    (document: Record<string, unknown>) => delete document.narrationUnits,
  ],
  [
    "empty",
    (document: Record<string, unknown>) => (document.narrationUnits = []),
  ],
])(
  "script analysis rejects %s narration units at the schema boundary",
  (_, mutate) => {
    const fixture = analysisFixture();
    const document = structuredClone(fixture.document) as unknown as Record<
      string,
      unknown
    >;
    mutate(document);

    expect(() =>
      assertValidScriptAnalysis(document, fixture.expectations),
    ).toThrowError(
      expect.objectContaining<Partial<ScriptAnalysisContractProblem>>({
        code: "script_analysis.schema_invalid",
      }),
    );
  },
);

test.each(["storyBeats", "boundaryCandidates"] as const)(
  "script analysis rejects an empty %s collection",
  (field) => {
    const fixture = analysisFixture();
    fixture.document[field] = [];

    expectContractProblem(
      () => assertValidScriptAnalysis(fixture.document, fixture.expectations),
      "script_analysis.schema_invalid",
      `/${field}:minItems`,
    );
  },
);

test("script analysis v2 rejects the provisional v1 artifact version", () => {
  const fixture = analysisFixture();
  const provisional = {
    ...fixture.document,
    schemaVersion: 1,
  };

  expectContractProblem(
    () => assertValidScriptAnalysis(provisional, fixture.expectations),
    "script_analysis.schema_invalid",
    "/schemaVersion:const",
  );
});

test("script analysis accepts a 160-character Agent Run ID", () => {
  const fixture = analysisFixture();
  const agentRunId = runIdWithLength(160);
  fixture.document.agentRunId = agentRunId;
  fixture.expectations.agentRunId = agentRunId;

  expect(
    assertValidScriptAnalysis(fixture.document, fixture.expectations),
  ).toBe(fixture.document);
});

test("script analysis rejects a 161-character Agent Run ID", () => {
  const fixture = analysisFixture();
  const agentRunId = runIdWithLength(161);
  fixture.document.agentRunId = agentRunId;
  fixture.expectations.agentRunId = agentRunId;

  expectContractProblem(
    () => assertValidScriptAnalysis(fixture.document, fixture.expectations),
    "script_analysis.schema_invalid",
    "/agentRunId:maxLength",
  );
});

test("script analysis accepts canonical sections independently of JSON property order", () => {
  const fixture = analysisFixture();
  fixture.document.sections = fixture.document.sections.map((section) => ({
    kind: section.kind,
    content: section.content,
    sourceSpan: {
      endCharacter: section.sourceSpan.endCharacter,
      startCharacter: section.sourceSpan.startCharacter,
    },
    headingNarrated: section.headingNarrated,
    heading: section.heading,
    id: section.id,
  }));

  expect(
    assertValidScriptAnalysis(fixture.document, fixture.expectations),
  ).toBe(fixture.document);
});

test("only standalone bracket headings are removed and unknown headings remain structured", () => {
  const sourceText = [
    "内文提到【爆款 Hook】：但它不是独立行。",
    "　【body】 ：　",
    "正文。",
    "【自定义段落】",
    "补充。",
  ].join("\r\n");

  const structure = extractScriptStructure(sourceText);

  expect(structure.sections.map(({ kind }) => kind)).toEqual([
    "body",
    "body",
    "other",
  ]);
  expect(structure.sections.map(({ heading }) => heading)).toEqual([
    "",
    "【body】：",
    "【自定义段落】",
  ]);
  expect(structure.narrationText).toBe(
    "内文提到【爆款 Hook】：但它不是独立行。\n\n正文。\n\n补充。",
  );
});

test.each([
  ["sourceId", "source_other"],
  ["sourceSha256", "b".repeat(64)],
  ["agentRunId", "agent_run_other"],
] as const)(
  "script analysis rejects a mismatched expected %s",
  (field, value) => {
    const fixture = analysisFixture();
    fixture.document[field] = value;

    expectContractProblem(
      () => assertValidScriptAnalysis(fixture.document, fixture.expectations),
      "script_analysis.semantic_invalid",
      field,
    );
  },
);

test.each([
  [
    "sections",
    (document: ScriptAnalysisDocument) => {
      document.sections[1]!.content = "被改写的正文。";
    },
  ],
  [
    "narrationText",
    (document: ScriptAnalysisDocument) => {
      document.narrationText = `${document.narrationText}\r\n`;
    },
  ],
] as const)("script analysis rejects non-canonical %s", (issue, mutate) => {
  const fixture = analysisFixture();
  mutate(fixture.document);

  expectContractProblem(
    () => assertValidScriptAnalysis(fixture.document, fixture.expectations),
    "script_analysis.semantic_invalid",
    issue,
  );
});

test.each([
  [
    "narration unit",
    (document: ScriptAnalysisDocument, sourceLength: number) => {
      document.narrationUnits[0]!.sourceSpan.endCharacter = sourceLength + 1;
    },
  ],
  [
    "story beat",
    (document: ScriptAnalysisDocument) => {
      const span = document.storyBeats[0]!.sourceSpan;
      span.endCharacter = span.startCharacter;
    },
  ],
  [
    "protagonist evidence",
    (document: ScriptAnalysisDocument, sourceLength: number) => {
      document.protagonistCandidates[0]!.evidence[0] = {
        startCharacter: sourceLength,
        endCharacter: sourceLength + 1,
      };
    },
  ],
] as const)("script analysis rejects an out-of-range %s span", (_, mutate) => {
  const fixture = analysisFixture();
  mutate(fixture.document, fixture.expectations.sourceText.length);

  expectContractProblem(
    () => assertValidScriptAnalysis(fixture.document, fixture.expectations),
    "script_analysis.semantic_invalid",
    "sourceSpan",
  );
});

test("script analysis rejects duplicate IDs", () => {
  const fixture = analysisFixture();
  fixture.document.narrationUnits.push({
    ...fixture.document.narrationUnits[0]!,
    sourceSpan: { ...fixture.document.narrationUnits[0]!.sourceSpan },
  });

  expectContractProblem(
    () => assertValidScriptAnalysis(fixture.document, fixture.expectations),
    "script_analysis.semantic_invalid",
    "duplicateId",
  );
});

test("script analysis rejects narration-unit text that does not match its source span", () => {
  const fixture = analysisFixture();
  fixture.document.narrationUnits[0]!.text = "被 Agent 改写的内容";

  expectContractProblem(
    () => assertValidScriptAnalysis(fixture.document, fixture.expectations),
    "script_analysis.semantic_invalid",
    "narrationUnitText",
  );
});

test("script analysis rejects narration units that move backwards through the source", () => {
  const fixture = analysisFixture();
  fixture.document.narrationUnits.reverse();

  expectContractProblem(
    () => assertValidScriptAnalysis(fixture.document, fixture.expectations),
    "script_analysis.semantic_invalid",
    "narrationUnitOrder",
  );
});

test("script analysis rejects narration units that omit narratable content", () => {
  const fixture = analysisFixture();
  fixture.document.narrationUnits.splice(1, 1);

  expectContractProblem(
    () => assertValidScriptAnalysis(fixture.document, fixture.expectations),
    "script_analysis.semantic_invalid",
    "narrationUnitCoverage",
  );
});

test("script analysis rejects a boundary that references no narration unit", () => {
  const fixture = analysisFixture();
  fixture.document.boundaryCandidates[0]!.afterNarrationUnitId =
    "narration_unit_missing";

  expectContractProblem(
    () => assertValidScriptAnalysis(fixture.document, fixture.expectations),
    "script_analysis.semantic_invalid",
    "boundaryReference",
  );
});

test("script analysis requires a boundary at the final narration unit", () => {
  const fixture = analysisFixture();
  fixture.document.boundaryCandidates[0]!.afterNarrationUnitId =
    fixture.document.narrationUnits[0]!.id;

  expectContractProblem(
    () => assertValidScriptAnalysis(fixture.document, fixture.expectations),
    "script_analysis.semantic_invalid",
    "endingBoundary",
  );
});

test("script analysis enforces source and structured-output resource ceilings", () => {
  expectContractProblem(
    () => extractScriptStructure("旁".repeat(2_000_001)),
    "script_analysis.resource_limit",
    "sourceCharacters",
  );

  const fixture = analysisFixture();
  const excessiveDocument = new Array(250_001).fill(null);
  expectContractProblem(
    () => assertValidScriptAnalysis(excessiveDocument, fixture.expectations),
    "script_analysis.resource_limit",
    "document",
  );
});

test.each([
  ["sections", 4_096, null, "script_analysis.schema_invalid"],
  ["narrationUnits", 50_000, null, "script_analysis.schema_invalid"],
  ["storyBeats", 20_000, null, "script_analysis.schema_invalid"],
  ["boundaryCandidates", 20_000, null, "script_analysis.schema_invalid"],
  ["warnings", 1_024, "提醒", null],
] as const)(
  "%s uses its explicit resource ceiling before Schema validation",
  (field, limit, entry, boundaryProblemCode) => {
    const boundaryFixture = analysisFixture();
    Object.assign(boundaryFixture.document, {
      [field]: new Array(limit).fill(entry),
    });

    if (boundaryProblemCode === null) {
      expect(
        assertValidScriptAnalysis(
          boundaryFixture.document,
          boundaryFixture.expectations,
        ),
      ).toBe(boundaryFixture.document);
    } else {
      expectContractProblem(
        () =>
          assertValidScriptAnalysis(
            boundaryFixture.document,
            boundaryFixture.expectations,
          ),
        boundaryProblemCode,
        `/${field}/0:type`,
      );
    }

    const overFixture = analysisFixture();
    Object.assign(overFixture.document, {
      [field]: new Array(limit + 1).fill(entry),
    });
    expectContractProblem(
      () =>
        assertValidScriptAnalysis(
          overFixture.document,
          overFixture.expectations,
        ),
      "script_analysis.resource_limit",
      field,
    );
  },
);

test("an unrelated Schema maxItems remains a Schema failure", () => {
  const fixture = analysisFixture();
  fixture.document.protagonistCandidates = new Array(4).fill(null);

  expectContractProblem(
    () => assertValidScriptAnalysis(fixture.document, fixture.expectations),
    "script_analysis.schema_invalid",
    "/protagonistCandidates:maxItems",
  );
});

function expectContractProblem(
  operation: () => unknown,
  code: ScriptAnalysisContractProblem["code"],
  issue: string,
): void {
  try {
    operation();
  } catch (error) {
    expect(error).toBeInstanceOf(ScriptAnalysisContractProblem);
    expect(error).toMatchObject({ code });
    expect((error as ScriptAnalysisContractProblem).issues).toContain(issue);
    return;
  }
  throw new Error(`Expected ${code}.`);
}

function analysisFixture(): {
  document: ScriptAnalysisDocument;
  expectations: {
    sourceId: string;
    sourceSha256: string;
    agentRunId: string;
    sourceText: string;
  };
} {
  const sourceText = [
    "【爆款 Hook】：",
    "开场。",
    "",
    "【改写后小说内容】",
    "正文。",
    "",
    "【结尾钩子】:",
    "悬念。",
  ].join("\n");
  const structure = extractScriptStructure(sourceText);
  const sourceId = "source_contract";
  const sourceSha256 = "a".repeat(64);
  const agentRunId = "agent_run_contract";
  const narrationUnits = structure.sections.map((section, index) => ({
    id: `narration_unit_${index + 1}`,
    text: section.content,
    kind: "sentence" as const,
    sourceSpan: section.sourceSpan,
  }));

  return {
    document: {
      schemaVersion: 2,
      sourceId,
      sourceSha256,
      agentRunId,
      ...structure,
      narrationUnits,
      storyBeats: [
        {
          id: "story_beat_1",
          summary: "开场",
          kind: "hook",
          sourceSpan: structure.sections[0]!.sourceSpan,
          importance: 0.9,
        },
      ],
      boundaryCandidates: [
        {
          id: "boundary_1",
          afterNarrationUnitId: narrationUnits.at(-1)!.id,
          storyCompleteness: 0.8,
          reason: "结尾保留悬念",
          endsWithHook: true,
        },
      ],
      protagonistCandidates: [
        {
          name: "主角",
          aliases: [],
          evidence: [structure.sections[1]!.sourceSpan],
          confidence: 0.8,
        },
      ],
    },
    expectations: { sourceId, sourceSha256, agentRunId, sourceText },
  };
}

function runIdWithLength(length: number): string {
  return `agent_run_${"a".repeat(length - "agent_run_".length)}`;
}
