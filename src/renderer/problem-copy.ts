import copy from "../../docs/copy.zh-CN.json";

type CopyKey = keyof typeof copy;

export type ProblemContext = "create" | "engine" | "location" | "open";

export interface ProblemCopy {
  title: CopyKey;
  body: CopyKey;
}

const problemCopyByContext = {
  create: {
    title: "project.createFailed.title",
    body: "project.createFailed.body"
  },
  location: {
    title: "project.locationFailed.title",
    body: "project.locationFailed.body"
  }
} as const satisfies Record<"create" | "location", ProblemCopy>;

const invalidProjectCodes = new Set([
  "project.path_invalid",
  "project.document_invalid",
  "project.catalog_entry_mismatch"
]);

export function isProjectCatalogProblemCode(code: string): boolean {
  return (
    code === "project.catalog_invalid" ||
    code === "project.catalog_unavailable"
  );
}

export function problemCopyFor(
  code: string,
  context: ProblemContext
): ProblemCopy {
  if (code === "project.already_exists") {
    return {
      title: "project.exists.title",
      body: "project.exists.body"
    };
  }

  if (code === "project.read_only") {
    return {
      title: "project.readOnly.title",
      body: "project.readOnly.body"
    };
  }

  if (context === "engine") {
    return code === "engine.recovery_failed"
      ? {
          title: "engine.recoveryFailed.title",
          body: "engine.recoveryFailed.body"
        }
      : {
          title: "engine.unavailable.title",
          body: "engine.unavailable.body"
        };
  }

  if (context !== "open") {
    return problemCopyByContext[context];
  }

  if (code === "project.session_lost") {
    return {
      title: "project.sessionLost.title",
      body: "project.sessionLost.body"
    };
  }

  if (isProjectCatalogProblemCode(code)) {
    const invalid = code === "project.catalog_invalid";
    return {
      title: invalid
        ? "project.library.invalid.title"
        : "project.library.unavailable.title",
      body: invalid
        ? "project.library.invalid.body"
        : "project.library.unavailable.body",
    };
  }

  if (invalidProjectCodes.has(code)) {
    return {
      title: "project.invalid.title",
      body: "project.invalid.body"
    };
  }

  return {
    title: "project.unavailable.title",
    body: "project.unavailable.body"
  };
}
