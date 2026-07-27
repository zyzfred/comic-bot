import type {
  PrimaryAspectRatio,
  ProjectSnapshot
} from "../shared/production-contract";
import type {
  AgentProfile,
  AgentProfilesSnapshot,
  ProjectSkill
} from "../shared/agent-profile-contract";

export type {
  AgentProfilesSnapshot,
  AgentProfile,
  ProjectSkill
} from "../shared/agent-profile-contract";

export type {
  PrimaryAspectRatio,
  ProjectProjection,
  ProjectSnapshot
} from "../shared/production-contract";

export type ProductionCommand =
  | {
      type: "project.create";
      commandId: string;
      input: {
        packagePath: string;
        title: string;
        primaryAspectRatio: PrimaryAspectRatio;
      };
    }
  | {
      type: "project.open";
      commandId: string;
      input: { packagePath: string };
    }
  | {
      type: "project.close";
      commandId: string;
    }
  | {
      type: "agent.profile.update";
      commandId: string;
      input: {
        expectedRevision: string;
        profile: AgentProfile;
      };
    };

export type ProductionQuery =
  | { type: "project.snapshot" }
  | { type: "agent.profiles" }
  | { type: "agent.skills" };

export interface CommandReceipt {
  commandId: string;
  status: "accepted";
}

export type QueryResult<Q extends ProductionQuery> =
  Q["type"] extends "project.snapshot"
    ? ProjectSnapshot
    : Q["type"] extends "agent.profiles"
      ? AgentProfilesSnapshot
      : Q["type"] extends "agent.skills"
        ? ProjectSkill[]
        : never;

export interface ProductionEvent {
  cursor: number;
  type: string;
  projectId: string;
  occurredAt: string;
}

export interface EventScope {
  projectId?: string;
  afterCursor?: number;
}

export interface ProductionEngine {
  execute(command: ProductionCommand): Promise<CommandReceipt>;
  inspect<Q extends ProductionQuery>(query: Q): Promise<QueryResult<Q>>;
  events(scope: EventScope): AsyncIterable<ProductionEvent>;
}

export class ProductionProblem extends Error {
  constructor(
    readonly code: string,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = "ProductionProblem";
  }
}
