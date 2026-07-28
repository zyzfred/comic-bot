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

export const productionUtilityProtocolVersion = 11 as const;

export type ProductionUtilityRequestBody =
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
  | ProductionUtilityShutdownComplete;
