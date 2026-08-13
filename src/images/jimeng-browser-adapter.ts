import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  unlink,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import {
  chromium,
  errors,
  type BrowserContext,
  type Download,
  type Locator,
  type Page,
  type Response as PlaywrightResponse,
} from "playwright-core";

import {
  inspectLocalReferenceBytes,
  maximumLocalReferenceBytes,
  readLocalReferenceCandidate,
} from "../characters/local-reference-import";
import productionSelectors from "./jimeng-browser-adapter.v1.json";
import {
  BrowserImageGeneratorProblem,
  type BrowserImageCandidateDownload,
  type BrowserImageGenerationCheckpoint,
  type BrowserImageGenerationOutcome,
  type BrowserImageIncompleteReason,
  type BrowserImageSubmittingCheckpoint,
  type BrowserImageMediaType,
  type BrowserImageRecoveryStage,
  type BrowserImageReferenceUploadCapability,
  type BrowserImageReferenceUploadGrant,
  type BrowserImageReferenceUploadId,
  type BrowserImageSessionState,
  type JimengBrowserAutomation,
  type JimengBrowserAutomationGenerationRequest,
} from "./browser-image-generator";

const profileMarkerName = ".staticcomic-browser-profile.json";
const profileMarker = {
  adapterVersion: "jimeng-browser/v1",
  profileKind: "dedicated_jimeng",
} as const;
const maximumProfileMarkerBytes = 4 * 1024;
const maximumCandidateBytes = maximumLocalReferenceBytes;
const maximumReferenceImages = 16;
const maximumReferenceCapabilityBytes = 128 * 1024 * 1024;
const maximumSubmissionBaselineIds = 256;
const maximumWorkspaceRecoveryLinks = 256;
const maximumWorkspacePromptRecoveryLinks = 32;
const maximumWorkspaceHistoryEntries = 256;
const maximumWorkspaceHistoryBytes = 512 * 1024;
const workspaceHistoryReadTimeoutMs = 2_000;
const newWorkspaceStabilityMs = 100;
const maximumWorkspaceCandidateAncestors = 64;
const maximumWorkspaceCandidateElements = 32;
const minimumWorkspaceCandidateDimensionPx = 48;
const partialWorkspaceResultPollMs = 100;
const partialWorkspaceResultMaximumWaitMs = 3_000;
const maximumWorkspaceDownloadWaitMs = 30_000;
const sqliteExecutablePath = "/usr/bin/sqlite3";
// JiMeng task identifiers are provider-owned opaque strings.  Keep their raw
// value out of our portable checkpoint, but allow a reasonably sized value so
// a longer current UI task ID cannot stop the flow before configuration.
const maximumProviderSubmissionIdBytes = 512;
const stagedCandidateTtlMs = 10 * 60 * 1_000;
const referenceCapabilityTtlMs = 10 * 60 * 1_000;
const maximumCandidateRedirects = 3;
const productionAuthenticationSettleMs = 1_500;

type WorkspaceResultSlot =
  { kind: "candidate"; item: Locator } | { kind: "provider_busy" };

export const JIMENG_PRODUCTION_START_URL =
  "https://jimeng.jianying.com/ai-tool/home/?type=image";
export const JIMENG_PRODUCTION_CANDIDATE_ORIGINS = [
  "https://jimeng.jianying.com",
  "https://p3-dreamina-sign.byteimg.com",
  "https://p9-dreamina-sign.byteimg.com",
  "https://p11-dreamina-sign.byteimg.com",
  "https://p26-dreamina-sign.byteimg.com",
] as const;

export interface JimengBrowserSelectorPack {
  adapterVersion: "jimeng-browser/v1";
  interactionMode?: "native-selects" | "current-toolbar";
  states: {
    loginRequired: string;
    verificationRequired: string;
    ready: string;
    completed: string;
  };
  controls: {
    model: string;
    quality: string;
    sourceRatio: string;
    prompt: string;
    negativePrompt: string;
    references: string;
  };
  actions: { submit: string };
  candidates: {
    item: string;
    ordinalAttribute: string;
    statusAttribute: string;
    successStatus: string;
    failedStatus: string;
  };
  submissionIdAttribute: string;
  /**
   * Current JiMeng routes a submitted prompt to a workspace URL before its
   * result cards have stable task attributes. The raw workspace value never
   * leaves the browser adapter; it is hashed into the normal opaque checkpoint
   * identifier instead.
   */
  workspaceResult?: {
    pathPrefix: string;
    idParameter: string;
    completedMarker: string;
    candidateItem: string;
    emptyCreationMarker?: string;
    providerBusyMarker?: string;
    promptEvidence?: string;
    recoveryLink: string;
    recoveryEntry?: string;
    candidatePreview?: {
      activationTarget: string;
      dialog: string;
      downloadAction: string;
    };
  };
}

interface InternalJimengBrowserAutomationOptions {
  allowProfileRootCreation: boolean;
  profileRoot: string;
  profileDirectory: string;
  stagingRoot: string;
  chromeExecutablePath: string;
  startUrl: string;
  allowedDownloadOrigins: readonly string[];
  selectorPack: JimengBrowserSelectorPack;
  headless?: boolean;
  maximumReferenceCapabilityBytes?: number;
  timeoutMs?: number;
  pollIntervalMs?: number;
  authenticationSettleMs?: number;
}

export interface ProductionJimengBrowserAutomationOptions {
  /** Electron Main must pass its already-resolved application userData directory. */
  applicationSupportDirectory: string;
  /** Electron Main must pass a Chrome executable selected by its trusted discovery service. */
  trustedChromeExecutablePath: string;
  timeoutMs?: number;
  pollIntervalMs?: number;
}

export interface TestJimengBrowserAutomationOptions {
  profileRoot: string;
  profileDirectory: string;
  stagingRoot: string;
  chromeExecutablePath: string;
  startUrl: string;
  allowedDownloadOrigins: readonly string[];
  selectorPack: JimengBrowserSelectorPack;
  headless?: boolean;
  maximumReferenceCapabilityBytes?: number;
  timeoutMs?: number;
  pollIntervalMs?: number;
  authenticationSettleMs?: number;
}

export function createProductionJimengBrowserImageGenerator(
  options: ProductionJimengBrowserAutomationOptions,
): JimengBrowserAutomation {
  if (!isAbsolute(options.applicationSupportDirectory)) {
    throw profileProblem();
  }
  const profileRoot = join(
    resolve(options.applicationSupportDirectory),
    "browser-image-generator",
  );
  return new InternalJimengBrowserImageGeneratorAdapter({
    allowProfileRootCreation: true,
    allowedDownloadOrigins: JIMENG_PRODUCTION_CANDIDATE_ORIGINS,
    chromeExecutablePath: options.trustedChromeExecutablePath,
    ...(options.pollIntervalMs === undefined
      ? {}
      : { pollIntervalMs: options.pollIntervalMs }),
    profileDirectory: join(profileRoot, "jimeng-profile-v1"),
    profileRoot,
    selectorPack: productionSelectors as JimengBrowserSelectorPack,
    authenticationSettleMs: productionAuthenticationSettleMs,
    stagingRoot: join(profileRoot, "candidate-downloads"),
    startUrl: JIMENG_PRODUCTION_START_URL,
    ...(options.timeoutMs === undefined
      ? {}
      : { timeoutMs: options.timeoutMs }),
  });
}

/** Test-only seam. Product code must use createProductionJimengBrowserImageGenerator. */
export function createJimengBrowserImageGeneratorForTesting(
  options: TestJimengBrowserAutomationOptions,
): JimengBrowserAutomation & { closeActivePageForTesting(): Promise<void> } {
  const startOrigin = normalizedHttpOrigin(options.startUrl);
  if (!isLoopbackOrigin(startOrigin)) {
    throw new BrowserImageGeneratorProblem("browser.page_unavailable", false);
  }
  return new InternalJimengBrowserImageGeneratorAdapter({
    ...options,
    allowProfileRootCreation: false,
  });
}

type PageState =
  | { status: "login_required" }
  | { status: "verification_required"; submissionId?: string }
  | { status: "ready" }
  | { status: "completed"; submissionId: string };

interface GenerationPageObservation {
  state: PageState;
  allSubmissionIds: Set<string>;
  hasUnboundVerification: boolean;
}

interface TrustedChromeExecutable {
  configuredPath: string;
  canonicalPath: string;
  device: bigint;
  inode: bigint;
  size: bigint;
  modifiedAtNanoseconds: bigint;
}

interface DirectoryIdentity {
  configuredPath: string;
  canonicalPath: string;
  device: bigint;
  inode: bigint;
}

interface PreparedProfile {
  root: DirectoryIdentity;
  directory: DirectoryIdentity;
}

interface StagedCandidateLease {
  path: string;
  device: bigint;
  inode: bigint;
  timeout: ReturnType<typeof setTimeout>;
}

interface ReferenceUploadLease {
  buffer: Buffer;
  fileName: string;
  mediaType: BrowserImageMediaType;
  timeout: ReturnType<typeof setTimeout>;
}

interface ReferenceUploadFilePayload {
  name: string;
  mimeType: BrowserImageMediaType;
  buffer: Buffer;
}

class InternalJimengBrowserImageGeneratorAdapter implements JimengBrowserAutomation {
  readonly adapterVersion = "jimeng-browser/v1" as const;

  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private openingPromise: Promise<BrowserImageSessionState> | null = null;
  private browserClosingPromise: Promise<void> | null = null;
  private lifecycleEpoch = 0;
  private lifecycleAbortController = new AbortController();
  private readonly timeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly authenticationSettleMs: number;
  private readonly maximumReferenceCapabilityBytes: number;
  private readonly stagedCandidates = new Map<string, StagedCandidateLease>();
  private readonly referenceUploads = new Map<string, ReferenceUploadLease>();
  private retainedReferenceBytes = 0;
  private canonicalStagingRoot: string | null = null;
  private stagingRootIdentity: DirectoryIdentity | null = null;
  private generationInFlight = false;
  private readonly pendingSubmissionPermits = new Map<
    string,
    { checkpoint: BrowserImageSubmittingCheckpoint; page: Page }
  >();
  private readonly allowedDownloadOrigins: ReadonlySet<string>;

  constructor(
    private readonly options: InternalJimengBrowserAutomationOptions,
  ) {
    this.timeoutMs = normalizedPositiveInteger(options.timeoutMs, 120_000);
    this.pollIntervalMs = normalizedPositiveInteger(
      options.pollIntervalMs,
      250,
    );
    this.authenticationSettleMs = normalizedNonNegativeInteger(
      options.authenticationSettleMs,
      0,
    );
    this.maximumReferenceCapabilityBytes = Math.min(
      maximumReferenceCapabilityBytes,
      normalizedPositiveInteger(
        options.maximumReferenceCapabilityBytes,
        maximumReferenceCapabilityBytes,
      ),
    );
    assertHttpUrl(options.startUrl);
    assertAllowedOrigins(options.allowedDownloadOrigins);
    this.allowedDownloadOrigins = new Set(
      options.allowedDownloadOrigins.map(normalizedHttpOrigin),
    );
  }

  async open(signal?: AbortSignal): Promise<BrowserImageSessionState> {
    throwIfBrowserAborted(signal);
    if (this.context !== null) {
      let createdReplacement = false;
      if (this.page === null || this.page.isClosed()) {
        const replacement = await abortable(this.context.newPage(), signal);
        this.bindPage(replacement);
        createdReplacement = true;
      }
      const page = this.page;
      if (page === null) {
        throw new BrowserImageGeneratorProblem(
          "browser.page_unavailable",
          true,
        );
      }
      return createdReplacement
        ? this.navigateToStart(page, signal)
        : this.foregroundActivePage(page, signal);
    }
    if (this.openingPromise === null) {
      if (this.lifecycleAbortController.signal.aborted) {
        this.lifecycleAbortController = new AbortController();
      }
      const epoch = this.lifecycleEpoch;
      const operation = this.launchBrowser(
        epoch,
        this.lifecycleAbortController.signal,
      );
      this.openingPromise = operation;
      void operation
        .finally(() => {
          if (this.openingPromise === operation) {
            this.openingPromise = null;
          }
        })
        .catch(() => undefined);
    }
    return abortable(this.openingPromise, signal);
  }

  async acknowledgeHumanTakeover(
    signal?: AbortSignal,
  ): Promise<BrowserImageSessionState> {
    const page = await this.ensurePage(signal);
    if (
      currentWorkspaceSubmissionId(
        page.url(),
        this.options.selectorPack,
        normalizedHttpOrigin(this.options.startUrl),
      ) !== null
    ) {
      return this.foregroundWorkspacePage(page, signal);
    }
    return this.navigateToStart(page, signal);
  }

  async closeActivePageForTesting(): Promise<void> {
    await this.page?.close();
  }

  async authorizeReferenceUpload(
    grant: BrowserImageReferenceUploadGrant,
    signal?: AbortSignal,
  ): Promise<BrowserImageReferenceUploadCapability> {
    throwIfBrowserAborted(signal);
    assertReferenceUploadGrant(grant);
    if (
      this.referenceUploads.size >= maximumReferenceImages ||
      this.retainedReferenceBytes + grant.byteLength >
        this.maximumReferenceCapabilityBytes ||
      this.retainedReferenceBytes + grant.bytes.byteLength >
        this.maximumReferenceCapabilityBytes
    ) {
      throw resourceProblem();
    }
    let ownedBytes: Buffer | null = null;
    try {
      ownedBytes = Buffer.from(grant.bytes);
      const candidate = inspectLocalReferenceBytes(ownedBytes);
      throwIfBrowserAborted(signal);
      if (
        candidate.sha256 !== grant.expectedSha256 ||
        candidate.bytes.byteLength !== grant.byteLength ||
        candidate.mediaType !== grant.mediaType
      ) {
        throw referenceProblem();
      }
      const token = `reference_cap_${randomUUID()}`;
      const timeout = setTimeout(() => {
        void this.releaseReferenceUpload(token).catch(() => undefined);
      }, referenceCapabilityTtlMs);
      timeout.unref?.();
      this.referenceUploads.set(token, {
        buffer: candidate.bytes,
        fileName: `${grant.uploadId}.${referenceExtension(candidate.mediaType)}`,
        mediaType: candidate.mediaType,
        timeout,
      });
      this.retainedReferenceBytes += candidate.bytes.byteLength;
      ownedBytes = null;
      return { adapterVersion: "jimeng-browser/v1", token };
    } catch (error) {
      ownedBytes?.fill(0);
      if (error instanceof BrowserImageGeneratorProblem) {
        throw error;
      }
      throw referenceProblem(error);
    }
  }

  async releaseReferenceUpload(token: string): Promise<void> {
    const lease = this.referenceUploads.get(token);
    if (lease === undefined) {
      return;
    }
    this.referenceUploads.delete(token);
    clearTimeout(lease.timeout);
    this.retainedReferenceBytes = Math.max(
      0,
      this.retainedReferenceBytes - lease.buffer.byteLength,
    );
    lease.buffer.fill(0);
  }

