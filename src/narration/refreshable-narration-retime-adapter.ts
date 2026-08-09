import {
  NarrationRetimeAdapterProblem,
  type NarrationRetimeAdapter,
  type NarrationRetimeArtifact,
  type NarrationRetimeRequest,
} from "./narration-retime-adapter";

export type NarrationRetimeAdapterDiscovery = (options: {
  signal: AbortSignal;
}) => Promise<NarrationRetimeAdapter>;

/**
 * Retains a discovered local adapter and retries discovery on the next explicit
 * retime when tools were unavailable earlier in the application lifetime.
 */
export class RefreshableNarrationRetimeAdapter implements NarrationRetimeAdapter {
  readonly #lifetimeController = new AbortController();
  #current: NarrationRetimeAdapter | null = null;

  constructor(readonly discover: NarrationRetimeAdapterDiscovery) {}

  replace(adapter: NarrationRetimeAdapter): void {
    if (this.#lifetimeController.signal.aborted) {
      adapter.cancel?.();
      throw new NarrationRetimeAdapterProblem("narration.retime_failed", true);
    }
    this.#current?.cancel?.();
    this.#current = adapter;
  }

  async retime(
    request: Readonly<NarrationRetimeRequest>,
    options: { signal: AbortSignal },
  ): Promise<NarrationRetimeArtifact> {
    const signal = AbortSignal.any([
      this.#lifetimeController.signal,
      options.signal,
    ]);
    signal.throwIfAborted();
    let adapter = this.#current;
    if (adapter === null) {
      adapter = await this.discover({ signal });
      signal.throwIfAborted();
      this.#current = adapter;
    }
    return adapter.retime(request, { signal });
  }

  cancel(): void {
    if (this.#lifetimeController.signal.aborted) return;
    this.#lifetimeController.abort();
    this.#current?.cancel?.();
    this.#current = null;
  }
}
