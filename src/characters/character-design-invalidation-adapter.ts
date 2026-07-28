import type {
  CharacterIdentityInvalidationImpact,
  CharacterIdentityPromptDependency,
} from "../shared/character-design-contract";

export interface CharacterDesignInvalidationAdapter {
  dependencies(
    sourceId: string,
  ): Promise<readonly CharacterIdentityPromptDependency[]>;
  invalidate(impact: CharacterIdentityInvalidationImpact): Promise<void>;
}

export class EmptyCharacterDesignInvalidationAdapter
  implements CharacterDesignInvalidationAdapter
{
  async dependencies(
    _sourceId: string,
  ): Promise<readonly CharacterIdentityPromptDependency[]> {
    return [];
  }

  async invalidate(_impact: CharacterIdentityInvalidationImpact): Promise<void> {}
}
