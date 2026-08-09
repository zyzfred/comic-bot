import {
  RenderAdapterProblem,
  type RenderAdapter,
  type RenderOutput,
  type RenderOutputVerificationRequest,
  type RenderRequest,
} from "./render-adapter";

/**
 * Keeps provider discovery outside the production domain while allowing the
 * Utility process to adopt tools installed after application startup.
 */
export class RefreshableRenderAdapter implements RenderAdapter {
  readonly #adapters = new Set<RenderAdapter>();
  #current: RenderAdapter | null = null;
  #cancelled = false;

  get available(): boolean {
    return this.#current !== null;
  }

  get runtimeAuthorityAvailable(): boolean {
    return this.available;
  }

  get renderVersion(): string {
    return this.#current?.renderVersion ?? "render-tools-unavailable";
  }

  replace(adapter: RenderAdapter): void {
    if (this.#cancelled) {
      adapter.cancel();
      throw new RenderAdapterProblem("render.aborted", true);
    }
    if (adapter.renderVersion === this.#current?.renderVersion) {
      adapter.cancel();
      return;
    }
    this.#adapters.add(adapter);
    this.#current = adapter;
  }

  render(request: RenderRequest, signal?: AbortSignal): Promise<RenderOutput> {
    const adapter = this.#current;
    if (adapter === null) {
      return Promise.reject(
        new RenderAdapterProblem("render.tools_missing", true),
      );
    }
    return adapter.render(request, signal);
  }

  verifyOutput(
    request: Readonly<RenderOutputVerificationRequest>,
    signal?: AbortSignal,
  ): Promise<void> {
    const adapter = this.#current;
    if (adapter?.verifyOutput === undefined) {
      return Promise.reject(
        new RenderAdapterProblem("render.tools_missing", true),
      );
    }
    return adapter.verifyOutput(request, signal);
  }

  cancel(): void {
    if (this.#cancelled) return;
    this.#cancelled = true;
    for (const adapter of this.#adapters) adapter.cancel();
    this.#adapters.clear();
    this.#current = null;
  }
}
