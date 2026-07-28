import { delimiter, isAbsolute } from "node:path";

const trustedMacOsExecutableDirectories = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
] as const;

export function executableSearchDirectories(
  pathValue: string,
  additionalDirectories: readonly string[] = [],
): string[] {
  const pathDirectories = pathValue
    .split(delimiter)
    .filter((directory) => directory.length > 0 && isAbsolute(directory));
  return [...new Set([
    ...pathDirectories,
    ...additionalDirectories.filter(isAbsolute),
    ...trustedMacOsExecutableDirectories,
  ])];
}
