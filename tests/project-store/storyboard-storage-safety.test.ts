import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  readProjectStorageContentAddressedUtf8,
  type ProjectStoreFileSystemBoundary,
} from "../../src/project-store/project-store";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test.each([
  {
    label: "Storyboard",
    relativePath:
      `episodes/episode_storage/storyboard/storyboard.${"1".repeat(64)}.json`,
    purpose: "storyboard" as const,
    replacement: "symlink" as const,
  },
  {
    label: "Prompt Manifest",
    relativePath:
      `episodes/episode_storage/storyboard/prompt-manifest.${"2".repeat(64)}.json`,
    purpose: "prompt_manifest" as const,
    replacement: "directory" as const,
  },
  {
    label: "Candidate Manifest",
    relativePath:
      `episodes/episode_storage/images/candidate-manifest.${"5".repeat(64)}.json`,
    purpose: "candidate_manifest" as const,
    replacement: "symlink" as const,
  },
  {
    label: "Storyboard Director output",
    relativePath:
      `agents/outputs/${"3".repeat(64)}.storyboard-director-output.json`,
    purpose: "storyboard_director_output" as const,
    replacement: "symlink" as const,
  },
  {
    label: "Prompt Writer output",
    relativePath:
      `agents/outputs/${"4".repeat(64)}.prompt-writer-output.json`,
    purpose: "prompt_writer_output" as const,
    replacement: "directory" as const,
  },
])(
  "$label CAS read rejects a $replacement parent replacement before returning bytes",
  async ({ relativePath, purpose, replacement }) => {
    const rootPath = await mkdtemp(
      join(tmpdir(), "static-comic-storyboard-storage-"),
    );
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "存储安全.staticcomic");
    const artifactPath = join(packagePath, relativePath);
    const parentPath = dirname(artifactPath);
    const retainedParentPath = `${parentPath}.retained`;
    const serialized = '{"fixture":"trusted"}\n';
    const expectedSha256 = createHash("sha256")
      .update(serialized)
      .digest("hex");
    await mkdir(parentPath, { recursive: true });
    await writeFile(artifactPath, serialized, "utf8");
    let replaced = false;
    const boundary: ProjectStoreFileSystemBoundary = {
      async beforeProjectStoragePathOperation(access) {
        if (
          replaced ||
          access.operation !== "read" ||
          access.purpose !== purpose ||
          access.relativePath !== relativePath
        ) {
          return;
        }
        replaced = true;
        await rename(parentPath, retainedParentPath);
        if (replacement === "symlink") {
          await symlink(retainedParentPath, parentPath, "dir");
          return;
        }
        await mkdir(parentPath);
        await writeFile(
          join(parentPath, basename(artifactPath)),
          '{"fixture":"outside-authority"}\n',
          "utf8",
        );
      },
    };

    try {
      await expect(
        readProjectStorageContentAddressedUtf8(
          packagePath,
          relativePath,
          1024,
          expectedSha256,
          purpose,
          boundary,
        ),
      ).rejects.toMatchObject({
        code:
          replacement === "symlink"
            ? "agent.project_symlink_forbidden"
            : "agent.project_layout_invalid",
      });
      expect(replaced).toBe(true);
    } finally {
      if (replaced) {
        if (replacement === "symlink") {
          await unlink(parentPath);
        } else {
          await rm(parentPath, { recursive: true, force: true });
        }
        await rename(retainedParentPath, parentPath);
      }
    }
  },
);
