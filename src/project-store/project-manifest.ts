import type { ProjectShape } from "../shared/generated/project-manifest";

export type ProjectManifest = Omit<ProjectShape, "schemaVersion"> & {
  schemaVersion: 2;
};