  async generate(
    request: JimengBrowserAutomationGenerationRequest,
    checkpoint?: BrowserImageGenerationCheckpoint,
    signal?: AbortSignal,
  ): Promise<BrowserImageGenerationOutcome> {
    throwIfBrowserAborted(signal);
    if (this.generationInFlight) {
      throw new BrowserImageGeneratorProblem(
        "browser.operation_in_progress",
        true,
      );
    }
    if (
      this.lifecycleAbortController.signal.aborted &&
      this.context === null &&
      this.openingPromise === null
    ) {
      this.lifecycleAbortController = new AbortController();
    }
    const lifecycleSignal = this.lifecycleAbortController.signal;
    const operationSignal =
      signal === undefined
        ? lifecycleSignal
        : AbortSignal.any([signal, lifecycleSignal]);
    throwIfBrowserAborted(operationSignal);
    this.generationInFlight = true;
    const handleAbort = () => {
      void this.closeBrowserForAbort();
    };
    signal?.addEventListener("abort", handleAbort, { once: true });
    try {
      return await abortable(
        this.generateExclusive(request, checkpoint, operationSignal),
        operationSignal,
      );
    } finally {
      signal?.removeEventListener("abort", handleAbort);
      this.generationInFlight = false;
    }
  }

  private async generateExclusive(
    request: JimengBrowserAutomationGenerationRequest,
    checkpoint?: BrowserImageGenerationCheckpoint,
    signal?: AbortSignal,
  ): Promise<BrowserImageGenerationOutcome> {
    throwIfBrowserAborted(signal);
    assertGenerationRequest(request);
    assertCheckpoint(request, checkpoint);
    let recoveryStage: BrowserImageRecoveryStage =
      checkpoint?.phase === "submitted" ? "workspace_lookup" : "unknown";
    const page = await this.ensurePage(signal);
    const workspaceOrigin = normalizedHttpOrigin(this.options.startUrl);
    const collectCompletedGeneration = (submissionId: string) =>
      readCompletedGeneration(
        page,
        submissionId,
        (ordinal, href) =>
          this.stageCandidateFromUrl(
            page,
            ordinal,
            href,
            request.sourceRatio,
            signal,
          ),
        (ordinal, item, href) => {
          const preview =
            this.options.selectorPack.workspaceResult?.candidatePreview;
          return preview === undefined
            ? this.stageCandidateFromUrl(
                page,
                ordinal,
                href,
                request.sourceRatio,
                signal,
              )
            : this.stageCandidateFromWorkspaceDownload(
                page,
                item,
                ordinal,
                preview,
                request.sourceRatio,
                signal,
              );
        },
        (token) => this.releaseStagedCandidate(token),
        this.options.selectorPack,
        workspaceOrigin,
      );
    const collectPromptBoundResynchronization = async () => {
      const recovered =
        await navigateToUniqueRecentCompletedWorkspaceMatchingPrompt(
          page,
          request.prompt,
          this.options.selectorPack,
          workspaceOrigin,
          this.timeoutMs,
          signal,
        );
      if (checkpoint?.phase !== "submitted") {
        return null;
      }
      if (recovered === "login_required") {
        return {
          status: "login_required",
        } satisfies BrowserImageGenerationOutcome;
      }
      if (recovered === "verification_required") {
        return verificationOutcome(checkpoint);
      }
      const actualSubmissionId = recovered.submissionId;
      if (actualSubmissionId === null) return null;
      if (actualSubmissionId === checkpoint.submissionId) return null;
      return {
        status: "resynchronized",
        checkpoint: {
          ...checkpoint,
          submissionId: actualSubmissionId,
        },
      } satisfies BrowserImageGenerationOutcome;
    };
    try {
      if (checkpoint === undefined) {
        await this.loadStartPage(page, signal);
        const baselineSession = await inspectSessionPageStateWhenRendered(
          page,
          this.options.selectorPack,
          this.timeoutMs,
          this.authenticationSettleMs,
        );
        if (baselineSession.status === "login_required") {
          return { status: "login_required" };
        }
        const baseline = await inspectGenerationPageState(
          page,
          this.options.selectorPack,
          new Set(),
          undefined,
          false,
          workspaceOrigin,
        );
        if (baseline.state.status === "login_required") {
          return { status: "login_required" };
        }
        const baselineSubmissionIds = [...baseline.allSubmissionIds].sort();
        if (baselineSubmissionIds.length > maximumSubmissionBaselineIds) {
          throw new BrowserImageGeneratorProblem(
            "browser.history_limit",
            false,
          );
        }
        const submittingCheckpoint: BrowserImageSubmittingCheckpoint = {
          adapterVersion: "jimeng-browser/v1",
          phase: "submitting",
          shotId: request.shotId,
          generationInputSha256: request.generationInputSha256,
          baselineSubmissionIds,
          startedAt: new Date().toISOString(),
        };
        if (baseline.hasUnboundVerification) {
          this.pendingSubmissionPermits.set(
            submissionCheckpointKey(submittingCheckpoint),
            { checkpoint: submittingCheckpoint, page },
          );
          return {
            status: "verification_required",
            checkpoint: submittingCheckpoint,
          };
        }
        const authorizedReferenceFiles = await this.resolveReferenceUploads(
          request.referenceUploads,
        );
        try {
          await configureGeneration(
            page,
            request,
            authorizedReferenceFiles,
            this.options.selectorPack,
            this.timeoutMs,
          );
        } catch (configurationError) {
          if (signal?.aborted === true) {
            throw configurationError;
          }
          const interruptedStatus = await inspectConfigurationInterruption(
            page,
            this.options.selectorPack,
            this.timeoutMs,
            this.authenticationSettleMs,
            configurationError,
          );
          if (interruptedStatus === "login_required") {
            return { status: "login_required" };
          }
          this.pendingSubmissionPermits.set(
            submissionCheckpointKey(submittingCheckpoint),
            { checkpoint: submittingCheckpoint, page },
          );
          return {
            status: "verification_required",
            checkpoint: submittingCheckpoint,
          };
        }
        this.pendingSubmissionPermits.set(
          submissionCheckpointKey(submittingCheckpoint),
          { checkpoint: submittingCheckpoint, page },
        );
        return { status: "submitting", checkpoint: submittingCheckpoint };
      }

      if (checkpoint.phase === "submitting") {
        const key = submissionCheckpointKey(checkpoint);
        const permit = this.pendingSubmissionPermits.get(key);
        if (
          permit === undefined ||
          permit.page !== page ||
          permit.page.isClosed() ||
          !sameSubmittingCheckpoint(permit.checkpoint, checkpoint)
        ) {
          await abortable(
            page.goto(this.options.startUrl, {
              timeout: this.timeoutMs,
              waitUntil: "domcontentloaded",
            }),
            signal,
          );
          const recoverySession = await inspectSessionPageStateWhenRendered(
            page,
            this.options.selectorPack,
            this.timeoutMs,
            this.authenticationSettleMs,
          );
          if (recoverySession.status === "login_required") {
            return { status: "login_required" };
          }
          const observation = await inspectGenerationPageState(
            page,
            this.options.selectorPack,
            new Set(checkpoint.baselineSubmissionIds),
            undefined,
            true,
            workspaceOrigin,
          );
          if (observation.state.status === "login_required") {
            return { status: "login_required" };
          }
          const newSubmissionIds = [...observation.allSubmissionIds]
            .filter((id) => !checkpoint.baselineSubmissionIds.includes(id))
            .sort();
          if (newSubmissionIds.length !== 1) {
            return { status: "recovery_required", checkpoint };
          }
          return submittedOutcome(request, newSubmissionIds[0]!);
        }

        await this.loadStartPage(page, signal);
        const beforeConfiguration = await inspectSessionPageStateWhenRendered(
          page,
          this.options.selectorPack,
          this.timeoutMs,
          this.authenticationSettleMs,
        );
        if (beforeConfiguration.status === "login_required") {
          return { status: "login_required" };
        }
        if (beforeConfiguration.status === "verification_required") {
          return { status: "verification_required", checkpoint };
        }

        const authorizedReferenceFiles = await this.resolveReferenceUploads(
          request.referenceUploads,
        );
        try {
          await configureGeneration(
            page,
            request,
            authorizedReferenceFiles,
            this.options.selectorPack,
            this.timeoutMs,
          );
        } catch (configurationError) {
          if (signal?.aborted === true) {
            throw configurationError;
          }
          const interruptedStatus = await inspectConfigurationInterruption(
            page,
            this.options.selectorPack,
            this.timeoutMs,
            this.authenticationSettleMs,
            configurationError,
          );
          if (interruptedStatus === "login_required") {
            return { status: "login_required" };
          }
          return { status: "verification_required", checkpoint };
        }

        const beforePaidClick = await inspectSessionPageStateWhenRendered(
          page,
          this.options.selectorPack,
          this.timeoutMs,
          this.authenticationSettleMs,
        );
        if (beforePaidClick.status === "login_required") {
          return { status: "login_required" };
        }
        if (beforePaidClick.status === "verification_required") {
          return { status: "verification_required", checkpoint };
        }

        // Consuming this permit before click makes every uncertain failure
        // recovery-only. A persisted checkpoint can never authorize a retry.
        this.pendingSubmissionPermits.delete(key);
        await abortable(
          page.locator(this.options.selectorPack.actions.submit).click({
            timeout: this.timeoutMs,
          }),
          signal,
        );
        const submittedObservation = await this.waitForGenerationState(
          page,
          new Set(checkpoint.baselineSubmissionIds),
          undefined,
          signal,
        );
        const newSubmissionIds = [...submittedObservation.allSubmissionIds]
          .filter((id) => !checkpoint.baselineSubmissionIds.includes(id))
          .sort();
        if (newSubmissionIds.length > 1) {
          return { status: "recovery_required", checkpoint };
        }
        const submittedState = submittedObservation.state;
        if (submittedState.status === "login_required") {
          return { status: "recovery_required", checkpoint };
        }
        if (
          submittedState.status === "verification_required" &&
          submittedState.submissionId === undefined &&
          newSubmissionIds.length !== 1
        ) {
          return { status: "verification_required", checkpoint };
        }
        if (submittedState.status === "ready") {
          if (newSubmissionIds.length !== 1) {
            throw invalidResult();
          }
          return submittedOutcome(request, newSubmissionIds[0]!);
        }
        if (newSubmissionIds.length !== 1) {
          return { status: "recovery_required", checkpoint };
        }
        return submittedOutcome(request, newSubmissionIds[0]!);
      }

      let activeWorkspaceSubmissionId = currentWorkspaceSubmissionId(
        page.url(),
        this.options.selectorPack,
        workspaceOrigin,
      );
      if (
        checkpoint.submissionId.startsWith("submission_raw_") &&
        activeWorkspaceSubmissionId !== checkpoint.submissionId
      ) {
        const recoveredWorkspace = await navigateToMatchingWorkspace(
          page,
          this.options.profileDirectory,
          checkpoint.submissionId,
          this.options.selectorPack,
          workspaceOrigin,
          this.timeoutMs,
          signal,
        );
        if (recoveredWorkspace) {
          activeWorkspaceSubmissionId = currentWorkspaceSubmissionId(
            page.url(),
            this.options.selectorPack,
            workspaceOrigin,
          );
        }
        if (activeWorkspaceSubmissionId !== checkpoint.submissionId) {
          const promptBoundOutcome =
            await collectPromptBoundResynchronization();
          if (promptBoundOutcome !== null) return promptBoundOutcome;
          activeWorkspaceSubmissionId = currentWorkspaceSubmissionId(
            page.url(),
            this.options.selectorPack,
            workspaceOrigin,
          );
        }
      }
      if (
        activeWorkspaceSubmissionId !== checkpoint.submissionId &&
        (activeWorkspaceSubmissionId !== null ||
          checkpoint.submissionId.startsWith("submission_raw_"))
      ) {
        throw new BrowserImageGeneratorProblem(
          "browser.generation_failed",
          true,
          { recoveryStage: "workspace_lookup" },
        );
      }
      if (
        activeWorkspaceSubmissionId === checkpoint.submissionId &&
        (await submittedWorkspaceShowsEmptyCreationEditor(
          page,
          this.options.selectorPack,
        ))
      ) {
        await abortable(
          page.reload({
            timeout: this.timeoutMs,
            waitUntil: "domcontentloaded",
          }),
          signal,
        );
        activeWorkspaceSubmissionId = currentWorkspaceSubmissionId(
          page.url(),
          this.options.selectorPack,
          workspaceOrigin,
        );
        if (activeWorkspaceSubmissionId !== checkpoint.submissionId) {
          throw new BrowserImageGeneratorProblem(
            "browser.generation_failed",
            true,
            { recoveryStage: "workspace_lookup" },
          );
        }
        if (
          await submittedWorkspaceShowsEmptyCreationEditor(
            page,
            this.options.selectorPack,
          )
        ) {
          const promptBoundOutcome =
            await collectPromptBoundResynchronization();
          if (promptBoundOutcome !== null) return promptBoundOutcome;
          activeWorkspaceSubmissionId = currentWorkspaceSubmissionId(
            page.url(),
            this.options.selectorPack,
            workspaceOrigin,
          );
        }
      }
      if (
        activeWorkspaceSubmissionId !== checkpoint.submissionId &&
        (activeWorkspaceSubmissionId !== null ||
          checkpoint.submissionId.startsWith("submission_raw_"))
      ) {
        throw new BrowserImageGeneratorProblem(
          "browser.generation_failed",
          true,
          { recoveryStage: "workspace_lookup" },
        );
      }
      if (activeWorkspaceSubmissionId === null) {
        await this.loadStartPage(page, signal);
      }
      recoveryStage = "completion_detection";
      const state = (
        await this.waitForGenerationState(
          page,
          new Set(),
          checkpoint.submissionId,
          signal,
        )
      ).state;
      if (state.status === "login_required") {
        return { status: "login_required" };
      }
      if (state.status === "verification_required") {
        if (
          state.submissionId !== undefined &&
          state.submissionId !== checkpoint.submissionId
        ) {
          throw invalidResult();
        }
        return verificationOutcome(checkpoint);
      }
      if (state.status !== "completed") {
        throw invalidResult();
      }
      if (state.submissionId !== checkpoint.submissionId) {
        throw invalidResult();
      }
      recoveryStage = "candidate_collection";
      return await collectCompletedGeneration(state.submissionId);
    } catch (error) {
      if (signal?.aborted === true) {
        throw abortedProblem(signal.reason);
      }
      if (error instanceof BrowserImageGeneratorProblem) {
        if (error.recoveryStage === "unknown" && recoveryStage !== "unknown") {
          throw new BrowserImageGeneratorProblem(error.code, error.retryable, {
            cause: error,
            recoveryStage,
          });
        }
        throw error;
      }
      throw new BrowserImageGeneratorProblem(
        "browser.generation_failed",
        true,
        { cause: error, recoveryStage },
      );
    }
  }

  async close(): Promise<void> {
    this.lifecycleEpoch += 1;
    this.lifecycleAbortController.abort();
    const context = this.context;
    const opening = this.openingPromise;
    this.context = null;
    this.page = null;
    this.pendingSubmissionPermits.clear();
    await context?.close().catch(() => undefined);
    await this.browserClosingPromise?.catch(() => undefined);
    await opening?.catch(() => undefined);
    await Promise.allSettled(
      [...this.stagedCandidates.keys()].map((token) =>
        this.releaseStagedCandidate(token),
      ),
    );
    for (const token of [...this.referenceUploads.keys()]) {
      await this.releaseReferenceUpload(token);
    }
  }

  async releaseStagedCandidate(stagingToken: string): Promise<void> {
    const lease = this.stagedCandidates.get(stagingToken);
    if (lease === undefined) {
      return;
    }
    this.stagedCandidates.delete(stagingToken);
    clearTimeout(lease.timeout);
    try {
      const metadata = await lstat(lease.path, { bigint: true });
      if (
        metadata.isSymbolicLink() ||
        !metadata.isFile() ||
        metadata.nlink !== 1n ||
        metadata.dev !== lease.device ||
        metadata.ino !== lease.inode
      ) {
        throw profileProblem();
      }
      await unlink(lease.path);
    } catch (error) {
      if (!isMissingPathProblem(error)) {
        throw error;
      }
    }
  }

