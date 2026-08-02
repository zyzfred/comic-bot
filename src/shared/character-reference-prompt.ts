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

/**
 * The editable Character Reference prompt stays distinct from Storyboard
 * prompts. These fixed visual constraints are enforced at submission time so
 * a saved role always produces a reusable, neutral reference asset.
 */
export function characterReferenceGenerationPrompt(
  design: Pick<CharacterReferencePromptInput, "identityPrompt" | "referencePrompt">,
): string {
  const visualDescription =
    design.referencePrompt?.trim() || design.identityPrompt.trim();
  const fixedConstraints = [
    "2D 中国仙侠风",
    "白色背景",
    "正面",
    "全身站姿",
    "完整脚部",
    "人物居中",
    "无文字",
    "无水印",
  ];
  return [
    visualDescription,
    ...fixedConstraints.filter(
      (constraint) => !visualDescription.includes(constraint),
    ),
  ].join("；");
}

export function characterReferenceGenerationNegativePrompt(
  design: Pick<CharacterReferencePromptInput, "negativePrompt">,
): string {
  return (
    design.negativePrompt?.trim() ||
    "侧身，半身，裁切脚部，复杂背景，文字，水印，多角色"
  );
}
