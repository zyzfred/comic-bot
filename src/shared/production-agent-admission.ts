export const productionBatchCapability = "production_batch_v1" as const;
export const productionAgentUnavailableProblemCode =
  "agent.cli_production_unavailable" as const;

export type ProductionAgentAdmission =
  | { admitted: true }
  | {
      admitted: false;
      problemCode: typeof productionAgentUnavailableProblemCode;
    };

export function evaluateProductionAgentAdmission(
  installation: { capabilities: readonly string[] } | null | undefined,
): ProductionAgentAdmission {
  return installation?.capabilities.includes(productionBatchCapability) === true
    ? { admitted: true }
    : {
        admitted: false,
        problemCode: productionAgentUnavailableProblemCode,
      };
}
