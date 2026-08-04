export type BrowserImageRecoveryStage =
  | "workspace_lookup"
  | "completion_detection"
  | "candidate_collection"
  | "candidate_attribute"
  | "candidate_download"
  | "project_persistence"
  | "unknown";

export function isBrowserImageRecoveryStage(
  value: unknown,
): value is BrowserImageRecoveryStage {
  return (
    value === "workspace_lookup" ||
    value === "completion_detection" ||
    value === "candidate_collection" ||
    value === "candidate_attribute" ||
    value === "candidate_download" ||
    value === "project_persistence" ||
    value === "unknown"
  );
}
