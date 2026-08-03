import type { CharacterReferenceGenerationProblemCode } from "./character-reference-generation-contract";

/**
 * These categories are proven to occur before a JiMeng task is submitted.
 *
 * Keep this Renderer-safe: the document contract compiles JSON Schema through
 * Ajv, whose runtime compiler is intentionally disallowed by the Renderer CSP.
 */
export function isKnownPreSubmissionCharacterReferenceProblem(
  code: CharacterReferenceGenerationProblemCode | undefined,
): boolean {
  return (
    code === "character_reference.result_invalid" ||
    code === "character_reference.browser_history_limit" ||
    code === "character_reference.browser_page_state_invalid" ||
    code === "character_reference.browser_request_invalid" ||
    code === "character_reference.browser_response_invalid"
  );
}
