import { ProjectStore } from "../project-store/project-store";
import {
  reconcileSelectionManifest,
  type CandidateSelectionIdentity,
} from "../shared/candidate-selection-contract";
import type { EpisodeCandidateImagesSnapshot } from "../shared/candidate-image-api";
import { ProductionProblem } from "./production-engine";

export interface SetCandidateImageSelectionInput {
  episodeId: string;
  shotId: string;
  generationInputSha256: string;
  candidateId: string;
  candidateOrdinal: 1 | 2 | 3 | 4;
  candidateArtifactSha256: string;
  expectedProjectRevision: string;
  expectedCandidateManifestRevision: number;
  expectedSelectionManifestRevision: number;
}

export class CandidateSelectionCoordinator {
  constructor(private readonly projectStore: ProjectStore) {}

  async select(input: Readonly<SetCandidateImageSelectionInput>): Promise<void> {
    const prepared = await this.projectStore.prepareEpisodeCandidateSelection(
      input.episodeId,
      input.expectedProjectRevision,
      input.expectedCandidateManifestRevision,
    );
    const previous = prepared.selectionManifest;
    if (
      previous === null ||
      previous.document.revision !== input.expectedSelectionManifestRevision
    ) {
      throw new ProductionProblem(
        "selection_manifest.revision_stale",
        "The Candidate selection changed before it could be saved.",
        { retryable: true },
      );
    }
    const manualSelection: CandidateSelectionIdentity = {
      shotId: input.shotId,
      generationInputSha256: input.generationInputSha256,
      candidateId: input.candidateId,
      candidateOrdinal: input.candidateOrdinal,
      candidateArtifactSha256: input.candidateArtifactSha256,
    };
    const document = reconcileSelectionManifest({
      candidateManifest: prepared.candidateManifest.document,
      candidateManifestSha256: prepared.candidateManifest.sha256,
      revision: previous.document.revision + 1,
      previousSelectionManifest: previous.document,
      manualSelection,
    });
    await this.projectStore.publishEpisodeSelectionManifest(
      document,
      input.expectedProjectRevision,
      input.expectedCandidateManifestRevision,
      (stored) =>
        this.projectStore.reconcileEpisodeImageSelectionNodes(
          input.episodeId,
          prepared.candidateManifest,
          stored,
        ),
    );
  }

  async project(
    snapshot: Readonly<EpisodeCandidateImagesSnapshot>,
  ): Promise<EpisodeCandidateImagesSnapshot> {
    if (snapshot.candidateManifestRevision === null) {
      return structuredClone(snapshot);
    }
    const prepared =
      await this.projectStore.inspectEpisodeCandidateSelectionAuthority(
        snapshot.episodeId,
        snapshot.projectRevision,
        snapshot.candidateManifestRevision,
      );
    const selectionManifest = prepared.selectionManifest;
    if (selectionManifest === null) {
      return {
        ...structuredClone(snapshot),
        selectionManifestRevision: null,
        shots: snapshot.shots.map((shot) => ({
          ...structuredClone(shot),
          selection: null,
        })),
      };
    }
    const selectionByShotId = new Map(
      selectionManifest.document.selections.map((selection) => [
        selection.shotId,
        selection,
      ]),
    );
    return {
      ...structuredClone(snapshot),
      selectionManifestRevision: selectionManifest.document.revision,
      shots: snapshot.shots.map((shot) => {
        const selection = selectionByShotId.get(shot.shotId);
        return {
          ...structuredClone(shot),
          selection:
            selection === undefined
              ? null
              : {
                  candidateId: selection.candidateId,
                  ordinal: selection.candidateOrdinal,
                  sha256: selection.candidateArtifactSha256,
                  mode: selection.selectionMode,
                },
        };
      }),
    };
  }

  async resume(): Promise<void> {
    const episodeIds = this.projectStore
      .inspect()
      .manifest.episodes.filter(
        ({ candidateManifest }) => candidateManifest !== undefined,
      )
      .map(({ id }) => id);
    for (const episodeId of episodeIds) {
      const current = this.projectStore.inspect();
      const episode = current.manifest.episodes.find(
        ({ id }) => id === episodeId,
      );
      if (
        episode?.candidateManifest === undefined ||
        episode.promptManifest === undefined
      ) {
        continue;
      }
      const generationPrepared =
        await this.projectStore.prepareEpisodeCandidateGeneration(
          episodeId,
          current.revision,
          episode.promptManifest.revision,
        );
      if (generationPrepared.candidateManifest === null) continue;
      const candidateByShotId = new Map(
        generationPrepared.candidateManifest.document.shots.map((shot) => [
          shot.shotId,
          shot,
        ]),
      );
      await this.projectStore.reconcileEpisodeImageGenerationNodes(
        episodeId,
        generationPrepared.shotGenerationInputs.map(
          ({ shotId, inputHashes }) => ({
            shotId,
            inputHashes,
            outputs: (
              candidateByShotId.get(shotId)?.candidates ?? []
            ).map(({ artifact }) => ({
              name: "candidate_image",
              artifactId: artifact.artifactId,
              sha256: artifact.sha256,
            })),
          }),
        ),
      );
      const prepared =
        await this.projectStore.prepareEpisodeCandidateSelection(
          episodeId,
          current.revision,
          episode.candidateManifest.revision,
        );
      if (prepared.selectionManifest !== null) {
        await this.projectStore.reconcileEpisodeImageSelectionNodes(
          episodeId,
          prepared.candidateManifest,
          prepared.selectionManifest,
        );
        continue;
      }
      const document = reconcileSelectionManifest({
        candidateManifest: prepared.candidateManifest.document,
        candidateManifestSha256: prepared.candidateManifest.sha256,
        revision: 1,
        previousSelectionManifest: null,
      });
      await this.projectStore.publishEpisodeSelectionManifest(
        document,
        prepared.projectRevision,
        prepared.candidateManifest.document.revision,
        (stored) =>
          this.projectStore.reconcileEpisodeImageSelectionNodes(
            episodeId,
            prepared.candidateManifest,
            stored,
          ),
      );
    }
  }
}
