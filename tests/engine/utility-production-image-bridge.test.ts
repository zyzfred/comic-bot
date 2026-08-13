import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  lstat,
  link,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fork: vi.fn() }));

vi.mock("electron", () => ({ utilityProcess: { fork: mocks.fork } }));

import { UtilityProductionEngine } from "../../src/engine/utility-production-engine";
import type {
  EpisodeCandidateImageMediaReference,
  ProductionCommand,
  ProductionQuery,
} from "../../src/engine/production-engine";
import {
  productionUtilityProtocolVersion,
  type ProductionUtilityResponse,
} from "../../src/engine/utility-transport";
import type {
  BrowserImageGenerationCheckpoint,
  BrowserImageGenerationOutcome,
  BrowserImageGenerationRequest,
  BrowserImageReferenceUploadGrant,
  JimengBrowserAutomation,
  JimengBrowserAutomationGenerationRequest,
} from "../../src/images/browser-image-generator";
import { RemoteBrowserImageGenerator } from "../../src/images/remote-browser-image-generator";

const validReferencePng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const temporaryRoots: string[] = [];

beforeEach(() => mocks.fork.mockReset());

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((rootPath) => rm(rootPath, { recursive: true, force: true })),
  );
});

test("Main resolves a portable Project reference into a capability-only browser generation", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-utility-image-bridge-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "图像桥.staticcomic");
  const sha256 = createHash("sha256").update(validReferencePng).digest("hex");
  const relativePath = `characters/references/design_1/${sha256}.png`;
  const referencePath = join(packagePath, ...relativePath.split("/"));
  await mkdir(join(referencePath, ".."), { recursive: true });
  await writeFile(referencePath, validReferencePng, { mode: 0o600 });
  const projectMetadata = await lstat(packagePath, { bigint: true });
  const identity = {
    schemaVersion: 2,
    projectId: "project_image_bridge",
    packagePath,
    device: projectMetadata.dev.toString(),
    inode: projectMetadata.ino.toString(),
  };
  const child = new FakeUtilityProcess(identity);
  const automation = new FixtureJimengAutomation();
  automation.generationOutcome = fixtureCompletedWebpOutcome();
  mocks.fork.mockReturnValue(child);
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    undefined,
    undefined,
    async () => automation,
  );

  try {
    await startAndAuthorize(engine, child, packagePath);
    child.emit("message", {
      kind: "browser-image-request",
      protocolVersion: productionUtilityProtocolVersion,
      id: "browser_generate_1",
      operation: "generate",
      payload: {
        request: {
          projectIdentity: {
            projectId: identity.projectId,
            device: identity.device,
            inode: identity.inode,
          },
          shotId: "shot_1",
          generationInputSha256: "b".repeat(64),
          model: "jimeng-5.0-lite",
          quality: "2k",
          sourceRatio: "16:9",
          prompt: "雨夜中的霓虹街道",
          negativePrompt: "",
          requestedCandidates: 4,
          referenceArtifacts: [
            {
              artifactId: "local_reference_1",
              relativePath,
              sha256,
              bytes: validReferencePng.byteLength,
              mediaType: "image/png",
            },
          ],
        },
      },
    });

    await vi.waitFor(() =>
      expect(browserResponse(child, "browser_generate_1")).toBeDefined(),
    );

    expect(automation.authorizedReferenceBytes).toEqual(validReferencePng);
    expect(automation.generationRequests).toEqual([
      {
        shotId: "shot_1",
        generationInputSha256: "b".repeat(64),
        model: "jimeng-5.0-lite",
        quality: "2k",
        sourceRatio: "16:9",
        prompt: "雨夜中的霓虹街道",
        negativePrompt: "",
        requestedCandidates: 4,
        referenceUploads: [
          {
            adapterVersion: "jimeng-browser/v1",
            token: "reference_cap_fixture",
          },
        ],
      },
    ]);
    expect(JSON.stringify(automation.generationRequests)).not.toMatch(
      /staticcomic|relativePath|characters\/references/u,
    );
    expect(automation.releasedReferenceTokens).toEqual([
      "reference_cap_fixture",
    ]);
    expect(browserResponse(child, "browser_generate_1")).toMatchObject({
      ok: true,
      value: {
        status: "completed",
        submissionId: "submission_fixture",
        candidates: [
          {
            ordinal: 1,
            stagingToken: "image_stage_fixture",
            stagingPath: "/private/tmp/image_stage_fixture.webp",
            mediaType: "image/webp",
          },
        ],
        failedOrdinals: [2, 3, 4],
      },
    });

    child.emit("message", {
      kind: "browser-image-staged-candidate-release",
      protocolVersion: productionUtilityProtocolVersion,
      stagingToken: "image_stage_fixture",
    });
    await vi.waitFor(() =>
      expect(automation.releasedCandidateTokens).toEqual([
        "image_stage_fixture",
      ]),
    );
  } finally {
    await engine.shutdown();
  }
});

test("Main authorizes one exact storyboard candidate as a continuity reference", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-utility-continuity-bridge-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "连续画面.staticcomic");
  const sha256 = createHash("sha256").update(validReferencePng).digest("hex");
  const relativePath = `episodes/episode_001/images/shot_001/candidate_01.${sha256}.png`;
  const referencePath = join(packagePath, ...relativePath.split("/"));
  await mkdir(join(referencePath, ".."), { recursive: true });
  await writeFile(referencePath, validReferencePng, { mode: 0o600 });
  const projectMetadata = await lstat(packagePath, { bigint: true });
  const identity = {
    schemaVersion: 2,
    projectId: "project_continuity_bridge",
    packagePath,
    device: projectMetadata.dev.toString(),
    inode: projectMetadata.ino.toString(),
  };
  const child = new FakeUtilityProcess(identity);
  const automation = new FixtureJimengAutomation();
  automation.generationOutcome = fixtureCompletedWebpOutcome();
  mocks.fork.mockReturnValue(child);
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    undefined,
    undefined,
    async () => automation,
  );

  try {
    await startAndAuthorize(engine, child, packagePath);
    child.emit("message", {
      kind: "browser-image-request",
      protocolVersion: productionUtilityProtocolVersion,
      id: "browser_generate_continuity",
      operation: "generate",
      payload: {
        request: {
          projectIdentity: {
            projectId: identity.projectId,
            device: identity.device,
            inode: identity.inode,
          },
          shotId: "shot_002",
          generationInputSha256: "c".repeat(64),
          model: "jimeng-4.6",
          quality: "2k",
          sourceRatio: "16:9",
          prompt: "二次元仙侠世界，延续上一个画面，少年抬头看向山门",
          negativePrompt: "",
          requestedCandidates: 4,
          referenceArtifacts: [
            {
              artifactId: "artifact_shot_001_candidate_01",
              relativePath,
              sha256,
              bytes: validReferencePng.byteLength,
              mediaType: "image/png",
            },
          ],
        },
      },
    });

    await vi.waitFor(() =>
      expect(
        browserResponse(child, "browser_generate_continuity"),
      ).toBeDefined(),
    );
    expect(browserResponse(child, "browser_generate_continuity")).toMatchObject(
      { ok: true, value: { status: "completed" } },
    );
    expect(automation.authorizedReferenceBytes).toEqual(validReferencePng);
  } finally {
    await engine.shutdown();
  }
});

