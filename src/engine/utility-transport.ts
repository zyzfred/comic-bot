import type {
  EventScope,
  ProductionCommand,
  ProductionEvent,
  ProductionQuery
} from "./production-engine";
import type {
  BatchAgentResolveRequest,
  BatchAgentRunRequest
} from "../agents/batch-agent-runner";
import type { NarrationSynthesisRequest } from "../narration/narration-adapter";
import type {
  BrowserImageGenerationCheckpoint,
  BrowserImageGenerationRequest,
} from "../images/browser-image-generator";
import type { BrowserImageRecoveryStage } from "../shared/browser-image-recovery-stage";
import type { DeliverySecretScanFileDescriptor } from "../shared/delivery-secret-scan";

export const productionUtilityProtocolVersion = 20 as const;

export function isProductionCancelCommand(
  value: unknown,
): value is Extract<ProductionCommand, { type: "production.cancel" }> {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["commandId", "input", "type"]) ||
    value.type !== "production.cancel" ||
    !isTransportIdentifier(value.commandId) ||
    !isRecord(value.input) ||
    !isRecord(value.input.target)
  ) {
    return false;
  }
  if (value.input.target.kind === "candidate_images") {
    return (
      hasExactKeys(value.input, ["target"]) &&
      hasExactKeys(value.input.target, ["episodeId", "kind"]) &&
      isEpisodeIdentifier(value.input.target.episodeId)
    );
  }
  return (
    hasExactKeys(value.input, ["expectedRunId", "target"]) &&
    hasExactKeys(value.input.target, ["kind", "sourceId"]) &&
    value.input.target.kind === "script_analysis" &&
    isAgentRunIdentifier(value.input.expectedRunId) &&
    isSourceIdentifier(value.input.target.sourceId)
  );
}

export type ProductionUtilityRequestBody =
  | {
      operation: "refresh-render-tools";
      payload: null;
    }
  | {
      operation: "execute";
      payload: ProductionCommand;
    }
  | {
      operation: "inspect";
      payload: ProductionQuery;
    };

export type ProductionUtilityRequest = ProductionUtilityRequestBody & {
  kind: "request";
  protocolVersion: typeof productionUtilityProtocolVersion;
  id: string;
};

export type ProductionUtilityResponse =
  | {
      kind: "response";
      protocolVersion: typeof productionUtilityProtocolVersion;
      id: string;
      ok: true;
      value: unknown;
    }
  | {
      kind: "response";
      protocolVersion: typeof productionUtilityProtocolVersion;
      id: string;
      ok: false;
      problem: {
        code: string;
        message: string;
        retryable: boolean;
      };
    };

export interface ProductionUtilityReady {
  kind: "ready";
  protocolVersion: typeof productionUtilityProtocolVersion;
}

export interface ProductionUtilitySubscribe {
  kind: "subscribe";
  protocolVersion: typeof productionUtilityProtocolVersion;
  subscriptionId: string;
  scope: EventScope;
}

export interface ProductionUtilityUnsubscribe {
  kind: "unsubscribe";
  protocolVersion: typeof productionUtilityProtocolVersion;
  subscriptionId: string;
}

export interface ProductionUtilityEventMessage {
  kind: "event";
  protocolVersion: typeof productionUtilityProtocolVersion;
  subscriptionId: string;
  event: ProductionEvent;
}

export type ProductionUtilityBatchAgentRequest =
  | {
      kind: "batch-agent-request";
      protocolVersion: typeof productionUtilityProtocolVersion;
      id: string;
      operation: "resolve";
      payload: BatchAgentResolveRequest;
    }
  | {
      kind: "batch-agent-request";
      protocolVersion: typeof productionUtilityProtocolVersion;
      id: string;
      operation: "run";
      payload: BatchAgentRunRequest;
    };

export interface ProductionUtilityBatchAgentCancel {
  kind: "batch-agent-cancel";
  protocolVersion: typeof productionUtilityProtocolVersion;
  id: string;
}

