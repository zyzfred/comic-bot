import type {
  CancelSourceAnalysisRequest,
  DesktopResult,
  RunSourceAnalysisRequest,
  RunSourceAnalysisResult,
  SourceAnalysisRequest,
} from "../shared/desktop-api";
import type { SourceAnalysisSnapshot } from "../shared/script-analysis-contract";

export interface SourceAnalysisControlBoundary {
  cancelSourceAnalysis(
    request: CancelSourceAnalysisRequest,
  ): Promise<DesktopResult<SourceAnalysisSnapshot>>;
  getSourceAnalysis(
    request: SourceAnalysisRequest,
  ): Promise<DesktopResult<SourceAnalysisSnapshot>>;
}

export interface SourceAnalysisRunBoundary {
  runSourceAnalysis(
    request: RunSourceAnalysisRequest,
  ): Promise<DesktopResult<RunSourceAnalysisResult>>;
}

export type SourceAnalysisCancelOutcome =
  | {
      kind: "snapshot";
      snapshot: SourceAnalysisSnapshot;
      cancellationAccepted: boolean;
    }
  | { kind: "failed"; problemCode: string };

export function buildSourceAnalysisRunRequest(
  input: RunSourceAnalysisRequest,
): RunSourceAnalysisRequest {
  return {
    sourceId: input.sourceId,
    expectedSourceSha256: input.expectedSourceSha256,
    ...(input.intent === undefined ? {} : { intent: input.intent }),
    ...(input.confirmLockedMasterInvalidation === undefined
      ? {}
      : {
          confirmLockedMasterInvalidation:
            input.confirmLockedMasterInvalidation,
        }),
  };
}

export function runSourceAnalysisWithIntent(
  boundary: SourceAnalysisRunBoundary,
  request: RunSourceAnalysisRequest,
): Promise<DesktopResult<RunSourceAnalysisResult>> {
  return boundary.runSourceAnalysis(buildSourceAnalysisRunRequest(request));
}

export async function refreshSourceAnalysisAfterRunFailure(
  boundary: Pick<SourceAnalysisControlBoundary, "getSourceAnalysis">,
  sourceId: string,
): Promise<SourceAnalysisSnapshot | null> {
  try {
    const refreshed = await boundary.getSourceAnalysis({ sourceId });
    return refreshed.ok ? refreshed.value : null;
  } catch {
    return null;
  }
}

export async function cancelSourceAnalysisAndRefresh(
  boundary: SourceAnalysisControlBoundary,
  request: CancelSourceAnalysisRequest,
): Promise<SourceAnalysisCancelOutcome> {
  let cancellationProblemCode = "script.analysis_cancel_failed";
  try {
    const cancellation = await boundary.cancelSourceAnalysis(request);
    if (cancellation.ok) {
      return {
        kind: "snapshot",
        snapshot: cancellation.value,
        cancellationAccepted: true,
      };
    }
    cancellationProblemCode = cancellation.problem.code;
  } catch {
    // Authority is refreshed below; a late response must not imply success.
  }

  try {
    const refreshed = await boundary.getSourceAnalysis({
      sourceId: request.sourceId,
    });
    if (refreshed.ok) {
      return {
        kind: "snapshot",
        snapshot: refreshed.value,
        cancellationAccepted: false,
      };
    }
  } catch {
    // The original cancellation problem remains the most useful action code.
  }
  return { kind: "failed", problemCode: cancellationProblemCode };
}
