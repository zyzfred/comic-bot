import type {
  ScriptAnalysisDocument,
  ScriptStructure,
  SourceScriptProjection,
} from "../shared/script-analysis-contract";
import { assertValidScriptAnalysis } from "../shared/script-analysis-contract";

export type BatchAgentTaskContext =
  | {
      kind: "character_design";
      analysisSha256: string;
      scriptAnalysis: ScriptAnalysisDocument;
    };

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
  taskContext?: BatchAgentTaskContext;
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

export function isBatchAgentTaskContext(
  value: unknown,
  source: unknown,
  sourceText: unknown,
): value is BatchAgentTaskContext {
  if (
    typeof value !== "object" ||
    value === null ||
    Object.keys(value).sort().join(",") !==
      "analysisSha256,kind,scriptAnalysis" ||
    !("kind" in value) ||
    value.kind !== "character_design" ||
    !("analysisSha256" in value) ||
    typeof value.analysisSha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.analysisSha256) ||
    !("scriptAnalysis" in value) ||
    typeof value.scriptAnalysis !== "object" ||
    value.scriptAnalysis === null ||
    typeof source !== "object" ||
    source === null ||
    !("id" in source) ||
    typeof source.id !== "string" ||
    !("sha256" in source) ||
    typeof source.sha256 !== "string" ||
    typeof sourceText !== "string" ||
    !("agentRunId" in value.scriptAnalysis) ||
    typeof value.scriptAnalysis.agentRunId !== "string"
  ) {
    return false;
  }
  try {
    assertValidScriptAnalysis(value.scriptAnalysis, {
      sourceId: source.id,
      sourceSha256: source.sha256,
      agentRunId: value.scriptAnalysis.agentRunId,
      sourceText,
    });
    return true;
  } catch {
    return false;
  }
}
