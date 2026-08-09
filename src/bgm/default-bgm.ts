import { lstat } from "node:fs/promises";
import { join } from "node:path";

export const DEFAULT_BGM_FILENAME = "古风静态漫bgm.wav";

export async function resolveDefaultBgmSourcePath(input: {
  resourcesPath?: string;
  workingDirectory: string;
}): Promise<string | undefined> {
  const candidates = [
    ...(input.resourcesPath === undefined
      ? []
      : [join(input.resourcesPath, DEFAULT_BGM_FILENAME)]),
    join(input.workingDirectory, "资产", DEFAULT_BGM_FILENAME),
  ];
  for (const candidate of candidates) {
    try {
      const metadata = await lstat(candidate);
      if (metadata.isFile() && metadata.size > 0) {
        return candidate;
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw error;
      }
    }
  }
  return undefined;
}
