import type {
  EventScope,
  ProductionCommand,
  ProductionEvent,
  ProductionQuery
} from "./production-engine";

export const productionUtilityProtocolVersion = 1 as const;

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
  | ProductionUtilityUnsubscribe;

export type ProductionUtilityMessage =
  | ProductionUtilityReady
  | ProductionUtilityResponse
  | ProductionUtilityEventMessage
  | ProductionUtilitySubscriptionEnded;
