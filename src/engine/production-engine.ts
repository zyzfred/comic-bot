import type {
  PrimaryAspectRatio,
  ProjectSnapshot
} from "../shared/production-contract";
import type {
  AgentProfile,
  AgentProfilesSnapshot,
  ProjectSkill
} from "../shared/agent-profile-contract";
import type {
  ProjectSourcesSnapshot,
  SourceAnalysisSnapshot
} from "../shared/script-analysis-contract";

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

export type {
  ProjectSourcesSnapshot,
  SourceAnalysisSnapshot,
  SourceScriptProjection
} from "../shared/script-analysis-contract";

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
      input: {
        packagePath: string;
        expectedRuntimeIdentity?: ProjectRuntimeIdentity;
      };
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
    }
  | {
      type: "source.import";
      commandId: string;
      input: {
        sourcePath: string;
        expectedProjectRevision: string;
      };
    }
  | {
      type: "source.replace";
      commandId: string;
      input: {
        sourceId: string;
        sourcePath: string;
        expectedSourceSha256: string;
      };
    }
  | {
      type: "source.narration.save";
      commandId: string;
      input: {
        sourceId: string;
        narrationText: string;
        expectedProjectRevision: string;
        expectedSourceSha256: string;
      };
    }
  | {
      type: "production.run";
      commandId: string;
      input: {
        target: {
          kind: "script_analysis";
          sourceId: string;
        };
        expectedSourceSha256: string;
      };
    };

export type ProductionQuery =
  | { type: "project.snapshot" }
  | { type: "project.runtime_identity" }
  | { type: "agent.profiles" }
  | { type: "agent.skills" }
  | { type: "project.sources" }
  | {
      type: "source.analysis";
      input: { sourceId: string };
    };

export interface CommandReceipt {
  commandId: string;
  status: "accepted";
}

export interface ProjectRuntimeIdentity {
  projectId: string;
  packagePath: string;
  device: string;
  inode: string;
}

export type QueryResult<Q extends ProductionQuery> =
  Q["type"] extends "project.snapshot"
    ? ProjectSnapshot
    : Q["type"] extends "project.runtime_identity"
      ? ProjectRuntimeIdentity
      : Q["type"] extends "agent.profiles"
        ? AgentProfilesSnapshot
        : Q["type"] extends "agent.skills"
          ? ProjectSkill[]
          : Q["type"] extends "project.sources"
            ? ProjectSourcesSnapshot
            : Q["type"] extends "source.analysis"
              ? SourceAnalysisSnapshot
              : never;

export interface ProductionEvent {
  cursor: number;
  type: string;
  projectId: string;
  occurredAt: string;
  sourceId?: string;
  phase?: "preparing" | "cache_check" | "agent" | "validating" | "saving";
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
  readonly retryable: boolean | undefined;

  constructor(
    readonly code: string,
    message: string,
    options?: ErrorOptions & { retryable?: boolean }
  ) {
    super(message, options);
    this.name = "ProductionProblem";
    this.retryable = options?.retryable;
  }
}