  private async stageCandidateFromUrl(
    page: Page,
    ordinal: 1 | 2 | 3 | 4,
    href: string,
    sourceRatio: JimengBrowserAutomationGenerationRequest["sourceRatio"],
    signal?: AbortSignal,
  ): Promise<BrowserImageCandidateDownload> {
    let url: URL;
    try {
      url = new URL(href, page.url());
    } catch (error) {
      throw invalidResult(error);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw invalidResult();
    }
    throwIfBrowserAborted(signal);
    const response = await this.fetchCandidateResponse(page, url, signal);
    if (!response.ok || response.body === null) {
      throw new BrowserImageGeneratorProblem("browser.generation_failed", true);
    }
    const mediaType = normalizedImageMediaType(
      response.headers.get("content-type") ?? undefined,
    );
    const declaredLengthValue = response.headers.get("content-length");
    if (declaredLengthValue !== null) {
      const declaredLength = Number(declaredLengthValue);
      if (
        !Number.isSafeInteger(declaredLength) ||
        declaredLength < 1 ||
        declaredLength > maximumCandidateBytes
      ) {
        throw resourceProblem();
      }
    }
    const stagingRoot = await this.ensureStagingRootIdentity();
    const stagingToken = `image_stage_${randomUUID()}`;
    const extension =
      mediaType === "image/png"
        ? ".png"
        : mediaType === "image/jpeg"
          ? ".jpg"
          : ".webp";
    const stagingPath = join(
      stagingRoot.canonicalPath,
      `${stagingToken}${extension}`,
    );
    const hash = createHash("sha256");
    let byteLength = 0;
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    let openedFile: { device: bigint; inode: bigint } | null = null;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    try {
      const stagingRootIdentity = await inspectDirectoryIdentity(
        stagingRoot.canonicalPath,
      );
      handle = await open(
        stagingPath,
        constants.O_CREAT |
          constants.O_EXCL |
          constants.O_WRONLY |
          constants.O_NOFOLLOW,
        0o600,
      );
      const openedMetadata = await handle.stat({ bigint: true });
      if (!openedMetadata.isFile() || openedMetadata.nlink !== 1n) {
        throw profileProblem();
      }
      openedFile = {
        device: openedMetadata.dev,
        inode: openedMetadata.ino,
      };
      reader = response.body.getReader();
      while (true) {
        throwIfBrowserAborted(signal);
        const chunk = await reader.read();
        if (chunk.done) {
          break;
        }
        const bytes = Buffer.from(chunk.value);
        byteLength += bytes.byteLength;
        if (byteLength > maximumCandidateBytes) {
          await reader.cancel();
          throw resourceProblem();
        }
        hash.update(bytes);
        await writeAll(handle, bytes);
      }
      if (byteLength < 1) {
        throw invalidResult();
      }
      await handle.sync();
      const afterWrite = await handle.stat({ bigint: true });
      if (
        !afterWrite.isFile() ||
        afterWrite.nlink !== 1n ||
        afterWrite.dev !== openedMetadata.dev ||
        afterWrite.ino !== openedMetadata.ino ||
        afterWrite.size !== BigInt(byteLength)
      ) {
        throw profileProblem();
      }
      await assertDirectoryIdentity(stagingRootIdentity);
      await handle.close();
      handle = null;
      await syncDirectory(stagingRoot.canonicalPath);
      const verified = await readLocalReferenceCandidate(stagingPath);
      if (
        verified.mediaType !== mediaType ||
        verified.bytes.byteLength !== byteLength ||
        verified.sha256 !== hash.digest("hex")
      ) {
        throw invalidResult();
      }
      const dimensions = imageDimensions(verified.bytes, mediaType);
      assertReasonableSourceRatio(dimensions, sourceRatio);
      const publishedMetadata = await lstat(stagingPath, { bigint: true });
      if (
        publishedMetadata.isSymbolicLink() ||
        !publishedMetadata.isFile() ||
        publishedMetadata.nlink !== 1n ||
        publishedMetadata.dev !== openedMetadata.dev ||
        publishedMetadata.ino !== openedMetadata.ino ||
        publishedMetadata.size !== BigInt(byteLength)
      ) {
        throw profileProblem();
      }
      await assertDirectoryIdentity(stagingRootIdentity);
      const timeout = setTimeout(() => {
        void this.releaseStagedCandidate(stagingToken).catch(() => undefined);
      }, stagedCandidateTtlMs);
      timeout.unref?.();
      this.stagedCandidates.set(stagingToken, {
        device: publishedMetadata.dev,
        inode: publishedMetadata.ino,
        path: stagingPath,
        timeout,
      });
      return {
        ordinal,
        stagingToken,
        stagingPath,
        byteLength,
        sha256: verified.sha256,
        mediaType,
        ...dimensions,
      };
    } catch (error) {
      await reader?.cancel().catch(() => undefined);
      await handle?.close();
      await unlinkIfSameFile(stagingPath, openedFile);
      throw error;
    }
  }

  private async stageCandidateFromWorkspaceDownload(
    page: Page,
    item: Locator,
    ordinal: 1 | 2 | 3 | 4,
    preview: NonNullable<
      NonNullable<
        JimengBrowserSelectorPack["workspaceResult"]
      >["candidatePreview"]
    >,
    sourceRatio: JimengBrowserAutomationGenerationRequest["sourceRatio"],
    signal?: AbortSignal,
  ): Promise<BrowserImageCandidateDownload> {
    let download: Download | null = null;
    let rejectOversizedResponse!: (error: unknown) => void;
    let oversizedResponseDetected = false;
    const oversizedResponse = new Promise<never>((_resolve, reject) => {
      rejectOversizedResponse = reject;
    });
    const observeResponse = (response: PlaywrightResponse): void => {
      if (oversizedResponseDetected) return;
      let responseUrl: URL;
      try {
        responseUrl = new URL(response.url());
      } catch {
        return;
      }
      const headers = response.headers();
      const declaredLength = Number(headers["content-length"]);
      if (
        this.allowedDownloadOrigins.has(responseUrl.origin) &&
        headers["content-type"]?.toLowerCase().startsWith("image/") === true &&
        Number.isSafeInteger(declaredLength) &&
        declaredLength > maximumCandidateBytes
      ) {
        oversizedResponseDetected = true;
        rejectOversizedResponse(resourceProblem());
      }
    };
    page.on("response", observeResponse);
    const dialogs = page.locator(preview.dialog);
    try {
      throwIfBrowserAborted(signal);
      const activationTarget = item.locator(preview.activationTarget).first();
      await abortable(
        activationTarget.click({ timeout: this.timeoutMs }),
        signal,
      );
      const dialog = dialogs.last();
      await abortable(
        dialog.waitFor({ state: "visible", timeout: this.timeoutMs }),
        signal,
      );
      const downloadTimeoutMs = Math.min(
        this.timeoutMs,
        maximumWorkspaceDownloadWaitMs,
      );
      const [startedDownload] = await abortable(
        Promise.race([
          Promise.all([
            page.waitForEvent("download", { timeout: downloadTimeoutMs }),
            dialog
              .locator(preview.downloadAction)
              .click({ timeout: downloadTimeoutMs }),
          ]).then(([started]) => [started] as const),
          oversizedResponse,
        ]),
        signal,
      );
      download = startedDownload;
      throwIfBrowserAborted(signal);
      let downloadUrl: URL;
      try {
        downloadUrl = new URL(startedDownload.url());
      } catch {
        throw invalidResult();
      }
      if (
        downloadUrl.protocol !== "http:" &&
        downloadUrl.protocol !== "https:" &&
        downloadUrl.protocol !== "blob:"
      ) {
        throw invalidResult();
      }
      if (
        downloadUrl.username.length > 0 ||
        downloadUrl.password.length > 0 ||
        !this.allowedDownloadOrigins.has(downloadUrl.origin)
      ) {
        throw invalidResult();
      }
      const downloadedPath = await waitForWorkspaceDownload(
        startedDownload,
        downloadTimeoutMs,
        signal,
      );
      const verified = await readLocalReferenceCandidate(downloadedPath);
      if (
        verified.bytes.byteLength < 1 ||
        verified.bytes.byteLength > maximumCandidateBytes
      ) {
        throw resourceProblem();
      }
      const dimensions = imageDimensions(verified.bytes, verified.mediaType);
      assertReasonableSourceRatio(dimensions, sourceRatio);
      const stagingRoot = await this.ensureStagingRootIdentity();
      const stagingToken = `image_stage_${randomUUID()}`;
      const stagingPath = join(
        stagingRoot.canonicalPath,
        `${stagingToken}.${verified.extension}`,
      );
      let handle: Awaited<ReturnType<typeof open>> | null = null;
      let openedFile: { device: bigint; inode: bigint } | null = null;
      try {
        const stagingRootIdentity = await inspectDirectoryIdentity(
          stagingRoot.canonicalPath,
        );
        handle = await open(
          stagingPath,
          constants.O_CREAT |
            constants.O_EXCL |
            constants.O_WRONLY |
            constants.O_NOFOLLOW,
          0o600,
        );
        const openedMetadata = await handle.stat({ bigint: true });
        if (!openedMetadata.isFile() || openedMetadata.nlink !== 1n) {
          throw profileProblem();
        }
        openedFile = {
          device: openedMetadata.dev,
          inode: openedMetadata.ino,
        };
        await writeAll(handle, verified.bytes);
        await handle.sync();
        const afterWrite = await handle.stat({ bigint: true });
        if (
          !afterWrite.isFile() ||
          afterWrite.nlink !== 1n ||
          afterWrite.dev !== openedMetadata.dev ||
          afterWrite.ino !== openedMetadata.ino ||
          afterWrite.size !== BigInt(verified.bytes.byteLength)
        ) {
          throw profileProblem();
        }
        await assertDirectoryIdentity(stagingRootIdentity);
        await handle.close();
        handle = null;
        await syncDirectory(stagingRoot.canonicalPath);
        const publishedMetadata = await lstat(stagingPath, { bigint: true });
        if (
          publishedMetadata.isSymbolicLink() ||
          !publishedMetadata.isFile() ||
          publishedMetadata.nlink !== 1n ||
          publishedMetadata.dev !== openedMetadata.dev ||
          publishedMetadata.ino !== openedMetadata.ino ||
          publishedMetadata.size !== BigInt(verified.bytes.byteLength)
        ) {
          throw profileProblem();
        }
        await assertDirectoryIdentity(stagingRootIdentity);
        const timeout = setTimeout(() => {
          void this.releaseStagedCandidate(stagingToken).catch(() => undefined);
        }, stagedCandidateTtlMs);
        timeout.unref?.();
        this.stagedCandidates.set(stagingToken, {
          device: publishedMetadata.dev,
          inode: publishedMetadata.ino,
          path: stagingPath,
          timeout,
        });
        return {
          ordinal,
          stagingToken,
          stagingPath,
          byteLength: verified.bytes.byteLength,
          sha256: verified.sha256,
          mediaType: verified.mediaType,
          ...dimensions,
        };
      } catch (error) {
        await handle?.close();
        await unlinkIfSameFile(stagingPath, openedFile);
        throw error;
      }
    } finally {
      page.off("response", observeResponse);
      if (download === null) {
        await abortPendingWorkspaceDownload(page, this.timeoutMs);
      } else {
        await cleanupWorkspaceDownload(download, this.timeoutMs);
      }
      await page.keyboard.press("Escape").catch(() => undefined);
      await dialogs
        .last()
        .waitFor({ state: "hidden", timeout: Math.min(this.timeoutMs, 2_000) })
        .catch(() => undefined);
    }
  }

