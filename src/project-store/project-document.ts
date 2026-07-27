import { createHash } from "node:crypto";

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

import projectSchema from "../../docs/schemas/project.schema.json";
import { ProductionProblem } from "../engine/production-engine";
import type { ProjectManifest } from "./project-manifest";

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateProject = ajv.compile<ProjectManifest>(projectSchema);

export function serializeProject(manifest: ProjectManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function assertProjectDocument(value: unknown): asserts value is ProjectManifest {
  if (validateProject(value)) {
    return;
  }

  throw new ProductionProblem(
    "project.document_invalid",
    "Project document does not match the supported schema."
  );
}

export function projectRevision(serializedProject: string): string {
  return createHash("sha256").update(serializedProject).digest("hex");
}