export type ProductionUtilityBatchAgentResponse =
  | {
      kind: "batch-agent-response";
      protocolVersion: typeof productionUtilityProtocolVersion;
      id: string;
      ok: true;
      value: unknown;
    }
  | {
      kind: "batch-agent-response";
      protocolVersion: typeof productionUtilityProtocolVersion;
      id: string;
      ok: false;
      problem: {
        code: string;
        message: string;
        retryable: boolean;
      };
    };

export interface ProductionUtilityBatchAgentClose {
  kind: "batch-agent-close";
  protocolVersion: typeof productionUtilityProtocolVersion;
}

export type ProductionUtilityNarrationAdapterRequest =
  | {
      kind: "narration-adapter-request";
      protocolVersion: typeof productionUtilityProtocolVersion;
      id: string;
      operation: "list_voices";
      payload: Record<string, never>;
    }
  | {
      kind: "narration-adapter-request";
      protocolVersion: typeof productionUtilityProtocolVersion;
      id: string;
      operation: "preview" | "submit";
      payload: NarrationSynthesisRequest;
    }
  | {
      kind: "narration-adapter-request";
      protocolVersion: typeof productionUtilityProtocolVersion;
      id: string;
      operation: "query";
      payload: { taskId: string };
    }
  | {
      kind: "narration-adapter-request";
      protocolVersion: typeof productionUtilityProtocolVersion;
      id: string;
      operation: "download";
      payload: { fileId: string };
    };

export interface ProductionUtilityNarrationAdapterCancel {
  kind: "narration-adapter-cancel";
  protocolVersion: typeof productionUtilityProtocolVersion;
  id: string;
}

export interface ProductionUtilityNarrationStagedArtifactRelease {
  kind: "narration-staged-artifact-release";
  protocolVersion: typeof productionUtilityProtocolVersion;
  token: string;
}

export type ProductionUtilityNarrationAdapterResponse =
  | {
      kind: "narration-adapter-response";
      protocolVersion: typeof productionUtilityProtocolVersion;
      id: string;
      ok: true;
      value: unknown;
    }
  | {
      kind: "narration-adapter-response";
      protocolVersion: typeof productionUtilityProtocolVersion;
      id: string;
      ok: false;
      problem: {
        code: string;
        message: string;
        retryable: boolean;
      };
    };

export interface ProductionUtilityNarrationAdapterClose {
  kind: "narration-adapter-close";
  protocolVersion: typeof productionUtilityProtocolVersion;
}

export type ProductionUtilityBrowserImageRequest =
  | {
      kind: "browser-image-request";
      protocolVersion: typeof productionUtilityProtocolVersion;
      id: string;
      operation: "open" | "acknowledgeHumanTakeover" | "close";
    }
  | {
      kind: "browser-image-request";
      protocolVersion: typeof productionUtilityProtocolVersion;
      id: string;
      operation: "generate";
      payload: {
        request: BrowserImageGenerationRequest;
        checkpoint?: BrowserImageGenerationCheckpoint;
      };
    };

export interface ProductionUtilityBrowserImageCancel {
  kind: "browser-image-cancel";
  protocolVersion: typeof productionUtilityProtocolVersion;
  id: string;
}

export interface ProductionUtilityBrowserImageStagedCandidateRelease {
  kind: "browser-image-staged-candidate-release";
  protocolVersion: typeof productionUtilityProtocolVersion;
  stagingToken: string;
}

export type ProductionUtilityBrowserImageResponse =
  | {
      kind: "browser-image-response";
      protocolVersion: typeof productionUtilityProtocolVersion;
      id: string;
      ok: true;
      value: unknown;
    }
  | {
      kind: "browser-image-response";
      protocolVersion: typeof productionUtilityProtocolVersion;
      id: string;
      ok: false;
      problem: {
        code: string;
        message: string;
        retryable: boolean;
        recoveryStage?: BrowserImageRecoveryStage;
      };
    };

/** Main has closed the browser boundary for this Utility process. */
export interface ProductionUtilityBrowserImageParentClose {
  kind: "browser-image-parent-close";
  protocolVersion: typeof productionUtilityProtocolVersion;
}