  private async fetchCandidateResponse(
    page: Page,
    initialUrl: URL,
    signal?: AbortSignal,
  ): Promise<Response> {
    let currentUrl = initialUrl;
    const pageOrigin = normalizedHttpOrigin(page.url());
    for (
      let redirectCount = 0;
      redirectCount <= maximumCandidateRedirects;
      redirectCount += 1
    ) {
      throwIfBrowserAborted(signal);
      if (
        currentUrl.username.length > 0 ||
        currentUrl.password.length > 0 ||
        !this.allowedDownloadOrigins.has(currentUrl.origin)
      ) {
        throw invalidResult();
      }
      const cookies =
        currentUrl.origin === pageOrigin
          ? await abortable(page.context().cookies([currentUrl.href]), signal)
          : [];
      const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
      const fetchSignal =
        signal === undefined
          ? timeoutSignal
          : AbortSignal.any([signal, timeoutSignal]);
      const response = await fetch(currentUrl, {
        ...(cookies.length === 0
          ? {}
          : {
              headers: {
                cookie: cookies
                  .map(({ name, value }) => `${name}=${value}`)
                  .join("; "),
              },
            }),
        redirect: "manual",
        signal: fetchSignal,
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) {
        return response;
      }
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (location === null || redirectCount === maximumCandidateRedirects) {
        throw invalidResult();
      }
      try {
        currentUrl = new URL(location, currentUrl);
      } catch (error) {
        throw invalidResult(error);
      }
      if (currentUrl.protocol !== "http:" && currentUrl.protocol !== "https:") {
        throw invalidResult();
      }
    }
    throw invalidResult();
  }

  private async ensurePage(signal?: AbortSignal): Promise<Page> {
    if (this.page === null && this.context !== null) {
      const replacement = await abortable(this.context.newPage(), signal);
      this.bindPage(replacement);
    }
    if (this.page === null) {
      await this.open(signal);
    }
    if (this.page === null) {
      throw new BrowserImageGeneratorProblem("browser.page_unavailable", true);
    }
    return this.page;
  }

  private async launchBrowser(
    epoch: number,
    signal: AbortSignal,
  ): Promise<BrowserImageSessionState> {
    let launchedContext: BrowserContext | null = null;
    try {
      throwIfBrowserAborted(signal);
      const preparedProfile = await ensureDedicatedProfile(this.options);
      const chromeExecutable = await inspectTrustedChromeExecutable(
        this.options.chromeExecutablePath,
      );
      await assertTrustedChromeExecutable(chromeExecutable);
      await assertPreparedProfile(preparedProfile);
      throwIfBrowserAborted(signal);
      launchedContext = await chromium.launchPersistentContext(
        preparedProfile.directory.canonicalPath,
        {
          acceptDownloads: true,
          args: ["--no-default-browser-check", "--no-first-run"],
          executablePath: chromeExecutable.canonicalPath,
          headless: this.options.headless ?? false,
        },
      );
      if (signal.aborted || epoch !== this.lifecycleEpoch) {
        await launchedContext.close().catch(() => undefined);
        throw abortedProblem();
      }
      const launchedPage =
        launchedContext.pages()[0] ?? (await launchedContext.newPage());
      this.context = launchedContext;
      this.bindPage(launchedPage);
      launchedContext.once("close", () => {
        if (this.context === launchedContext) {
          this.context = null;
          this.page = null;
        }
      });
      return await this.navigateToStart(launchedPage, signal);
    } catch (error) {
      if (launchedContext !== null && this.context !== launchedContext) {
        await launchedContext.close().catch(() => undefined);
      }
      if (error instanceof BrowserImageGeneratorProblem) {
        throw error;
      }
      throw new BrowserImageGeneratorProblem(
        "browser.chrome_unavailable",
        true,
        { cause: error },
      );
    }
  }

  private bindPage(page: Page): void {
    this.page = page;
    page.once("close", () => {
      if (this.page === page) {
        this.page = null;
      }
      for (const [key, permit] of this.pendingSubmissionPermits) {
        if (permit.page === page) {
          this.pendingSubmissionPermits.delete(key);
        }
      }
    });
  }

  private async navigateToStart(
    page: Page,
    signal?: AbortSignal,
  ): Promise<BrowserImageSessionState> {
    try {
      await this.loadStartPage(page, signal);
      await abortable(page.bringToFront(), signal);
      return await inspectSessionPageStateWhenRendered(
        page,
        this.options.selectorPack,
        this.timeoutMs,
        this.authenticationSettleMs,
      );
    } catch (error) {
      if (signal?.aborted === true) {
        throw abortedProblem();
      }
      throw asPageProblem(error);
    }
  }

  private async foregroundActivePage(
    page: Page,
    signal?: AbortSignal,
  ): Promise<BrowserImageSessionState> {
    try {
      await abortable(page.bringToFront(), signal);
      if (
        normalizedHttpOrigin(page.url()) !==
        normalizedHttpOrigin(this.options.startUrl)
      ) {
        throw new BrowserImageGeneratorProblem(
          "browser.page_unavailable",
          false,
        );
      }
      return await inspectSessionPageStateWhenRendered(
        page,
        this.options.selectorPack,
        this.timeoutMs,
        this.authenticationSettleMs,
      );
    } catch (error) {
      if (signal?.aborted === true) {
        throw abortedProblem();
      }
      throw asPageProblem(error);
    }
  }

  private async foregroundWorkspacePage(
    page: Page,
    signal?: AbortSignal,
  ): Promise<BrowserImageSessionState> {
    try {
      await abortable(page.bringToFront(), signal);
      const state = (
        await inspectGenerationPageState(
          page,
          this.options.selectorPack,
          new Set(),
          undefined,
          true,
          normalizedHttpOrigin(this.options.startUrl),
        )
      ).state;
      if (
        state.status === "login_required" ||
        state.status === "verification_required"
      ) {
        return { status: state.status };
      }
      return { status: "ready" };
    } catch (error) {
      if (signal?.aborted === true) {
        throw abortedProblem();
      }
      throw asPageProblem(error);
    }
  }

  private async loadStartPage(page: Page, signal?: AbortSignal): Promise<void> {
    await abortable(
      page.goto(this.options.startUrl, {
        timeout: this.timeoutMs,
        waitUntil: "domcontentloaded",
      }),
      signal,
    );
    if (
      normalizedHttpOrigin(page.url()) !==
      normalizedHttpOrigin(this.options.startUrl)
    ) {
      throw new BrowserImageGeneratorProblem("browser.page_unavailable", false);
    }
  }

  private resolveReferenceUploads(
    capabilities: readonly BrowserImageReferenceUploadCapability[],
  ): ReferenceUploadFilePayload[] {
    const payloads: ReferenceUploadFilePayload[] = [];
    const seen = new Set<string>();
    try {
      for (const capability of capabilities) {
        if (
          capability.adapterVersion !== "jimeng-browser/v1" ||
          !/^reference_cap_[0-9a-f-]{36}$/u.test(capability.token) ||
          seen.has(capability.token)
        ) {
          throw referenceProblem();
        }
        seen.add(capability.token);
        const lease = this.referenceUploads.get(capability.token);
        if (lease === undefined) {
          throw referenceProblem();
        }
        payloads.push({
          name: lease.fileName,
          mimeType: lease.mediaType,
          buffer: Buffer.from(lease.buffer),
        });
      }
      return payloads;
    } catch (error) {
      clearReferencePayloads(payloads);
      throw error;
    }
  }

  private async ensureStagingRootIdentity(): Promise<DirectoryIdentity> {
    if (this.stagingRootIdentity === null) {
      this.canonicalStagingRoot = await ensureDedicatedStagingRoot(
        this.options,
      );
      this.stagingRootIdentity = await inspectDirectoryIdentity(
        this.canonicalStagingRoot,
      );
    } else {
      await assertDirectoryIdentity(this.stagingRootIdentity);
    }
    return this.stagingRootIdentity;
  }

  private async waitForGenerationState(
    page: Page,
    previousSubmissionIds: ReadonlySet<string>,
    expectedSubmissionId?: string,
    signal?: AbortSignal,
  ): Promise<GenerationPageObservation> {
    const deadline = Date.now() + this.timeoutMs;
    let pendingNewSubmissionKey: string | null = null;
    let pendingNewSubmissionObservedAt = 0;
    while (Date.now() <= deadline) {
      throwIfBrowserAborted(signal);
      const observation = await inspectGenerationPageState(
        page,
        this.options.selectorPack,
        previousSubmissionIds,
        expectedSubmissionId,
        true,
        normalizedHttpOrigin(this.options.startUrl),
      );
      const newSubmissionIds =
        expectedSubmissionId === undefined
          ? [...observation.allSubmissionIds]
              .filter(
                (submissionId) => !previousSubmissionIds.has(submissionId),
              )
              .sort()
          : [];
      const hasNewSubmission = newSubmissionIds.length > 0;
      const newSubmissionKey = newSubmissionIds.join("\u0000");
      if (hasNewSubmission && newSubmissionKey !== pendingNewSubmissionKey) {
        pendingNewSubmissionKey = newSubmissionKey;
        pendingNewSubmissionObservedAt = Date.now();
      } else if (!hasNewSubmission) {
        pendingNewSubmissionKey = null;
        pendingNewSubmissionObservedAt = 0;
      }
      const hasStableNewSubmission =
        hasNewSubmission &&
        Date.now() - pendingNewSubmissionObservedAt >= newWorkspaceStabilityMs;
      const isTransientEmptyWorkspace =
        observation.state.status === "ready" &&
        hasNewSubmission &&
        (await submittedWorkspaceShowsEmptyCreationEditor(
          page,
          this.options.selectorPack,
        ));
      if (
        observation.state.status !== "ready" ||
        (hasStableNewSubmission && !isTransientEmptyWorkspace)
      ) {
        return observation;
      }
      await abortable(page.waitForTimeout(this.pollIntervalMs), signal);
    }
    throw new BrowserImageGeneratorProblem("browser.generation_failed", true, {
      recoveryStage: await classifyWorkspaceRecoveryStage(
        page,
        expectedSubmissionId,
        this.options.selectorPack,
        normalizedHttpOrigin(this.options.startUrl),
      ),
    });
  }

  private async closeBrowserForAbort(): Promise<void> {
    this.lifecycleEpoch += 1;
    this.lifecycleAbortController.abort();
    const context = this.context;
    this.context = null;
    this.page = null;
    if (context === null) {
      await this.browserClosingPromise?.catch(() => undefined);
      return;
    }
    const operation = context.close().catch(() => undefined);
    this.browserClosingPromise = operation;
    try {
      await operation;
    } finally {
      if (this.browserClosingPromise === operation) {
        this.browserClosingPromise = null;
      }
    }
  }
}

async function inspectTrustedChromeExecutable(
  configuredPath: string,
): Promise<TrustedChromeExecutable> {
  if (!isAbsolute(configuredPath)) {
    throw chromeUnavailableProblem();
  }
  try {
    const metadata = await lstat(configuredPath, { bigint: true });
    if (
      metadata.isSymbolicLink() ||
      !metadata.isFile() ||
      (metadata.mode & 0o111n) === 0n
    ) {
      throw chromeUnavailableProblem();
    }
    return {
      configuredPath: resolve(configuredPath),
      canonicalPath: await realpath(configuredPath),
      device: metadata.dev,
      inode: metadata.ino,
      size: metadata.size,
      modifiedAtNanoseconds: metadata.mtimeNs,
    };
  } catch (error) {
    if (error instanceof BrowserImageGeneratorProblem) {
      throw error;
    }
    throw chromeUnavailableProblem(error);
  }
}

async function assertTrustedChromeExecutable(
  executable: TrustedChromeExecutable,
): Promise<void> {
  try {
    const metadata = await lstat(executable.configuredPath, { bigint: true });
    if (
      metadata.isSymbolicLink() ||
      !metadata.isFile() ||
      metadata.dev !== executable.device ||
      metadata.ino !== executable.inode ||
      metadata.size !== executable.size ||
      metadata.mtimeNs !== executable.modifiedAtNanoseconds ||
      (await realpath(executable.configuredPath)) !== executable.canonicalPath
    ) {
      throw chromeUnavailableProblem();
    }
  } catch (error) {
    if (error instanceof BrowserImageGeneratorProblem) {
      throw error;
    }
    throw chromeUnavailableProblem(error);
  }
}

async function ensureDedicatedProfile(
  options: InternalJimengBrowserAutomationOptions,
): Promise<PreparedProfile> {
  if (
    !isAbsolute(options.profileRoot) ||
    !isAbsolute(options.profileDirectory) ||
    !isAbsolute(options.chromeExecutablePath)
  ) {
    throw profileProblem();
  }
  const root = await ensureProfileRoot(options);
  const profileRoot = root.configuredPath;
  const profileDirectory = resolve(options.profileDirectory);
  const childPath = relative(profileRoot, profileDirectory);
  if (
    childPath.length === 0 ||
    childPath === ".." ||
    childPath.startsWith(`..${sep}`) ||
    isAbsolute(childPath) ||
    dirname(profileDirectory) !== profileRoot
  ) {
    throw profileProblem();
  }
  let createdProfileDirectory = false;
  try {
    await mkdir(profileDirectory, { mode: 0o700 });
    createdProfileDirectory = true;
  } catch (error) {
    if (!isFileExistsProblem(error)) {
      throw profileProblem(error);
    }
  }
  const directory = await inspectDirectoryIdentity(profileDirectory);
  if (!directory.canonicalPath.startsWith(`${root.canonicalPath}${sep}`)) {
    throw profileProblem();
  }
  await ensureProfileMarker(directory, createdProfileDirectory);
  const prepared = { root, directory };
  await assertPreparedProfile(prepared);
  return prepared;
}

async function ensureDedicatedStagingRoot(
  options: InternalJimengBrowserAutomationOptions,
): Promise<string> {
  const stagingRoot = await ensureDedicatedSiblingRoot(
    options,
    options.stagingRoot,
  );
  await cleanupAbandonedCandidateStages(stagingRoot);
  return stagingRoot;
}

async function cleanupAbandonedCandidateStages(
  stagingRoot: string,
): Promise<void> {
  const identity = await inspectDirectoryIdentity(stagingRoot);
  const entries = await readdir(identity.canonicalPath, {
    withFileTypes: true,
  });
  for (const entry of entries) {
    if (!/^image_stage_[0-9a-f-]{36}\.(?:png|jpg)$/u.test(entry.name)) {
      continue;
    }
    const path = join(identity.canonicalPath, entry.name);
    const metadata = await lstat(path, { bigint: true }).catch(() => null);
    if (
      metadata === null ||
      (!metadata.isSymbolicLink() &&
        (!metadata.isFile() || metadata.nlink !== 1n))
    ) {
      continue;
    }
    await unlink(path).catch((error: unknown) => {
      if (!isMissingPathProblem(error)) {
        throw profileProblem(error);
      }
    });
  }
  await assertDirectoryIdentity(identity);
}

async function ensureDedicatedSiblingRoot(
  options: InternalJimengBrowserAutomationOptions,
  requestedRoot: string,
): Promise<string> {
  if (!isAbsolute(requestedRoot)) {
    throw profileProblem();
  }
  const profileRootIdentity = await ensureProfileRoot(options);
  const profileRoot = profileRootIdentity.configuredPath;
  const siblingRoot = resolve(requestedRoot);
  const childPath = relative(profileRoot, siblingRoot);
  if (
    childPath.length === 0 ||
    childPath === ".." ||
    childPath.startsWith(`..${sep}`) ||
    isAbsolute(childPath) ||
    dirname(siblingRoot) !== profileRoot
  ) {
    throw profileProblem();
  }
  try {
    await mkdir(siblingRoot, { mode: 0o700 });
  } catch (error) {
    if (!isFileExistsProblem(error)) {
      throw profileProblem(error);
    }
  }
  const identity = await inspectDirectoryIdentity(siblingRoot);
  if (
    !identity.canonicalPath.startsWith(
      `${profileRootIdentity.canonicalPath}${sep}`,
    )
  ) {
    throw profileProblem();
  }
  await assertDirectoryIdentity(profileRootIdentity);
  await assertDirectoryIdentity(identity);
  return identity.canonicalPath;
}

async function ensureProfileMarker(
  profileDirectory: DirectoryIdentity,
  createMarker: boolean,
): Promise<void> {
  const markerPath = resolve(profileDirectory.canonicalPath, profileMarkerName);
  if (createMarker) {
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    try {
      handle = await open(
        markerPath,
        constants.O_CREAT |
          constants.O_EXCL |
          constants.O_WRONLY |
          constants.O_NOFOLLOW,
        0o600,
      );
      const opened = await handle.stat({ bigint: true });
      if (!opened.isFile() || opened.nlink !== 1n) {
        throw profileProblem();
      }
      await handle.writeFile(`${JSON.stringify(profileMarker)}\n`, "utf8");
      await handle.sync();
      const written = await handle.stat({ bigint: true });
      if (
        !written.isFile() ||
        written.nlink !== 1n ||
        written.dev !== opened.dev ||
        written.ino !== opened.ino ||
        written.size > BigInt(maximumProfileMarkerBytes)
      ) {
        throw profileProblem();
      }
      await handle.close();
      handle = null;
      await assertDirectoryIdentity(profileDirectory);
      await syncDirectory(profileDirectory.canonicalPath);
    } catch (error) {
      await handle?.close();
      throw profileProblem(error);
    }
  }
  let existing: unknown;
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(
      markerPath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const opened = await handle.stat({ bigint: true });
    if (
      !opened.isFile() ||
      opened.nlink !== 1n ||
      opened.size < 1n ||
      opened.size > BigInt(maximumProfileMarkerBytes)
    ) {
      throw profileProblem();
    }
    const contents = await handle.readFile("utf8");
    const afterRead = await handle.stat({ bigint: true });
    if (
      !sameOpenedFile(opened, afterRead) ||
      Buffer.byteLength(contents, "utf8") !== Number(opened.size)
    ) {
      throw profileProblem();
    }
    const pathMetadata = await lstat(markerPath, { bigint: true });
    if (
      pathMetadata.isSymbolicLink() ||
      !sameOpenedFile(opened, pathMetadata)
    ) {
      throw profileProblem();
    }
    existing = JSON.parse(contents) as unknown;
  } catch (error) {
    await handle?.close().catch(() => undefined);
    throw profileProblem(error);
  } finally {
    await handle?.close().catch(() => undefined);
  }
  if (
    !isRecord(existing) ||
    existing.adapterVersion !== profileMarker.adapterVersion ||
    existing.profileKind !== profileMarker.profileKind ||
    Object.keys(existing).length !== 2
  ) {
    throw profileProblem();
  }
  await assertDirectoryIdentity(profileDirectory);
}

async function ensureProfileRoot(
  options: InternalJimengBrowserAutomationOptions,
): Promise<DirectoryIdentity> {
  if (!isAbsolute(options.profileRoot)) {
    throw profileProblem();
  }
  const profileRoot = resolve(options.profileRoot);
  if (options.allowProfileRootCreation) {
    try {
      await mkdir(profileRoot, { mode: 0o700 });
    } catch (error) {
      if (!isFileExistsProblem(error)) {
        throw profileProblem(error);
      }
    }
  }
  return inspectDirectoryIdentity(profileRoot);
}

async function inspectDirectoryIdentity(
  path: string,
): Promise<DirectoryIdentity> {
  try {
    const metadata = await lstat(path, { bigint: true });
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw profileProblem();
    }
    return {
      configuredPath: resolve(path),
      canonicalPath: await realpath(path),
      device: metadata.dev,
      inode: metadata.ino,
    };
  } catch (error) {
    if (error instanceof BrowserImageGeneratorProblem) {
      throw error;
    }
    throw profileProblem(error);
  }
}

