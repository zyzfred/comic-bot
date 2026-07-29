import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import {
  migrateProjectV1Document,
} from "../../src/project-store/project-document";
import {
  maximumProjectDocumentBytes,
  readClassifiedProjectDocument,
} from "../../src/project-store/project-format";

test(
  "the bounded reader accepts a maximum-source historical Project larger than the former 16 MiB ceiling",
  async () => {
    const rootPath = await mkdtemp(
      join(tmpdir(), "static-comic-project-capacity-"),
    );
    try {
      const legacy = JSON.parse(
        await readFile(
          join(
            process.cwd(),
            "tests/fixtures/project-format-v1/ticket-07-bgm.json",
          ),
          "utf8",
        ),
      ) as Record<string, unknown>;
      const sources = Array.from({ length: 10_000 }, (_, index) => {
        const suffix = `${String(index).padStart(5, "0")}_${"x".repeat(122)}`;
        const id = `source_${suffix}`;
        const sourceSha256 = index.toString(16).padStart(64, "0");
        const analysisCacheKey = "a".repeat(64);
        const analysisSha256 = "b".repeat(64);
        const narrationOverrideSha256 = "c".repeat(64);
        const narrationMasterSha256 = "d".repeat(64);
        const narrationAlignmentSha256 = "e".repeat(64);
        const characterDesignsSha256 = "f".repeat(64);
        return {
          id,
          relativePath: `sources/${id}.${sourceSha256}.txt`,
          originalFilename: `${String(index).padStart(5, "0")}${"漫".repeat(250)}`,
          sha256: sourceSha256,
          importedAt: "2026-07-27T00:00:00.000Z",
          analysisPath:
            `sources/analysis/${id}.${analysisCacheKey}.` +
            `${analysisSha256}.analysis.json`,
          analysisCacheKey,
          analysisConfigurationKey: "9".repeat(64),
          narrationOverridePath:
            `sources/narration/${id}.${sourceSha256}.` +
            `${narrationOverrideSha256}.txt`,
          narrationOverrideSha256,
          narrationMasterPath:
            `sources/narration/${id}.${sourceSha256}.` +
            `${narrationMasterSha256}.master.json`,
          narrationMasterSha256,
          narrationAlignmentPath:
            `sources/narration/${id}.${narrationMasterSha256}.` +
            `${narrationAlignmentSha256}.alignment.json`,
          narrationAlignmentSha256,
          characterDesignsPath:
            `characters/${id}.${sourceSha256}.` +
            `${characterDesignsSha256}.character-designs.json`,
          characterDesignsSha256,
        };
      });
      const bytes = Buffer.from(
        `${JSON.stringify(
          { ...legacy, sources, episodes: [], schemaVersion: 1 },
          null,
          2,
        )}\n`,
        "utf8",
      );
      expect(bytes.byteLength).toBeGreaterThan(16 * 1024 * 1024);
      expect(bytes.byteLength).toBeLessThan(maximumProjectDocumentBytes);
      const projectPath = join(rootPath, "project.json");
      await writeFile(projectPath, bytes);

      const classified = await readClassifiedProjectDocument(projectPath);

      expect(classified.kind).toBe("legacy_v1");
      if (classified.kind !== "legacy_v1") {
        throw new Error("Expected a legacy Project fixture.");
      }
      expect(classified.manifest.sources).toHaveLength(10_000);
      expect(migrateProjectV1Document(classified.manifest).sources).toHaveLength(
        10_000,
      );
    } finally {
      await rm(rootPath, { recursive: true, force: true });
    }
  },
  60_000,
);
