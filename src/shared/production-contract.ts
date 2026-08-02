import type { ProjectShape } from "./generated/project-manifest";

export type PrimaryAspectRatio = ProjectShape["primaryAspectRatio"];

export type ProductionStageKey =
  | "stage.script"
  | "stage.voice"
  | "stage.episodes"
  | "stage.rhythm"
  | "stage.characters"
  | "stage.storyboard"
  | "stage.images"
  | "stage.final";

export type ProductionStageState =
  | "notStarted"
  | "ready"
  | "running"
  | "waiting"
  | "complete"
  | "stale"
  | "failed";

export type ProductionStageStates = Record<
  ProductionStageKey,
  ProductionStageState
>;

export interface ProjectProjection {
  id: string;
  title: string;
  packagePath: string;
  primaryAspectRatio: PrimaryAspectRatio;
  createdAt: string;
  updatedAt: string;
  output: {
    width: number;
    height: number;
    fps: ProjectShape["output"]["fps"];
  };
}

export interface WritableProjectSnapshot {
  revision: string;
  eventCursor: number;
  project: ProjectProjection;
  access?: never;
}

export interface ReadOnlyCompatibilityProjectSnapshot {
  revision: string;
  eventCursor: 0;
  access: {
    mode: "read_only_compatibility";
    schemaVersion: number;
    supportedSchemaVersion: 2;
    reason: "newer_project_version";
  };
  project: {
    id: string;
    title: string;
    packagePath: string;
  };
}

export type ProjectSnapshot =
  | WritableProjectSnapshot
  | ReadOnlyCompatibilityProjectSnapshot;
