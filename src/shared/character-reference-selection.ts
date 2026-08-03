import type { CharacterDesign } from "./character-design-contract";

/**
 * Older portable catalogs predate an explicit selection. Their first stored
 * Local Reference remains the deterministic default until the creator picks
 * another candidate.
 */
export function selectedCharacterReferenceId(
  design: CharacterDesign,
): string | null {
  if (
    design.selectedLocalReferenceId !== undefined &&
    design.localReferences.some(
      ({ id }) => id === design.selectedLocalReferenceId,
    )
  ) {
    return design.selectedLocalReferenceId;
  }
  return design.localReferences[0]?.id ?? null;
}
