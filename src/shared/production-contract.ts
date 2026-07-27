import type { StaticComicProject } from "./generated/project-manifest";

export type PrimaryAspectRatio = StaticComicProject["primaryAspectRatio"];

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
    fps: StaticComicProject["output"]["fps"];
  };
}

export interface ProjectSnapshot {
  revision: string;
  eventCursor: number;
  project: ProjectProjection;
}
