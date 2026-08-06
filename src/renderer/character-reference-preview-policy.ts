export const maximumVisibleCharacterReferencePreviews = 4;
export const maximumConcurrentCharacterReferencePreviews = 2;

/**
 * Keep preview work bounded without hiding the Local Reference that production
 * currently uses. When it sits beyond the first page, it replaces the last
 * ordinary preview instead of expanding the renderer workload.
 */
export function visibleCharacterReferencePreviews<T extends { id: string }>(
  references: readonly T[],
  selectedReferenceId: string | null,
): readonly T[] {
  const visible = references.slice(0, maximumVisibleCharacterReferencePreviews);
  if (
    selectedReferenceId === null ||
    visible.some(({ id }) => id === selectedReferenceId)
  ) {
    return visible;
  }
  const selected = references.find(({ id }) => id === selectedReferenceId);
  if (selected === undefined) {
    return visible;
  }
  return [
    ...visible.slice(0, maximumVisibleCharacterReferencePreviews - 1),
    selected,
  ];
}
