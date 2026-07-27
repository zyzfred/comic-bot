import type {
  ScriptStructure,
  SourceScriptProjection,
} from "../shared/script-analysis-contract";

export interface BatchAgentResolveRequest {
  profileId: string;
  projectPath: string;
  expectedProjectIdentity: BatchAgentProjectIdentity;
}

export interface BatchAgentProjectIdentity {
  projectId: string;
  packagePath: string;
  device: string;
  inode: string;
}

export interface BatchAgentRuntimeIdentity {
  kind: "codex" | "kimi" | "custom";
  installationId: string;
  version: string;
  model: string;
  adapterVersion: string;
  executionFingerprint: string;
}

export interface BatchAgentRunRequest extends BatchAgentResolveRequest {
  runId: string;
  expectedOutputSchemaSha256: string;
  expectedRuntimeIdentity: BatchAgentRuntimeIdentity;
  source: SourceScriptProjection;
  sourceText: string;
  structure: ScriptStructure;
}

export interface BatchAgentRunResult {
  structuredOutput: unknown;
  usage?: {
    inputTokens?: number;
    cachedInputTokens?: number;
    outputTokens?: number;
    providerCost?: number;
    currency?: string;
  };
}

export interface BatchAgentRunner {
  resolve(
    request: BatchAgentResolveRequest,
  ): Promise<BatchAgentRuntimeIdentity>;
  run(request: BatchAgentRunRequest): Promise<BatchAgentRunResult>;
}