test("Utility exposes the browser generator as a portable cancellable remote adapter", async () => {
  const outbound: unknown[] = [];
  const remote = new RemoteBrowserImageGenerator((message) => {
    outbound.push(message);
  });
  const request = fixturePortableRequest();

  const generation = remote.generate(request);
  const sent = outbound[0] as Record<string, unknown>;
  expect(sent).toMatchObject({
    kind: "browser-image-request",
    protocolVersion: productionUtilityProtocolVersion,
    operation: "generate",
    payload: { request },
  });
  expect(JSON.stringify(sent)).not.toContain("packagePath");
  const completed = {
    ...fixtureCompletedWebpOutcome(),
    incompleteReason: "provider_busy" as const,
  };
  remote.receive({
    kind: "browser-image-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: sent.id,
    ok: true,
    value: completed,
  });

  await expect(generation).resolves.toEqual(completed);
  await remote.releaseStagedCandidate("image_stage_fixture");
  expect(outbound).toContainEqual({
    kind: "browser-image-staged-candidate-release",
    protocolVersion: productionUtilityProtocolVersion,
    stagingToken: "image_stage_fixture",
  });

  const closing = remote.close();
  const closeRequest = outbound.find(
    (message) =>
      isRecord(message) &&
      message.kind === "browser-image-request" &&
      message.operation === "close",
  ) as Record<string, unknown>;
  remote.receive({
    kind: "browser-image-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: closeRequest.id,
    ok: true,
    value: null,
  });
  await closing;
});

test("Utility transports JiMeng 5.0 Lite with fixed 2K quality", async () => {
  const outbound: unknown[] = [];
  const remote = new RemoteBrowserImageGenerator((message) => {
    outbound.push(message);
  });
  const request = {
    ...fixturePortableRequest(),
    model: "jimeng-5.0-lite" as const,
  };

  const generation = remote.generate(request);
  const sent = outbound[0] as Record<string, unknown>;
  expect(sent).toMatchObject({
    kind: "browser-image-request",
    payload: {
      request: {
        model: "jimeng-5.0-lite",
        quality: "2k",
      },
    },
  });
  remote.receive({
    kind: "browser-image-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: sent.id,
    ok: true,
    value: fixtureCompletedWebpOutcome(),
  });

  await expect(generation).resolves.toMatchObject({ status: "completed" });
});

test("Utility accepts one exact storyboard candidate as a portable continuity reference", async () => {
  const outbound: unknown[] = [];
  const remote = new RemoteBrowserImageGenerator((message) => {
    outbound.push(message);
  });
  const sha256 = "c".repeat(64);
  const request = {
    ...fixturePortableRequest(),
    referenceArtifacts: [
      {
        artifactId: "continuity_shot_001_candidate_01",
        relativePath:
          `episodes/episode_001/images/shot_001/` +
          `candidate_01.${sha256}.png`,
        sha256,
        bytes: validReferencePng.byteLength,
        mediaType: "image/png" as const,
      },
    ],
  };

  const generation = remote.generate(request);
  const sent = outbound[0] as Record<string, unknown>;
  expect(sent).toMatchObject({
    kind: "browser-image-request",
    payload: { request },
  });
  const completed = fixtureCompletedWebpOutcome();
  remote.receive({
    kind: "browser-image-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: sent.id,
    ok: true,
    value: completed,
  });

  await expect(generation).resolves.toEqual(completed);
});

test("Utility rejects a non-empty negative Prompt before browser transport", async () => {
  const outbound: unknown[] = [];
  const remote = new RemoteBrowserImageGenerator((message) => {
    outbound.push(message);
  });
  const request = {
    ...fixturePortableRequest(),
    negativePrompt: "水印",
  };

  await expect(remote.generate(request)).rejects.toMatchObject({
    code: "browser.request_invalid",
    retryable: false,
  });
  expect(outbound).toEqual([]);
});

test("browser recovery transports only a fixed safe stage across the Utility boundary", async () => {
  const outbound: unknown[] = [];
  const remote = new RemoteBrowserImageGenerator((message) => {
    outbound.push(message);
  });
  const generation = remote.generate(fixturePortableRequest());
  const request = outbound[0] as Record<string, unknown>;

  remote.receive({
    kind: "browser-image-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: request.id,
    ok: false,
    problem: {
      code: "browser.provider_busy",
      message: "browser.provider_busy",
      retryable: true,
      recoveryStage: "candidate_collection",
    },
  });

  await expect(generation).rejects.toMatchObject({
    code: "browser.provider_busy",
    retryable: true,
    recoveryStage: "candidate_collection",
  });
});

