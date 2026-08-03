/**
 * Renderer-safe prompt assembly for neutral Character Reference images.
 *
 * This module deliberately has no schema-validation dependency: the renderer
 * needs to preview the fixed constraints while durable validation stays in the
 * main process.
 */
export interface CharacterReferencePromptInput {
  identityPrompt: string;
  referencePrompt?: string;
  negativePrompt?: string;
}

const legacyProfileLabels = [
  "身高：",
  "职业：",
  "气质：",
  "性格：",
  "年龄：",
  "面部特征：",
  "服化道：",
] as const;

/**
 * The editable Character Reference prompt remains distinct from Storyboard
 * prompts. These constraints describe one reusable neutral reference asset;
 * they intentionally omit generic watermark/text boilerplate.
 */
export function characterReferenceGenerationPrompt(
  design: Pick<CharacterReferencePromptInput, "identityPrompt" | "referencePrompt">,
): string {
  const visualDescription = normalizedReferenceDescription(
    design.referencePrompt?.trim() || design.identityPrompt.trim(),
  );
  const fixedConstraints = [
    hasChineseXianxiaStyle(visualDescription)
      ? null
      : "二次元中国仙侠动画角色设定图",
    hasSingleCharacterConstraint(visualDescription)
      ? null
      : "画面仅一名角色",
    hasWhiteBackgroundConstraint(visualDescription)
      ? null
      : "纯白无纹理背景",
    hasFrontFacingConstraint(visualDescription) ? null : "正面自然站姿",
    hasFullBodyConstraint(visualDescription)
      ? null
      : "从头到脚完整入画，双脚及鞋履清晰可见",
    hasFootStateConstraint(visualDescription)
      ? null
      : "足部状态：穿与服装相配的简洁布鞋，双脚和鞋履完整可见",
    hasCenteredConstraint(visualDescription) ? null : "人物居中",
  ];
  return compactPromptClauses([
    visualDescription,
    ...fixedConstraints.filter((constraint) => constraint !== null),
  ]);
}

export function characterReferenceGenerationNegativePrompt(
  design: Pick<CharacterReferencePromptInput, "negativePrompt">,
): string {
  return (
    design.negativePrompt?.trim() ||
    "多人、群像、双人、侧身、半身、裁切脚部、复杂场景背景"
  );
}

function normalizedReferenceDescription(value: string): string {
  const legacyProfile = legacyGeneratedProfile(value);
  const description = legacyProfile ?? value;
  return compactPromptClauses(
    description
      .replace(/(?:^|[，,、；;])\s*(?:无文字|无水印)\s*(?=$|[，,、；;])/gu, "；")
      .split(/[；;]+/u)
      .map((clause) => clause.trim())
      .filter((clause) => clause.length > 0),
  );
}

/**
 * Historical generated prompts appended identityPrompt after the same seven
 * structured profile fields. Keep those fields, but do not submit the copied
 * identity summary a second time.
 */
function legacyGeneratedProfile(value: string): string | null {
  const clauses = value
    .split(/[；;]+/u)
    .map((clause) => clause.trim())
    .filter((clause) => clause.length > 0);
  if (
    clauses.length < legacyProfileLabels.length + 1 ||
    !/^2D\s*中国仙侠风[，,]\s*单人角色设定$/u.test(clauses[0] ?? "") ||
    !legacyProfileLabels.every((label, index) =>
      (clauses[index + 1] ?? "").startsWith(label),
    )
  ) {
    return null;
  }
  return ["2D 中国仙侠动画角色设定图", ...clauses.slice(1, 8)].join("；");
}

function compactPromptClauses(clauses: readonly string[]): string {
  const seen = new Set<string>();
  const compacted: string[] = [];
  for (const clause of clauses) {
    const normalized = clause
      .replace(/\s+/gu, " ")
      .replace(/；+/gu, "；")
      .trim();
    if (normalized.length === 0) {
      continue;
    }
    const key = normalized.replace(/[，,。；;、\s]/gu, "");
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    compacted.push(normalized);
  }
  return compacted.join("；");
}

function hasChineseXianxiaStyle(value: string): boolean {
  return /(?:2D|二次元)\s*中国仙侠(?:风|动画角色设定图)?/u.test(value);
}

function hasSingleCharacterConstraint(value: string): boolean {
  return /(?:单人|一名角色|仅一名角色|仅一人|独自)/u.test(value);
}

function hasWhiteBackgroundConstraint(value: string): boolean {
  return /(?:白色背景|纯白(?:无纹理)?背景|白底)/u.test(value);
}

function hasFrontFacingConstraint(value: string): boolean {
  return /正面/u.test(value);
}

function hasFullBodyConstraint(value: string): boolean {
  return /(?:全身|从头到脚|完整脚部|完整双脚)/u.test(value);
}

function hasFootStateConstraint(value: string): boolean {
  return /(?:鞋|靴|履|裸足|赤足|光脚)/u.test(value);
}

function hasCenteredConstraint(value: string): boolean {
  return /(?:人物居中|居中)/u.test(value);
}
