import { lstat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

export interface StableDirectoryIdentity {
  path: string;
  device: bigint;
  inode: bigint;
}

export class StableDirectoryChainProblem extends Error {
  constructor(
    readonly reason: "outside_root" | "invalid" | "changed",
    options: ErrorOptions = {},
  ) {
    super(`Stable directory chain problem: ${reason}`, options);
    this.name = "StableDirectoryChainProblem";
  }
}

export async function captureStableDirectoryChain(
  rootPath: string,
  targetPath: string,
): Promise<StableDirectoryIdentity[]> {
  const { root, directories } = directoryChain(rootPath, targetPath);
  const identities: StableDirectoryIdentity[] = [];
  for (const path of directories) {
    try {
      const metadata = await lstat(path, { bigint: true });
      if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
        throw new StableDirectoryChainProblem("invalid");
      }
      identities.push({
        path,
        device: metadata.dev,
        inode: metadata.ino,
      });
    } catch (error) {
      if (error instanceof StableDirectoryChainProblem) {
        throw error;
      }
      throw new StableDirectoryChainProblem("invalid", { cause: error });
    }
  }
  if (identities[0]?.path !== root) {
    throw new StableDirectoryChainProblem("outside_root");
  }
  return identities;
}

export async function assertStableDirectoryChain(
  identities: readonly StableDirectoryIdentity[],
): Promise<void> {
  if (identities.length === 0) {
    throw new StableDirectoryChainProblem("changed");
  }
  for (const identity of identities) {
    try {
      const metadata = await lstat(identity.path, { bigint: true });
      if (
        metadata.isSymbolicLink() ||
        !metadata.isDirectory() ||
        metadata.dev !== identity.device ||
        metadata.ino !== identity.inode
      ) {
        throw new StableDirectoryChainProblem("changed");
      }
    } catch (error) {
      if (error instanceof StableDirectoryChainProblem) {
        throw error;
      }
      throw new StableDirectoryChainProblem("changed", { cause: error });
    }
  }
}

function directoryChain(
  rootPath: string,
  targetPath: string,
): { root: string; directories: string[] } {
  const root = resolve(rootPath);
  const target = resolve(targetPath);
  const relativeTarget = relative(root, target);
  if (
    relativeTarget.length === 0 ||
    relativeTarget === ".." ||
    relativeTarget.startsWith(`..${sep}`) ||
    isAbsolute(relativeTarget)
  ) {
    throw new StableDirectoryChainProblem("outside_root");
  }

  const reversed: string[] = [];
  let cursor = dirname(target);
  for (let depth = 0; depth < 64; depth += 1) {
    reversed.push(cursor);
    if (cursor === root) {
      return { root, directories: reversed.reverse() };
    }
    const parent = dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  throw new StableDirectoryChainProblem("outside_root");
}
