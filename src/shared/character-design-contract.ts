import Ajv2020 from "ajv/dist/2020.js";

import characterDesignCatalogSchema from "../../docs/schemas/character-designs.schema.json";
import characterDesignerOutputSchema from "../../docs/schemas/character-designer-output.schema.json";
import { selectedCharacterReferenceId } from "./character-reference-selection";
export {
  characterReferenceGenerationNegativePrompt,
  characterReferenceGenerationPrompt,
} from "./character-reference-prompt";
import type { ScriptStructure, SourceSpan } from "./script-analysis-contract";

export type CharacterDesignApprovalStatus = "unapproved" | "approved";

export const CHARACTER_DESIGNER_OUTPUT_SCHEMA_ID =
  "character-designer-output/v1";

export const CHARACTER_DESIGN_LIMITS = {
  protagonists: 3,
  statesPerProtagonist: 64,
  textIdentities: 2_048,
  localReferencesPerDesign: 64,
} as const;

export interface CharacterVisualProfile {
  height: string;
  occupation: string;
  temperament: string;
  personality: string;
  age: string;
  facialFeatures: string;
  costumeAndProps: string;
}

export interface CharacterDesignDraft {
  id: string;
  identityPrompt: string;
  negativePrompt?: string;
  visualProfile: CharacterVisualProfile;
}

export interface CharacterDesignerStateDraft {
  id: string;
  label: string;
  triggerDescription: string;
  ageDescription?: string;
  clothingDescription?: string;
  formDescription?: string;
  evidence: SourceSpan[];
  characterDesign: CharacterDesignDraft;
}

export interface CharacterDesignerProtagonistDraft {
  id: string;
  name: string;
  aliases: string[];
  evidence: SourceSpan[];
  states: CharacterDesignerStateDraft[];
}

export interface CharacterDesignerTextIdentityDraft {
  id: string;
  kind: "supporting_character" | "setting" | "prop";
  name: string;
  aliases: string[];
  description: string;
  negativeDescription?: string;
  evidence: SourceSpan[];
}

export interface CharacterDesignerOutputDocument {
  schemaVersion: 1;
  sourceId: string;
  sourceSha256: string;
  analysisSha256: string;
  agentRunId: string;
  protagonists: CharacterDesignerProtagonistDraft[];
  textIdentities: CharacterDesignerTextIdentityDraft[];
}

export interface CharacterDesignerOutputExpectations {
  sourceId: string;
  sourceSha256: string;
  analysisSha256: string;
  agentRunId: string;
  sourceTextLength: number;
}

export interface CharacterDesignerCanonicalFields extends Pick<
  CharacterDesignerOutputExpectations,
  "sourceId" | "sourceSha256" | "analysisSha256" | "agentRunId"
> {
  structure: ScriptStructure;
}

export interface CharacterDesignCatalogExpectations {
  projectId: string;
  sourceId: string;
  sourceSha256: string;
  analysisSha256: string;
}

