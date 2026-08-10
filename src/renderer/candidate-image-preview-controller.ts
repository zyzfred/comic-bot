import type {
  EpisodeCandidateImagePreviewRequest,
  StaticComicDesktopApi,
} from "../shared/desktop-api";

export interface CandidateImagePreviewDescriptor
  extends EpisodeCandidateImagePreviewRequest {
  key: string;
  /** Renderer-only project session fence; it never crosses the IPC boundary. */
  projectSessionId: string;
}

export type CandidateImagePreviewState =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; mediaUrl: string };

type CandidateImagePreviewBoundary = Pick<
  StaticComicDesktopApi,
  | "getEpisodeCandidateImagePreview"
  | "releaseEpisodeCandidateImagePreview"
>;

const candidateImagePreviewUrlPattern =
  /^static-comic-media:\/\/image\/[a-f0-9]{32}$/;

export class CandidateImagePreviewGrantController {
  readonly #boundary: CandidateImagePreviewBoundary;
  readonly #onChange: () => void;
  readonly #maximumConcurrent: number;
  readonly #desired = new Map<string, CandidateImagePreviewDescriptor>();
  readonly #states = new Map<string, CandidateImagePreviewState>();
  readonly #queue: CandidateImagePreviewDescriptor[] = [];
  #active = 0;
  #disposed = false;

  constructor({
    boundary,
    onChange,
    maximumConcurrent = 4,
  }: {
    boundary: CandidateImagePreviewBoundary;
    onChange(): void;
    maximumConcurrent?: number;
  }) {
    if (!Number.isSafeInteger(maximumConcurrent) || maximumConcurrent < 1) {
      throw new RangeError(
        "Candidate preview concurrency must be a positive safe integer.",
      );
    }
    this.#boundary = boundary;
    this.#onChange = onChange;
    this.#maximumConcurrent = maximumConcurrent;
  }

  replace(descriptors: readonly CandidateImagePreviewDescriptor[]): void {
    if (this.#disposed) return;
    const next = new Map(descriptors.map((item) => [item.key, item]));
    for (const [key, state] of this.#states) {
      if (next.has(key)) continue;
      if (state.status === "ready") this.#release(state.mediaUrl);
      this.#states.delete(key);
      this.#desired.delete(key);
    }
    for (const [key, descriptor] of next) {
      const currentDescriptor = this.#desired.get(key);
      if (
        currentDescriptor !== undefined &&
        samePreviewAuthority(currentDescriptor, descriptor)
      ) {
        continue;
      }
      const currentState = this.#states.get(key);
      if (currentState?.status === "ready") {
        this.#release(currentState.mediaUrl);
      }
      this.#desired.set(key, descriptor);
      this.#states.set(key, { status: "loading" });
      this.#queue.push(descriptor);
    }
    this.#onChange();
    this.#pump();
  }

  stateFor(key: string): CandidateImagePreviewState | null {
    return this.#states.get(key) ?? null;
  }

  snapshot(): ReadonlyMap<string, CandidateImagePreviewState> {
    return new Map(this.#states);
  }

  retry(key: string): void {
    const descriptor = this.#desired.get(key);
    if (
      this.#disposed ||
      descriptor === undefined ||
      this.#states.get(key)?.status !== "failed"
    ) {
      return;
    }
    this.#states.set(key, { status: "loading" });
    this.#queue.push(descriptor);
    this.#onChange();
    this.#pump();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const state of this.#states.values()) {
      if (state.status === "ready") this.#release(state.mediaUrl);
    }
    this.#desired.clear();
    this.#states.clear();
    this.#queue.length = 0;
  }

  #pump(): void {
    while (
      !this.#disposed &&
      this.#active < this.#maximumConcurrent &&
      this.#queue.length > 0
    ) {
      const descriptor = this.#queue.shift();
      if (descriptor === undefined) return;
      if (this.#desired.get(descriptor.key) !== descriptor) continue;
      this.#active += 1;
      void this.#load(descriptor);
    }
  }

  async #load(descriptor: CandidateImagePreviewDescriptor): Promise<void> {
    const { key, projectSessionId: _projectSessionId, ...request } = descriptor;
    try {
      const result = await this.#boundary.getEpisodeCandidateImagePreview(
        request,
      );
      if (!result.ok) {
        if (this.#desired.get(key) === descriptor) {
          this.#states.set(key, { status: "failed" });
          this.#onChange();
        }
        return;
      }
      if (
        this.#disposed ||
        this.#desired.get(key) !== descriptor ||
        !candidateImagePreviewUrlPattern.test(result.value.mediaUrl)
      ) {
        this.#release(result.value.mediaUrl);
        if (!this.#disposed && this.#desired.get(key) === descriptor) {
          this.#states.set(key, { status: "failed" });
          this.#onChange();
        }
        return;
      }
      this.#states.set(key, {
        status: "ready",
        mediaUrl: result.value.mediaUrl,
      });
      this.#onChange();
    } catch {
      if (!this.#disposed && this.#desired.get(key) === descriptor) {
        this.#states.set(key, { status: "failed" });
        this.#onChange();
      }
    } finally {
      this.#active -= 1;
      this.#pump();
    }
  }

  #release(mediaUrl: string): void {
    void this.#boundary
      .releaseEpisodeCandidateImagePreview({ mediaUrl })
      .catch(() => undefined);
  }
}

function samePreviewAuthority(
  first: CandidateImagePreviewDescriptor,
  second: CandidateImagePreviewDescriptor,
): boolean {
  return (
    first.key === second.key &&
    first.projectSessionId === second.projectSessionId &&
    first.episodeId === second.episodeId &&
    first.shotId === second.shotId &&
    first.candidateId === second.candidateId &&
    first.expectedProjectRevision === second.expectedProjectRevision &&
    first.expectedCandidateManifestRevision ===
      second.expectedCandidateManifestRevision &&
    first.expectedCandidateSha256 === second.expectedCandidateSha256
  );
}
