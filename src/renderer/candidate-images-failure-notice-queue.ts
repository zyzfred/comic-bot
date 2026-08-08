import { useCallback, useEffect, useRef, useState } from "react";

import type { EpisodeCandidateImagesSnapshot } from "../shared/candidate-image-api";
import {
  candidateImagesFailureOccurrenceId,
  type CandidateImagesFailureNotice,
  type CandidateImagesOperation,
} from "./candidate-images-workspace-controller";

function initialCandidateImagesFailureNotices(
  snapshot: EpisodeCandidateImagesSnapshot | null,
): readonly CandidateImagesFailureNotice[] {
  if (snapshot === null) return [];
  return snapshot.shots.flatMap((shot, shotIndex) => {
    const code = shot.problem?.code;
    if (shot.status !== "failed" || code === undefined) return [];
    return [
      {
        occurrenceId: candidateImagesFailureOccurrenceId(
          snapshot.episodeId,
          shot.shotId,
          shot.attempts,
          code,
        ),
        episodeId: snapshot.episodeId,
        shotId: shot.shotId,
        shotOrdinal: shotIndex + 1,
        code,
        context: "generate" as const,
      },
    ];
  });
}

function reconcileCandidateImagesFailureOccurrenceIds(
  seenOccurrenceIds: ReadonlySet<string>,
  snapshot: EpisodeCandidateImagesSnapshot | null,
): Set<string> {
  const reconciled = new Set(seenOccurrenceIds);
  if (snapshot === null) return reconciled;
  const activeFailureIds = new Set(
    initialCandidateImagesFailureNotices(snapshot).map(
      ({ occurrenceId }) => occurrenceId,
    ),
  );
  const episodePrefix = `failure:${snapshot.episodeId}:`;
  for (const occurrenceId of reconciled) {
    if (
      occurrenceId.startsWith(episodePrefix) &&
      !activeFailureIds.has(occurrenceId)
    ) {
      reconciled.delete(occurrenceId);
    }
  }
  return reconciled;
}

function enqueueCandidateImagesFailureNotice(
  queue: readonly CandidateImagesFailureNotice[],
  notice: CandidateImagesFailureNotice,
): readonly CandidateImagesFailureNotice[] {
  return queue.some(({ occurrenceId }) => occurrenceId === notice.occurrenceId)
    ? queue
    : [...queue, notice];
}

function dismissCandidateImagesFailureNotice(
  queue: readonly CandidateImagesFailureNotice[],
): readonly CandidateImagesFailureNotice[] {
  return queue.slice(1);
}

interface CandidateImagesFailureNoticeQueueController {
  notices: readonly CandidateImagesFailureNotice[];
  enqueue(notice: CandidateImagesFailureNotice): void;
  dismiss(): void;
  seenOccurrenceIdsRef: { current: Set<string> };
  recoveringOccurrenceIdsRef: { current: Set<string> };
}

export function useCandidateImagesFailureNoticeQueue(): CandidateImagesFailureNoticeQueueController {
  const [notices, setNotices] = useState<
    readonly CandidateImagesFailureNotice[]
  >([]);
  const seenOccurrenceIdsRef = useRef(new Set<string>());
  const recoveringOccurrenceIdsRef = useRef(new Set<string>());
  const enqueue = useCallback((notice: CandidateImagesFailureNotice) => {
    recoveringOccurrenceIdsRef.current.delete(notice.occurrenceId);
    if (seenOccurrenceIdsRef.current.has(notice.occurrenceId)) return;
    seenOccurrenceIdsRef.current.add(notice.occurrenceId);
    setNotices((queue) => enqueueCandidateImagesFailureNotice(queue, notice));
  }, []);
  const dismiss = useCallback(() => {
    setNotices(dismissCandidateImagesFailureNotice);
  }, []);
  return {
    notices,
    enqueue,
    dismiss,
    seenOccurrenceIdsRef,
    recoveringOccurrenceIdsRef,
  };
}

function candidateImagesFailureRecoveryOccurrenceIds(
  snapshot: EpisodeCandidateImagesSnapshot | null,
  operation: CandidateImagesOperation,
): ReadonlySet<string> {
  if (snapshot === null || operation === null) return new Set();
  const targetShotIds = new Set<string>();
  if (operation.kind === "retry" || operation.kind === "regenerate") {
    targetShotIds.add(operation.shotId);
  } else if (operation.kind === "retry_failures") {
    for (const shot of snapshot.shots) {
      if (shot.status === "failed" && shot.problem?.retryable === true) {
        targetShotIds.add(shot.shotId);
      }
    }
  } else if (operation.kind === "continue" && snapshot.interaction !== null) {
    targetShotIds.add(snapshot.interaction.shotId);
  }
  return new Set(
    initialCandidateImagesFailureNotices(snapshot)
      .filter(({ shotId }) => shotId !== null && targetShotIds.has(shotId))
      .map(({ occurrenceId }) => occurrenceId),
  );
}

export function useCandidateImagesFailureProjection(
  snapshot: EpisodeCandidateImagesSnapshot | null,
  operation: CandidateImagesOperation,
  queue: CandidateImagesFailureNoticeQueueController,
): void {
  const previousOperationRef = useRef<CandidateImagesOperation>(null);
  const { enqueue, seenOccurrenceIdsRef, recoveringOccurrenceIdsRef } = queue;
  useEffect(() => {
    const previousOperation = previousOperationRef.current;
    if (operation !== null && operation !== previousOperation) {
      for (const occurrenceId of candidateImagesFailureRecoveryOccurrenceIds(
        snapshot,
        operation,
      )) {
        seenOccurrenceIdsRef.current.delete(occurrenceId);
        recoveringOccurrenceIdsRef.current.add(occurrenceId);
      }
    } else if (operation === null && previousOperation !== null) {
      recoveringOccurrenceIdsRef.current.clear();
    }
    previousOperationRef.current = operation;
    seenOccurrenceIdsRef.current = reconcileCandidateImagesFailureOccurrenceIds(
      seenOccurrenceIdsRef.current,
      snapshot,
    );
    for (const notice of initialCandidateImagesFailureNotices(snapshot)) {
      if (!recoveringOccurrenceIdsRef.current.has(notice.occurrenceId)) {
        enqueue(notice);
      }
    }
  }, [
    enqueue,
    operation,
    recoveringOccurrenceIdsRef,
    seenOccurrenceIdsRef,
    snapshot,
  ]);
}