async function assertDirectoryIdentity(
  identity: DirectoryIdentity,
): Promise<void> {
  try {
    const metadata = await lstat(identity.configuredPath, { bigint: true });
    if (
      metadata.isSymbolicLink() ||
      !metadata.isDirectory() ||
      metadata.dev !== identity.device ||
      metadata.ino !== identity.inode ||
      (await realpath(identity.configuredPath)) !== identity.canonicalPath
    ) {
      throw profileProblem();
    }
  } catch (error) {
    if (error instanceof BrowserImageGeneratorProblem) {
      throw error;
    }
    throw profileProblem(error);
  }
}

async function assertPreparedProfile(profile: PreparedProfile): Promise<void> {
  await assertDirectoryIdentity(profile.root);
  await assertDirectoryIdentity(profile.directory);
  if (
    !profile.directory.canonicalPath.startsWith(
      `${profile.root.canonicalPath}${sep}`,
    )
  ) {
    throw profileProblem();
  }
}

function sameOpenedFile(
  left: {
    dev: bigint;
    ino: bigint;
    nlink: bigint;
    size: bigint;
    mtimeNs: bigint;
    ctimeNs: bigint;
  },
  right: {
    dev: bigint;
    ino: bigint;
    nlink: bigint;
    size: bigint;
    mtimeNs: bigint;
    ctimeNs: bigint;
  },
): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.nlink === right.nlink &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs
  );
}

async function configureGeneration(
  page: Page,
  request: JimengBrowserAutomationGenerationRequest,
  authorizedReferenceFiles: readonly ReferenceUploadFilePayload[],
  selectors: JimengBrowserSelectorPack,
  timeoutMs: number,
): Promise<void> {
  try {
    if (selectors.interactionMode === "current-toolbar") {
      await dismissNonAuthenticationToolbarDialog(page);
      await selectCurrentToolbarModel(
        page,
        request.model,
        selectors,
        timeoutMs,
      );
      await dismissNonAuthenticationToolbarDialog(page);
      await page
        .locator(selectors.controls.quality)
        .click({ timeout: timeoutMs });
      await selectCurrentToolbarSetting(page, request.sourceRatio, timeoutMs);
      await selectCurrentToolbarSetting(page, "高清 2K", timeoutMs);
      await selectCurrentToolbarSetting(
        page,
        String(request.requestedCandidates),
        timeoutMs,
      );
      await dismissCurrentToolbarSettingsPopover(page);
      await page
        .locator(selectors.controls.prompt)
        .fill(request.prompt, { timeout: timeoutMs });
      if (authorizedReferenceFiles.length > 0) {
        await page
          .locator(selectors.controls.references)
          .setInputFiles([...authorizedReferenceFiles], { timeout: timeoutMs });
      }
      return;
    }
    await page.locator(selectors.controls.model).selectOption(request.model, {
      timeout: timeoutMs,
    });
    await page
      .locator(selectors.controls.quality)
      .selectOption(request.quality, {
        timeout: timeoutMs,
      });
    await page
      .locator(selectors.controls.sourceRatio)
      .selectOption(request.sourceRatio, {
        timeout: timeoutMs,
      });
    await page.locator(selectors.controls.prompt).fill(request.prompt, {
      timeout: timeoutMs,
    });
    await page.locator(selectors.controls.negativePrompt).fill("", {
      timeout: timeoutMs,
    });
    await page
      .locator(selectors.controls.references)
      .setInputFiles([...authorizedReferenceFiles], { timeout: timeoutMs });
  } finally {
    clearReferencePayloads(authorizedReferenceFiles);
  }
}

/**
 * JiMeng may present a dismissible product-promotion dialog over the toolbar.
 * The session has already been checked for login and verification before this
 * point, so Escape is limited to a visible dialog that is not an authentication
 * handoff. It never reaches the paid submission control.
 */
async function dismissNonAuthenticationToolbarDialog(
  page: Page,
): Promise<void> {
  const dialogs = page.getByRole("dialog");
  const count = await dialogs.count();
  for (let index = 0; index < count; index += 1) {
    const dialog = dialogs.nth(index);
    if (!(await dialog.isVisible().catch(() => false))) {
      continue;
    }
    const text = await dialog.innerText().catch(() => "");
    if (requiresHumanAuthentication(text)) {
      continue;
    }
    await page.keyboard.press("Escape");
    return;
  }
}

async function hasVisibleAuthenticationDialog(page: Page): Promise<boolean> {
  const dialogs = page.getByRole("dialog");
  const count = await dialogs.count();
  for (let index = 0; index < count; index += 1) {
    const dialog = dialogs.nth(index);
    if (
      (await dialog.isVisible().catch(() => false)) &&
      requiresHumanAuthentication(await dialog.innerText().catch(() => ""))
    ) {
      return true;
    }
  }
  return false;
}

function requiresHumanAuthentication(text: string): boolean {
  return /登录|验证|captcha|security/i.test(text);
}

async function selectCurrentToolbarModel(
  page: Page,
  model: JimengBrowserAutomationGenerationRequest["model"],
  selectors: JimengBrowserSelectorPack,
  timeoutMs: number,
): Promise<void> {
  const requestedLabel =
    model === "jimeng-5.0-lite"
      ? "图片 5.0 Lite"
      : `图片 ${model.slice("jimeng-".length)}`;
  const control = page.locator(selectors.controls.model).first();
  if ((await control.innerText()).trim().startsWith(requestedLabel)) {
    return;
  }
  await control.click({ timeout: timeoutMs });
  const option = page.getByRole("option", { name: requestedLabel });
  await option.waitFor({ state: "attached", timeout: timeoutMs });
  // Current JiMeng can place the menu below the home feed in the pointer
  // stacking order. Dispatching the verified option's ordinary click event
  // changes only the requested model and avoids treating that visual layer as
  // a failed configuration or a paid submission.
  await option.dispatchEvent("click");
}

async function selectCurrentToolbarSetting(
  page: Page,
  label: string,
  timeoutMs: number,
): Promise<void> {
  await dismissNonAuthenticationToolbarDialog(page);
  const tooltips = page.getByRole("tooltip");
  const tooltipCount = await tooltips.count();
  for (let index = 0; index < tooltipCount; index += 1) {
    const tooltip = tooltips.nth(index);
    if (!(await tooltip.isVisible().catch(() => false))) {
      continue;
    }
    const option = tooltip.getByText(label, { exact: true });
    if ((await option.count()) === 1) {
      await option.click({ timeout: timeoutMs });
      return;
    }
  }
  await page
    .getByRole("radio", { name: label, exact: true })
    .click({ timeout: timeoutMs });
}

async function dismissCurrentToolbarSettingsPopover(page: Page): Promise<void> {
  if (await hasVisibleAuthenticationDialog(page)) {
    return;
  }
  const tooltips = page.getByRole("tooltip");
  const count = await tooltips.count();
  for (let index = 0; index < count; index += 1) {
    if (
      await tooltips
        .nth(index)
        .isVisible()
        .catch(() => false)
    ) {
      await page.keyboard.press("Escape");
      return;
    }
  }
}

async function inspectConfigurationInterruption(
  page: Page,
  selectors: JimengBrowserSelectorPack,
  timeoutMs: number,
  authenticationSettleMs: number,
  configurationError: unknown,
): Promise<"login_required" | "verification_required"> {
  try {
    const session = await inspectSessionPageStateWhenRendered(
      page,
      selectors,
      timeoutMs,
      authenticationSettleMs,
    );
    if (
      session.status === "login_required" ||
      session.status === "verification_required"
    ) {
      return session.status;
    }
  } catch (inspectionError) {
    throw asPageProblem(inspectionError);
  }
  throw asPageProblem(configurationError);
}

function clearReferencePayloads(
  payloads: readonly ReferenceUploadFilePayload[],
): void {
  for (const payload of payloads) {
    payload.buffer.fill(0);
  }
}

async function inspectSessionPageState(
  page: Page,
  selectors: JimengBrowserSelectorPack,
): Promise<BrowserImageSessionState> {
  const verification = await inspectSubmissionElements(
    page.locator(selectors.states.verificationRequired),
    selectors,
    true,
  );
  if (verification.hasUnboundElement) {
    return { status: "verification_required" };
  }
  if ((await page.locator(selectors.states.loginRequired).count()) > 0) {
    return { status: "login_required" };
  }
  if ((await page.locator(selectors.states.ready).count()) > 0) {
    return { status: "ready" };
  }
  const completed = await inspectSubmissionElements(
    page.locator(selectors.states.completed),
    selectors,
    false,
  );
  if (verification.ids.length > 0 || completed.ids.length > 0) {
    return { status: "ready" };
  }
  throw new BrowserImageGeneratorProblem("browser.page_unavailable", true);
}

async function inspectSessionPageStateWhenRendered(
  page: Page,
  selectors: JimengBrowserSelectorPack,
  timeoutMs: number,
  authenticationSettleMs: number,
): Promise<BrowserImageSessionState> {
  const anyRecognizedState = page
    .locator(selectors.states.verificationRequired)
    .or(page.locator(selectors.states.loginRequired))
    .or(page.locator(selectors.states.ready))
    .or(page.locator(selectors.states.completed));
  await anyRecognizedState
    .first()
    .waitFor({ state: "attached", timeout: timeoutMs });
  const initialState = await inspectSessionPageState(page, selectors);
  if (initialState.status !== "ready" || authenticationSettleMs === 0) {
    return initialState;
  }
  const takeoverState = page
    .locator(selectors.states.verificationRequired)
    .or(page.locator(selectors.states.loginRequired));
  try {
    await takeoverState.first().waitFor({
      state: "attached",
      timeout: Math.min(authenticationSettleMs, timeoutMs),
    });
  } catch (error) {
    if (error instanceof errors.TimeoutError) {
      return inspectSessionPageState(page, selectors);
    }
    throw error;
  }
  return inspectSessionPageState(page, selectors);
}

async function inspectGenerationPageState(
  page: Page,
  selectors: JimengBrowserSelectorPack,
  excludedSubmissionIds: ReadonlySet<string>,
  expectedSubmissionId?: string,
  allowTransient = false,
  workspaceOrigin?: string,
): Promise<GenerationPageObservation> {
  let verification: Awaited<ReturnType<typeof inspectSubmissionElements>>;
  let completed: Awaited<ReturnType<typeof inspectSubmissionElements>>;
  let loginRequiredCount: number;
  let readyCount: number;
  let workspaceCompletedMarkerCount = 0;
  let workspaceProviderBusyCount = 0;
  const workspaceSubmissionId = currentWorkspaceSubmissionId(
    page.url(),
    selectors,
    workspaceOrigin,
  );
  try {
    const documentStartedAt = await documentTimeOrigin(page);
    [
      verification,
      completed,
      loginRequiredCount,
      readyCount,
      workspaceCompletedMarkerCount,
      workspaceProviderBusyCount,
    ] = await Promise.all([
      inspectSubmissionElements(
        page.locator(selectors.states.verificationRequired),
        selectors,
        true,
      ),
      inspectSubmissionElements(
        page.locator(selectors.states.completed),
        selectors,
        false,
      ),
      page.locator(selectors.states.loginRequired).count(),
      page.locator(selectors.states.ready).count(),
      workspaceSubmissionId === null || selectors.workspaceResult === undefined
        ? Promise.resolve(0)
        : page.locator(selectors.workspaceResult.completedMarker).count(),
      workspaceSubmissionId === null ||
      selectors.workspaceResult?.providerBusyMarker === undefined
        ? Promise.resolve(0)
        : page.locator(selectors.workspaceResult.providerBusyMarker).count(),
    ]);
    if ((await documentTimeOrigin(page)) !== documentStartedAt) {
      if (allowTransient) {
        return {
          state: { status: "ready" },
          allSubmissionIds: new Set(),
          hasUnboundVerification: false,
        };
      }
      throw new BrowserImageGeneratorProblem("browser.page_unavailable", true);
    }
  } catch (error) {
    if (
      allowTransient &&
      !page.isClosed() &&
      !(error instanceof BrowserImageGeneratorProblem)
    ) {
      return {
        state: { status: "ready" },
        allSubmissionIds: new Set(),
        hasUnboundVerification: false,
      };
    }
    throw error;
  }
  const allSubmissionIds = new Set([...verification.ids, ...completed.ids]);
  if (workspaceSubmissionId !== null) {
    allSubmissionIds.add(workspaceSubmissionId);
  }
  const observationContext = {
    allSubmissionIds,
    hasUnboundVerification: verification.hasUnboundElement,
  };
  const selectId = (ids: readonly string[]): string | undefined =>
    expectedSubmissionId === undefined
      ? ids.find((id) => !excludedSubmissionIds.has(id))
      : ids.find((id) => id === expectedSubmissionId);
  if (loginRequiredCount > 0) {
    return { state: { status: "login_required" }, ...observationContext };
  }
  const verificationId = selectId(verification.ids);
  if (verificationId !== undefined) {
    return {
      state: { status: "verification_required", submissionId: verificationId },
      ...observationContext,
    };
  }
  if (verification.hasUnboundElement) {
    return {
      state: { status: "verification_required" },
      ...observationContext,
    };
  }
  const completedId = selectId(completed.ids);
  const workspaceIsSelected =
    workspaceSubmissionId !== null &&
    (expectedSubmissionId === undefined
      ? !excludedSubmissionIds.has(workspaceSubmissionId)
      : workspaceSubmissionId === expectedSubmissionId);
  if (
    workspaceIsSelected &&
    (workspaceCompletedMarkerCount > 0 || workspaceProviderBusyCount > 0)
  ) {
    const completedWorkspace = await workspaceCompletedCandidateItemsSnapshot(
      page,
      workspaceSubmissionId,
      selectors,
      workspaceOrigin ?? normalizedHttpOrigin(page.url()),
    );
    if (completedWorkspace !== null) {
      return {
        state: { status: "completed", submissionId: workspaceSubmissionId },
        ...observationContext,
      };
    }
  }
  if (completedId !== undefined) {
    return {
      state: { status: "completed", submissionId: completedId },
      ...observationContext,
    };
  }
  if (readyCount > 0 || allSubmissionIds.size > 0) {
    return { state: { status: "ready" }, ...observationContext };
  }
  if (allowTransient) {
    return { state: { status: "ready" }, ...observationContext };
  }
  throw new BrowserImageGeneratorProblem("browser.page_unavailable", true);
}

async function documentTimeOrigin(page: Page): Promise<number> {
  const value = await page.evaluate(() => performance.timeOrigin);
  if (!Number.isFinite(value)) {
    throw new BrowserImageGeneratorProblem("browser.page_unavailable", true);
  }
  return value;
}

async function inspectSubmissionElements(
  locator: ReturnType<Page["locator"]>,
  selectors: JimengBrowserSelectorPack,
  allowUnbound: boolean,
): Promise<{ ids: string[]; hasUnboundElement: boolean }> {
  const ids: string[] = [];
  let hasUnboundElement = false;
  const count = await locator.count();
  for (let index = 0; index < count; index += 1) {
    const value = await locator
      .nth(index)
      .getAttribute(selectors.submissionIdAttribute);
    if (value === null) {
      if (!allowUnbound) {
        throw invalidPageState();
      }
      hasUnboundElement = true;
      continue;
    }
    const id = assertSubmissionId(value);
    // One JiMeng workspace task can render one result card per candidate.
    // Each card carries the same opaque task attribute; it is not evidence of
    // multiple submissions. Preserve conflicts between distinct IDs while
    // reducing one task's repeated cards to its single portable identity.
    if (!ids.includes(id)) {
      ids.push(id);
    }
  }
  return { ids, hasUnboundElement };
}