test("submitting and submitted checkpoints cross Utility and Main with exact validated keys", async () => {
  const outbound: unknown[] = [];
  const remote = new RemoteBrowserImageGenerator((message) => {
    outbound.push(message);
  });
  const request = fixturePortableRequest();
  const submittingCheckpoint = {
    adapterVersion: "jimeng-browser/v1" as const,
    phase: "submitting" as const,
    shotId: request.shotId,
    generationInputSha256: request.generationInputSha256,
    baselineSubmissionIds: ["submission_legacy"],
    startedAt: "2026-07-29T00:00:00.000Z",
  };

  const preparing = remote.generate(request);
  const preparingRequest = outbound.at(-1) as Record<string, unknown>;
  remote.receive({
    kind: "browser-image-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: preparingRequest.id,
    ok: true,
    value: { status: "submitting", checkpoint: submittingCheckpoint },
  });
  await expect(preparing).resolves.toEqual({
    status: "submitting",
    checkpoint: submittingCheckpoint,
  });

  const captcha = remote.generate(request, submittingCheckpoint);
  const captchaRequest = outbound.at(-1) as Record<string, unknown>;
  remote.receive({
    kind: "browser-image-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: captchaRequest.id,
    ok: true,
    value: {
      status: "verification_required",
      checkpoint: submittingCheckpoint,
    },
  });
  await expect(captcha).resolves.toEqual({
    status: "verification_required",
    checkpoint: submittingCheckpoint,
  });

  const submitting = remote.generate(request, submittingCheckpoint);
  const submittingRequest = outbound.at(-1) as Record<string, unknown>;
  expect(submittingRequest).toMatchObject({
    operation: "generate",
    payload: { request, checkpoint: submittingCheckpoint },
  });
  const submittedCheckpoint = {
    adapterVersion: "jimeng-browser/v1" as const,
    phase: "submitted" as const,
    shotId: request.shotId,
    generationInputSha256: request.generationInputSha256,
    submissionId: "submission_new",
  };
  remote.receive({
    kind: "browser-image-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: submittingRequest.id,
    ok: true,
    value: { status: "submitted", checkpoint: submittedCheckpoint },
  });
  await expect(submitting).resolves.toEqual({
    status: "submitted",
    checkpoint: submittedCheckpoint,
  });

  const recoveredCheckpoint = {
    ...submittedCheckpoint,
    submissionId: "submission_recovered",
  };
  const resynchronizing = remote.generate(request, submittedCheckpoint);
  const resynchronizingRequest = outbound.at(-1) as Record<string, unknown>;
  remote.receive({
    kind: "browser-image-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: resynchronizingRequest.id,
    ok: true,
    value: {
      status: "resynchronized",
      checkpoint: recoveredCheckpoint,
    },
  });
  await expect(resynchronizing).resolves.toEqual({
    status: "resynchronized",
    checkpoint: recoveredCheckpoint,
  });

  await expect(
    remote.generate(request, {
      ...submittingCheckpoint,
      baselineSubmissionIds: ["submission_z", "submission_a"],
    }),
  ).rejects.toMatchObject({ code: "browser.request_invalid", retryable: false });
});

test("Main sanitizes checkpoint phases before forwarding them to Utility", async () => {
  const fixture = await createAuthorizedImageBridgeFixture("checkpoint_phase");
  const automation = new FixtureJimengAutomation();
  mocks.fork.mockReturnValue(fixture.child);
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    undefined,
    undefined,
    () => automation,
  );
  const request = {
    ...fixturePortableRequest(),
    projectIdentity: fixture.portableIdentity,
  };
  const submittingCheckpoint = {
    adapterVersion: "jimeng-browser/v1" as const,
    phase: "submitting" as const,
    shotId: request.shotId,
    generationInputSha256: request.generationInputSha256,
    baselineSubmissionIds: [],
    startedAt: "2026-07-29T00:00:00.000Z",
  };
  try {
    await startAndAuthorize(engine, fixture.child, fixture.packagePath);
    automation.generationOutcome = {
      status: "submitting",
      checkpoint: submittingCheckpoint,
    };
    fixture.child.emit("message", {
      kind: "browser-image-request",
      protocolVersion: productionUtilityProtocolVersion,
      id: "browser_checkpoint_submitting",
      operation: "generate",
      payload: { request },
    });
    await vi.waitFor(() =>
      expect(
        browserResponse(fixture.child, "browser_checkpoint_submitting"),
      ).toMatchObject({
        ok: true,
        value: { status: "submitting", checkpoint: submittingCheckpoint },
      }),
    );

    automation.generationOutcome = {
      status: "verification_required",
      checkpoint: submittingCheckpoint,
    };
    fixture.child.emit("message", {
      kind: "browser-image-request",
      protocolVersion: productionUtilityProtocolVersion,
      id: "browser_checkpoint_captcha",
      operation: "generate",
      payload: { request, checkpoint: submittingCheckpoint },
    });
    await vi.waitFor(() =>
      expect(
        browserResponse(fixture.child, "browser_checkpoint_captcha"),
      ).toMatchObject({
        ok: true,
        value: {
          status: "verification_required",
          checkpoint: submittingCheckpoint,
        },
      }),
    );

    automation.generationOutcome = {
      status: "submitted",
      checkpoint: {
        adapterVersion: "jimeng-browser/v1",
        phase: "submitted",
        shotId: request.shotId,
        generationInputSha256: request.generationInputSha256,
        submissionId: "submission_new",
      },
    };
    fixture.child.emit("message", {
      kind: "browser-image-request",
      protocolVersion: productionUtilityProtocolVersion,
      id: "browser_checkpoint_submitted",
      operation: "generate",
      payload: { request, checkpoint: submittingCheckpoint },
    });
    await vi.waitFor(() =>
      expect(
        browserResponse(fixture.child, "browser_checkpoint_submitted"),
      ).toMatchObject({ ok: true, value: { status: "submitted" } }),
    );

    automation.generationOutcome = {
      status: "resynchronized",
      checkpoint: {
        adapterVersion: "jimeng-browser/v1",
        phase: "submitted",
        shotId: request.shotId,
        generationInputSha256: request.generationInputSha256,
        submissionId: "submission_recovered",
      },
    };
    fixture.child.emit("message", {
      kind: "browser-image-request",
      protocolVersion: productionUtilityProtocolVersion,
      id: "browser_checkpoint_resynchronized",
      operation: "generate",
      payload: {
        request,
        checkpoint: {
          adapterVersion: "jimeng-browser/v1",
          phase: "submitted",
          shotId: request.shotId,
          generationInputSha256: request.generationInputSha256,
          submissionId: "submission_new",
        },
      },
    });
    await vi.waitFor(() =>
      expect(
        browserResponse(fixture.child, "browser_checkpoint_resynchronized"),
      ).toMatchObject({ ok: true, value: { status: "resynchronized" } }),
    );
    expect(automation.generationCheckpoints).toEqual([
      null,
      submittingCheckpoint,
      submittingCheckpoint,
      {
        adapterVersion: "jimeng-browser/v1",
        phase: "submitted",
        shotId: request.shotId,
        generationInputSha256: request.generationInputSha256,
        submissionId: "submission_new",
      },
    ]);

    automation.generationOutcome = {
      status: "submitting",
      checkpoint: { ...submittingCheckpoint, unexpected: true },
    } as unknown as BrowserImageGenerationOutcome;
    fixture.child.emit("message", {
      kind: "browser-image-request",
      protocolVersion: productionUtilityProtocolVersion,
      id: "browser_checkpoint_extra_key",
      operation: "generate",
      payload: { request },
    });
    await vi.waitFor(() =>
      expect(
        browserResponse(fixture.child, "browser_checkpoint_extra_key"),
      ).toMatchObject({
        ok: false,
        problem: { code: "browser.response_invalid", retryable: false },
      }),
    );
  } finally {
    await engine.shutdown();
  }
});

