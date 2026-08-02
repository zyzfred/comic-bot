export const builtInSecretSlots = [
  "secret_slot_minimax_api_key",
  "secret_slot_codex_api_key",
  "secret_slot_kimi_api_key",
  "secret_slot_custom_agent_token"
] as const;

export type BuiltInSecretSlotId = (typeof builtInSecretSlots)[number];

export const narrationServiceRegions = ["china", "international"] as const;

export type NarrationServiceRegion = (typeof narrationServiceRegions)[number];

export const defaultNarrationServiceRegion: NarrationServiceRegion =
  "international";

export function isNarrationServiceRegion(
  value: unknown
): value is NarrationServiceRegion {
  return (
    typeof value === "string" &&
    narrationServiceRegions.includes(value as NarrationServiceRegion)
  );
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
  narrationServiceRegion: NarrationServiceRegion;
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

export interface UpdateNarrationServiceRegionRequest {
  region: NarrationServiceRegion;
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

/**
 * Public state for the application-owned image-generation browser. It never
 * contains credentials, cookies, or the browser's URL.
 */
export interface ImageGenerationBrowserSession {
  status: "login_required" | "verification_required" | "ready";
}
