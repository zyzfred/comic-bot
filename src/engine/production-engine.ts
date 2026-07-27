import type {
  PrimaryAspectRatio,
  ProjectSnapshot
} from "../shared/production-contract";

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
    };

export type ProductionQuery = { type: "project.snapshot" };

export interface CommandReceipt {
  commandId: string;
  status: "accepted";
}

export type QueryResult<Q extends ProductionQuery> =
  Q["type"] extends "project.snapshot" ? ProjectSnapshot : never;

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