test("Main reports an oversized pre-submit browser history without treating it as a malformed result", async () => {
  const fixture = await createAuthorizedImageBridgeFixture("history_limit");
  const automation = new FixtureJimengAutomation();
  mocks.fork.mockReturnValue(fixture.child);
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    undefined,
    undefined,
    () => automation,
  );
  const request = {
    ...fixturePortableRequest(),
    projectIdentity: fixture.portableIdentity,
  };
  const baselineSubmissionIds = Array.from(
    { length: 257 },
    (_, index) => `submission_${index.toString().padStart(3, "0")}`,
  );

  try {
    await startAndAuthorize(engine, fixture.child, fixture.packagePath);
    automation.generationOutcome = {
      status: "submitting",
      checkpoint: {
        adapterVersion: "jimeng-browser/v1",
        phase: "submitting",
        shotId: request.shotId,
        generationInputSha256: request.generationInputSha256,
        baselineSubmissionIds,
        startedAt: "2026-08-03T00:00:00.000Z",
      },
    };
    fixture.child.emit("message", {
      kind: "browser-image-request",
      protocolVersion: productionUtilityProtocolVersion,
      id: "browser_history_limit",
      operation: "generate",
      payload: { request },
    });

    await vi.waitFor(() =>
      expect(
        browserResponse(fixture.child, "browser_history_limit"),
      ).toMatchObject({
        ok: false,
        problem: { code: "browser.history_limit", retryable: false },
      }),
    );
  } finally {
    await engine.shutdown();
  }
});

test("Remote abort sends cancellation and releases any late staged result", async () => {
  const outbound: unknown[] = [];
  const remote = new RemoteBrowserImageGenerator((message) => {
    outbound.push(message);
  });
  const controller = new AbortController();
  const generation = remote.generate(
    fixturePortableRequest(),
    undefined,
    controller.signal,
  );
  const request = outbound[0] as Record<string, unknown>;

  controller.abort();
  await expect(generation).rejects.toMatchObject({
    code: "browser.aborted",
    retryable: true,
  });
  expect(outbound).toContainEqual({
    kind: "browser-image-cancel",
    protocolVersion: productionUtilityProtocolVersion,
    id: request.id,
  });

  remote.receive({
    kind: "browser-image-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: request.id,
    ok: true,
    value: fixtureCompletedOutcome(),
  });
  expect(outbound).toContainEqual({
    kind: "browser-image-staged-candidate-release",
    protocolVersion: productionUtilityProtocolVersion,
    stagingToken: "image_stage_fixture",
  });
});

test("Remote can open a new browser session after the previous session closes", async () => {
  const outbound: unknown[] = [];
  const remote = new RemoteBrowserImageGenerator((message) => {
    outbound.push(message);
  });

  const closing = remote.close();
  const closeRequest = outbound[0] as Record<string, unknown>;
  remote.receive({
    kind: "browser-image-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: closeRequest.id,
    ok: true,
    value: null,
  });
  await closing;

  const opening = remote.open();
  const openRequest = outbound.at(-1) as Record<string, unknown>;
  expect(openRequest).toEqual({
    kind: "browser-image-request",
    protocolVersion: productionUtilityProtocolVersion,
    id: expect.stringMatching(/^[0-9a-f-]+$/u),
    operation: "open",
  });
  remote.receive({
    kind: "browser-image-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: openRequest.id,
    ok: true,
    value: { status: "ready" },
  });
  await expect(opening).resolves.toEqual({ status: "ready" });
});

test("Main transports the provider-neutral browser-open command to Utility with exact keys", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-utility-image-open-command-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "打开生图浏览器.staticcomic");
  await mkdir(packagePath, { recursive: true });
  const projectMetadata = await lstat(packagePath, { bigint: true });
  const identity = {
    schemaVersion: 2,
    projectId: "project_image_open_command",
    packagePath,
    device: projectMetadata.dev.toString(),
    inode: projectMetadata.ino.toString(),
  };
  const child = new FakeUtilityProcess(identity);
  mocks.fork.mockReturnValue(child);
  const engine = new UtilityProductionEngine("/app/production-utility.js");

  try {
    await startAndAuthorize(engine, child, packagePath);
    const command = {
      type: "episode.images.browser.open" as const,
      commandId: "command_open_candidate_image_browser",
      input: {
        episodeId: "episode_image_open_001",
        expectedProjectRevision: "a".repeat(64),
        expectedPromptManifestRevision: 2,
      },
    };
    const execution = engine.execute(command);
    await vi.waitFor(() => {
      expect(
        child.posted.some(
          (message) =>
            isRecord(message) &&
            message.kind === "request" &&
            message.operation === "execute" &&
            isRecord(message.payload) &&
            message.payload.type === command.type,
        ),
      ).toBe(true);
    });
    const request = child.posted.find(
      (message) =>
        isRecord(message) &&
        message.kind === "request" &&
        message.operation === "execute" &&
        isRecord(message.payload) &&
        message.payload.type === command.type,
    ) as Record<string, unknown>;
    expect(request).toEqual({
      kind: "request",
      protocolVersion: productionUtilityProtocolVersion,
      id: expect.stringMatching(/^[0-9a-f-]+$/u),
      operation: "execute",
      payload: command,
    });
    if (typeof request.id !== "string") {
      throw new Error("Expected an exact Utility request identifier.");
    }
    child.emit("message", {
      kind: "response",
      protocolVersion: productionUtilityProtocolVersion,
      id: request.id,
      ok: true,
      value: {
        commandId: command.commandId,
        status: "accepted",
      },
    } satisfies ProductionUtilityResponse);
    await expect(execution).resolves.toEqual({
      commandId: command.commandId,
      status: "accepted",
    });
  } finally {
    await engine.shutdown();
  }
});

test("Main transports one exact revision-bound Candidate selection command", async () => {
  const child = new CandidateTransportUtilityProcess(
    fixtureRuntimeIdentity("selection_transport"),
    fixtureCandidateMediaReference(),
  );
  mocks.fork.mockReturnValue(child);
  const engine = new UtilityProductionEngine("/app/production-utility.js");
  const command = fixtureCandidateSelectionCommand();

  try {
    await startEngine(engine, child);

    await expect(engine.execute(command)).resolves.toEqual({
      commandId: command.commandId,
      status: "accepted",
    });

    const request = candidateTransportRequest(child, "execute", command.type);
    expect(request).toEqual({
      kind: "request",
      protocolVersion: productionUtilityProtocolVersion,
      id: expect.stringMatching(/^[0-9a-f-]+$/u),
      operation: "execute",
      payload: command,
    });
    expect(JSON.stringify(request)).not.toMatch(
      /packagePath|stagingPath|jimeng|provider/u,
    );
  } finally {
    await engine.shutdown();
  }
});

