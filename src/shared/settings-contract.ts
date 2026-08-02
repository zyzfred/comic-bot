export const builtInSecretSlots = [
  "secret_slot_minimax_api_key",
  "secret_slot_codex_api_key",
  "secret_slot_kimi_api_key",
  "secret_slot_custom_agent_token"
] as const;

export type BuiltInSecretSlotId = (typeof builtInSecretSlots)[number];

export const minimaxApiRegions = ["china", "international"] as const;

export type MiniMaxApiRegion = (typeof minimaxApiRegions)[number];

export const defaultMiniMaxApiRegion: MiniMaxApiRegion = "international";

export function isMiniMaxApiRegion(value: unknown): value is MiniMaxApiRegion {
  return (
    typeof value === "string" &&
    minimaxApiRegions.includes(value as MiniMaxApiRegion)
  );
}

export function minimaxBaseUrlForRegion(region: MiniMaxApiRegion): string {
  return region === "china"
    ? "https://api.minimaxi.com"
    : "https://api.minimax.io";
}

export function isBuiltInSecretSlotId(
  value: unknown
): value is BuiltInSecretSlotId {
  return (
    typeof value === "string" &&
    builtInSecretSlots.includes(value as BuiltInSecretSlotId)
  );
}

export interface SecretStoreStatus {
  available: boolean;
  minimaxApiRegion: MiniMaxApiRegion;
  slots: Array<{
    id: BuiltInSecretSlotId;
    configured: true;
  }>;
}

export interface PutSecretRequest {
  slotId: BuiltInSecretSlotId;
  value: string;
}

export interface RemoveSecretRequest {
  slotId: BuiltInSecretSlotId;
}

export interface UpdateMiniMaxApiRegionRequest {
  region: MiniMaxApiRegion;
}

export type CliKind = "codex" | "kimi";

export type CliCapability =
  | {
      kind: CliKind;
      status: "available";
      version: string;
    }
  | {
      kind: CliKind;
      status: "not_found";
      version: null;
    }
  | {
      kind: CliKind;
      status: "unsupported" | "needs_check";
      version: string | null;
    };
