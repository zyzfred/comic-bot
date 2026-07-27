import type {
  CommandReceipt,
  EventScope,
  ProductionCommand,
  ProductionEngine,
  ProductionEvent,
  ProductionQuery,
  ProjectSnapshot,
  QueryResult
} from "./production-engine";
import { ProductionProblem } from "./production-engine";
import { ProjectStore } from "../project-store/project-store";

class LocalProductionEngine implements ProductionEngine {
  constructor(private readonly projectStore = new ProjectStore()) {}

  async execute(command: ProductionCommand): Promise<CommandReceipt> {
    switch (command.type) {
      case "project.create":
        await this.projectStore.create(command.input);
        break;
      case "project.open":
        await this.projectStore.open(command.input.packagePath);
        break;
      case "project.close":
        await this.projectStore.close();
        break;
      case "agent.profile.update":
        await this.projectStore.updateAgentProfile(
          command.input.profile,
          command.input.expectedRevision
        );
        break;
      default:
        return assertNever(command);
    }

    return { commandId: command.commandId, status: "accepted" };
  }

  async inspect<Q extends ProductionQuery>(query: Q): Promise<QueryResult<Q>> {
    switch (query.type) {
      case "agent.profiles":
        return this.projectStore.inspectAgentProfiles() as Promise<
          QueryResult<Q>
        >;
      case "agent.skills":
        return this.projectStore.inspectProjectSkills() as Promise<
          QueryResult<Q>
        >;
      case "project.snapshot":
        break;
      default:
        return assertNeverQuery(query);
    }
    const openProject = this.projectStore.inspect();
    const { manifest } = openProject;
    const snapshot: ProjectSnapshot = {
      revision: openProject.revision,
      eventCursor: 0,
      project: {
        id: manifest.id,
        title: manifest.title,
        packagePath: openProject.packagePath,
        primaryAspectRatio: manifest.primaryAspectRatio,
        createdAt: manifest.createdAt,
        updatedAt: manifest.updatedAt,
        output: {
          width: manifest.output.width,
          height: manifest.output.height,
          fps: manifest.output.fps
        }
      }
    };
    return snapshot as QueryResult<Q>;
  }

  async *events(_scope: EventScope): AsyncIterable<ProductionEvent> {
    // Ticket 01 has no long-running commands. The ordered event stream becomes
    // observable when the first asynchronous production node is introduced.
  }
}

export function createProductionEngine(): ProductionEngine {
  return new LocalProductionEngine();
}

function assertNever(value: never): never {
  throw new ProductionProblem(
    "command.unsupported",
    `Unsupported command: ${JSON.stringify(value)}`
  );
}

function assertNeverQuery(value: never): never {
  throw new ProductionProblem(
    "query.unsupported",
    `Unsupported query: ${JSON.stringify(value)}`
  );
}