export interface ProductionUtilityDeliverySecretScanRequest {
  kind: "delivery-secret-scan-request";
  protocolVersion: typeof productionUtilityProtocolVersion;
  id: string;
  files: DeliverySecretScanFileDescriptor[];
}

export interface ProductionUtilityDeliverySecretScanCancel {
  kind: "delivery-secret-scan-cancel";
  protocolVersion: typeof productionUtilityProtocolVersion;
  id: string;
}

export type ProductionUtilityDeliverySecretScanResponse =
  | {
      kind: "delivery-secret-scan-response";
      protocolVersion: typeof productionUtilityProtocolVersion;
      id: string;
      ok: true;
    }
  | {
      kind: "delivery-secret-scan-response";
      protocolVersion: typeof productionUtilityProtocolVersion;
      id: string;
      ok: false;
      problem: {
        code: "delivery.secret_detected" | "delivery.secret_scan_failed";
        retryable: boolean;
      };
    };

export interface ProductionUtilityDeliverySecretScanParentClose {
  kind: "delivery-secret-scan-parent-close";
  protocolVersion: typeof productionUtilityProtocolVersion;
}

export interface ProductionUtilityShutdown {
  kind: "shutdown";
  protocolVersion: typeof productionUtilityProtocolVersion;
  id: string;
}

export interface ProductionUtilityShutdownComplete {
  kind: "shutdown-complete";
  protocolVersion: typeof productionUtilityProtocolVersion;
  id: string;
}

export type ProductionUtilitySubscriptionEnded =
  | {
      kind: "subscription-ended";
      protocolVersion: typeof productionUtilityProtocolVersion;
      subscriptionId: string;
      ok: true;
    }
  | {
      kind: "subscription-ended";
      protocolVersion: typeof productionUtilityProtocolVersion;
      subscriptionId: string;
      ok: false;
      problem: {
        code: string;
        message: string;
      };
    };

export type ProductionUtilityParentMessage =
  | ProductionUtilityRequest
  | ProductionUtilitySubscribe
  | ProductionUtilityUnsubscribe
  | ProductionUtilityBatchAgentResponse
  | ProductionUtilityBatchAgentClose
  | ProductionUtilityNarrationAdapterResponse
  | ProductionUtilityNarrationAdapterClose
  | ProductionUtilityBrowserImageResponse
  | ProductionUtilityBrowserImageParentClose
  | ProductionUtilityDeliverySecretScanResponse
  | ProductionUtilityDeliverySecretScanParentClose
  | ProductionUtilityShutdown;

export type ProductionUtilityMessage =
  | ProductionUtilityReady
  | ProductionUtilityResponse
  | ProductionUtilityEventMessage
  | ProductionUtilitySubscriptionEnded
  | ProductionUtilityBatchAgentRequest
  | ProductionUtilityBatchAgentCancel
  | ProductionUtilityNarrationAdapterRequest
  | ProductionUtilityNarrationAdapterCancel
  | ProductionUtilityNarrationStagedArtifactRelease
  | ProductionUtilityBrowserImageRequest
  | ProductionUtilityBrowserImageCancel
  | ProductionUtilityBrowserImageStagedCandidateRelease
  | ProductionUtilityDeliverySecretScanRequest
  | ProductionUtilityDeliverySecretScanCancel
  | ProductionUtilityShutdownComplete;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: Record<string, unknown>,
  expectedKeys: readonly string[],
): boolean {
  const actualKeys = Object.keys(value);
  return (
    actualKeys.length === expectedKeys.length &&
    expectedKeys.every((key) => Object.hasOwn(value, key))
  );
}

function isTransportIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(value)
  );
}

function isAgentRunIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^agent_run_[A-Za-z0-9_-]{1,150}$/u.test(value)
  );
}

function isSourceIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^source_[A-Za-z0-9_-]{1,153}$/u.test(value)
  );
}

function isEpisodeIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^episode_[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(value) &&
    value.length <= 160
  );
}