export class CharacterDesignContractProblem extends Error {
  constructor(
    readonly code:
      | "character_designer.resource_limit"
      | "character_designer.schema_invalid"
      | "character_designer.semantic_invalid"
      | "character_designs.resource_limit"
      | "character_designs.schema_invalid"
      | "character_designs.semantic_invalid",
    readonly issues: readonly string[] = [],
  ) {
    super(code);
    this.name = "CharacterDesignContractProblem";
  }
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateCharacterDesignerOutput =
  ajv.compile<CharacterDesignerOutputDocument>(characterDesignerOutputSchema);
const validateCharacterDesignCatalog =
  ajv.compile<CharacterDesignCatalogDocument>(characterDesignCatalogSchema);

export function assertValidCharacterDesignerOutput(
  value: unknown,
  expectations: CharacterDesignerOutputExpectations,
): CharacterDesignerOutputDocument {
  assertCharacterDesignerCollectionBudgets(value);
  if (!validateCharacterDesignerOutput(value)) {
    throw new CharacterDesignContractProblem(
      "character_designer.schema_invalid",
      (validateCharacterDesignerOutput.errors ?? []).map(
        ({ instancePath, keyword }) => `${instancePath || "/"}:${keyword}`,
      ),
    );
  }

  const issues = characterDesignerSemanticIssues(value, expectations);
  if (issues.length > 0) {
    throw new CharacterDesignContractProblem(
      "character_designer.semantic_invalid",
      issues,
    );
  }
  return value;
}

export function assertValidCharacterDesignCatalog(
  value: unknown,
  expectations: CharacterDesignCatalogExpectations,
): CharacterDesignCatalogDocument {
  assertCharacterDesignCatalogCollectionBudgets(value);
  if (!validateCharacterDesignCatalog(value)) {
    throw new CharacterDesignContractProblem(
      "character_designs.schema_invalid",
      (validateCharacterDesignCatalog.errors ?? []).map(
        ({ instancePath, keyword }) => `${instancePath || "/"}:${keyword}`,
      ),
    );
  }

  const issues = characterDesignCatalogSemanticIssues(value, expectations);
  if (issues.length > 0) {
    throw new CharacterDesignContractProblem(
      "character_designs.semantic_invalid",
      issues,
    );
  }
  return value;
}

/**
 * Codex receives a deliberately smaller inference Schema: it classifies
 * visual identities and cites canonical section IDs, while the application
 * owns provenance, stable IDs, and source-text offsets. The returned value is
 * always checked against the unchanged portable contract before persistence.
 */
export function hydrateCharacterDesignerCanonicalFields(
  value: unknown,
  canonical: CharacterDesignerCanonicalFields,
): unknown {
  const deterministic = {
    schemaVersion: 1,
    sourceId: canonical.sourceId,
    sourceSha256: canonical.sourceSha256,
    analysisSha256: canonical.analysisSha256,
    agentRunId: canonical.agentRunId,
  } as const;
  const inference = readCharacterDesignerInference(value, canonical.structure);
  if (inference !== null) {
    return {
      ...deterministic,
      protagonists: inference.protagonists.map(
        (protagonist, protagonistIndex) => {
          const protagonistNumber = protagonistIndex + 1;
          return {
            id: `character_${protagonistNumber}`,
            name: normalizeCharacterDesignerText(protagonist.name, 256),
            aliases: normalizeCharacterDesignerAliases(protagonist.aliases),
            evidence: characterDesignerInferenceEvidence(
              protagonist.evidenceSectionIds,
              inference.sectionsById,
            ),
            states: protagonist.states.map((state, stateIndex) => {
              const stateNumber = stateIndex + 1;
              const stateDescription = normalizeCharacterDesignerText(
                state.stateDescription,
                256,
              );
              return {
                id: `character_state_${protagonistNumber}_${stateNumber}`,
                label: normalizeCharacterDesignerText(state.label, 256),
                triggerDescription: stateDescription,
                ...characterDesignerStateDescription(state, stateDescription),
                evidence: characterDesignerInferenceEvidence(
                  state.evidenceSectionIds,
                  inference.sectionsById,
                ),
                characterDesign: {
                  id: `character_design_${protagonistNumber}_${stateNumber}`,
                  identityPrompt: normalizeCharacterDesignerText(
                    state.identityPrompt,
                    4_096,
                  ),
                  ...(normalizeNullableCharacterDesignerText(
                    state.negativePrompt,
                    4_096,
                  ) === undefined
                    ? {}
                    : {
                        negativePrompt: normalizeNullableCharacterDesignerText(
                          state.negativePrompt,
                          4_096,
                        ),
                      }),
                  visualProfile: normalizeCharacterVisualProfile(
                    state.visualProfile,
                  ),
                },
              };
            }),
          };
        },
      ),
      textIdentities: inference.textIdentities.map((identity, index) => ({
        id: `identity_${index + 1}`,
        kind: identity.kind,
        name: normalizeCharacterDesignerText(identity.name, 256),
        aliases: normalizeCharacterDesignerAliases(identity.aliases),
        description: normalizeCharacterDesignerText(
          identity.description,
          4_096,
        ),
        ...(normalizeNullableCharacterDesignerText(
          identity.negativeDescription,
          4_096,
        ) === undefined
          ? {}
          : {
              negativeDescription: normalizeNullableCharacterDesignerText(
                identity.negativeDescription,
                4_096,
              ),
            }),
        evidence: characterDesignerInferenceEvidence(
          identity.evidenceSectionIds,
          inference.sectionsById,
        ),
      })),
    };
  }
  if (!isRecord(value)) {
    return value;
  }
  return { ...value, ...deterministic };
}

interface CharacterDesignerInference {
  protagonists: Array<{
    name: string;
    aliases: string[];
    evidenceSectionIds: string[];
    states: Array<{
      label: string;
      stateBasis: "age" | "clothing" | "form";
      stateDescription: string;
      evidenceSectionIds: string[];
      identityPrompt: string;
      negativePrompt: string | null;
      visualProfile: CharacterVisualProfile;
    }>;
  }>;
  textIdentities: Array<{
    kind: CharacterDesignerTextIdentityDraft["kind"];
    name: string;
    aliases: string[];
    description: string;
    negativeDescription: string | null;
    evidenceSectionIds: string[];
  }>;
  sectionsById: Map<string, ScriptStructure["sections"][number]>;
}

const characterDesignerInferenceStateBases = new Set<
  CharacterDesignerInference["protagonists"][number]["states"][number]["stateBasis"]
>(["age", "clothing", "form"]);
const characterDesignerInferenceTextIdentityKinds = new Set<
  CharacterDesignerTextIdentityDraft["kind"]
>(["supporting_character", "setting", "prop"]);

function readCharacterDesignerInference(
  value: unknown,
  structure: ScriptStructure,
): CharacterDesignerInference | null {
  if (
    !isRecord(value) ||
    !Array.isArray(value.protagonists) ||
    !Array.isArray(value.textIdentities)
  ) {
    return null;
  }
  const sectionsById = new Map(
    structure.sections.map((section) => [section.id, section]),
  );
  const protagonists = value.protagonists
    .slice(0, CHARACTER_DESIGN_LIMITS.protagonists)
    .map(readCharacterDesignerInferenceProtagonist);
  const textIdentities = value.textIdentities
    .slice(0, CHARACTER_DESIGN_LIMITS.textIdentities)
    .map(readCharacterDesignerInferenceTextIdentity);
  if (
    protagonists.some((protagonist) => protagonist === null) ||
    textIdentities.some((identity) => identity === null)
  ) {
    return null;
  }
  const safeProtagonists =
    protagonists as CharacterDesignerInference["protagonists"];
  const safeTextIdentities =
    textIdentities as CharacterDesignerInference["textIdentities"];
  if (
    safeProtagonists.some((protagonist) =>
      protagonist.evidenceSectionIds.some(
        (sectionId) => !sectionsById.has(sectionId),
      ),
    ) ||
    safeProtagonists.some((protagonist) =>
      protagonist.states.some((state) =>
        state.evidenceSectionIds.some(
          (sectionId) => !sectionsById.has(sectionId),
        ),
      ),
    ) ||
    safeTextIdentities.some((identity) =>
      identity.evidenceSectionIds.some(
        (sectionId) => !sectionsById.has(sectionId),
      ),
    )
  ) {
    return null;
  }
  return {
    protagonists: safeProtagonists,
    textIdentities: safeTextIdentities,
    sectionsById,
  };
}

function readCharacterDesignerInferenceProtagonist(
  value: unknown,
): CharacterDesignerInference["protagonists"][number] | null {
  if (
    !isRecord(value) ||
    typeof value.name !== "string" ||
    !Array.isArray(value.aliases) ||
    !value.aliases.every((alias) => typeof alias === "string") ||
    !Array.isArray(value.evidenceSectionIds) ||
    !value.evidenceSectionIds.every(
      (sectionId) => typeof sectionId === "string",
    ) ||
    !Array.isArray(value.states)
  ) {
    return null;
  }
  const states = value.states
    .slice(0, CHARACTER_DESIGN_LIMITS.statesPerProtagonist)
    .map(readCharacterDesignerInferenceState);
  if (states.some((state) => state === null)) {
    return null;
  }
  return {
    name: value.name,
    aliases: value.aliases.slice(0, 32),
    evidenceSectionIds: value.evidenceSectionIds.slice(0, 64),
    states:
      states as CharacterDesignerInference["protagonists"][number]["states"],
  };
}

function readCharacterDesignerInferenceState(
  value: unknown,
): CharacterDesignerInference["protagonists"][number]["states"][number] | null {
  if (
    !isRecord(value) ||
    typeof value.label !== "string" ||
    typeof value.stateBasis !== "string" ||
    !characterDesignerInferenceStateBases.has(
      value.stateBasis as CharacterDesignerInference["protagonists"][number]["states"][number]["stateBasis"],
    ) ||
    typeof value.stateDescription !== "string" ||
    !Array.isArray(value.evidenceSectionIds) ||
    !value.evidenceSectionIds.every(
      (sectionId) => typeof sectionId === "string",
    ) ||
    typeof value.identityPrompt !== "string" ||
    (value.negativePrompt !== null && typeof value.negativePrompt !== "string")
  ) {
    return null;
  }
  const visualProfile = readCharacterVisualProfile(value.visualProfile);
  if (visualProfile === null) {
    return null;
  }
  return {
    label: value.label,
    stateBasis:
      value.stateBasis as CharacterDesignerInference["protagonists"][number]["states"][number]["stateBasis"],
    stateDescription: value.stateDescription,
    evidenceSectionIds: value.evidenceSectionIds.slice(0, 64),
    identityPrompt: value.identityPrompt,
    negativePrompt: value.negativePrompt as string | null,
    visualProfile,
  };
}

function readCharacterDesignerInferenceTextIdentity(
  value: unknown,
): CharacterDesignerInference["textIdentities"][number] | null {
  if (
    !isRecord(value) ||
    typeof value.kind !== "string" ||
    !characterDesignerInferenceTextIdentityKinds.has(
      value.kind as CharacterDesignerTextIdentityDraft["kind"],
    ) ||
    typeof value.name !== "string" ||
    !Array.isArray(value.aliases) ||
    !value.aliases.every((alias) => typeof alias === "string") ||
    typeof value.description !== "string" ||
    (value.negativeDescription !== null &&
      typeof value.negativeDescription !== "string") ||
    !Array.isArray(value.evidenceSectionIds) ||
    !value.evidenceSectionIds.every(
      (sectionId) => typeof sectionId === "string",
    )
  ) {
    return null;
  }
  return {
    kind: value.kind as CharacterDesignerTextIdentityDraft["kind"],
    name: value.name,
    aliases: value.aliases.slice(0, 32),
    description: value.description,
    negativeDescription: value.negativeDescription as string | null,
    evidenceSectionIds: value.evidenceSectionIds.slice(0, 64),
  };
}

function readCharacterVisualProfile(
  value: unknown,
): CharacterVisualProfile | null {
  if (
    !isRecord(value) ||
    typeof value.height !== "string" ||
    typeof value.occupation !== "string" ||
    typeof value.temperament !== "string" ||
    typeof value.personality !== "string" ||
    typeof value.age !== "string" ||
    typeof value.facialFeatures !== "string" ||
    typeof value.costumeAndProps !== "string"
  ) {
    return null;
  }
  return {
    height: value.height,
    occupation: value.occupation,
    temperament: value.temperament,
    personality: value.personality,
    age: value.age,
    facialFeatures: value.facialFeatures,
    costumeAndProps: value.costumeAndProps,
  };
}

function characterDesignerStateDescription(
  state: CharacterDesignerInference["protagonists"][number]["states"][number],
  description: string,
): Pick<
  CharacterDesignerStateDraft,
  "ageDescription" | "clothingDescription" | "formDescription"
> {
  switch (state.stateBasis) {
    case "age":
      return { ageDescription: description };
    case "clothing":
      return { clothingDescription: description };
    case "form":
      return { formDescription: description };
  }
}

function characterDesignerInferenceEvidence(
  sectionIds: readonly string[],
  sectionsById: ReadonlyMap<string, ScriptStructure["sections"][number]>,
): SourceSpan[] {
  return sectionIds.map((sectionId) => ({
    ...sectionsById.get(sectionId)!.sourceSpan,
  }));
}

function normalizeCharacterDesignerAliases(
  values: readonly string[],
): string[] {
  return [
    ...new Set(
      values
        .map((value) => normalizeCharacterDesignerText(value, 256))
        .filter((value) => value.length > 0),
    ),
  ];
}

function normalizeCharacterDesignerText(
  value: string,
  maximum: number,
): string {
  return value.slice(0, maximum).trim();
}

function normalizeNullableCharacterDesignerText(
  value: string | null,
  maximum: number,
): string | undefined {
  if (value === null) {
    return undefined;
  }
  const normalized = normalizeCharacterDesignerText(value, maximum);
  return normalized.length === 0 ? undefined : normalized;
}

function normalizeCharacterVisualProfile(
  profile: CharacterVisualProfile,
): CharacterVisualProfile {
  return {
    height: normalizeCharacterDesignerText(profile.height, 256),
    occupation: normalizeCharacterDesignerText(profile.occupation, 256),
    temperament: normalizeCharacterDesignerText(profile.temperament, 256),
    personality: normalizeCharacterDesignerText(profile.personality, 256),
    age: normalizeCharacterDesignerText(profile.age, 256),
    facialFeatures: normalizeCharacterDesignerText(profile.facialFeatures, 256),
    costumeAndProps: normalizeCharacterDesignerText(
      profile.costumeAndProps,
      256,
    ),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export interface LocalReference {
  id: string;
  relativePath: string;
  sha256: string;
  mediaType: "image/jpeg" | "image/png" | "image/webp";
}

export interface ProtagonistState {
  id: string;
  label: string;
  triggerDescription: string;
  ageDescription?: string;
  clothingDescription?: string;
  formDescription?: string;
  characterDesignId: string;
}

export interface Protagonist {
  id: string;
  name: string;
  aliases: string[];
  states: ProtagonistState[];
}

export interface CharacterDesign {
  id: string;
  stateId: string;
  /** Portable provenance only; it never stores an external library path. */
  libraryEntryId?: string;
  identityPrompt: string;
  /** Used only for a white-background Character Reference, never a Storyboard Shot. */
  referencePrompt?: string;
  negativePrompt?: string;
  localReferences: LocalReference[];
  /** The one Local Reference supplied to downstream Storyboard image prompts. */
  selectedLocalReferenceId?: string;
  approvalStatus: CharacterDesignApprovalStatus;
  userEdited: boolean;
}

export interface TextIdentity {
  id: string;
  kind: "supporting_character" | "setting" | "prop";
  name: string;
  aliases: string[];
  description: string;
  negativeDescription?: string;
  approvalStatus: CharacterDesignApprovalStatus;
  userEdited: boolean;
}

export interface CharacterDesignCatalogDocument {
  schemaVersion: 1;
  projectId: string;
  sourceId: string;
  sourceSha256: string;
  analysisSha256: string;
  /** Present only when the catalog came from a Character Designer Agent Run. */
  agentRunId?: string;
  revision: number;
  protagonists: Protagonist[];
  characterDesigns: CharacterDesign[];
  textIdentities: TextIdentity[];
}

/**
 * A first visual identity entered by the creator rather than extracted by an
 * Agent. It intentionally has no Agent Run or source-text payload.
 */
export interface ManualCharacterDesignDraft {
  name: string;
  stateLabel: string;
  triggerDescription: string;
  ageDescription?: string;
  clothingDescription?: string;
  formDescription?: string;
  identityPrompt: string;
  referencePrompt?: string;
  negativePrompt?: string;
}

export type CharacterDesignCatalogStatus =
  "empty" | "running" | "unapproved" | "ready" | "stale" | "failed";

export interface CharacterDesignProblemProjection {
  code: string;
  messageKey: string;
  retryable: boolean;
}

export interface CharacterDesignsSnapshot {
  sourceId: string;
  status: CharacterDesignCatalogStatus;
  catalog: CharacterDesignCatalogDocument | null;
  problem: CharacterDesignProblemProjection | null;
  /** Runtime-safe state for role-only JiMeng Reference generation. */
  referenceGenerations?: import("./character-reference-generation-contract").CharacterReferenceGenerationProjection[];
}

export function createCharacterDesignCatalog(
  output: CharacterDesignerOutputDocument,
  projectId: string,
): CharacterDesignCatalogDocument {
  return {
    schemaVersion: 1,
    projectId,
    sourceId: output.sourceId,
    sourceSha256: output.sourceSha256,
    analysisSha256: output.analysisSha256,
    agentRunId: output.agentRunId,
    revision: 1,
    protagonists: output.protagonists.map((protagonist) => ({
      id: protagonist.id,
      name: protagonist.name,
      aliases: [...protagonist.aliases],
      states: protagonist.states.map((state) => ({
        id: state.id,
        label: state.label,
        triggerDescription: state.triggerDescription,
        ...(state.ageDescription === undefined
          ? {}
          : { ageDescription: state.ageDescription }),
        ...(state.clothingDescription === undefined
          ? {}
          : { clothingDescription: state.clothingDescription }),
        ...(state.formDescription === undefined
          ? {}
          : { formDescription: state.formDescription }),
        characterDesignId: state.characterDesign.id,
      })),
    })),
    characterDesigns: output.protagonists.flatMap((protagonist) =>
      protagonist.states.map((state) => ({
        id: state.characterDesign.id,
        stateId: state.id,
        identityPrompt: state.characterDesign.identityPrompt,
        referencePrompt: createCharacterReferencePrompt(
          state.characterDesign.visualProfile,
        ),
        ...(state.characterDesign.negativePrompt === undefined
          ? {}
          : { negativePrompt: state.characterDesign.negativePrompt }),
        localReferences: [],
        approvalStatus: "unapproved" as const,
        userEdited: false,
      })),
    ),
    textIdentities: output.textIdentities.map((identity) => ({
      id: identity.id,
      kind: identity.kind,
      name: identity.name,
      aliases: [...identity.aliases],
      description: identity.description,
      ...(identity.negativeDescription === undefined
        ? {}
        : { negativeDescription: identity.negativeDescription }),
      approvalStatus: "unapproved" as const,
      userEdited: false,
    })),
  };
}

export function createCharacterReferencePrompt(
  visualProfile: CharacterVisualProfile,
): string {
  return [
    "2D 中国仙侠动画角色设定图",
    "画面仅一名角色",
    `身高：${visualProfile.height}`,
    `职业：${visualProfile.occupation}`,
    `气质：${visualProfile.temperament}`,
    `性格：${visualProfile.personality}`,
    `年龄：${visualProfile.age}`,
    `面部特征：${visualProfile.facialFeatures}`,
    `服化道：${visualProfile.costumeAndProps}`,
    "保留设定中的发色、肤色、衣料颜色、面料质感和道具细节",
    "纯白无纹理背景，正面自然站姿，人物居中",
    "从头到脚完整入画",
    characterReferenceFootState(visualProfile.costumeAndProps),
  ].join("；");
}

function characterReferenceFootState(costumeAndProps: string): string {
  if (/(?:裸足|赤足|光脚)/u.test(costumeAndProps)) {
    return "足部状态：裸足，双脚完整可见";
  }
  if (/(?:鞋|靴|履)/u.test(costumeAndProps)) {
    return "足部状态：所穿鞋履与双脚完整可见";
  }
  return "足部状态：穿与服装相配的简洁布鞋，双脚和鞋履完整可见";
}

export function characterDesignCatalogStatus(
  catalog: CharacterDesignCatalogDocument,
): "unapproved" | "ready" {
  return catalog.characterDesigns.every(
    ({ approvalStatus }) => approvalStatus === "approved",
  ) &&
    catalog.textIdentities.every(
      ({ approvalStatus }) => approvalStatus === "approved",
    )
    ? "ready"
    : "unapproved";
}

export type VisualIdentityTarget =
  | { kind: "protagonist_state"; stateId: string }
  | { kind: "text_identity"; textIdentityId: string };

export type ResolvedVisualIdentity =
  | { kind: "character_design"; characterDesign: CharacterDesign }
  | { kind: "text_identity"; textIdentity: TextIdentity };

export type CharacterIdentityChange =
  | { kind: "protagonist_state"; stateId: string }
  | { kind: "character_design"; characterDesignId: string }
  | { kind: "text_identity"; textIdentityId: string };

export interface CharacterIdentityPromptDependency {
  promptId: string;
  characterDesignIds: readonly string[];
  textIdentityIds: readonly string[];
  imageJobIds: readonly string[];
  candidateSelectionIds: readonly string[];
  renderIds: readonly string[];
}

export interface CharacterIdentityInvalidationImpact {
  promptIds: string[];
  imageJobIds: string[];
  candidateSelectionIds: string[];
  renderIds: string[];
}

export type CharacterDesignCatalogChange =
  | {
      type: "character_design.set";
      characterDesignId: string;
      identityPrompt?: string;
      referencePrompt?: string | null;
      negativePrompt?: string | null;
      approvalStatus?: CharacterDesignApprovalStatus;
    }
  | {
      type: "character_design.reference.select";
      characterDesignId: string;
      localReferenceId: string;
    }
  | {
      type: "protagonist_state.add";
      protagonistId: string;
      state: ProtagonistState;
      characterDesign: CharacterDesign;
    }
  | {
      type: "protagonist_state.set";
      stateId: string;
      label?: string;
      triggerDescription?: string;
      ageDescription?: string | null;
      clothingDescription?: string | null;
      formDescription?: string | null;
    }
  | { type: "protagonist_state.remove"; stateId: string }
  | {
      type: "text_identity.set";
      textIdentityId: string;
      description?: string;
      negativeDescription?: string | null;
      approvalStatus?: CharacterDesignApprovalStatus;
    }
  | { type: "text_identities.approve_all" };

export interface CharacterDesignCatalogMutationResult {
  catalog: CharacterDesignCatalogDocument;
  invalidation: CharacterIdentityInvalidationImpact;
}

export class CharacterDesignMutationProblem extends Error {
  constructor(readonly code: "character_designs.change_invalid") {
    super(code);
    this.name = "CharacterDesignMutationProblem";
  }
}

export function applyCharacterDesignCatalogChange(
  catalog: CharacterDesignCatalogDocument,
  change: CharacterDesignCatalogChange,
  dependencies: readonly CharacterIdentityPromptDependency[],
): CharacterDesignCatalogMutationResult {
  const next = structuredClone(catalog);
  let invalidation = emptyCharacterIdentityInvalidationImpact();

  switch (change.type) {
    case "character_design.set": {
      const design = next.characterDesigns.find(
        ({ id }) => id === change.characterDesignId,
      );
      if (design === undefined) {
        throw new CharacterDesignMutationProblem(
          "character_designs.change_invalid",
        );
      }
      const wasApproved = design.approvalStatus === "approved";
      let sceneContentChanged = false;
      let referenceContentChanged = false;
      if (
        change.identityPrompt !== undefined &&
        change.identityPrompt !== design.identityPrompt
      ) {
        design.identityPrompt = change.identityPrompt;
        sceneContentChanged = true;
      }
      if (change.referencePrompt !== undefined) {
        const value = change.referencePrompt ?? undefined;
        if (value !== design.referencePrompt) {
          if (value === undefined) {
            delete design.referencePrompt;
          } else {
            design.referencePrompt = value;
          }
          referenceContentChanged = true;
        }
      }
      if (change.negativePrompt !== undefined) {
        const value = change.negativePrompt ?? undefined;
        if (value !== design.negativePrompt) {
          if (value === undefined) {
            delete design.negativePrompt;
          } else {
            design.negativePrompt = value;
          }
          sceneContentChanged = true;
        }
      }
      if (sceneContentChanged || referenceContentChanged) {
        design.userEdited = true;
        design.approvalStatus = "unapproved";
      }
      if (sceneContentChanged) {
        invalidation = characterIdentityInvalidationImpact(
          catalog,
          { kind: "character_design", characterDesignId: design.id },
          dependencies,
        );
      }
      if (change.approvalStatus !== undefined) {
        design.approvalStatus = change.approvalStatus;
        if (
          wasApproved &&
          change.approvalStatus === "unapproved" &&
          !sceneContentChanged &&
          !referenceContentChanged
        ) {
          invalidation = characterIdentityInvalidationImpact(
            catalog,
            { kind: "character_design", characterDesignId: design.id },
            dependencies,
          );
        }
      }
      break;
    }
    case "character_design.reference.select": {
      const design = next.characterDesigns.find(
        ({ id }) => id === change.characterDesignId,
      );
      if (
        design === undefined ||
        !design.localReferences.some(({ id }) => id === change.localReferenceId)
      ) {
        throw new CharacterDesignMutationProblem(
          "character_designs.change_invalid",
        );
      }
      if (selectedCharacterReferenceId(design) !== change.localReferenceId) {
        design.selectedLocalReferenceId = change.localReferenceId;
        design.approvalStatus = "unapproved";
        design.userEdited = true;
        invalidation = characterIdentityInvalidationImpact(
          catalog,
          { kind: "character_design", characterDesignId: design.id },
          dependencies,
        );
      }
      break;
    }
    case "protagonist_state.add": {
      const protagonist = next.protagonists.find(
        ({ id }) => id === change.protagonistId,
      );
      if (
        protagonist === undefined ||
        change.state.characterDesignId !== change.characterDesign.id ||
        change.characterDesign.stateId !== change.state.id
      ) {
        throw new CharacterDesignMutationProblem(
          "character_designs.change_invalid",
        );
      }
      protagonist.states.push(structuredClone(change.state));
      next.characterDesigns.push(structuredClone(change.characterDesign));
      invalidation = characterIdentityInvalidationImpact(
        next,
        {
          kind: "character_design",
          characterDesignId: change.characterDesign.id,
        },
        dependencies,
      );
      break;
    }
    case "protagonist_state.set": {
      const state = next.protagonists
        .flatMap(({ states }) => states)
        .find(({ id }) => id === change.stateId);
      if (state === undefined) {
        throw new CharacterDesignMutationProblem(
          "character_designs.change_invalid",
        );
      }
      const serializedStateBefore = JSON.stringify(state);
      setOptionalText(state, "label", change.label);
      setOptionalText(state, "triggerDescription", change.triggerDescription);
      setNullableText(state, "ageDescription", change.ageDescription);
      setNullableText(state, "clothingDescription", change.clothingDescription);
      setNullableText(state, "formDescription", change.formDescription);
      if (JSON.stringify(state) !== serializedStateBefore) {
        const design = next.characterDesigns.find(
          ({ id }) => id === state.characterDesignId,
        );
        if (design === undefined) {
          throw new CharacterDesignMutationProblem(
            "character_designs.change_invalid",
          );
        }
        design.approvalStatus = "unapproved";
        invalidation = characterIdentityInvalidationImpact(
          catalog,
          { kind: "protagonist_state", stateId: change.stateId },
          dependencies,
        );
      }
      break;
    }
    case "protagonist_state.remove": {
      const protagonist = next.protagonists.find(({ states }) =>
        states.some(({ id }) => id === change.stateId),
      );
      const state = protagonist?.states.find(({ id }) => id === change.stateId);
      if (protagonist === undefined || state === undefined) {
        throw new CharacterDesignMutationProblem(
          "character_designs.change_invalid",
        );
      }
      invalidation = characterIdentityInvalidationImpact(
        catalog,
        { kind: "protagonist_state", stateId: change.stateId },
        dependencies,
      );
      protagonist.states = protagonist.states.filter(
        ({ id }) => id !== change.stateId,
      );
      next.characterDesigns = next.characterDesigns.filter(
        ({ id }) => id !== state.characterDesignId,
      );
      break;
    }
    case "text_identity.set": {
      const identity = next.textIdentities.find(
        ({ id }) => id === change.textIdentityId,
      );
      if (identity === undefined) {
        throw new CharacterDesignMutationProblem(
          "character_designs.change_invalid",
        );
      }
      const wasApproved = identity.approvalStatus === "approved";
      let contentChanged = false;
      if (
        change.description !== undefined &&
        change.description !== identity.description
      ) {
        identity.description = change.description;
        contentChanged = true;
      }
      if (change.negativeDescription !== undefined) {
        const value = change.negativeDescription ?? undefined;
        if (value !== identity.negativeDescription) {
          if (value === undefined) {
            delete identity.negativeDescription;
          } else {
            identity.negativeDescription = value;
          }
          contentChanged = true;
        }
      }
      if (contentChanged) {
        identity.userEdited = true;
        identity.approvalStatus = "unapproved";
        invalidation = characterIdentityInvalidationImpact(
          catalog,
          { kind: "text_identity", textIdentityId: identity.id },
          dependencies,
        );
      }
      if (change.approvalStatus !== undefined) {
        identity.approvalStatus = change.approvalStatus;
        if (
          wasApproved &&
          change.approvalStatus === "unapproved" &&
          !contentChanged
        ) {
          invalidation = characterIdentityInvalidationImpact(
            catalog,
            { kind: "text_identity", textIdentityId: identity.id },
            dependencies,
          );
        }
      }
      break;
    }
    case "text_identities.approve_all": {
      for (const identity of next.textIdentities) {
        identity.approvalStatus = "approved";
      }
      break;
    }
    default:
      return assertNeverChange(change);
  }

  const serializedBefore = JSON.stringify(catalog);
  const serializedAfter = JSON.stringify(next);
  if (serializedAfter === serializedBefore) {
    return {
      catalog,
      invalidation: emptyCharacterIdentityInvalidationImpact(),
    };
  }
  if (
    !Number.isSafeInteger(catalog.revision) ||
    catalog.revision >= Number.MAX_SAFE_INTEGER
  ) {
    throw new CharacterDesignMutationProblem(
      "character_designs.change_invalid",
    );
  }
  next.revision = catalog.revision + 1;
  try {
    assertValidCharacterDesignCatalog(next, {
      projectId: catalog.projectId,
      sourceId: catalog.sourceId,
      sourceSha256: catalog.sourceSha256,
      analysisSha256: catalog.analysisSha256,
    });
  } catch {
    throw new CharacterDesignMutationProblem(
      "character_designs.change_invalid",
    );
  }
  return { catalog: next, invalidation };
}

export function resolveVisualIdentity(
  catalog: CharacterDesignCatalogDocument,
  target: VisualIdentityTarget,
): ResolvedVisualIdentity {
  if (target.kind === "text_identity") {
    const textIdentity = catalog.textIdentities.find(
      (candidate) => candidate.id === target.textIdentityId,
    );
    if (!textIdentity) {
      throw new Error(`Unknown Text Identity: ${target.textIdentityId}`);
    }
    return { kind: "text_identity", textIdentity };
  }

  const state = catalog.protagonists
    .flatMap((protagonist) => protagonist.states)
    .find((candidate) => candidate.id === target.stateId);
  if (!state) {
    throw new Error(`Unknown Protagonist State: ${target.stateId}`);
  }

  const characterDesign = catalog.characterDesigns.find(
    (candidate) => candidate.id === state.characterDesignId,
  );
  if (!characterDesign) {
    throw new Error(`Unknown Character Design: ${state.characterDesignId}`);
  }

  return { kind: "character_design", characterDesign };
}

export function characterIdentityInvalidationImpact(
  catalog: CharacterDesignCatalogDocument,
  change: CharacterIdentityChange,
  dependencies: readonly CharacterIdentityPromptDependency[],
): CharacterIdentityInvalidationImpact {
  let characterDesignId: string | undefined;
  let textIdentityId: string | undefined;

  if (change.kind === "protagonist_state") {
    const resolved = resolveVisualIdentity(catalog, change);
    if (resolved.kind !== "character_design") {
      throw new Error(`State did not resolve to a Character Design`);
    }
    characterDesignId = resolved.characterDesign.id;
  } else if (change.kind === "character_design") {
    if (
      !catalog.characterDesigns.some(
        (candidate) => candidate.id === change.characterDesignId,
      )
    ) {
      throw new Error(`Unknown Character Design: ${change.characterDesignId}`);
    }
    characterDesignId = change.characterDesignId;
  } else {
    resolveVisualIdentity(catalog, change);
    textIdentityId = change.textIdentityId;
  }

  const promptIds = new Set<string>();
  const imageJobIds = new Set<string>();
  const candidateSelectionIds = new Set<string>();
  const renderIds = new Set<string>();
  for (const dependency of dependencies) {
    const affected =
      (characterDesignId !== undefined &&
        dependency.characterDesignIds.includes(characterDesignId)) ||
      (textIdentityId !== undefined &&
        dependency.textIdentityIds.includes(textIdentityId));
    if (!affected) {
      continue;
    }
    promptIds.add(dependency.promptId);
    addAll(imageJobIds, dependency.imageJobIds);
    addAll(candidateSelectionIds, dependency.candidateSelectionIds);
    addAll(renderIds, dependency.renderIds);
  }

  return {
    promptIds: [...promptIds].sort(),
    imageJobIds: [...imageJobIds].sort(),
    candidateSelectionIds: [...candidateSelectionIds].sort(),
    renderIds: [...renderIds].sort(),
  };
}

function assertCharacterDesignerCollectionBudgets(value: unknown): void {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return;
  }
  const document = value as Record<string, unknown>;
  if (
    Array.isArray(document.protagonists) &&
    document.protagonists.length > CHARACTER_DESIGN_LIMITS.protagonists
  ) {
    throw new CharacterDesignContractProblem(
      "character_designer.resource_limit",
      ["protagonists"],
    );
  }
  if (
    Array.isArray(document.textIdentities) &&
    document.textIdentities.length > CHARACTER_DESIGN_LIMITS.textIdentities
  ) {
    throw new CharacterDesignContractProblem(
      "character_designer.resource_limit",
      ["textIdentities"],
    );
  }
  if (Array.isArray(document.protagonists)) {
    for (const protagonist of document.protagonists) {
      if (
        protagonist !== null &&
        typeof protagonist === "object" &&
        Array.isArray((protagonist as Record<string, unknown>).states) &&
        ((protagonist as Record<string, unknown>).states as unknown[]).length >
          CHARACTER_DESIGN_LIMITS.statesPerProtagonist
      ) {
        throw new CharacterDesignContractProblem(
          "character_designer.resource_limit",
          ["states"],
        );
      }
    }
  }
}

function characterDesignerSemanticIssues(
  document: CharacterDesignerOutputDocument,
  expectations: CharacterDesignerOutputExpectations,
): string[] {
  const issues: string[] = [];
  for (const field of [
    "sourceId",
    "sourceSha256",
    "analysisSha256",
    "agentRunId",
  ] as const) {
    if (document[field] !== expectations[field]) {
      issues.push(field);
    }
  }

  const ids = new Set<string>();
  const registerId = (id: string): void => {
    if (ids.has(id)) {
      issues.push(`duplicateId:${id}`);
    }
    ids.add(id);
  };
  const inspectEvidence = (evidence: readonly SourceSpan[]): void => {
    for (const span of evidence) {
      if (
        span.startCharacter >= span.endCharacter ||
        span.endCharacter > expectations.sourceTextLength
      ) {
        issues.push("sourceSpan");
      }
    }
  };

  for (const protagonist of document.protagonists) {
    registerId(protagonist.id);
    inspectEvidence(protagonist.evidence);
    for (const state of protagonist.states) {
      registerId(state.id);
      registerId(state.characterDesign.id);
      inspectEvidence(state.evidence);
    }
  }
  for (const identity of document.textIdentities) {
    registerId(identity.id);
    inspectEvidence(identity.evidence);
  }
  return issues;
}

function assertCharacterDesignCatalogCollectionBudgets(value: unknown): void {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return;
  }
  const document = value as Record<string, unknown>;
  for (const [field, limit] of [
    ["protagonists", CHARACTER_DESIGN_LIMITS.protagonists],
    [
      "characterDesigns",
      CHARACTER_DESIGN_LIMITS.protagonists *
        CHARACTER_DESIGN_LIMITS.statesPerProtagonist,
    ],
    ["textIdentities", CHARACTER_DESIGN_LIMITS.textIdentities],
  ] as const) {
    const collection = document[field];
    if (Array.isArray(collection) && collection.length > limit) {
      throw new CharacterDesignContractProblem(
        "character_designs.resource_limit",
        [field],
      );
    }
  }
}

function characterDesignCatalogSemanticIssues(
  document: CharacterDesignCatalogDocument,
  expectations: CharacterDesignCatalogExpectations,
): string[] {
  const issues: string[] = [];
  for (const field of [
    "projectId",
    "sourceId",
    "sourceSha256",
    "analysisSha256",
  ] as const) {
    if (document[field] !== expectations[field]) {
      issues.push(field);
    }
  }

  const allIds = new Set<string>();
  const registerId = (id: string): void => {
    if (allIds.has(id)) {
      issues.push(`duplicateId:${id}`);
    }
    allIds.add(id);
  };

  const stateById = new Map<string, ProtagonistState>();
  for (const protagonist of document.protagonists) {
    registerId(protagonist.id);
    for (const state of protagonist.states) {
      registerId(state.id);
      stateById.set(state.id, state);
    }
  }

  const designById = new Map<string, CharacterDesign>();
  const designByStateId = new Map<string, CharacterDesign>();
  for (const design of document.characterDesigns) {
    registerId(design.id);
    designById.set(design.id, design);
    if (designByStateId.has(design.stateId)) {
      issues.push(`duplicateStateDesign:${design.stateId}`);
    }
    designByStateId.set(design.stateId, design);
    for (const reference of design.localReferences) {
      registerId(reference.id);
      if (
        !reference.relativePath.startsWith(
          `characters/references/${design.id}/`,
        )
      ) {
        issues.push(`localReferenceDesign:${reference.id}`);
      }
      if (!reference.relativePath.includes(`/${reference.sha256}.`)) {
        issues.push(`localReferenceSha256:${reference.id}`);
      }
    }
    if (
      design.selectedLocalReferenceId !== undefined &&
      !design.localReferences.some(
        ({ id }) => id === design.selectedLocalReferenceId,
      )
    ) {
      issues.push(`selectedLocalReference:${design.id}`);
    }
  }

  for (const state of stateById.values()) {
    const design = designById.get(state.characterDesignId);
    if (design === undefined) {
      issues.push(`missingCharacterDesign:${state.id}`);
    } else if (design.stateId !== state.id) {
      issues.push(`characterDesignState:${design.id}`);
    }
  }
  for (const design of document.characterDesigns) {
    const state = stateById.get(design.stateId);
    if (state === undefined) {
      issues.push(`orphanCharacterDesign:${design.id}`);
    } else if (state.characterDesignId !== design.id) {
      issues.push(`stateCharacterDesign:${state.id}`);
    }
  }

  for (const identity of document.textIdentities) {
    registerId(identity.id);
  }
  return issues;
}

function addAll(target: Set<string>, values: readonly string[]): void {
  for (const value of values) {
    target.add(value);
  }
}

function emptyCharacterIdentityInvalidationImpact(): CharacterIdentityInvalidationImpact {
  return {
    promptIds: [],
    imageJobIds: [],
    candidateSelectionIds: [],
    renderIds: [],
  };
}

function setOptionalText(
  target: ProtagonistState,
  key: "label" | "triggerDescription",
  value: string | undefined,
): void {
  if (value !== undefined) {
    target[key] = value;
  }
}

function setNullableText(
  target: ProtagonistState,
  key: "ageDescription" | "clothingDescription" | "formDescription",
  value: string | null | undefined,
): void {
  if (value === undefined) {
    return;
  }
  if (value === null) {
    delete target[key];
  } else {
    target[key] = value;
  }
}

function assertNeverChange(value: never): never {
  void value;
  throw new CharacterDesignMutationProblem("character_designs.change_invalid");
}
