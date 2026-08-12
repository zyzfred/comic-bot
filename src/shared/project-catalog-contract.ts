import type {
  PrimaryAspectRatio,
  ProjectSnapshot,
} from "./production-contract";

export interface ProjectCatalogEntry {
  projectId: string;
  title: string;
  packagePath: string;
  primaryAspectRatio: PrimaryAspectRatio | null;
  lastOpenedAt: string;
}

export interface ProjectCatalogSnapshot {
  projects: ProjectCatalogEntry[];
}

export interface OpenCatalogProjectRequest {
  projectId: string;
}

export function projectCatalogEntryFromSnapshot(
  snapshot: ProjectSnapshot,
  lastOpenedAt: string,
): ProjectCatalogEntry {
  return {
    projectId: snapshot.project.id,
    title: snapshot.project.title,
    packagePath: snapshot.project.packagePath,
    primaryAspectRatio:
      "primaryAspectRatio" in snapshot.project
        ? snapshot.project.primaryAspectRatio
        : null,
    lastOpenedAt,
  };
}