test.each([
  {
    label: "command",
    command: {
      ...fixtureCandidateSelectionCommand(),
      provider: "jimeng",
    },
  },
  {
    label: "input",
    command: {
      ...fixtureCandidateSelectionCommand(),
      input: {
        ...fixtureCandidateSelectionCommand().input,
        relativePath: "/private/candidate.png",
      },
    },
  },
])(
  "Candidate selection rejects an extra $label key before transport",
  async ({ command }) => {
    const child = new CandidateTransportUtilityProcess(
      fixtureRuntimeIdentity("selection_rejected"),
      fixtureCandidateMediaReference(),
    );
    mocks.fork.mockReturnValue(child);
    const engine = new UtilityProductionEngine("/app/production-utility.js");

    try {
      await startEngine(engine, child);

      await expect(
        engine.execute(command as unknown as ProductionCommand),
      ).rejects.toMatchObject({
        code: "engine.request_invalid",
        retryable: false,
      });
      expect(
        child.posted.filter(
          (message) =>
            isRecord(message) &&
            message.kind === "request" &&
            message.operation === "execute" &&
            isRecord(message.payload) &&
            message.payload.type === "episode.images.selection.set",
        ),
      ).toEqual([]);
    } finally {
      await engine.shutdown();
    }
  },
);

test("Main-only Candidate media query is exact and returns a sanitized descriptor", async () => {
  const reference = fixtureCandidateMediaReference();
  const child = new CandidateTransportUtilityProcess(
    fixtureRuntimeIdentity("media_transport"),
    reference,
  );
  mocks.fork.mockReturnValue(child);
  const engine = new UtilityProductionEngine("/app/production-utility.js");
  const query = fixtureCandidateMediaQuery();

  try {
    await startEngine(engine, child);

    const result = await engine.inspect(query);

    expect(result).toEqual(reference);
    expect(result).not.toBe(reference);
    expect(candidateTransportRequest(child, "inspect", query.type)).toEqual({
      kind: "request",
      protocolVersion: productionUtilityProtocolVersion,
      id: expect.stringMatching(/^[0-9a-f-]+$/u),
      operation: "inspect",
      payload: query,
    });
    expect(JSON.stringify(result)).not.toMatch(
      /packagePath|stagingPath|jimeng|provider/u,
    );
  } finally {
    await engine.shutdown();
  }
});

test("Candidate media query rejects an extra request key before transport", async () => {
  const reference = fixtureCandidateMediaReference();
  const child = new CandidateTransportUtilityProcess(
    fixtureRuntimeIdentity("media_request_rejected"),
    reference,
  );
  mocks.fork.mockReturnValue(child);
  const engine = new UtilityProductionEngine("/app/production-utility.js");
  const malformed = {
    ...fixtureCandidateMediaQuery(),
    input: {
      ...fixtureCandidateMediaQuery().input,
      expectedCandidateSha256: reference.sha256,
    },
  } as unknown as ProductionQuery;

  try {
    await startEngine(engine, child);

    await expect(engine.inspect(malformed)).rejects.toMatchObject({
      code: "engine.request_invalid",
      retryable: false,
    });
    expect(
      child.posted.filter(
        (message) =>
          isRecord(message) &&
          message.kind === "request" &&
          message.operation === "inspect" &&
          isRecord(message.payload) &&
          message.payload.type === "episode.candidate_image_media",
      ),
    ).toEqual([]);
  } finally {
    await engine.shutdown();
  }
});

test.each([
  {
    label: "extra key",
    reference: { ...fixtureCandidateMediaReference(), packagePath: "/private" },
  },
  {
    label: "unbound path",
    reference: {
      ...fixtureCandidateMediaReference(),
      relativePath: "episodes/episode_other/images/shot_other/candidate.png",
    },
  },
  {
    label: "mismatched identity",
    reference: {
      ...fixtureCandidateMediaReference(),
      candidateId: "candidate_fixture_001_02",
    },
  },
])(
  "Candidate media rejects a descriptor with $label",
  async ({ reference }) => {
    const child = new CandidateTransportUtilityProcess(
      fixtureRuntimeIdentity("media_response_rejected"),
      reference,
    );
    mocks.fork.mockReturnValue(child);
    const engine = new UtilityProductionEngine("/app/production-utility.js");

    try {
      await startEngine(engine, child);

      await expect(
        engine.inspect(fixtureCandidateMediaQuery()),
      ).rejects.toMatchObject({
        code: "engine.response_invalid",
        retryable: false,
      });
    } finally {
      await engine.shutdown();
    }
  },
);

test("closing the open Project immediately drains Main-owned browser leases", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-utility-image-close-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "关闭图像桥.staticcomic");
  await mkdir(packagePath, { recursive: true });
  const projectMetadata = await lstat(packagePath, { bigint: true });
  const identity = {
    schemaVersion: 2,
    projectId: "project_image_close",
    packagePath,
    device: projectMetadata.dev.toString(),
    inode: projectMetadata.ino.toString(),
  };
  const child = new FakeUtilityProcess(identity);
  const automation = new FixtureJimengAutomation();
  mocks.fork.mockReturnValue(child);
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    undefined,
    undefined,
    () => automation,
  );

  try {
    await startAndAuthorize(engine, child, packagePath);
    child.emit("message", {
      kind: "browser-image-request",
      protocolVersion: productionUtilityProtocolVersion,
      id: "browser_generate_before_project_close",
      operation: "generate",
      payload: {
        request: {
          ...fixturePortableRequest(),
          projectIdentity: {
            projectId: identity.projectId,
            device: identity.device,
            inode: identity.inode,
          },
        },
      },
    });
    await vi.waitFor(() =>
      expect(
        browserResponse(child, "browser_generate_before_project_close"),
      ).toBeDefined(),
    );

    await engine.execute({
      type: "project.close",
      commandId: "command_close_image_bridge",
    });

    await vi.waitFor(() => {
      expect(automation.releasedCandidateTokens).toEqual([
        "image_stage_fixture",
      ]);
      expect(automation.closeCalls).toBe(1);
    });
  } finally {
    await engine.shutdown();
  }
});

test("Main rejects a mismatched portable Project identity before starting Chrome", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-utility-image-identity-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "身份图像桥.staticcomic");
  await mkdir(packagePath, { recursive: true });
  const projectMetadata = await lstat(packagePath, { bigint: true });
  const identity = {
    schemaVersion: 2,
    projectId: "project_image_identity",
    packagePath,
    device: projectMetadata.dev.toString(),
    inode: projectMetadata.ino.toString(),
  };
  const child = new FakeUtilityProcess(identity);
  const automation = new FixtureJimengAutomation();
  const factory = vi.fn(async () => automation);
  mocks.fork.mockReturnValue(child);
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    undefined,
    undefined,
    factory,
  );

  try {
    await startAndAuthorize(engine, child, packagePath);
    child.emit("message", {
      kind: "browser-image-request",
      protocolVersion: productionUtilityProtocolVersion,
      id: "browser_generate_wrong_identity",
      operation: "generate",
      payload: {
        request: {
          ...fixturePortableRequest(),
          projectIdentity: {
            projectId: "project_other",
            device: identity.device,
            inode: identity.inode,
          },
        },
      },
    });

    await vi.waitFor(() =>
      expect(
        browserResponse(child, "browser_generate_wrong_identity"),
      ).toMatchObject({
        ok: false,
        problem: {
          code: "browser.reference_invalid",
          retryable: false,
        },
      }),
    );
    expect(factory).not.toHaveBeenCalled();
  } finally {
    await engine.shutdown();
  }
});