async function requiredSubmissionId(
  locator: ReturnType<Page["locator"]>,
  selectors: JimengBrowserSelectorPack,
): Promise<string> {
  const value = await locator
    .first()
    .getAttribute(selectors.submissionIdAttribute);
  if (value === null) {
    throw invalidPageState();
  }
  return assertSubmissionId(value);
}

function assertSubmissionId(value: string): string {
  if (/^submission_[A-Za-z0-9_-]{1,128}$/u.test(value)) {
    return value;
  }
  const bytes = Buffer.from(value, "utf8");
  if (
    bytes.byteLength < 1 ||
    bytes.byteLength > maximumProviderSubmissionIdBytes ||
    bytes.toString("utf8") !== value ||
    /[\u0000-\u001F\u007F]/u.test(value)
  ) {
    throw invalidPageState();
  }
  // A SHA-256 digest has a fixed, schema-safe length.  Unlike base64url, it
  // cannot overflow the portable submission-id limit for otherwise valid
  // native IDs, and it remains stable when the same browser task is observed
  // again during recovery.
  const portableId = `submission_raw_${createHash("sha256")
    .update(bytes)
    .digest("hex")}`;
  if (!/^submission_[A-Za-z0-9_-]{1,128}$/u.test(portableId)) {
    throw invalidPageState();
  }
  return portableId;
}

function currentWorkspaceSubmissionId(
  pageUrl: string,
  selectors: JimengBrowserSelectorPack,
  expectedOrigin?: string,
): string | null {
  const workspace = selectors.workspaceResult;
  if (workspace === undefined) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch (error) {
    throw invalidPageState(error);
  }
  if (
    (expectedOrigin !== undefined && url.origin !== expectedOrigin) ||
    !url.pathname.startsWith(workspace.pathPrefix)
  ) {
    return null;
  }
  const values = url.searchParams.getAll(workspace.idParameter);
  if (values.length === 0) {
    return null;
  }
  if (values.length !== 1) {
    throw invalidPageState();
  }
  return assertSubmissionId(values[0]!);
}

async function submittedWorkspaceShowsEmptyCreationEditor(
  page: Page,
  selectors: JimengBrowserSelectorPack,
): Promise<boolean> {
  const emptyCreationMarker = selectors.workspaceResult?.emptyCreationMarker;
  return (
    emptyCreationMarker !== undefined &&
    (await page.locator(emptyCreationMarker).count()) > 0
  );
}

/**
 * Re-enter a submitted current-workspace task only when a recent-task link's
 * provider-owned workspace value hashes to its already-persisted checkpoint.
 * The raw value stays inside the browser adapter and never reaches Project
 * storage, diagnostics, or its callers.
 */
