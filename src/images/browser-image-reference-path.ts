import { isAbsolute } from "node:path";

export function isAllowedBrowserImageReferencePath(
  relativePath: string,
  sha256: unknown,
  mediaType: unknown,
): boolean {
  if (typeof sha256 !== "string" || typeof mediaType !== "string") {
    return false;
  }
  const extension =
    mediaType === "image/png"
      ? "png"
      : mediaType === "image/jpeg"
        ? "jpg"
        : mediaType === "image/webp"
          ? "webp"
          : null;
  const segments = relativePath.split("/");
  const portableId = /^[A-Za-z0-9_.-]{1,192}$/u;
  const characterReference =
    segments.length === 4 &&
    segments[0] === "characters" &&
    segments[1] === "references" &&
    segments[2] !== "." &&
    segments[2] !== ".." &&
    portableId.test(segments[2] ?? "") &&
    segments[3] === `${sha256}.${extension}`;
  const candidateName = (segments[4] ?? "").split(".", 1)[0] ?? "";
  const storyboardCandidate =
    segments.length === 5 &&
    segments[0] === "episodes" &&
    segments[1] !== "." &&
    segments[1] !== ".." &&
    portableId.test(segments[1] ?? "") &&
    segments[2] === "images" &&
    segments[3] !== "." &&
    segments[3] !== ".." &&
    portableId.test(segments[3] ?? "") &&
    /^candidate_0[1-4]$/u.test(candidateName) &&
    segments[4] === `${candidateName}.${sha256}.${extension}`;
  return (
    extension !== null &&
    relativePath.length <= 1_024 &&
    !isAbsolute(relativePath) &&
    !relativePath.includes("\\") &&
    !relativePath.includes("\u0000") &&
    (characterReference || storyboardCandidate)
  );
}