test("Utility refuses absolute and traversing reference paths before IPC", async () => {
  const outbound: unknown[] = [];
  const remote = new RemoteBrowserImageGenerator((message) => {
    outbound.push(message);
  });
  const sha256 = "d".repeat(64);
  for (const relativePath of [
    `/private/tmp/${sha256}.png`,
    `characters/references/design_1/../../${sha256}.png`,
    `characters/references/../${sha256}.png`,
    `characters/references/./${sha256}.png`,
    `characters\\references\\design_1\\${sha256}.png`,
  ]) {
    await expect(
      remote.generate({
        ...fixturePortableRequest(),
        referenceArtifacts: [
          {
            artifactId: "local_reference_unsafe",
            relativePath,
            sha256,
            bytes: validReferencePng.byteLength,
            mediaType: "image/png",
          },
        ],
      } as BrowserImageGenerationRequest),
    ).rejects.toMatchObject({
      code: "browser.reference_invalid",
      retryable: false,
    });
  }
  expect(outbound).toEqual([]);
});

test.each([
  "path-traversal",
  "point-segment",
  "symlink",
  "hardlink",
  "hash-mismatch",
] as const)(
  "Main rejects a %s Project reference before browser authorization",
  async (attack) => {
    const rootPath = await mkdtemp(
      join(tmpdir(), `static-comic-utility-image-${attack}-`),
    );
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, `${attack}.staticcomic`);
    const validSha256 = createHash("sha256")
      .update(validReferencePng)
      .digest("hex");
    const declaredSha256 =
      attack === "hash-mismatch" ? "d".repeat(64) : validSha256;
    const relativePath =
      attack === "path-traversal"
        ? `characters/references/design_1/../../${declaredSha256}.png`
        : attack === "point-segment"
          ? `characters/references/../${declaredSha256}.png`
          : `characters/references/design_1/${declaredSha256}.png`;
    const referencePath = join(packagePath, ...relativePath.split("/"));
    await mkdir(join(referencePath, ".."), { recursive: true });
    if (attack === "symlink") {
      const outsidePath = join(rootPath, "outside.png");
      await writeFile(outsidePath, validReferencePng, { mode: 0o600 });
      await symlink(outsidePath, referencePath);
    } else if (attack === "hardlink") {
      const originalPath = join(referencePath, "..", "original.png");
      await writeFile(originalPath, validReferencePng, { mode: 0o600 });
      await link(originalPath, referencePath);
    } else {
      await writeFile(referencePath, validReferencePng, { mode: 0o600 });
    }
    const projectMetadata = await lstat(packagePath, { bigint: true });
    const identity = {
      schemaVersion: 2,
      projectId: `project_image_${attack.replace("-", "_")}`,
      packagePath,
      device: projectMetadata.dev.toString(),
      inode: projectMetadata.ino.toString(),
    };
    const child = new FakeUtilityProcess(identity);
    const automation = new FixtureJimengAutomation();
    mocks.fork.mockReturnValue(child);
    const engine = new UtilityProductionEngine(
      "/app/production-utility.js",
      undefined,
      undefined,
      () => automation,
    );

    try {
      await startAndAuthorize(engine, child, packagePath);
      child.emit("message", {
        kind: "browser-image-request",
        protocolVersion: productionUtilityProtocolVersion,
        id: `browser_generate_${attack}`,
        operation: "generate",
        payload: {
          request: {
            ...fixturePortableRequest(),
            projectIdentity: {
              projectId: identity.projectId,
              device: identity.device,
              inode: identity.inode,
            },
            referenceArtifacts: [
              {
                artifactId: "local_reference_attack",
                relativePath,
                sha256: declaredSha256,
                bytes: validReferencePng.byteLength,
                mediaType: "image/png",
              },
            ],
          },
        },
      });

      await vi.waitFor(() =>
        expect(
          browserResponse(child, `browser_generate_${attack}`),
        ).toMatchObject({
          ok: false,
          problem: { code: "browser.reference_invalid", retryable: false },
        }),
      );
      expect(automation.authorizedReferenceBytes).toBeNull();
      expect(automation.generationRequests).toEqual([]);
    } finally {
      await engine.shutdown();
    }
  },
);

test("Utility cancellation aborts Main work and releases a late candidate", async () => {
  const fixture = await createAuthorizedImageBridgeFixture("cancel");
  const automation = new BlockingJimengAutomation();
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    undefined,
    undefined,
    () => automation,
  );
  mocks.fork.mockReturnValue(fixture.child);

  try {
    await startAndAuthorize(engine, fixture.child, fixture.packagePath);
    fixture.child.emit("message", {
      kind: "browser-image-request",
      protocolVersion: productionUtilityProtocolVersion,
      id: "browser_generate_cancelled",
      operation: "generate",
      payload: {
        request: {
          ...fixturePortableRequest(),
          projectIdentity: fixture.portableIdentity,
        },
      },
    });
    await vi.waitFor(() => expect(automation.generationSignal).toBeDefined());

    fixture.child.emit("message", {
      kind: "browser-image-cancel",
      protocolVersion: productionUtilityProtocolVersion,
      id: "browser_generate_cancelled",
    });
    expect(automation.generationSignal?.aborted).toBe(true);
    automation.completeGeneration(fixtureCompletedOutcome());

    await vi.waitFor(() =>
      expect(automation.releasedCandidateTokens).toEqual([
        "image_stage_fixture",
      ]),
    );
    expect(
      browserResponse(fixture.child, "browser_generate_cancelled"),
    ).toBeUndefined();
  } finally {
    await engine.shutdown();
  }
});