async function navigateToMatchingWorkspace(
  page: Page,
  profileDirectory: string,
  expectedSubmissionId: string,
  selectors: JimengBrowserSelectorPack,
  workspaceOrigin: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<boolean> {
  const workspace = selectors.workspaceResult;
  if (workspace === undefined) {
    return false;
  }
  let pageOrigin: string;
  try {
    pageOrigin = normalizedHttpOrigin(page.url());
  } catch {
    return false;
  }
  if (pageOrigin !== workspaceOrigin) {
    return false;
  }
  const links = page.locator(workspace.recoveryLink);
  const count = await links.count();
  if (count > maximumWorkspaceRecoveryLinks) {
    return false;
  }
  const pageLinks: Array<{ href: string; index: number }> = [];
  for (let index = 0; index < count; index += 1) {
    const href = await links.nth(index).getAttribute("href");
    if (href === null || href.length === 0) {
      continue;
    }
    pageLinks.push({ href, index });
  }
  const pageMatch = matchingWorkspaceHref(
    pageLinks.map(({ href }) => href),
    page.url(),
    expectedSubmissionId,
    selectors,
    workspaceOrigin,
  );
  if (pageMatch === undefined) {
    return false;
  }
  const historyHrefs =
    pageMatch === null
      ? await readDedicatedBrowserWorkspaceHistory(
          profileDirectory,
          workspaceOrigin,
          workspace.pathPrefix,
          signal,
        )
      : [];
  const historyMatch =
    pageMatch === null
      ? matchingWorkspaceHref(
          historyHrefs,
          page.url(),
          expectedSubmissionId,
          selectors,
          workspaceOrigin,
        )
      : null;
  const matchingHref = pageMatch ?? historyMatch;
  if (matchingHref === null || matchingHref === undefined) return false;
  let matchingPageLinkIndex: number | undefined;
  if (pageMatch !== null) {
    for (const pageLink of pageLinks) {
      let absoluteHref: string;
      try {
        absoluteHref = new URL(pageLink.href, page.url()).href;
      } catch {
        continue;
      }
      if (
        absoluteHref === pageMatch &&
        (await links.nth(pageLink.index).isVisible())
      ) {
        matchingPageLinkIndex = pageLink.index;
        break;
      }
    }
  }
  if (matchingPageLinkIndex === undefined) {
    await abortable(
      page.goto(matchingHref, {
        timeout: timeoutMs,
        waitUntil: "domcontentloaded",
      }),
      signal,
    );
  } else {
    await abortable(
      links.nth(matchingPageLinkIndex).click({ timeout: timeoutMs }),
      signal,
    );
  }
  const navigationDeadline = Date.now() + Math.min(timeoutMs, 2_000);
  while (Date.now() <= navigationDeadline) {
    if (
      currentWorkspaceSubmissionId(page.url(), selectors, workspaceOrigin) ===
      expectedSubmissionId
    ) {
      return true;
    }
    await abortable(
      page.waitForTimeout(
        Math.max(1, Math.min(50, navigationDeadline - Date.now())),
      ),
      signal,
    );
  }
  return false;
}

async function navigateToUniqueRecentCompletedWorkspaceMatchingPrompt(
  page: Page,
  expectedPrompt: string,
  selectors: JimengBrowserSelectorPack,
  workspaceOrigin: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<
  | { submissionId: string | null }
  | "login_required"
  | "verification_required"
> {
  const workspace = selectors.workspaceResult;
  if (workspace === undefined) return { submissionId: null };
  let pageOrigin: string;
  try {
    pageOrigin = normalizedHttpOrigin(page.url());
  } catch {
    return { submissionId: null };
  }
  if (pageOrigin !== workspaceOrigin) return { submissionId: null };

  const currentMatch = await currentCompletedWorkspaceMatchingPrompt(
    page,
    expectedPrompt,
    selectors,
    workspaceOrigin,
  );
  const currentMatchUrl = currentMatch === null ? null : page.url();
  const matches = new Set<string>();
  if (currentMatch !== null) matches.add(currentMatch);
  const deadline = Date.now() + Math.min(timeoutMs, 30_000);
  if (workspace.recoveryEntry === undefined) return { submissionId: null };
  const initialEntries = page.locator(workspace.recoveryEntry);
  const entryCount = await initialEntries.count();
  if (
    entryCount > maximumWorkspaceRecoveryLinks ||
    entryCount > maximumWorkspacePromptRecoveryLinks
  ) {
    return { submissionId: null };
  }
  const matchingEntryIndexes = new Map<string, number>();
  for (let index = 0; index < entryCount; index += 1) {
    throwIfBrowserAborted(signal);
    if (Date.now() >= deadline) return { submissionId: null };
    const entries = page.locator(workspace.recoveryEntry);
    if ((await entries.count()) !== entryCount) {
      return { submissionId: null };
    }
    const entry = entries.nth(index);
    if (!(await entry.isVisible().catch(() => false))) continue;
    try {
      await abortable(
        entry.click({
          timeout: Math.max(1, Math.min(2_000, deadline - Date.now())),
        }),
        signal,
      );
    } catch {
      continue;
    }
    const session = await inspectSessionPageState(page, selectors).catch(
      () => null,
    );
    if (session?.status === "login_required") return "login_required";
    if (session?.status === "verification_required") {
      return "verification_required";
    }
    const settleDeadline = Math.min(deadline, Date.now() + 500);
    while (Date.now() <= settleDeadline) {
      const match = await currentCompletedWorkspaceMatchingPrompt(
        page,
        expectedPrompt,
        selectors,
        workspaceOrigin,
      );
      if (match !== null) {
        matches.add(match);
        matchingEntryIndexes.set(match, index);
        break;
      }
      await abortable(
        page.waitForTimeout(
          Math.max(1, Math.min(50, settleDeadline - Date.now())),
        ),
        signal,
      );
    }
  }
  if (matches.size !== 1) return { submissionId: null };
  const [uniqueMatch] = matches;
  if (uniqueMatch === undefined) return { submissionId: null };
  if (
    currentWorkspaceSubmissionId(page.url(), selectors, workspaceOrigin) ===
    uniqueMatch
  ) {
    return { submissionId: uniqueMatch };
  }
  const matchingIndex = matchingEntryIndexes.get(uniqueMatch);
  try {
    if (matchingIndex === undefined) {
      if (currentMatch !== uniqueMatch || currentMatchUrl === null) {
        return { submissionId: null };
      }
      await abortable(
        page.goto(currentMatchUrl, {
          timeout: Math.max(1, Math.min(2_000, deadline - Date.now())),
          waitUntil: "domcontentloaded",
        }),
        signal,
      );
    } else {
      const entries = page.locator(workspace.recoveryEntry);
      if ((await entries.count()) !== entryCount) {
        return { submissionId: null };
      }
      await abortable(
        entries.nth(matchingIndex).click({
          timeout: Math.max(1, Math.min(2_000, deadline - Date.now())),
        }),
        signal,
      );
    }
  } catch {
    return { submissionId: null };
  }
  const navigationDeadline = Math.min(deadline, Date.now() + 500);
  while (Date.now() <= navigationDeadline) {
    if (
      currentWorkspaceSubmissionId(page.url(), selectors, workspaceOrigin) ===
      uniqueMatch
    ) {
      return { submissionId: uniqueMatch };
    }
    await abortable(
      page.waitForTimeout(
        Math.max(1, Math.min(50, navigationDeadline - Date.now())),
      ),
      signal,
    );
  }
  return { submissionId: null };
}

async function currentCompletedWorkspaceMatchingPrompt(
  page: Page,
  expectedPrompt: string,
  selectors: JimengBrowserSelectorPack,
  workspaceOrigin: string,
): Promise<string | null> {
  const submissionId = currentWorkspaceSubmissionId(
    page.url(),
    selectors,
    workspaceOrigin,
  );
  if (submissionId === null) return null;
  const completed = await workspaceCompletedCandidateItemsSnapshot(
    page,
    submissionId,
    selectors,
    workspaceOrigin,
  );
  if (completed === null || completed.items.length === 0) return null;
  return (await completedWorkspaceContainsPromptEvidence(
    page,
    expectedPrompt,
    selectors,
  ))
    ? submissionId
    : null;
}

async function completedWorkspaceContainsPromptEvidence(
  page: Page,
  expectedPrompt: string,
  selectors: JimengBrowserSelectorPack,
): Promise<boolean> {
  const workspace = selectors.workspaceResult;
  if (workspace?.promptEvidence === undefined) return false;
  const expected = normalizePromptEvidence(expectedPrompt);
  const markers = page.locator(workspace.completedMarker);
  const markerCount = await markers.count();
  for (let markerIndex = markerCount - 1; markerIndex >= 0; markerIndex -= 1) {
    const ancestors = markers.nth(markerIndex).locator("xpath=ancestor::*");
    const ancestorCount = await ancestors.count();
    for (
      let ancestorIndex = 0;
      ancestorIndex <
      Math.min(ancestorCount, maximumWorkspaceCandidateAncestors);
      ancestorIndex += 1
    ) {
      const ancestor = ancestors.nth(ancestorIndex);
      const evidence = ancestor.locator(workspace.promptEvidence);
      const evidenceCount = await evidence.count();
      for (
        let evidenceIndex = 0;
        evidenceIndex < evidenceCount;
        evidenceIndex += 1
      ) {
        if (
          normalizePromptEvidence(
            await evidence.nth(evidenceIndex).innerText(),
          ) === expected
        ) {
          return true;
        }
      }
      if (evidenceCount > 0) return false;
    }
  }
  return false;
}

function normalizePromptEvidence(value: string): string {
  return value.normalize("NFKC").replaceAll(/\s+/gu, "");
}

function matchingWorkspaceHref(
  hrefs: readonly string[],
  baseUrl: string,
  expectedSubmissionId: string,
  selectors: JimengBrowserSelectorPack,
  workspaceOrigin: string,
): string | null | undefined {
  const workspace = selectors.workspaceResult;
  if (workspace === undefined) return null;
  let matchingHref: string | null = null;
  let matchingWorkspaceKey: string | null = null;
  for (const href of hrefs) {
    let candidate: URL;
    let submissionId: string | null;
    try {
      candidate = new URL(href, baseUrl);
      submissionId = currentWorkspaceSubmissionId(
        candidate.href,
        selectors,
        workspaceOrigin,
      );
    } catch {
      continue;
    }
    if (submissionId !== expectedSubmissionId) continue;
    const workspaceValues = candidate.searchParams.getAll(
      workspace.idParameter,
    );
    if (workspaceValues.length !== 1) continue;
    const workspaceKey = `${candidate.pathname}\u0000${workspaceValues[0]}`;
    if (
      matchingWorkspaceKey !== null &&
      matchingWorkspaceKey !== workspaceKey
    ) {
      return undefined;
    }
    if (matchingHref === null) {
      matchingHref = candidate.href;
      matchingWorkspaceKey = workspaceKey;
    }
  }
  return matchingHref;
}

/**
 * The dedicated browser keeps its own navigation history.  When JiMeng's home
 * screen no longer exposes the completed task as a DOM link, use that local
 * browser-only history to re-open only a URL whose opaque workspace value
 * hashes to the portable submitted checkpoint.  Raw provider values never
 * leave this function or enter project storage, diagnostics, or logs.
 */
async function readDedicatedBrowserWorkspaceHistory(
  profileDirectory: string,
  workspaceOrigin: string,
  workspacePathPrefix: string,
  signal?: AbortSignal,
): Promise<readonly string[]> {
  throwIfBrowserAborted(signal);
  const historyUri = `${
    pathToFileURL(join(profileDirectory, "Default", "History")).href
  }?mode=ro&immutable=1`;
  const query = [
    "SELECT url FROM urls",
    `WHERE url LIKE ${sqliteStringLiteral(`${workspaceOrigin}${workspacePathPrefix}%`)}`,
    "ORDER BY last_visit_time DESC",
    `LIMIT ${maximumWorkspaceHistoryEntries};`,
  ].join(" ");
  const output = await readSqliteRows(historyUri, query, signal);
  throwIfBrowserAborted(signal);
  return output.filter(
    (href) =>
      href.length <= maximumWorkspaceHistoryBytes &&
      !/[\u0000-\u001F\u007F]/u.test(href),
  );
}

function sqliteStringLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function readSqliteRows(
  databaseUri: string,
  query: string,
  signal?: AbortSignal,
): Promise<string[]> {
  return new Promise((resolve) => {
    let settled = false;
    let outputBytes = 0;
    let outputExceeded = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const chunks: Buffer[] = [];
    const child = spawn(
      sqliteExecutablePath,
      ["-batch", "-noheader", databaseUri, query],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    const finish = (rows: string[]) => {
      if (settled) return;
      settled = true;
      if (timeout !== undefined) clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
      resolve(rows);
    };
    const abort = () => {
      child.kill();
      finish([]);
    };
    timeout = setTimeout(() => {
      child.kill();
      finish([]);
    }, workspaceHistoryReadTimeoutMs);
    timeout.unref?.();
    signal?.addEventListener("abort", abort, { once: true });
    child.stdout?.on("data", (chunk: Buffer) => {
      outputBytes += chunk.byteLength;
      if (outputBytes > maximumWorkspaceHistoryBytes) {
        outputExceeded = true;
        child.kill();
        return;
      }
      chunks.push(Buffer.from(chunk));
    });
    child.once("error", () => finish([]));
    child.once("close", (code) => {
      if (code !== 0 || outputExceeded) {
        finish([]);
        return;
      }
      finish(
        Buffer.concat(chunks)
          .toString("utf8")
          .split(/\r?\n/u)
          .filter((href) => href.length > 0),
      );
    });
  });
}

function verificationOutcome(
  checkpoint: BrowserImageGenerationCheckpoint,
): BrowserImageGenerationOutcome {
  return {
    status: "verification_required",
    checkpoint: { ...checkpoint },
  };
}

function submittedOutcome(
  request: JimengBrowserAutomationGenerationRequest,
  submissionId: string,
): BrowserImageGenerationOutcome {
  return {
    status: "submitted",
    checkpoint: {
      adapterVersion: "jimeng-browser/v1",
      phase: "submitted",
      shotId: request.shotId,
      generationInputSha256: request.generationInputSha256,
      submissionId,
    },
  };
}

async function readCompletedGeneration(
  page: Page,
  submissionId: string,
  stageCandidate: (
    ordinal: 1 | 2 | 3 | 4,
    href: string,
  ) => Promise<BrowserImageCandidateDownload>,
  stageWorkspaceCandidate: (
    ordinal: 1 | 2 | 3 | 4,
    item: Locator,
    href: string,
  ) => Promise<BrowserImageCandidateDownload>,
  releaseCandidate: (stagingToken: string) => Promise<void>,
  selectors: JimengBrowserSelectorPack,
  workspaceOrigin: string,
): Promise<BrowserImageGenerationOutcome> {
  const activeWorkspaceSubmissionId = currentWorkspaceSubmissionId(
    page.url(),
    selectors,
    workspaceOrigin,
  );
  const workspaceCandidates = await workspaceCompletedCandidateItems(
    page,
    submissionId,
    selectors,
    workspaceOrigin,
  );
  if (workspaceCandidates !== null) {
    return readWorkspaceCompletedGeneration(
      workspaceCandidates.items,
      submissionId,
      stageWorkspaceCandidate,
      releaseCandidate,
      workspaceCandidates.incompleteReason,
    );
  }
  if (activeWorkspaceSubmissionId === submissionId) {
    const providerBusyCount =
      selectors.workspaceResult?.providerBusyMarker === undefined
        ? 0
        : await page
            .locator(selectors.workspaceResult.providerBusyMarker)
            .count();
    if (providerBusyCount > 0) {
      throw new BrowserImageGeneratorProblem("browser.provider_busy", true, {
        recoveryStage: "candidate_collection",
      });
    }
    const completedMarkerCount =
      selectors.workspaceResult === undefined
        ? 0
        : await page.locator(selectors.workspaceResult.completedMarker).count();
    throw new BrowserImageGeneratorProblem("browser.generation_failed", true, {
      recoveryStage:
        completedMarkerCount === 0
          ? "completion_detection"
          : "candidate_collection",
    });
  }
  const candidates: BrowserImageCandidateDownload[] = [];
  const failedOrdinals: Array<1 | 2 | 3 | 4> = [];
  const seen = new Set<number>();
  const completedContainer = await submissionContainer(
    page.locator(selectors.states.completed),
    submissionId,
    selectors,
  );
  const items = completedContainer.locator(selectors.candidates.item);
  const count = await items.count();
  if (count > 4) {
    throw invalidResult();
  }
  try {
    for (let index = 0; index < count; index += 1) {
      const item = items.nth(index);
      const ordinal = candidateOrdinal(
        await item.getAttribute(selectors.candidates.ordinalAttribute),
      );
      if (seen.has(ordinal)) {
        throw invalidResult();
      }
      seen.add(ordinal);
      const status = await item.getAttribute(
        selectors.candidates.statusAttribute,
      );
      if (status === selectors.candidates.failedStatus) {
        failedOrdinals.push(ordinal);
        continue;
      }
      if (status !== selectors.candidates.successStatus) {
        throw invalidResult();
      }
      const href = await item.getAttribute("href");
      if (href === null) {
        failedOrdinals.push(ordinal);
        continue;
      }
      try {
        candidates.push(await stageCandidate(ordinal, href));
      } catch (error) {
        if (
          error instanceof BrowserImageGeneratorProblem &&
          error.code === "browser.aborted"
        ) {
          throw error;
        }
        failedOrdinals.push(ordinal);
      }
    }
    for (const ordinal of [1, 2, 3, 4] as const) {
      if (!seen.has(ordinal)) {
        failedOrdinals.push(ordinal);
      }
    }
    if (candidates.length === 0) {
      throw new BrowserImageGeneratorProblem(
        "browser.generation_failed",
        true,
        {
          recoveryStage:
            count === 0 ? "candidate_collection" : "candidate_download",
        },
      );
    }
  } catch (error) {
    await Promise.allSettled(
      candidates.map(({ stagingToken }) => releaseCandidate(stagingToken)),
    );
    throw error;
  }
  candidates.sort((left, right) => left.ordinal - right.ordinal);
  failedOrdinals.sort((left, right) => left - right);
  return { status: "completed", submissionId, candidates, failedOrdinals };
}

async function workspaceCompletedCandidateItems(
  page: Page,
  submissionId: string,
  selectors: JimengBrowserSelectorPack,
  workspaceOrigin: string,
): Promise<{
  items: readonly WorkspaceResultSlot[];
  incompleteReason?: BrowserImageIncompleteReason;
} | null> {
  const initial = await workspaceCompletedCandidateItemsSnapshot(
    page,
    submissionId,
    selectors,
    workspaceOrigin,
  );
  if (
    initial === null ||
    initial.items.length === 4 ||
    initial.incompleteReason === "provider_busy"
  ) {
    return initial;
  }
  let best = initial;
  const deadline = Date.now() + partialWorkspaceResultMaximumWaitMs;
  while (Date.now() < deadline) {
    await page.waitForTimeout(
      Math.max(
        1,
        Math.min(partialWorkspaceResultPollMs, deadline - Date.now()),
      ),
    );
    const observed = await workspaceCompletedCandidateItemsSnapshot(
      page,
      submissionId,
      selectors,
      workspaceOrigin,
    );
    if (observed === null) continue;
    if (observed.incompleteReason === "provider_busy") return observed;
    if (observed.items.length >= best.items.length) best = observed;
    if (best.items.length === 4) return best;
  }
  return best;
}

async function workspaceCompletedCandidateItemsSnapshot(
  page: Page,
  submissionId: string,
  selectors: JimengBrowserSelectorPack,
  workspaceOrigin: string,
): Promise<{
  items: readonly WorkspaceResultSlot[];
  incompleteReason?: BrowserImageIncompleteReason;
} | null> {
  const workspace = selectors.workspaceResult;
  if (
    workspace === undefined ||
    currentWorkspaceSubmissionId(page.url(), selectors, workspaceOrigin) !==
      submissionId
  ) {
    return null;
  }
  const markers = page.locator(workspace.completedMarker);
  const markerCount = await markers.count();
  const providerBusyMarkers =
    workspace.providerBusyMarker === undefined
      ? null
      : page.locator(workspace.providerBusyMarker);
  const providerBusyCount =
    providerBusyMarkers === null ? 0 : await providerBusyMarkers.count();
  if (markerCount === 0 && providerBusyCount === 0) {
    return null;
  }
  const anchors: Locator[] = [];
  for (let index = markerCount - 1; index >= 0; index -= 1) {
    anchors.push(markers.nth(index));
  }
  if (anchors.length === 0 && providerBusyMarkers !== null) {
    for (let index = providerBusyCount - 1; index >= 0; index -= 1) {
      anchors.push(providerBusyMarkers.nth(index));
    }
  }
  let best: {
    items: readonly WorkspaceResultSlot[];
    incompleteReason?: BrowserImageIncompleteReason;
  } | null = null;
  for (const anchor of anchors) {
    const ancestors = anchor.locator("xpath=ancestor::*");
    const ancestorCount = await ancestors.count();
    for (
      let index = 0;
      index < Math.min(ancestorCount, maximumWorkspaceCandidateAncestors);
      index += 1
    ) {
      const items = await visibleWorkspaceResultSlots(
        ancestors.nth(index),
        workspace.candidateItem,
        workspace.providerBusyMarker,
      );
      if (items.length >= 1 && items.length <= 4) {
        const result = {
          items,
          ...(items.some(({ kind }) => kind === "provider_busy")
            ? { incompleteReason: "provider_busy" as const }
            : {}),
        };
        if (best === null || result.items.length > best.items.length) {
          best = result;
        }
        break;
      }
    }
  }
  return best;
}

async function classifyWorkspaceRecoveryStage(
  page: Page,
  expectedSubmissionId: string | undefined,
  selectors: JimengBrowserSelectorPack,
  workspaceOrigin: string,
): Promise<BrowserImageRecoveryStage> {
  if (expectedSubmissionId === undefined) {
    return "unknown";
  }
  try {
    const activeSubmissionId = currentWorkspaceSubmissionId(
      page.url(),
      selectors,
      workspaceOrigin,
    );
    if (activeSubmissionId !== expectedSubmissionId) {
      return "workspace_lookup";
    }
    const workspace = selectors.workspaceResult;
    if (workspace === undefined) {
      return "unknown";
    }
    const completedWorkspace = await workspaceCompletedCandidateItems(
      page,
      expectedSubmissionId,
      selectors,
      workspaceOrigin,
    );
    if (completedWorkspace === null) {
      return (await page.locator(workspace.completedMarker).count()) === 0
        ? "completion_detection"
        : "candidate_collection";
    }
    const candidateCount = completedWorkspace.items.filter(
      ({ kind }) => kind === "candidate",
    ).length;
    return candidateCount === 4 ? "unknown" : "candidate_collection";
  } catch {
    return "unknown";
  }
}

async function readWorkspaceCompletedGeneration(
  items: readonly WorkspaceResultSlot[],
  submissionId: string,
  stageCandidate: (
    ordinal: 1 | 2 | 3 | 4,
    item: Locator,
    href: string,
  ) => Promise<BrowserImageCandidateDownload>,
  releaseCandidate: (stagingToken: string) => Promise<void>,
  terminalIncompleteReason?: BrowserImageIncompleteReason,
): Promise<BrowserImageGenerationOutcome> {
  const candidates: BrowserImageCandidateDownload[] = [];
  const failedOrdinals: Array<1 | 2 | 3 | 4> = [];
  let failedStage: BrowserImageRecoveryStage | null = null;
  const count = items.length;
  if (count < 1 || count > 4) {
    throw invalidResult();
  }
  try {
    for (let index = 0; index < count; index += 1) {
      const ordinal = (index + 1) as 1 | 2 | 3 | 4;
      const slot = items[index]!;
      if (slot.kind === "provider_busy") {
        failedOrdinals.push(ordinal);
        continue;
      }
      const item = slot.item;
      const href =
        (await item.getAttribute("src")) ?? (await item.getAttribute("href"));
      if (href === null || href.length === 0) {
        failedOrdinals.push(ordinal);
        failedStage ??= "candidate_attribute";
        continue;
      }
      try {
        candidates.push(await stageCandidate(ordinal, item, href));
      } catch (error) {
        if (
          error instanceof BrowserImageGeneratorProblem &&
          error.code === "browser.aborted"
        ) {
          throw error;
        }
        failedOrdinals.push(ordinal);
        failedStage ??= "candidate_download";
      }
    }
    for (let ordinal = count + 1; ordinal <= 4; ordinal += 1) {
      failedOrdinals.push(ordinal as 1 | 2 | 3 | 4);
    }
    if (candidates.length === 0) {
      if (terminalIncompleteReason === "provider_busy") {
        throw new BrowserImageGeneratorProblem("browser.provider_busy", true, {
          recoveryStage: "candidate_collection",
        });
      }
      throw new BrowserImageGeneratorProblem(
        "browser.generation_failed",
        true,
        {
          recoveryStage: failedStage ?? "candidate_collection",
        },
      );
    }
  } catch (error) {
    await Promise.allSettled(
      candidates.map(({ stagingToken }) => releaseCandidate(stagingToken)),
    );
    throw error;
  }
  return {
    status: "completed",
    submissionId,
    candidates,
    failedOrdinals,
    ...(failedOrdinals.length === 0
      ? {}
      : {
          incompleteReason:
            failedStage === "candidate_download"
              ? ("candidate_download_failed" as const)
              : (terminalIncompleteReason ?? "result_incomplete"),
        }),
  };
}

async function visibleWorkspaceResultSlots(
  container: Locator,
  candidateSelector: string,
  providerBusySelector: string | undefined,
): Promise<WorkspaceResultSlot[]> {
  const candidates = container.locator(candidateSelector);
  const items =
    providerBusySelector === undefined
      ? candidates
      : candidates.or(container.locator(providerBusySelector));
  const count = await items.count();
  if (count > maximumWorkspaceCandidateElements) {
    return [];
  }
  const slots: WorkspaceResultSlot[] = [];
  for (let index = 0; index < count; index += 1) {
    const item = items.nth(index);
    const kind = await item.evaluate((node, minimumDimension) => {
      if (!(node instanceof HTMLImageElement)) return "provider_busy";
      const bounds = node.getBoundingClientRect();
      return bounds.width >= minimumDimension &&
        bounds.height >= minimumDimension
        ? "candidate"
        : "ignored";
    }, minimumWorkspaceCandidateDimensionPx);
    if (kind === "candidate") slots.push({ kind, item });
    if (kind === "provider_busy") slots.push({ kind });
  }
  return slots;
}

async function submissionContainer(
  containers: ReturnType<Page["locator"]>,
  submissionId: string,
  selectors: JimengBrowserSelectorPack,
): Promise<ReturnType<Page["locator"]>> {
  let matching: ReturnType<Page["locator"]> | null = null;
  const count = await containers.count();
  for (let index = 0; index < count; index += 1) {
    const container = containers.nth(index);
    const candidateId = await requiredSubmissionId(container, selectors);
    if (candidateId !== submissionId) {
      continue;
    }
    if (matching !== null) {
      throw invalidResult();
    }
    matching = container;
  }
  if (matching === null) {
    throw invalidResult();
  }
  return matching;
}

function imageDimensions(
  bytes: Buffer,
  mediaType: BrowserImageMediaType,
): { width: number; height: number } {
  if (mediaType === "image/png") {
    if (
      bytes.byteLength < 24 ||
      !bytes
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ) {
      throw invalidResult();
    }
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    if (width < 1 || height < 1) {
      throw invalidResult();
    }
    return { width, height };
  }
  if (mediaType === "image/webp") {
    return webpImageDimensions(bytes);
  }
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw invalidResult();
  }
  let offset = 2;
  while (offset + 9 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1]!;
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > bytes.byteLength) {
      throw invalidResult();
    }
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      const height = bytes.readUInt16BE(offset + 5);
      const width = bytes.readUInt16BE(offset + 7);
      if (width < 1 || height < 1) {
        throw invalidResult();
      }
      return { width, height };
    }
    offset += 2 + length;
  }
  throw invalidResult();
}

