import Ajv2020 from "ajv/dist/2020.js";

import scriptAnalysisSchema from "../../docs/schemas/script-analysis.schema.json";
import type { ProductionStageStates } from "./production-contract";

export const SCRIPT_ANALYSIS_LIMITS = {
  sourceCharacters: 2_000_000,
  sourceLines: 200_000,
  sourceLineCharacters: 200_000,
  sections: 4_096,
  narrationUnits: 50_000,
  storyBeats: 20_000,
  boundaryCandidates: 20_000,
  warnings: 1_024,
  documentNodes: 250_000,
  documentStringCharacters: 8_000_000,
  documentDepth: 16,
} as const;

export interface SourceSpan {
  startCharacter: number;
  endCharacter: number;
}

export interface ScriptSection {
  id: string;
  kind: "hook" | "body" | "ending_hook" | "other";
  heading: string;
  headingNarrated: false;
  content: string;
  sourceSpan: SourceSpan;
}

export interface ScriptStructure {
  sections: ScriptSection[];
  narrationText: string;
}

export interface NarrationUnit {
  id: string;
  text: string;
  kind: "sentence" | "dialogue" | "paragraph_break";
  sourceSpan: SourceSpan;
  pauseAfterSeconds?: number;
}

export interface StoryBeat {
  id: string;
  summary: string;
  kind:
    | "hook"
    | "setup"
    | "escalation"
    | "turn"
    | "climax"
    | "resolution"
    | "ending_hook"
    | "transition";
  sourceSpan: SourceSpan;
  importance: number;
}

export interface BoundaryCandidate {
  id: string;
  afterNarrationUnitId: string;
  storyCompleteness: number;
  reason: string;
  endsWithHook?: boolean;
}

export interface ProtagonistCandidate {
  name: string;
  aliases: string[];
  evidence: SourceSpan[];
  confidence: number;
}

export interface ScriptAnalysisDocument extends ScriptStructure {
  schemaVersion: 2;
  sourceId: string;
  sourceSha256: string;
  agentRunId: string;
  narrationUnits: NarrationUnit[];
  storyBeats: StoryBeat[];
  boundaryCandidates: BoundaryCandidate[];
  protagonistCandidates: ProtagonistCandidate[];
  warnings?: string[];
}

export type SourceAnalysisStatus =
  "ready" | "running" | "complete" | "stale" | "failed";

export interface SourceScriptProjection {
  id: string;
  relativePath: string;
  originalFilename: string;
  sha256: string;
  importedAt: string;
  analysisPath?: string;
  analysisStatus: SourceAnalysisStatus;
}

export interface ProjectSourcesSnapshot {
  revision: string;
  sources: SourceScriptProjection[];
  stageStates?: ProductionStageStates;
}

export interface SourceAnalysisProblem {
  code: string;
  messageKey: string;
  retryable: boolean;
}

export type SourceAnalysisAgentRunAction =
  | { kind: "cancel"; runId: string }
  | { kind: "resume"; runId: string }
  | { kind: "retry"; runId: string };

export interface SourceAnalysisSnapshot {
  sourceId: string;
  status: SourceAnalysisStatus;
  analysis: ScriptAnalysisDocument | null;
  effectiveNarrationText?: string | null;
  problem: SourceAnalysisProblem | null;
  agentRunAction: SourceAnalysisAgentRunAction | null;
}

export interface ScriptAnalysisExpectations {
  sourceId: string;
  sourceSha256: string;
  agentRunId: string;
  sourceText: string;
}

