import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";

import projectSchema from "../../docs/schemas/project.schema.json";
import type { SourceRef } from "../../src/shared/generated/project-manifest";

describe("Character Design project-manifest reference", () => {
  it("persists a content-addressed Character Design catalog as a paired Source reference", () => {
    const sourceSha256 = "a".repeat(64);
    const catalogSha256 = "b".repeat(64);
    const source = {
      id: "source_contract",
      relativePath: `sources/source_contract.${sourceSha256}.txt`,
      originalFilename: "contract.txt",
      sha256: sourceSha256,
      importedAt: "2026-07-28T00:00:00.000Z",
      characterDesignsPath:
        `characters/source_contract.${sourceSha256}.` +
        `${catalogSha256}.character-designs.json`,
      characterDesignsSha256: catalogSha256,
    } satisfies SourceRef;
    const ajv = new Ajv2020({ allErrors: true, strict: true });
    addFormats(ajv);
    ajv.addSchema(projectSchema);
    const validate = ajv.compile({
      $ref: `${projectSchema.$id}#/$defs/sourceRef`,
    });

    expect(validate(source), JSON.stringify(validate.errors)).toBe(true);
    expect(
      validate({ ...source, characterDesignsSha256: undefined }),
    ).toBe(false);
  });
});