function webpImageDimensions(bytes: Buffer): { width: number; height: number } {
  if (
    bytes.byteLength < 30 ||
    bytes.subarray(0, 4).toString("ascii") !== "RIFF" ||
    bytes.subarray(8, 12).toString("ascii") !== "WEBP"
  ) {
    throw invalidResult();
  }
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const type = bytes.subarray(offset, offset + 4).toString("ascii");
    const size = bytes.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    const chunkEnd = dataEnd + (size % 2);
    if (dataEnd < dataStart || chunkEnd > bytes.byteLength) {
      throw invalidResult();
    }
    if (type === "VP8 " && size >= 10) {
      const body = bytes.subarray(dataStart, dataEnd);
      if (body[3] !== 0x9d || body[4] !== 0x01 || body[5] !== 0x2a) {
        throw invalidResult();
      }
      const width = body.readUInt16LE(6) & 0x3fff;
      const height = body.readUInt16LE(8) & 0x3fff;
      if (width < 1 || height < 1) throw invalidResult();
      return { width, height };
    }
    if (type === "VP8L" && size >= 5) {
      const body = bytes.subarray(dataStart, dataEnd);
      if (body[0] !== 0x2f) throw invalidResult();
      const width = 1 + body[1]! + ((body[2]! & 0x3f) << 8);
      const height =
        1 + (body[2]! >> 6) + (body[3]! << 2) + ((body[4]! & 0x0f) << 10);
      if (width < 1 || height < 1) throw invalidResult();
      return { width, height };
    }
    if (type === "VP8X" && size === 10) {
      const width =
        1 +
        bytes[dataStart + 4]! +
        (bytes[dataStart + 5]! << 8) +
        (bytes[dataStart + 6]! << 16);
      const height =
        1 +
        bytes[dataStart + 7]! +
        (bytes[dataStart + 8]! << 8) +
        (bytes[dataStart + 9]! << 16);
      if (width < 1 || height < 1) throw invalidResult();
      return { width, height };
    }
    offset = chunkEnd;
  }
  throw invalidResult();
}

function assertReasonableSourceRatio(
  dimensions: { width: number; height: number },
  sourceRatio: JimengBrowserAutomationGenerationRequest["sourceRatio"],
): void {
  const [expectedWidth, expectedHeight] = sourceRatio
    .split(":")
    .map(Number) as [number, number];
  const expected = expectedWidth / expectedHeight;
  const actual = dimensions.width / dimensions.height;
  if (
    !Number.isFinite(actual) ||
    Math.abs(actual - expected) / expected > 0.08
  ) {
    throw invalidResult();
  }
}

function assertGenerationRequest(
  request: JimengBrowserAutomationGenerationRequest,
): void {
  if (
    !/^shot_[A-Za-z0-9_.-]{1,154}$/u.test(request.shotId) ||
    ![
      "jimeng-4.0",
      "jimeng-4.1",
      "jimeng-4.5",
      "jimeng-4.6",
      "jimeng-5.0-lite",
    ].includes(request.model) ||
    request.quality !== "2k" ||
    !["9:16", "16:9", "21:9", "3:4", "4:3"].includes(request.sourceRatio) ||
    request.requestedCandidates !== 4 ||
    request.prompt.length < 1 ||
    request.prompt.length > 8_192 ||
    request.negativePrompt !== "" ||
    !/^[a-f0-9]{64}$/u.test(request.generationInputSha256) ||
    request.referenceUploads.length > maximumReferenceImages
  ) {
    throw invalidRequest();
  }
}

function assertCheckpoint(
  request: JimengBrowserAutomationGenerationRequest,
  checkpoint: BrowserImageGenerationCheckpoint | undefined,
): void {
  if (checkpoint === undefined) {
    return;
  }
  const commonIsInvalid =
    !isRecord(checkpoint) ||
    checkpoint.adapterVersion !== "jimeng-browser/v1" ||
    checkpoint.shotId !== request.shotId ||
    checkpoint.generationInputSha256 !== request.generationInputSha256;
  if (commonIsInvalid) {
    throw invalidRequest();
  }
  if (checkpoint.phase === "submitted") {
    if (
      !hasExactKeys(checkpoint, [
        "adapterVersion",
        "phase",
        "shotId",
        "generationInputSha256",
        "submissionId",
      ]) ||
      !/^submission_[A-Za-z0-9_-]{1,128}$/u.test(checkpoint.submissionId)
    ) {
      throw invalidRequest();
    }
    return;
  }
  if (
    checkpoint.phase !== "submitting" ||
    !hasExactKeys(checkpoint, [
      "adapterVersion",
      "phase",
      "shotId",
      "generationInputSha256",
      "baselineSubmissionIds",
      "startedAt",
    ]) ||
    !validSubmissionBaseline(checkpoint.baselineSubmissionIds) ||
    !validCheckpointTimestamp(checkpoint.startedAt)
  ) {
    throw invalidRequest();
  }
}

function validSubmissionBaseline(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= maximumSubmissionBaselineIds &&
    value.every(
      (id) =>
        typeof id === "string" && /^submission_[A-Za-z0-9_-]{1,128}$/u.test(id),
    ) &&
    new Set(value).size === value.length &&
    value.every((id, index) => index === 0 || value[index - 1]! < id)
  );
}

function validCheckpointTimestamp(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)
  ) {
    return false;
  }
  const parsed = new Date(value);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString() === value;
}

function submissionCheckpointKey(
  checkpoint: BrowserImageSubmittingCheckpoint,
): string {
  return `${checkpoint.shotId}\u0000${checkpoint.generationInputSha256}\u0000${checkpoint.startedAt}`;
}

function sameSubmittingCheckpoint(
  left: BrowserImageSubmittingCheckpoint,
  right: BrowserImageSubmittingCheckpoint,
): boolean {
  return (
    left.adapterVersion === right.adapterVersion &&
    left.phase === right.phase &&
    left.shotId === right.shotId &&
    left.generationInputSha256 === right.generationInputSha256 &&
    left.startedAt === right.startedAt &&
    left.baselineSubmissionIds.length === right.baselineSubmissionIds.length &&
    left.baselineSubmissionIds.every(
      (id, index) => id === right.baselineSubmissionIds[index],
    )
  );
}

function candidateOrdinal(value: string | null): 1 | 2 | 3 | 4 {
  const ordinal = Number(value);
  if (ordinal !== 1 && ordinal !== 2 && ordinal !== 3 && ordinal !== 4) {
    throw invalidResult();
  }
  return ordinal;
}

function normalizedImageMediaType(
  value: string | undefined,
): BrowserImageMediaType {
  const mediaType = value?.split(";", 1)[0]?.trim().toLowerCase();
  if (
    mediaType === "image/png" ||
    mediaType === "image/jpeg" ||
    mediaType === "image/webp"
  ) {
    return mediaType;
  }
  throw invalidResult();
}

function assertReferenceUploadId(
  uploadId: BrowserImageReferenceUploadId,
): void {
  if (!/^reference_upload_[A-Za-z0-9_-]{16,128}$/u.test(uploadId)) {
    throw referenceProblem();
  }
}

function assertReferenceUploadGrant(
  grant: BrowserImageReferenceUploadGrant,
): void {
  assertReferenceUploadId(grant.uploadId);
  if (
    !(grant.bytes instanceof Uint8Array) ||
    grant.bytes.byteLength < 1 ||
    grant.bytes.byteLength > maximumLocalReferenceBytes ||
    !/^[a-f0-9]{64}$/u.test(grant.expectedSha256) ||
    !Number.isSafeInteger(grant.byteLength) ||
    grant.byteLength < 1 ||
    grant.byteLength > 24 * 1024 * 1024 ||
    !["image/png", "image/jpeg", "image/webp"].includes(grant.mediaType)
  ) {
    throw referenceProblem();
  }
}

function referenceExtension(
  mediaType: BrowserImageMediaType,
): "png" | "jpg" | "webp" {
  if (mediaType === "image/png") {
    return "png";
  }
  if (mediaType === "image/jpeg") {
    return "jpg";
  }
  if (mediaType === "image/webp") {
    return "webp";
  }
  throw referenceProblem();
}

function normalizedHttpOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch (error) {
    throw new BrowserImageGeneratorProblem("browser.page_unavailable", false, {
      cause: error,
    });
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username.length > 0 ||
    url.password.length > 0
  ) {
    throw new BrowserImageGeneratorProblem("browser.page_unavailable", false);
  }
  return url.origin;
}

function assertAllowedOrigins(origins: readonly string[]): void {
  if (
    origins.length < 1 ||
    origins.length > 16 ||
    new Set(origins.map(normalizedHttpOrigin)).size !== origins.length ||
    origins.some((origin) => normalizedHttpOrigin(origin) !== origin)
  ) {
    throw new BrowserImageGeneratorProblem("browser.page_unavailable", false);
  }
}

function isLoopbackOrigin(origin: string): boolean {
  const hostname = new URL(origin).hostname;
  return (
    hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "localhost"
  );
}

function assertHttpUrl(value: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch (error) {
    throw new BrowserImageGeneratorProblem("browser.page_unavailable", false, {
      cause: error,
    });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BrowserImageGeneratorProblem("browser.page_unavailable", false);
  }
}

function asPageProblem(error: unknown): BrowserImageGeneratorProblem {
  return error instanceof BrowserImageGeneratorProblem
    ? error
    : new BrowserImageGeneratorProblem("browser.page_unavailable", true, {
        cause: error,
      });
}

function profileProblem(cause?: unknown): BrowserImageGeneratorProblem {
  return new BrowserImageGeneratorProblem(
    "browser.profile_invalid",
    false,
    cause === undefined ? undefined : { cause },
  );
}

function chromeUnavailableProblem(
  cause?: unknown,
): BrowserImageGeneratorProblem {
  return new BrowserImageGeneratorProblem(
    "browser.chrome_unavailable",
    false,
    cause === undefined ? undefined : { cause },
  );
}

function abortedProblem(cause?: unknown): BrowserImageGeneratorProblem {
  return new BrowserImageGeneratorProblem(
    "browser.aborted",
    true,
    cause === undefined ? undefined : { cause },
  );
}

function throwIfBrowserAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw abortedProblem(signal.reason);
  }
}

async function abortable<T>(
  operation: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (signal?.aborted === true) {
    void operation.catch(() => undefined);
    throw abortedProblem(signal.reason);
  }
  if (signal === undefined) {
    return operation;
  }
  let abort: (() => void) | null = null;
  const aborted = new Promise<never>((_resolve, reject) => {
    abort = () => reject(abortedProblem(signal.reason));
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([operation, aborted]);
  } finally {
    if (abort !== null) {
      signal.removeEventListener("abort", abort);
    }
  }
}

async function waitForWorkspaceDownload(
  download: Download,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<string> {
  const timeoutController = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    timeoutController.abort();
  }, timeoutMs);
  timeout.unref?.();
  const completionSignal =
    signal === undefined
      ? timeoutController.signal
      : AbortSignal.any([signal, timeoutController.signal]);
  try {
    const [failure, path] = await abortable(
      Promise.all([download.failure(), download.path()]),
      completionSignal,
    );
    if (failure !== null) {
      throw new BrowserImageGeneratorProblem("browser.generation_failed", true);
    }
    if (path === null) throw invalidResult();
    return path;
  } catch (error) {
    if (timedOut || signal?.aborted === true) {
      await settleDownloadAction(
        download.cancel().catch(() => undefined),
        Math.min(timeoutMs, 2_000),
      );
    }
    if (signal?.aborted === true) throw abortedProblem(signal.reason);
    if (timedOut) {
      throw new BrowserImageGeneratorProblem(
        "browser.generation_failed",
        true,
        { cause: error },
      );
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function cleanupWorkspaceDownload(
  download: Download | null,
  timeoutMs: number,
): Promise<void> {
  if (download === null) return;
  const cleanupTimeoutMs = Math.min(timeoutMs, 2_000);
  await settleDownloadAction(
    download.cancel().catch(() => undefined),
    cleanupTimeoutMs,
  );
  await settleDownloadAction(
    download.delete().catch(() => undefined),
    cleanupTimeoutMs,
  );
}

async function abortPendingWorkspaceDownload(
  page: Page,
  timeoutMs: number,
): Promise<void> {
  await page
    .reload({
      timeout: Math.min(timeoutMs, 2_000),
      waitUntil: "domcontentloaded",
    })
    .catch(async () => {
      await page.evaluate(() => window.stop()).catch(() => undefined);
    });
}

async function settleDownloadAction(
  action: Promise<unknown>,
  timeoutMs: number,
): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      action,
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, timeoutMs);
        timeout.unref?.();
      }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

function referenceProblem(cause?: unknown): BrowserImageGeneratorProblem {
  return new BrowserImageGeneratorProblem(
    "browser.reference_invalid",
    false,
    cause === undefined ? undefined : { cause },
  );
}

function invalidResult(cause?: unknown): BrowserImageGeneratorProblem {
  return new BrowserImageGeneratorProblem(
    "browser.result_invalid",
    false,
    cause === undefined ? undefined : { cause },
  );
}

function invalidPageState(cause?: unknown): BrowserImageGeneratorProblem {
  return new BrowserImageGeneratorProblem(
    "browser.page_state_invalid",
    false,
    cause === undefined ? undefined : { cause },
  );
}

function invalidRequest(cause?: unknown): BrowserImageGeneratorProblem {
  return new BrowserImageGeneratorProblem(
    "browser.request_invalid",
    false,
    cause === undefined ? undefined : { cause },
  );
}

function resourceProblem(): BrowserImageGeneratorProblem {
  return new BrowserImageGeneratorProblem("browser.resource_limit", false);
}

function normalizedPositiveInteger(
  value: number | undefined,
  fallback: number,
): number {
  const normalized = value ?? fallback;
  if (!Number.isSafeInteger(normalized) || normalized < 1) {
    throw new RangeError("invalid browser adapter timing option");
  }
  return normalized;
}

function normalizedNonNegativeInteger(
  value: number | undefined,
  fallback: number,
): number {
  const normalized = value ?? fallback;
  if (!Number.isSafeInteger(normalized) || normalized < 0) {
    throw new RangeError("invalid browser adapter timing option");
  }
  return normalized;
}

function isFileExistsProblem(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EEXIST";
}

function isMissingPathProblem(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const metadata = await handle.stat({ bigint: true });
    if (!metadata.isDirectory()) {
      throw profileProblem();
    }
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function writeAll(
  handle: Awaited<ReturnType<typeof open>>,
  bytes: Buffer,
): Promise<void> {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const { bytesWritten } = await handle.write(
      bytes,
      offset,
      bytes.byteLength - offset,
      null,
    );
    if (bytesWritten < 1) {
      throw new BrowserImageGeneratorProblem("browser.generation_failed", true);
    }
    offset += bytesWritten;
  }
}

async function unlinkIfSameFile(
  path: string,
  identity: { device: bigint; inode: bigint } | null,
): Promise<void> {
  if (identity === null) {
    return;
  }
  try {
    const metadata = await lstat(path, { bigint: true });
    if (
      metadata.isSymbolicLink() ||
      !metadata.isFile() ||
      metadata.dev !== identity.device ||
      metadata.ino !== identity.inode
    ) {
      return;
    }
    await unlink(path);
  } catch (error) {
    if (!isMissingPathProblem(error)) {
      throw error;
    }
  }
}

function hasExactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return (
    actual.length === expected.length &&
    actual.every((key, index) => key === expected[index])
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
