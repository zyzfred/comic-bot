/** Renderer-safe default label for a reusable local character entry. */
export function defaultCharacterLibraryEntryName(
  characterName: string,
  stateLabel: string,
): string {
  return `${characterName.trim()}－${stateLabel.trim()}`;
}