export function hydrateScriptAnalysisCanonicalFields(
  value: unknown,
  canonical: Pick<
    ScriptAnalysisExpectations,
    "sourceId" | "sourceSha256" | "agentRunId"
  > & { structure: ScriptStructure },
): unknown {
  const deterministic = {
    schemaVersion: 2,
    sourceId: canonical.sourceId,
    sourceSha256: canonical.sourceSha256,
    agentRunId: canonical.agentRunId,
    sections: canonical.structure.sections,
    narrationText: canonical.structure.narrationText,
  };
  const inference = readScriptAnalysisInference(value, canonical.structure);
  if (inference !== null) {
    return {
      ...deterministic,
      narrationUnits: extractDeterministicNarrationUnits(canonical.structure),
      storyBeats: inference.storyBeats.map((beat, index) => ({
        id: `story_beat_${index + 1}`,
        summary: beat.summary.slice(0, 8_192),
        kind: beat.kind,
        sourceSpan: inference.sectionsById.get(beat.sectionId)!.sourceSpan,
        importance: clampScriptAnalysisScore(beat.importance),
      })),
      boundaryCandidates: inference.boundaryCandidates.map(
        (candidate, index) => ({
          id: `boundary_${index + 1}`,
          afterNarrationUnitId: `narration_unit_${
            inference.sectionPositions.get(candidate.afterSectionId)! + 1
          }`,
          storyCompleteness: clampScriptAnalysisScore(
            candidate.storyCompleteness,
          ),
          reason: candidate.reason.slice(0, 8_192),
          endsWithHook: candidate.endsWithHook,
        }),
      ),
      protagonistCandidates: inference.protagonistCandidates
        .slice(0, 3)
        .map((candidate) => ({
          name: candidate.name.slice(0, 256),
          aliases: [
            ...new Set(
              candidate.aliases
                .filter((alias) => alias !== "")
                .slice(0, 64)
                .map((alias) => alias.slice(0, 256)),
            ),
          ],
          evidence: candidate.evidenceSectionIds
            .slice(0, 128)
            .map(
              (sectionId) => inference.sectionsById.get(sectionId)!.sourceSpan,
            ),
          confidence: clampScriptAnalysisScore(candidate.confidence),
        })),
      warnings: inference.warnings
        .slice(0, SCRIPT_ANALYSIS_LIMITS.warnings)
        .map((warning) => warning.slice(0, 4_096)),
    };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  return {
    ...value,
    ...deterministic,
  };
}

export function extractDeterministicNarrationUnits(
  structure: ScriptStructure,
): NarrationUnit[] {
  return structure.sections.map((section, index) => ({
    id: `narration_unit_${index + 1}`,
    text: section.content,
    kind: section.content.includes("“") ? "dialogue" : "sentence",
    sourceSpan: section.sourceSpan,
  }));
}

interface ScriptAnalysisInference {
  storyBeats: Array<{
    summary: string;
    kind: StoryBeat["kind"];
    sectionId: string;
    importance: number;
  }>;
  boundaryCandidates: Array<{
    afterSectionId: string;
    storyCompleteness: number;
    reason: string;
    endsWithHook: boolean;
  }>;
  protagonistCandidates: Array<{
    name: string;
    aliases: string[];
    evidenceSectionIds: string[];
    confidence: number;
  }>;
  warnings: string[];
  sectionsById: Map<string, ScriptSection>;
  sectionPositions: Map<string, number>;
}

const scriptAnalysisStoryBeatKinds = new Set<StoryBeat["kind"]>([
  "hook",
  "setup",
  "escalation",
  "turn",
  "climax",
  "resolution",
  "ending_hook",
  "transition",
]);

function readScriptAnalysisInference(
  value: unknown,
  structure: ScriptStructure,
): ScriptAnalysisInference | null {
  if (
    !isRecord(value) ||
    !Array.isArray(value.storyBeats) ||
    !Array.isArray(value.boundaryCandidates) ||
    !Array.isArray(value.protagonistCandidates) ||
    !Array.isArray(value.warnings)
  ) {
    return null;
  }
  const sectionsById = new Map(
    structure.sections.map((section) => [section.id, section]),
  );
  const sectionPositions = new Map(
    structure.sections.map((section, index) => [section.id, index]),
  );
  const storyBeats = value.storyBeats
    .slice(0, SCRIPT_ANALYSIS_LIMITS.storyBeats)
    .map(readInferenceStoryBeat);
  const boundaryCandidates = value.boundaryCandidates
    .slice(0, SCRIPT_ANALYSIS_LIMITS.boundaryCandidates)
    .map(readInferenceBoundaryCandidate);
  const protagonistCandidates = value.protagonistCandidates
    .slice(0, 3)
    .map(readInferenceProtagonistCandidate);
  if (
    storyBeats.some((entry) => entry === null) ||
    boundaryCandidates.some((entry) => entry === null) ||
    protagonistCandidates.some((entry) => entry === null) ||
    !value.warnings
      .slice(0, SCRIPT_ANALYSIS_LIMITS.warnings)
      .every((warning) => typeof warning === "string")
  ) {
    return null;
  }
  const safeStoryBeats = storyBeats as ScriptAnalysisInference["storyBeats"];
  const safeBoundaries =
    boundaryCandidates as ScriptAnalysisInference["boundaryCandidates"];
  const safeProtagonists =
    protagonistCandidates as ScriptAnalysisInference["protagonistCandidates"];
  if (
    safeStoryBeats.some(({ sectionId }) => !sectionsById.has(sectionId)) ||
    safeBoundaries.some(
      ({ afterSectionId }) => !sectionPositions.has(afterSectionId),
    ) ||
    safeProtagonists.some(({ evidenceSectionIds }) =>
      evidenceSectionIds.some((sectionId) => !sectionsById.has(sectionId)),
    )
  ) {
    return null;
  }
  return {
    storyBeats: safeStoryBeats,
    boundaryCandidates: safeBoundaries,
    protagonistCandidates: safeProtagonists,
    warnings: value.warnings.slice(0, SCRIPT_ANALYSIS_LIMITS.warnings),
    sectionsById,
    sectionPositions,
  };
}

function readInferenceStoryBeat(
  value: unknown,
): ScriptAnalysisInference["storyBeats"][number] | null {
  if (
    !isRecord(value) ||
    typeof value.summary !== "string" ||
    typeof value.sectionId !== "string" ||
    typeof value.importance !== "number" ||
    !Number.isFinite(value.importance) ||
    typeof value.kind !== "string" ||
    !scriptAnalysisStoryBeatKinds.has(value.kind as StoryBeat["kind"])
  ) {
    return null;
  }
  return {
    summary: value.summary,
    kind: value.kind as StoryBeat["kind"],
    sectionId: value.sectionId,
    importance: value.importance,
  };
}

function readInferenceBoundaryCandidate(
  value: unknown,
): ScriptAnalysisInference["boundaryCandidates"][number] | null {
  if (
    !isRecord(value) ||
    typeof value.afterSectionId !== "string" ||
    typeof value.storyCompleteness !== "number" ||
    !Number.isFinite(value.storyCompleteness) ||
    typeof value.reason !== "string" ||
    typeof value.endsWithHook !== "boolean"
  ) {
    return null;
  }
  return {
    afterSectionId: value.afterSectionId,
    storyCompleteness: value.storyCompleteness,
    reason: value.reason,
    endsWithHook: value.endsWithHook,
  };
}

function readInferenceProtagonistCandidate(
  value: unknown,
): ScriptAnalysisInference["protagonistCandidates"][number] | null {
  if (
    !isRecord(value) ||
    typeof value.name !== "string" ||
    !Array.isArray(value.aliases) ||
    !value.aliases.every((alias) => typeof alias === "string") ||
    !Array.isArray(value.evidenceSectionIds) ||
    !value.evidenceSectionIds.every(
      (sectionId) => typeof sectionId === "string",
    ) ||
    typeof value.confidence !== "number" ||
    !Number.isFinite(value.confidence)
  ) {
    return null;
  }
  return {
    name: value.name,
    aliases: value.aliases,
    evidenceSectionIds: value.evidenceSectionIds,
    confidence: value.confidence,
  };
}

function clampScriptAnalysisScore(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export class ScriptAnalysisContractProblem extends Error {
  constructor(
    readonly code:
      | "script_analysis.resource_limit"
      | "script_analysis.schema_invalid"
      | "script_analysis.semantic_invalid",
    readonly issues: readonly string[] = [],
  ) {
    super(code);
    this.name = "ScriptAnalysisContractProblem";
  }
}

interface SourceLine {
  start: number;
  end: number;
  next: number;
  text: string;
}

interface HeadingLine {
  lineIndex: number;
  heading: string;
  kind: ScriptSection["kind"];
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateScriptAnalysis =
  ajv.compile<ScriptAnalysisDocument>(scriptAnalysisSchema);

export function extractScriptStructure(sourceText: string): ScriptStructure {
  if (sourceText.length > SCRIPT_ANALYSIS_LIMITS.sourceCharacters) {
    throw new ScriptAnalysisContractProblem("script_analysis.resource_limit", [
      "sourceCharacters",
    ]);
  }

  const lines = sourceLines(sourceText);
  const headings: HeadingLine[] = [];
  for (const [lineIndex, line] of lines.entries()) {
    const heading = parseHeading(line.text);
    if (heading !== null) {
      headings.push({ lineIndex, ...heading });
      if (headings.length > SCRIPT_ANALYSIS_LIMITS.sections) {
        throw new ScriptAnalysisContractProblem(
          "script_analysis.resource_limit",
          ["sections"],
        );
      }
    }
  }

  const sections: ScriptSection[] = [];
  const firstHeadingLine = headings[0]?.lineIndex ?? lines.length;
  appendSection(sections, sourceText, lines, 0, firstHeadingLine, "", "body");

  for (const [headingIndex, heading] of headings.entries()) {
    const nextHeadingLine =
      headings[headingIndex + 1]?.lineIndex ?? lines.length;
    appendSection(
      sections,
      sourceText,
      lines,
      heading.lineIndex + 1,
      nextHeadingLine,
      heading.heading,
      heading.kind,
    );
  }

  if (sections.length > SCRIPT_ANALYSIS_LIMITS.sections) {
    throw new ScriptAnalysisContractProblem("script_analysis.resource_limit", [
      "sections",
    ]);
  }

  return {
    sections,
    narrationText: sections.map(({ content }) => content).join("\n\n"),
  };
}

export function assertValidScriptAnalysis(
  value: unknown,
  expectations: ScriptAnalysisExpectations,
): ScriptAnalysisDocument {
  assertExplicitCollectionBudgets(value);
  assertDocumentBudget(value);
  if (!validateScriptAnalysis(value)) {
    throw new ScriptAnalysisContractProblem("script_analysis.schema_invalid", [
      ...(validateScriptAnalysis.errors ?? []).map(
        ({ instancePath, keyword }) => `${instancePath || "/"}:${keyword}`,
      ),
    ]);
  }

  assertSemanticValidity(value, expectations);
  return value;
}

function assertExplicitCollectionBudgets(value: unknown): void {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return;
  }
  const document = value as Record<string, unknown>;
  for (const [field, limit] of [
    ["sections", SCRIPT_ANALYSIS_LIMITS.sections],
    ["narrationUnits", SCRIPT_ANALYSIS_LIMITS.narrationUnits],
    ["storyBeats", SCRIPT_ANALYSIS_LIMITS.storyBeats],
    ["boundaryCandidates", SCRIPT_ANALYSIS_LIMITS.boundaryCandidates],
    ["warnings", SCRIPT_ANALYSIS_LIMITS.warnings],
  ] as const) {
    const collection = document[field];
    if (Array.isArray(collection) && collection.length > limit) {
      throw new ScriptAnalysisContractProblem(
        "script_analysis.resource_limit",
        [field],
      );
    }
  }
}

function sourceLines(sourceText: string): SourceLine[] {
  const lines: SourceLine[] = [];
  let start = 0;
  while (start < sourceText.length) {
    let end = start;
    while (
      end < sourceText.length &&
      sourceText[end] !== "\n" &&
      sourceText[end] !== "\r"
    ) {
      end += 1;
    }
    let next = end;
    if (sourceText[next] === "\r") {
      next += 1;
      if (sourceText[next] === "\n") {
        next += 1;
      }
    } else if (sourceText[next] === "\n") {
      next += 1;
    }
    lines.push({ start, end, next, text: sourceText.slice(start, end) });
    if (
      lines.length > SCRIPT_ANALYSIS_LIMITS.sourceLines ||
      end - start > SCRIPT_ANALYSIS_LIMITS.sourceLineCharacters
    ) {
      throw new ScriptAnalysisContractProblem(
        "script_analysis.resource_limit",
        ["sourceLines"],
      );
    }
    start = next;
  }
  return lines;
}

function parseHeading(
  line: string,
): Pick<HeadingLine, "heading" | "kind"> | null {
  const match = /^【([^】\r\n]+)】\s*([:：]?)$/u.exec(line.trim());
  if (match === null) {
    return null;
  }
  const label = match[1]!.trim();
  if (label.length === 0 || label.length > 256) {
    throw new ScriptAnalysisContractProblem("script_analysis.resource_limit", [
      "heading",
    ]);
  }
  const colon = match[2] ?? "";
  return {
    heading: `【${label}】${colon}`,
    kind: sectionKind(label),
  };
}

function sectionKind(label: string): ScriptSection["kind"] {
  const canonical = label.replace(/\s+/gu, "").toLocaleLowerCase("en-US");
  if (canonical === "爆款hook") {
    return "hook";
  }
  if (canonical === "改写后小说内容" || canonical === "body") {
    return "body";
  }
  if (canonical === "结尾钩子") {
    return "ending_hook";
  }
  return "other";
}

function appendSection(
  sections: ScriptSection[],
  sourceText: string,
  lines: readonly SourceLine[],
  fromLine: number,
  toLine: number,
  heading: string,
  kind: ScriptSection["kind"],
): void {
  let first = fromLine;
  while (first < toLine && lines[first]!.text.trim().length === 0) {
    first += 1;
  }
  let last = toLine - 1;
  while (last >= first && lines[last]!.text.trim().length === 0) {
    last -= 1;
  }
  if (last < first) {
    return;
  }

  const startCharacter = lines[first]!.start;
  const endCharacter = lines[last]!.end;
  const content = normalizeLineFeeds(
    sourceText.slice(startCharacter, endCharacter),
  );
  sections.push({
    id: `section_${sections.length + 1}`,
    kind,
    heading,
    headingNarrated: false,
    content,
    sourceSpan: { startCharacter, endCharacter },
  });
}

function normalizeLineFeeds(value: string): string {
  return value.replace(/\r\n?/gu, "\n");
}

function assertDocumentBudget(value: unknown): void {
  let nodes = 0;
  let stringCharacters = 0;
  const ancestors = new WeakSet<object>();

  const visit = (candidate: unknown, depth: number): void => {
    nodes += 1;
    if (
      nodes > SCRIPT_ANALYSIS_LIMITS.documentNodes ||
      depth > SCRIPT_ANALYSIS_LIMITS.documentDepth
    ) {
      throw new ScriptAnalysisContractProblem(
        "script_analysis.resource_limit",
        ["document"],
      );
    }
    if (typeof candidate === "string") {
      stringCharacters += candidate.length;
      if (stringCharacters > SCRIPT_ANALYSIS_LIMITS.documentStringCharacters) {
        throw new ScriptAnalysisContractProblem(
          "script_analysis.resource_limit",
          ["documentStrings"],
        );
      }
      return;
    }
    if (candidate === null || typeof candidate !== "object") {
      return;
    }
    if (ancestors.has(candidate)) {
      throw new ScriptAnalysisContractProblem(
        "script_analysis.schema_invalid",
        ["circular"],
      );
    }
    ancestors.add(candidate);
    if (Array.isArray(candidate)) {
      for (const entry of candidate) {
        visit(entry, depth + 1);
      }
    } else {
      for (const entry of Object.values(candidate)) {
        visit(entry, depth + 1);
      }
    }
    ancestors.delete(candidate);
  };

  visit(value, 0);
}

function assertSemanticValidity(
  document: ScriptAnalysisDocument,
  expectations: ScriptAnalysisExpectations,
): void {
  const issues: string[] = [];
  if (document.sourceId !== expectations.sourceId) {
    issues.push("sourceId");
  }
  if (document.sourceSha256 !== expectations.sourceSha256) {
    issues.push("sourceSha256");
  }
  if (document.agentRunId !== expectations.agentRunId) {
    issues.push("agentRunId");
  }

  const canonical = extractScriptStructure(expectations.sourceText);
  if (!sameSections(document.sections, canonical.sections)) {
    issues.push("sections");
  }
  if (document.narrationText !== canonical.narrationText) {
    issues.push("narrationText");
  }

  const allIds = new Set<string>();
  const recordId = (id: string): void => {
    if (allIds.has(id)) {
      issues.push("duplicateId");
    }
    allIds.add(id);
  };
  for (const section of document.sections) {
    recordId(section.id);
  }
  for (const unit of document.narrationUnits) {
    recordId(unit.id);
  }
  for (const beat of document.storyBeats) {
    recordId(beat.id);
  }
  for (const boundary of document.boundaryCandidates) {
    recordId(boundary.id);
  }

  const sourceLength = expectations.sourceText.length;
  const assertSpan = (span: SourceSpan): void => {
    if (
      span.endCharacter <= span.startCharacter ||
      span.endCharacter > sourceLength
    ) {
      issues.push("sourceSpan");
    }
  };
  for (const section of document.sections) {
    assertSpan(section.sourceSpan);
  }
  let previousNarrationUnitEnd = -1;
  let canonicalSectionIndex = 0;
  const coveredNarrationCharacters = new Uint8Array(sourceLength);
  for (const unit of document.narrationUnits) {
    assertSpan(unit.sourceSpan);
    if (unit.sourceSpan.startCharacter < previousNarrationUnitEnd) {
      issues.push("narrationUnitOrder");
    }
    previousNarrationUnitEnd = unit.sourceSpan.endCharacter;
    while (
      canonicalSectionIndex < canonical.sections.length &&
      canonical.sections[canonicalSectionIndex]!.sourceSpan.endCharacter <=
        unit.sourceSpan.startCharacter
    ) {
      canonicalSectionIndex += 1;
    }
    const containingSection = canonical.sections[canonicalSectionIndex];
    if (
      containingSection === undefined ||
      unit.sourceSpan.startCharacter <
        containingSection.sourceSpan.startCharacter ||
      unit.sourceSpan.endCharacter > containingSection.sourceSpan.endCharacter
    ) {
      issues.push("narrationUnitScope");
    } else {
      coveredNarrationCharacters.fill(
        1,
        unit.sourceSpan.startCharacter,
        unit.sourceSpan.endCharacter,
      );
    }
    if (
      unit.sourceSpan.endCharacter <= sourceLength &&
      normalizeLineFeeds(
        expectations.sourceText.slice(
          unit.sourceSpan.startCharacter,
          unit.sourceSpan.endCharacter,
        ),
      ) !== unit.text
    ) {
      issues.push("narrationUnitText");
    }
  }
  for (const section of canonical.sections) {
    for (
      let index = section.sourceSpan.startCharacter;
      index < section.sourceSpan.endCharacter;
      index += 1
    ) {
      if (
        coveredNarrationCharacters[index] !== 1 &&
        !/\s/u.test(expectations.sourceText[index] ?? "")
      ) {
        issues.push("narrationUnitCoverage");
        break;
      }
    }
  }
  for (const beat of document.storyBeats) {
    assertSpan(beat.sourceSpan);
  }
  for (const protagonist of document.protagonistCandidates) {
    for (const evidence of protagonist.evidence) {
      assertSpan(evidence);
    }
  }

  const narrationUnitIds = new Set(document.narrationUnits.map(({ id }) => id));
  for (const boundary of document.boundaryCandidates) {
    if (!narrationUnitIds.has(boundary.afterNarrationUnitId)) {
      issues.push("boundaryReference");
    }
  }
  if (
    !document.boundaryCandidates.some(
      ({ afterNarrationUnitId }) =>
        afterNarrationUnitId === document.narrationUnits.at(-1)?.id,
    )
  ) {
    issues.push("endingBoundary");
  }

  if (issues.length > 0) {
    throw new ScriptAnalysisContractProblem(
      "script_analysis.semantic_invalid",
      [...new Set(issues)],
    );
  }
}

function sameSections(
  actual: readonly ScriptSection[],
  expected: readonly ScriptSection[],
): boolean {
  return (
    actual.length === expected.length &&
    actual.every((section, index) => {
      const canonical = expected[index];
      return (
        canonical !== undefined &&
        section.id === canonical.id &&
        section.kind === canonical.kind &&
        section.heading === canonical.heading &&
        section.headingNarrated === canonical.headingNarrated &&
        section.content === canonical.content &&
        section.sourceSpan.startCharacter ===
          canonical.sourceSpan.startCharacter &&
        section.sourceSpan.endCharacter === canonical.sourceSpan.endCharacter
      );
    })
  );
}