test("a Utility child exit releases candidate leases and closes its browser", async () => {
  const fixture = await createAuthorizedImageBridgeFixture("child_exit");
  const automation = new FixtureJimengAutomation();
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    undefined,
    undefined,
    () => automation,
  );
  mocks.fork.mockReturnValue(fixture.child);

  try {
    await startAndAuthorize(engine, fixture.child, fixture.packagePath);
    fixture.child.emit("message", {
      kind: "browser-image-request",
      protocolVersion: productionUtilityProtocolVersion,
      id: "browser_generate_before_child_exit",
      operation: "generate",
      payload: {
        request: {
          ...fixturePortableRequest(),
          projectIdentity: fixture.portableIdentity,
        },
      },
    });
    await vi.waitFor(() =>
      expect(
        browserResponse(fixture.child, "browser_generate_before_child_exit"),
      ).toBeDefined(),
    );

    fixture.child.emit("exit", 17);
    await vi.waitFor(() => {
      expect(automation.releasedCandidateTokens).toEqual([
        "image_stage_fixture",
      ]);
      expect(automation.closeCalls).toBe(1);
    });
  } finally {
    await engine.shutdown();
  }
});

test("Main expires an unacknowledged browser candidate lease", async () => {
  const fixture = await createAuthorizedImageBridgeFixture("ttl");
  const automation = new FixtureJimengAutomation();
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    undefined,
    undefined,
    () => automation,
  );
  mocks.fork.mockReturnValue(fixture.child);

  try {
    await startAndAuthorize(engine, fixture.child, fixture.packagePath);
    vi.useFakeTimers();
    fixture.child.emit("message", {
      kind: "browser-image-request",
      protocolVersion: productionUtilityProtocolVersion,
      id: "browser_generate_expiring",
      operation: "generate",
      payload: {
        request: {
          ...fixturePortableRequest(),
          projectIdentity: fixture.portableIdentity,
        },
      },
    });
    await vi.waitFor(() =>
      expect(
        browserResponse(fixture.child, "browser_generate_expiring"),
      ).toBeDefined(),
    );

    await vi.advanceTimersByTimeAsync(10 * 60 * 1_000);
    expect(automation.releasedCandidateTokens).toEqual(["image_stage_fixture"]);
  } finally {
    vi.useRealTimers();
    await engine.shutdown();
  }
});

class FakeUtilityProcess extends EventEmitter {
  readonly posted: unknown[] = [];
  killed = false;

  constructor(
    private readonly identity: {
      schemaVersion: number;
      projectId: string;
      packagePath: string;
      device: string;
      inode: string;
    },
  ) {
    super();
  }

  postMessage(message: unknown): void {
    this.posted.push(message);
    if (!isRecord(message)) {
      return;
    }
    if (message.kind === "shutdown" && typeof message.id === "string") {
      queueMicrotask(() =>
        this.emit("message", {
          kind: "shutdown-complete",
          protocolVersion: productionUtilityProtocolVersion,
          id: message.id,
        }),
      );
      return;
    }
    if (message.kind !== "request" || typeof message.id !== "string") {
      return;
    }
    if (
      message.operation === "execute" &&
      isRecord(message.payload) &&
      (message.payload.type === "project.open" ||
        message.payload.type === "project.resume" ||
        message.payload.type === "project.close")
    ) {
      const response: ProductionUtilityResponse = {
        kind: "response",
        protocolVersion: productionUtilityProtocolVersion,
        id: message.id,
        ok: true,
        value: {
          commandId: message.payload.commandId,
          status: "accepted",
        },
      };
      queueMicrotask(() => this.emit("message", response));
      return;
    }
    if (
      message.operation === "inspect" &&
      isRecord(message.payload) &&
      message.payload.type === "project.runtime_identity"
    ) {
      const response: ProductionUtilityResponse = {
        kind: "response",
        protocolVersion: productionUtilityProtocolVersion,
        id: message.id,
        ok: true,
        value: this.identity,
      };
      queueMicrotask(() => this.emit("message", response));
    }
  }

  kill(): boolean {
    this.killed = true;
    return true;
  }
}

class CandidateTransportUtilityProcess extends FakeUtilityProcess {
  constructor(
    identity: ConstructorParameters<typeof FakeUtilityProcess>[0],
    private readonly candidateMediaReference: unknown,
  ) {
    super(identity);
  }

  override postMessage(message: unknown): void {
    super.postMessage(message);
    if (
      !isRecord(message) ||
      message.kind !== "request" ||
      typeof message.id !== "string" ||
      !isRecord(message.payload)
    ) {
      return;
    }
    const requestId = message.id;
    const payload = message.payload;
    if (
      message.operation === "execute" &&
      payload.type === "episode.images.selection.set" &&
      typeof payload.commandId === "string"
    ) {
      const commandId = payload.commandId;
      queueMicrotask(() =>
        this.emit("message", {
          kind: "response",
          protocolVersion: productionUtilityProtocolVersion,
          id: requestId,
          ok: true,
          value: {
            commandId,
            status: "accepted",
          },
        } satisfies ProductionUtilityResponse),
      );
      return;
    }
    if (
      message.operation === "inspect" &&
      payload.type === "episode.candidate_image_media"
    ) {
      queueMicrotask(() =>
        this.emit("message", {
          kind: "response",
          protocolVersion: productionUtilityProtocolVersion,
          id: requestId,
          ok: true,
          value: this.candidateMediaReference,
        } satisfies ProductionUtilityResponse),
      );
    }
  }
}

class FixtureJimengAutomation implements JimengBrowserAutomation {
  readonly adapterVersion = "jimeng-browser/v1" as const;
  readonly generationRequests: JimengBrowserAutomationGenerationRequest[] = [];
  readonly generationCheckpoints: Array<BrowserImageGenerationCheckpoint | null> =
    [];
  readonly releasedReferenceTokens: string[] = [];
  readonly releasedCandidateTokens: string[] = [];
  authorizedReferenceBytes: Buffer | null = null;
  closeCalls = 0;
  generationOutcome: BrowserImageGenerationOutcome = fixtureCompletedOutcome();

  async open() {
    return { status: "ready" as const };
  }

  async acknowledgeHumanTakeover() {
    return { status: "ready" as const };
  }

  async authorizeReferenceUpload(grant: BrowserImageReferenceUploadGrant) {
    const bytes = Buffer.from(grant.bytes);
    expect(bytes.byteLength).toBe(grant.byteLength);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(
      grant.expectedSha256,
    );
    this.authorizedReferenceBytes = bytes;
    return {
      adapterVersion: "jimeng-browser/v1" as const,
      token: "reference_cap_fixture",
    };
  }

  async releaseReferenceUpload(token: string): Promise<void> {
    this.releasedReferenceTokens.push(token);
  }

  async generate(
    request: JimengBrowserAutomationGenerationRequest,
    checkpoint?: BrowserImageGenerationCheckpoint,
  ): Promise<BrowserImageGenerationOutcome> {
    this.generationRequests.push(structuredClone(request));
    this.generationCheckpoints.push(
      checkpoint === undefined ? null : structuredClone(checkpoint),
    );
    return structuredClone(this.generationOutcome);
  }

  async releaseStagedCandidate(stagingToken: string): Promise<void> {
    this.releasedCandidateTokens.push(stagingToken);
  }

  async close(): Promise<void> {
    this.closeCalls += 1;
  }
}

class BlockingJimengAutomation extends FixtureJimengAutomation {
  generationSignal: AbortSignal | undefined;
  private resolveGeneration:
    ((value: BrowserImageGenerationOutcome) => void) | null = null;

  override async generate(
    request: JimengBrowserAutomationGenerationRequest,
    _checkpoint?: BrowserImageGenerationCheckpoint,
    signal?: AbortSignal,
  ): Promise<BrowserImageGenerationOutcome> {
    this.generationRequests.push(structuredClone(request));
    this.generationSignal = signal;
    return new Promise((resolve) => {
      this.resolveGeneration = resolve;
    });
  }

  completeGeneration(value: BrowserImageGenerationOutcome): void {
    this.resolveGeneration?.(value);
  }
}

async function startAndAuthorize(
  engine: UtilityProductionEngine,
  child: FakeUtilityProcess,
  packagePath: string,
): Promise<void> {
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;
  await engine.execute({
    type: "project.open",
    commandId: "command_open_image_bridge",
    input: { packagePath },
  });
}

async function startEngine(
  engine: UtilityProductionEngine,
  child: FakeUtilityProcess,
): Promise<void> {
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;
}

function candidateTransportRequest(
  child: FakeUtilityProcess,
  operation: "execute" | "inspect",
  type: "episode.images.selection.set" | "episode.candidate_image_media",
): Record<string, unknown> {
  const request = child.posted.find(
    (message): message is Record<string, unknown> =>
      isRecord(message) &&
      message.kind === "request" &&
      message.operation === operation &&
      isRecord(message.payload) &&
      message.payload.type === type,
  );
  if (request === undefined) {
    throw new Error(`Expected Utility transport request for ${type}.`);
  }
  return request;
}

function browserResponse(
  child: FakeUtilityProcess,
  id: string,
): Record<string, unknown> | undefined {
  return child.posted.find(
    (message): message is Record<string, unknown> =>
      isRecord(message) &&
      message.kind === "browser-image-response" &&
      message.id === id,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fixturePortableRequest() {
  return {
    projectIdentity: {
      projectId: "project_image_bridge",
      device: "1",
      inode: "2",
    },
    shotId: "shot_1",
    generationInputSha256: "b".repeat(64),
    model: "jimeng-4.6" as const,
    quality: "2k" as const,
    sourceRatio: "16:9" as const,
    prompt: "雨夜中的霓虹街道",
    negativePrompt: "",
    requestedCandidates: 4 as const,
    referenceArtifacts: [],
  };
}

type CandidateSelectionCommand = Extract<
  ProductionCommand,
  { type: "episode.images.selection.set" }
>;

function fixtureCandidateSelectionCommand(): CandidateSelectionCommand {
  return {
    type: "episode.images.selection.set",
    commandId: "command_select_candidate_fixture_001_01",
    input: {
      episodeId: "episode_fixture_001",
      shotId: "shot_fixture_001",
      generationInputSha256: "b".repeat(64),
      candidateId: "candidate_fixture_001_01",
      candidateOrdinal: 1,
      candidateArtifactSha256: "c".repeat(64),
      expectedProjectRevision: "a".repeat(64),
      expectedCandidateManifestRevision: 2,
      expectedSelectionManifestRevision: 1,
    },
  };
}

type CandidateMediaQuery = Extract<
  ProductionQuery,
  { type: "episode.candidate_image_media" }
>;

function fixtureCandidateMediaQuery(): CandidateMediaQuery {
  return {
    type: "episode.candidate_image_media",
    input: {
      episodeId: "episode_fixture_001",
      shotId: "shot_fixture_001",
      candidateId: "candidate_fixture_001_01",
    },
  };
}

function fixtureCandidateMediaReference(): EpisodeCandidateImageMediaReference {
  const query = fixtureCandidateMediaQuery();
  const sha256 = "c".repeat(64);
  return {
    ...query.input,
    projectRevision: "a".repeat(64),
    candidateManifestRevision: 2,
    relativePath:
      `episodes/${query.input.episodeId}/images/${query.input.shotId}/` +
      `candidate_01.${sha256}.png`,
    sha256,
    mediaType: "image/png",
    bytes: 68,
  };
}

function fixtureRuntimeIdentity(label: string): {
  schemaVersion: number;
  projectId: string;
  packagePath: string;
  device: string;
  inode: string;
} {
  return {
    schemaVersion: 2,
    projectId: `project_${label}`,
    packagePath: `/private/tmp/${label}.staticcomic`,
    device: "1",
    inode: "2",
  };
}

function fixtureCompletedOutcome(): BrowserImageGenerationOutcome {
  return {
    status: "completed",
    submissionId: "submission_fixture",
    candidates: [
      {
        ordinal: 1,
        stagingToken: "image_stage_fixture",
        stagingPath: "/private/tmp/image_stage_fixture.png",
        byteLength: 68,
        sha256: "c".repeat(64),
        mediaType: "image/png",
        width: 2_560,
        height: 1_440,
      },
    ],
    failedOrdinals: [2, 3, 4],
  };
}

function fixtureCompletedWebpOutcome(): BrowserImageGenerationOutcome {
  return {
    status: "completed",
    submissionId: "submission_fixture",
    candidates: [
      {
        ordinal: 1,
        stagingToken: "image_stage_fixture",
        stagingPath: "/private/tmp/image_stage_fixture.webp",
        byteLength: 10_454,
        sha256: "d".repeat(64),
        mediaType: "image/webp",
        width: 203,
        height: 360,
      },
    ],
    failedOrdinals: [2, 3, 4],
  };
}

async function createAuthorizedImageBridgeFixture(label: string): Promise<{
  packagePath: string;
  child: FakeUtilityProcess;
  portableIdentity: {
    projectId: string;
    device: string;
    inode: string;
  };
}> {
  const rootPath = await mkdtemp(
    join(tmpdir(), `static-comic-utility-image-${label}-`),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, `${label}.staticcomic`);
  await mkdir(packagePath, { recursive: true });
  const metadata = await lstat(packagePath, { bigint: true });
  const portableIdentity = {
    projectId: `project_image_${label}`,
    device: metadata.dev.toString(),
    inode: metadata.ino.toString(),
  };
  return {
    packagePath,
    child: new FakeUtilityProcess({
      schemaVersion: 2,
      ...portableIdentity,
      packagePath,
    }),
    portableIdentity,
  };
}
