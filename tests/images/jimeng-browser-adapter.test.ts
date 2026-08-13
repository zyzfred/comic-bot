import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, expect, test } from "vitest";

import fixtureSelectors from "./fixtures/jimeng-browser-adapter.fixture.v1.json";
import productionSelectors from "../../src/images/jimeng-browser-adapter.v1.json";
import {
  createJimengBrowserImageGeneratorForTesting,
  JIMENG_PRODUCTION_CANDIDATE_ORIGINS,
  type JimengBrowserSelectorPack,
} from "../../src/images/jimeng-browser-adapter";
import type { JimengBrowserAutomationGenerationRequest } from "../../src/images/browser-image-generator";

const chromeExecutablePath =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAkAAAAQAQAAAADsM2juAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAACYktHRAAB3YoTpAAAAAd0SU1FB+oHHQAgOjjQPAYAAAAldEVYdGRhdGU6Y3JlYXRlADIwMjYtMDctMjlUMDA6MzI6NTgrMDA6MDDbDN8fAAAAJXRFWHRkYXRlOm1vZGlmeQAyMDI2LTA3LTI5VDAwOjMyOjU4KzAwOjAwqlFnowAAACh0RVh0ZGF0ZTp0aW1lc3RhbXAAMjAyNi0wNy0yOVQwMDozMjo1OCswMDowMP1ERnwAAAAMSURBVAjXY2AgDQAAADAAAceqhY4AAAAASUVORK5CYII=",
  "base64",
);
const webp9x16 = (() => {
  const bytes = Buffer.from(
    "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
    "base64",
  );
  bytes.writeUInt16LE(9, 26);
  bytes.writeUInt16LE(16, 28);
  return bytes;
})();
const webp360x203 = sizedFixtureWebp(360, 203);
const webp2560x1440 = sizedFixtureWebp(2_560, 1_440);
const freshReferencePng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const execFileAsync = promisify(execFile);

const temporaryRoots: string[] = [];
const typedProductionSelectors =
  productionSelectors as unknown as JimengBrowserSelectorPack;
const productionAuthenticationFixtureSelectors = {
  ...fixtureSelectors,
  states: {
    ...fixtureSelectors.states,
    loginRequired: productionSelectors.states.loginRequired,
    ready: productionSelectors.states.ready,
  },
} as typeof fixtureSelectors & { adapterVersion: "jimeng-browser/v1" };

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("production selectors never reuse the local fixture data attributes", () => {
  expect(JSON.stringify(productionSelectors)).not.toContain("data-jimeng-");
  expect(productionSelectors.adapterVersion).toBe("jimeng-browser/v1");
});

test("production download origins include the current JiMeng p11 CDN shard", () => {
  expect(JIMENG_PRODUCTION_CANDIDATE_ORIGINS).toContain(
    "https://p11-dreamina-sign.byteimg.com",
  );
  expect(JIMENG_PRODUCTION_CANDIDATE_ORIGINS).not.toContain(
    "https://byteimg.com",
  );
});

test("production selectors wait for the rendered unauthenticated page and recognize its editor", async () => {
  const fixture = await startJimengFixture({ initialStateDelayMs: 250 });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-production-selectors-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    5_000,
    typedProductionSelectors,
    1_000,
  );
  try {
    await expect(adapter.open()).resolves.toEqual({ status: "login_required" });
    await fixture.setLoginReady();
    await expect(adapter.acknowledgeHumanTakeover()).resolves.toEqual({
      status: "ready",
    });
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selectors configure the current JiMeng toolbar before one paid click", async () => {
  const fixture = await startJimengFixture({ currentToolbarControls: true });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-toolbar-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await fixture.setLoginReady();
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });
    const request = generationRequest();
    const submitting = await adapter.generate(request);
    expect(submitting.status).toBe("submitting");
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }
    await expect(
      adapter.generate(request, submitting.checkpoint),
    ).resolves.toMatchObject({
      status: "submitted",
      checkpoint: {
        submissionId: `submission_raw_${createHash("sha256")
          .update("task-20260803-001")
          .digest("hex")}`,
      },
    });
    expect(fixture.submissions).toEqual([
      {
        model: "图片 4.6",
        quality: "高清 2K",
        sourceRatio: "9:16",
        requestedCandidates: "4",
        prompt: "玄衣剑客立于雪夜城楼",
      },
    ]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selectors accept the current preconfigured JiMeng image toolbar", async () => {
  const fixture = await startJimengFixture({
    currentToolbarControls: true,
    currentToolbarAlreadyConfigured: true,
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-toolbar-preconfigured-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await fixture.setLoginReady();
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });
    const request = { ...generationRequest(), model: "jimeng-4.0" as const };
    const submitting = await adapter.generate(request);
    expect(submitting.status).toBe("submitting");
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }
    await expect(
      adapter.generate(request, submitting.checkpoint),
    ).resolves.toMatchObject({ status: "submitted" });
    expect(fixture.submissions).toEqual([
      {
        model: "图片 4.0",
        quality: "高清 2K",
        sourceRatio: "9:16",
        requestedCandidates: "4",
        prompt: "玄衣剑客立于雪夜城楼",
      },
    ]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selectors submit JiMeng 5.0 Lite with the free 2K setting", async () => {
  const fixture = await startJimengFixture({
    currentToolbarControls: true,
    currentToolbarRequestedModelOption: "图片 5.0 Lite",
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-5-lite-toolbar-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await fixture.setLoginReady();
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });
    const request = {
      ...generationRequest(),
      model: "jimeng-5.0-lite" as const,
    };
    const submitting = await adapter.generate(request);
    expect(submitting.status).toBe("submitting");
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }
    await expect(
      adapter.generate(request, submitting.checkpoint),
    ).resolves.toMatchObject({ status: "submitted" });
    expect(fixture.submissions).toEqual([
      {
        model: "图片 5.0 Lite",
        quality: "高清 2K",
        sourceRatio: "9:16",
        requestedCandidates: "4",
        prompt: "玄衣剑客立于雪夜城楼",
      },
    ]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selectors dismiss a current JiMeng promotion before configuring the toolbar", async () => {
  const fixture = await startJimengFixture({
    currentToolbarControls: true,
    currentToolbarPromotionOverlay: true,
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-toolbar-promotion-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await fixture.setLoginReady();
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });
    const request = generationRequest();
    const submitting = await adapter.generate(request);
    expect(submitting.status).toBe("submitting");
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }
    await expect(
      adapter.generate(request, submitting.checkpoint),
    ).resolves.toMatchObject({ status: "submitted" });
    expect(fixture.submissions).toHaveLength(1);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selectors choose a current JiMeng model when the page layer covers its menu item", async () => {
  const fixture = await startJimengFixture({
    currentToolbarControls: true,
    currentToolbarModelOptionOverlay: true,
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-toolbar-model-layer-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await fixture.setLoginReady();
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });
    const request = generationRequest();
    const submitting = await adapter.generate(request);
    expect(submitting.status).toBe("submitting");
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }
    await expect(
      adapter.generate(request, submitting.checkpoint),
    ).resolves.toMatchObject({ status: "submitted" });
    expect(fixture.submissions).toEqual([
      expect.objectContaining({ model: "图片 4.6" }),
    ]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selectors retain all four current JiMeng workspace results without returning to the start page", async () => {
  const fixture = await startCurrentWorkspaceFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-workspace-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });
    const request = generationRequest();
    const submitting = await adapter.generate(request);
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }

    const submitted = await adapter.generate(request, submitting.checkpoint);
    expect(submitted).toMatchObject({
      status: "submitted",
      checkpoint: {
        submissionId: `submission_raw_${createHash("sha256")
          .update("workspace-current-1")
          .digest("hex")}`,
      },
    });
    if (submitted.status !== "submitted") {
      throw new Error("expected post-click checkpoint");
    }

    const startPageLoadsBeforeCompletion = fixture.startPageLoads;
    const completed = await adapter.generate(request, submitted.checkpoint);
    expect(completed).toMatchObject({
      status: "completed",
      submissionId: submitted.checkpoint.submissionId,
    });
    if (completed.status !== "completed") {
      throw new Error("expected completed current workspace images");
    }
    expect(completed.candidates.map(({ ordinal }) => ordinal)).toEqual([
      1, 2, 3, 4,
    ]);
    await expect(
      Promise.all(
        completed.candidates.map(({ stagingPath }) => readFile(stagingPath)),
      ),
    ).resolves.toHaveLength(4);
    expect(fixture.startPageLoads).toBe(startPageLoadsBeforeCompletion);
    expect(fixture.workspaceLoads).toBe(1);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("submitted recovery resynchronizes a matching JiMeng workspace that still shows the blank creation editor", async () => {
  const fixture = await startCurrentWorkspaceFixture({
    startAtWorkspace: "workspace-current-1",
    staleWorkspaceOnFirstLoad: true,
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-stale-current-workspace-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    250,
    typedProductionSelectors,
  );
  try {
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });
    const request = generationRequest();
    const checkpoint = submittedWorkspaceCheckpoint(request);
    const completed = await adapter.generate(request, checkpoint);

    expect(completed).toMatchObject({
      status: "completed",
      submissionId: checkpoint.submissionId,
    });
    expect(fixture.submitRequests).toBe(0);
    expect(fixture.workspaceLoads).toBe(2);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("paid submission skips a transient empty workspace before checkpointing the actual JiMeng task", async () => {
  const fixture = await startCurrentWorkspaceFixture({
    transientBlankWorkspaceAfterSubmit: true,
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-transient-empty-workspace-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    1_000,
    typedProductionSelectors,
  );
  try {
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });
    const request = generationRequest();
    const submitting = await adapter.generate(request);
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }

    const submitted = await adapter.generate(request, submitting.checkpoint);

    expect(submitted).toMatchObject({
      status: "submitted",
      checkpoint: {
        submissionId: `submission_raw_${createHash("sha256")
          .update("workspace-current-2")
          .digest("hex")}`,
      },
    });
    expect(fixture.submitRequests).toBe(1);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("submitted recovery binds a stale blank workspace to the recent completed task with its exact prompt", async () => {
  const request = generationRequest();
  const fixture = await startCurrentWorkspaceFixture({
    draftPrompt: request.prompt,
    recentWorkspaceEntries: [
      {
        label: "错误的最近任务",
        workspace: "workspace-current-2",
      },
      {
        label: "正确的最近任务",
        workspace: "workspace-current-3",
      },
    ],
    resultPromptsByWorkspace: {
      "workspace-current-2": "另一个镜头的提示词",
      "workspace-current-3": request.prompt,
    },
    staleSubmittedWorkspaceWithMatchingRecentResult: true,
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-stale-submission-prompt-recovery-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  const staleSubmissionId = `submission_raw_${createHash("sha256")
    .update("workspace-current-1")
    .digest("hex")}`;
  try {
    await adapter.open();

    const resynchronized = await adapter.generate(request, {
      adapterVersion: "jimeng-browser/v1",
      phase: "submitted",
      shotId: request.shotId,
      generationInputSha256: request.generationInputSha256,
      submissionId: staleSubmissionId,
    });

    const actualSubmissionId = `submission_raw_${createHash("sha256")
      .update("workspace-current-3")
      .digest("hex")}`;
    expect(resynchronized).toEqual({
      status: "resynchronized",
      checkpoint: {
        adapterVersion: "jimeng-browser/v1",
        phase: "submitted",
        shotId: request.shotId,
        generationInputSha256: request.generationInputSha256,
        submissionId: actualSubmissionId,
      },
    });
    if (resynchronized.status !== "resynchronized") {
      throw new Error("expected recovered submission identity");
    }
    const completed = await adapter.generate(
      request,
      resynchronized.checkpoint,
    );
    expect(completed).toMatchObject({
      status: "completed",
      submissionId: actualSubmissionId,
    });
    expect(fixture.submitRequests).toBe(0);
    expect(fixture.recentWorkspaceActivations).toBe(2);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("submitted recovery refuses two recent completed tasks with the same exact prompt", async () => {
  const request = generationRequest();
  const fixture = await startCurrentWorkspaceFixture({
    draftPrompt: request.prompt,
    recentWorkspaceEntries: [
      {
        label: "重复任务一",
        workspace: "workspace-current-2",
      },
      {
        label: "重复任务二",
        workspace: "workspace-current-3",
      },
    ],
    resultPromptsByWorkspace: {
      "workspace-current-2": request.prompt,
      "workspace-current-3": request.prompt,
    },
    staleSubmittedWorkspaceWithMatchingRecentResult: true,
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-ambiguous-prompt-recovery-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await adapter.open();

    await expect(
      adapter.generate(request, {
        adapterVersion: "jimeng-browser/v1",
        phase: "submitted",
        shotId: request.shotId,
        generationInputSha256: request.generationInputSha256,
        submissionId: `submission_raw_${createHash("sha256")
          .update("workspace-current-1")
          .digest("hex")}`,
      }),
    ).rejects.toMatchObject({
      code: "browser.generation_failed",
      retryable: true,
      recoveryStage: "workspace_lookup",
    });
    expect(fixture.submitRequests).toBe(0);
    expect(fixture.recentWorkspaceActivations).toBe(2);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("submitted recovery refuses more recent tasks than it can inspect completely", async () => {
  const request = generationRequest();
  const recentWorkspaceEntries = Array.from({ length: 33 }, (_, index) => ({
    label: `最近任务 ${index + 1}`,
    workspace: `workspace-current-${index + 2}`,
  }));
  const resultPromptsByWorkspace = Object.fromEntries(
    recentWorkspaceEntries.map(({ workspace }, index) => [
      workspace,
      index === 0 || index === 32 ? request.prompt : `其他镜头 ${index}`,
    ]),
  );
  const fixture = await startCurrentWorkspaceFixture({
    draftPrompt: request.prompt,
    recentWorkspaceEntries,
    resultPromptsByWorkspace,
    staleSubmittedWorkspaceWithMatchingRecentResult: true,
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-deep-ambiguous-recovery-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    12_000,
    typedProductionSelectors,
  );
  try {
    await adapter.open();
    await expect(
      adapter.generate(request, submittedWorkspaceCheckpoint(request)),
    ).rejects.toMatchObject({
      code: "browser.generation_failed",
      recoveryStage: "workspace_lookup",
    });
    expect(fixture.submitRequests).toBe(0);
    expect(fixture.recentWorkspaceActivations).toBe(0);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test.each([
  ["login_required", { status: "login_required" }],
  [
    "verification_required",
    {
      status: "verification_required",
      checkpoint: submittedWorkspaceCheckpoint(generationRequest()),
    },
  ],
] as const)(
  "submitted recovery preserves %s reached from a recent task",
  async (sessionState, expected) => {
    const request = generationRequest();
    const fixture = await startCurrentWorkspaceFixture({
      draftPrompt: request.prompt,
      recentWorkspaceEntries: [
        { label: "最近任务", workspace: "workspace-current-2" },
      ],
      recentWorkspaceSessionByWorkspace: {
        "workspace-current-2": sessionState,
      },
      staleSubmittedWorkspaceWithMatchingRecentResult: true,
    });
    const rootPath = await mkdtemp(
      join(tmpdir(), `static-comic-jimeng-recovery-${sessionState}-`),
    );
    temporaryRoots.push(rootPath);
    const adapter = testAdapter(
      rootPath,
      fixture.url,
      [],
      undefined,
      2_000,
      typedProductionSelectors,
    );
    try {
      await adapter.open();
      await expect(
        adapter.generate(request, submittedWorkspaceCheckpoint(request)),
      ).resolves.toEqual(expected);
      expect(fixture.submitRequests).toBe(0);
      expect(fixture.recentWorkspaceActivations).toBe(1);
    } finally {
      await adapter.close();
      await fixture.close();
    }
  },
  30_000,
);

test("production selectors download each 2K original instead of persisting its workspace thumbnail", async () => {
  const fixture = await startCurrentWorkspaceFixture({
    candidateBody: webp360x203,
    candidateMediaType: "image/webp",
    originalCandidateBody: webp2560x1440,
    originalCandidateMediaType: "image/webp",
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-workspace-originals-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await adapter.open();
    const completed = await runPaidGeneration(adapter, {
      ...generationRequest(),
      sourceRatio: "16:9",
    });
    expect(completed.status).toBe("completed");
    if (completed.status !== "completed") {
      throw new Error("expected four downloaded workspace originals");
    }
    expect(
      completed.candidates.map(({ ordinal, width, height, byteLength }) => ({
        ordinal,
        width,
        height,
        byteLength,
      })),
    ).toEqual(
      [1, 2, 3, 4].map((ordinal) => ({
        ordinal,
        width: 2_560,
        height: 1_440,
        byteLength: webp2560x1440.byteLength,
      })),
    );
    await expect(
      Promise.all(
        completed.candidates.map(({ stagingPath }) => readFile(stagingPath)),
      ),
    ).resolves.toEqual([
      webp2560x1440,
      webp2560x1440,
      webp2560x1440,
      webp2560x1440,
    ]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test.each([
  ["after the download event", true],
  ["during the provider blob fetch", false],
] as const)(
  "a stalled workspace original download %s is cancelled within the adapter timeout",
  async (_phase, directOriginalDownload) => {
    const fixture = await startCurrentWorkspaceFixture({
      directOriginalDownload,
      originalCandidateBody: webp2560x1440,
      originalCandidateMediaType: "image/webp",
      originalDownloadDelayMs: 5_000,
    });
    const rootPath = await mkdtemp(
      join(tmpdir(), "static-comic-jimeng-current-workspace-stalled-download-"),
    );
    temporaryRoots.push(rootPath);
    const adapter = testAdapter(
      rootPath,
      fixture.url,
      [],
      undefined,
      250,
      typedProductionSelectors,
    );
    try {
      await adapter.open();
      const startedAt = Date.now();
      await expect(
        runPaidGeneration(adapter, {
          ...generationRequest(),
          sourceRatio: "16:9",
        }),
      ).rejects.toMatchObject({
        code: "browser.generation_failed",
        recoveryStage: "candidate_download",
      });
      expect(Date.now() - startedAt).toBeLessThan(3_000);
      expect(fixture.originalDownloadRequests).toBe(4);
      expect(fixture.originalDownloadCancellations).toBe(4);
      await expect(
        readdir(join(rootPath, "candidate-staging")).catch(() => []),
      ).resolves.toEqual([]);
    } finally {
      await adapter.close();
      await fixture.close();
    }
  },
  30_000,
);

test("a declared oversized blob original is aborted before its body is buffered", async () => {
  const fixture = await startCurrentWorkspaceFixture({
    originalCandidateBody: webp2560x1440,
    originalCandidateMediaType: "image/webp",
    originalDeclaredLengthBytes: 24 * 1024 * 1024 + 1,
    originalDownloadDelayMs: 5_000,
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-workspace-oversized-download-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await adapter.open();
    const startedAt = Date.now();
    await expect(
      runPaidGeneration(adapter, {
        ...generationRequest(),
        sourceRatio: "16:9",
      }),
    ).rejects.toMatchObject({
      code: "browser.generation_failed",
      recoveryStage: "candidate_download",
    });
    expect(Date.now() - startedAt).toBeLessThan(3_000);
    expect(fixture.originalDownloadRequests).toBe(4);
    expect(fixture.originalDownloadCancellations).toBe(4);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production recovery keeps the four-image result when a later derivative shares its workspace", async () => {
  const fixture = await startCurrentWorkspaceFixture({
    trailingSingleResult: true,
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-workspace-derivative-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await adapter.open();
    const completed = await runPaidGeneration(adapter, generationRequest());
    expect(completed.status).toBe("completed");
    if (completed.status !== "completed") {
      throw new Error("expected the original four-image result");
    }
    expect(completed.candidates.map(({ ordinal }) => ordinal)).toEqual([
      1, 2, 3, 4,
    ]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selectors accept the exact visible completion label outside a button", async () => {
  const fixture = await startCurrentWorkspaceFixture({
    completedMarkerTag: "span",
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-workspace-marker-label-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    250,
    typedProductionSelectors,
  );
  try {
    await adapter.open();
    const completed = await runPaidGeneration(adapter, generationRequest());
    expect(completed.status).toBe("completed");
    if (completed.status !== "completed") {
      throw new Error(
        "expected four images under the visible completion label",
      );
    }
    expect(completed.candidates.map(({ ordinal }) => ordinal)).toEqual([
      1, 2, 3, 4,
    ]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selectors ignore a current JiMeng result action icon while retaining its four images", async () => {
  const fixture = await startCurrentWorkspaceFixture({
    actionIcon: true,
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-workspace-action-icon-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await adapter.open();
    const request = generationRequest();
    const submitting = await adapter.generate(request);
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }
    const submitted = await adapter.generate(request, submitting.checkpoint);
    if (submitted.status !== "submitted") {
      throw new Error("expected post-click checkpoint");
    }

    const completed = await adapter.generate(request, submitted.checkpoint);
    expect(completed.status).toBe("completed");
    if (completed.status !== "completed") {
      throw new Error(
        "expected four current workspace images beside an action icon",
      );
    }
    expect(completed.candidates.map(({ ordinal }) => ordinal)).toEqual([
      1, 2, 3, 4,
    ]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selectors stage four WebP current JiMeng workspace results", async () => {
  const fixture = await startCurrentWorkspaceFixture({
    candidateBody: webp9x16,
    candidateMediaType: "image/webp",
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-workspace-webp-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await adapter.open();
    const completed = await runPaidGeneration(adapter, generationRequest());
    expect(completed.status).toBe("completed");
    if (completed.status !== "completed") {
      throw new Error("expected four completed WebP workspace candidates");
    }
    expect(completed.candidates.map(({ mediaType }) => mediaType)).toEqual([
      "image/webp",
      "image/webp",
      "image/webp",
      "image/webp",
    ]);
    await expect(
      Promise.all(
        completed.candidates.map(({ stagingPath }) => readFile(stagingPath)),
      ),
    ).resolves.toEqual([webp9x16, webp9x16, webp9x16, webp9x16]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selectors treat four current JiMeng result cards as one workspace task", async () => {
  const fixture = await startCurrentWorkspaceFixture({
    duplicateTaskCards: true,
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-workspace-duplicate-task-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await adapter.open();
    const request = generationRequest();
    const submitting = await adapter.generate(request);
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }

    const submitted = await adapter.generate(request, submitting.checkpoint);
    expect(submitted.status).toBe("submitted");
    if (submitted.status !== "submitted") {
      throw new Error("expected one post-click workspace task");
    }

    const completed = await adapter.generate(request, submitted.checkpoint);
    expect(completed.status).toBe("completed");
    if (completed.status !== "completed") {
      throw new Error("expected four completed workspace candidates");
    }
    expect(completed.candidates.map(({ ordinal }) => ordinal)).toEqual([
      1, 2, 3, 4,
    ]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selectors wait for all four current JiMeng workspace results before completing", async () => {
  const fixture = await startCurrentWorkspaceFixture({
    delayedCandidates: true,
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-workspace-delayed-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await adapter.open();
    const request = generationRequest();
    const submitting = await adapter.generate(request);
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }
    const submitted = await adapter.generate(request, submitting.checkpoint);
    if (submitted.status !== "submitted") {
      throw new Error("expected post-click checkpoint");
    }

    const completed = await adapter.generate(request, submitted.checkpoint);
    expect(completed.status).toBe("completed");
    if (completed.status !== "completed") {
      throw new Error("expected four settled current workspace images");
    }
    expect(completed.candidates.map(({ ordinal }) => ordinal)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(completed.failedOrdinals).toEqual([]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selectors preserve three current workspace images when the remaining slot is SystemBusy", async () => {
  const fixture = await startCurrentWorkspaceFixture({
    candidateOrdinals: [1, 2, 3],
    terminalFailure: "SystemBusy",
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-workspace-incomplete-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    250,
    typedProductionSelectors,
  );
  try {
    await adapter.open();
    const request = generationRequest();
    const submitting = await adapter.generate(request);
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }
    const submitted = await adapter.generate(request, submitting.checkpoint);
    if (submitted.status !== "submitted") {
      throw new Error("expected post-click checkpoint");
    }

    const completed = await adapter.generate(request, submitted.checkpoint);
    expect(completed.status).toBe("completed");
    if (completed.status !== "completed") {
      throw new Error("expected a terminal partial workspace result");
    }
    expect(completed.candidates.map(({ ordinal }) => ordinal)).toEqual([
      1, 2, 3,
    ]);
    expect(completed.failedOrdinals).toEqual([4]);
    expect(completed.incompleteReason).toBe("provider_busy");
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selectors retain a terminal two-image workspace without inventing candidates", async () => {
  const fixture = await startCurrentWorkspaceFixture({
    candidateOrdinals: [1, 2],
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-workspace-two-images-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await adapter.open();
    const completed = await runPaidGeneration(adapter, generationRequest());
    expect(completed.status).toBe("completed");
    if (completed.status !== "completed") {
      throw new Error("expected a terminal partial workspace result");
    }
    expect(completed.candidates.map(({ ordinal }) => ordinal)).toEqual([1, 2]);
    expect(completed.failedOrdinals).toEqual([3, 4]);
    expect(completed.incompleteReason).toBe("result_incomplete");
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selectors preserve source ordinals when a middle workspace slot is SystemBusy", async () => {
  const fixture = await startCurrentWorkspaceFixture({
    candidateOrdinals: [1, 3, 4],
    terminalFailure: "SystemBusy",
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-workspace-middle-busy-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await adapter.open();
    const completed = await runPaidGeneration(adapter, generationRequest());
    expect(completed.status).toBe("completed");
    if (completed.status !== "completed") {
      throw new Error("expected a terminal partial workspace result");
    }
    expect(completed.candidates.map(({ ordinal }) => ordinal)).toEqual([
      1, 3, 4,
    ]);
    expect(completed.failedOrdinals).toEqual([2]);
    expect(completed.incompleteReason).toBe("provider_busy");
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selectors classify an all-SystemBusy workspace without waiting for the task timeout", async () => {
  const fixture = await startCurrentWorkspaceFixture({
    candidateOrdinals: [],
    omitCompletedMarker: true,
    terminalFailure: "SystemBusy",
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-workspace-busy-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await adapter.open();
    const request = generationRequest();
    const submitting = await adapter.generate(request);
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }
    const submitted = await adapter.generate(request, submitting.checkpoint);
    if (submitted.status !== "submitted") {
      throw new Error("expected post-click checkpoint");
    }

    await expect(
      adapter.generate(request, submitted.checkpoint),
    ).rejects.toMatchObject({
      code: "browser.provider_busy",
      recoveryStage: "candidate_collection",
    });
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production recovery classifies rejected current workspace image bytes as candidate download", async () => {
  const fixture = await startCurrentWorkspaceFixture({
    candidateBody: freshReferencePng,
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-workspace-download-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await adapter.open();
    await expect(
      runPaidGeneration(adapter, generationRequest()),
    ).rejects.toMatchObject({
      code: "browser.generation_failed",
      recoveryStage: "candidate_download",
    });
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selector takeover keeps a verified current JiMeng workspace in place", async () => {
  const fixture = await startCurrentWorkspaceFixture({
    verificationDelayMs: 250,
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-workspace-takeover-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await adapter.open();
    const request = generationRequest();
    const submitting = await adapter.generate(request);
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }
    const submitted = await adapter.generate(request, submitting.checkpoint);
    if (submitted.status !== "submitted") {
      throw new Error("expected post-click checkpoint");
    }

    await expect(
      adapter.generate(request, submitted.checkpoint),
    ).resolves.toEqual({
      status: "verification_required",
      checkpoint: submitted.checkpoint,
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const startPageLoadsBeforeTakeover = fixture.startPageLoads;
    await expect(adapter.acknowledgeHumanTakeover()).resolves.toEqual({
      status: "ready",
    });
    expect(fixture.startPageLoads).toBe(startPageLoadsBeforeTakeover);

    const completed = await adapter.generate(request, submitted.checkpoint);
    expect(completed).toMatchObject({
      status: "completed",
      submissionId: submitted.checkpoint.submissionId,
    });
    expect(fixture.startPageLoads).toBe(startPageLoadsBeforeTakeover);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("a missing current JiMeng workspace never reloads the start page during submitted-task recovery", async () => {
  const fixture = await startCurrentWorkspaceFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-workspace-recovery-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    250,
    typedProductionSelectors,
  );
  try {
    await adapter.open();
    const startPageLoadsBeforeRecovery = fixture.startPageLoads;
    await expect(
      adapter.generate(generationRequest(), {
        adapterVersion: "jimeng-browser/v1",
        phase: "submitted",
        shotId: "shot_fixture_001",
        generationInputSha256: "a".repeat(64),
        submissionId: `submission_raw_${createHash("sha256")
          .update("workspace-current-1")
          .digest("hex")}`,
      }),
    ).rejects.toMatchObject({ code: "browser.generation_failed" });
    expect(fixture.startPageLoads).toBe(startPageLoadsBeforeRecovery);
    expect(fixture.workspaceLoads).toBe(0);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selectors recover a submitted workspace from its matching recent-task link", async () => {
  const fixture = await startCurrentWorkspaceFixture({
    recentWorkspaceLinks: ["workspace-unrelated-1", "workspace-current-1"],
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-workspace-history-recovery-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await adapter.open();
    const completed = await adapter.generate(generationRequest(), {
      adapterVersion: "jimeng-browser/v1",
      phase: "submitted",
      shotId: "shot_fixture_001",
      generationInputSha256: "a".repeat(64),
      submissionId: `submission_raw_${createHash("sha256")
        .update("workspace-current-1")
        .digest("hex")}`,
    });

    expect(completed.status).toBe("completed");
    if (completed.status !== "completed") {
      throw new Error("expected recovered current workspace images");
    }
    expect(completed.candidates.map(({ ordinal }) => ordinal)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(fixture.startPageLoads).toBe(1);
    expect(fixture.workspaceLoads).toBe(1);
    expect(fixture.submitRequests).toBe(0);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selectors recover clickable workspace results from matching dedicated-browser history", async () => {
  const fixture = await startCurrentWorkspaceFixture({
    actionIcon: true,
    clickableCandidates: true,
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-workspace-browser-history-"),
  );
  temporaryRoots.push(rootPath);
  const bootstrap = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  await bootstrap.open();
  await bootstrap.close();
  await writeBrowserHistory(
    join(rootPath, "dedicated-profile"),
    `${new URL(fixture.url).origin}/ai-tool/generate?workspace=workspace-current-1`,
  );
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await adapter.open();
    const startPageLoadsBeforeRecovery = fixture.startPageLoads;
    const completed = await adapter.generate(generationRequest(), {
      adapterVersion: "jimeng-browser/v1",
      phase: "submitted",
      shotId: "shot_fixture_001",
      generationInputSha256: "a".repeat(64),
      submissionId: `submission_raw_${createHash("sha256")
        .update("workspace-current-1")
        .digest("hex")}`,
    });

    expect(completed.status).toBe("completed");
    if (completed.status !== "completed") {
      throw new Error("expected clickable recovered workspace images");
    }
    expect(completed.candidates.map(({ ordinal }) => ordinal)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(fixture.startPageLoads).toBe(startPageLoadsBeforeRecovery);
    expect(fixture.workspaceLoads).toBe(1);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("submitted recovery accepts query variants for one matching dedicated-browser workspace", async () => {
  const fixture = await startCurrentWorkspaceFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-workspace-history-query-variants-"),
  );
  temporaryRoots.push(rootPath);
  const bootstrap = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  await bootstrap.open();
  await bootstrap.close();
  const workspaceOrigin = new URL(fixture.url).origin;
  await writeBrowserHistory(
    join(rootPath, "dedicated-profile"),
    `${workspaceOrigin}/ai-tool/generate?workspace=workspace-current-1`,
  );
  await writeBrowserHistory(
    join(rootPath, "dedicated-profile"),
    `${workspaceOrigin}/ai-tool/generate?workspace=workspace-current-1&type=image`,
  );
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await adapter.open();
    const completed = await adapter.generate(generationRequest(), {
      adapterVersion: "jimeng-browser/v1",
      phase: "submitted",
      shotId: "shot_fixture_001",
      generationInputSha256: "a".repeat(64),
      submissionId: `submission_raw_${createHash("sha256")
        .update("workspace-current-1")
        .digest("hex")}`,
    });

    expect(completed.status).toBe("completed");
    expect(fixture.workspaceLoads).toBe(1);
    expect(fixture.submitRequests).toBe(0);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("submitted recovery can move from one verified history workspace to the next", async () => {
  const fixture = await startCurrentWorkspaceFixture({
    clickableCandidates: true,
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-sequential-workspace-history-"),
  );
  temporaryRoots.push(rootPath);
  const bootstrap = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  await bootstrap.open();
  await bootstrap.close();
  const workspaceOrigin = new URL(fixture.url).origin;
  await writeBrowserHistory(
    join(rootPath, "dedicated-profile"),
    `${workspaceOrigin}/ai-tool/generate?workspace=workspace-current-1`,
  );
  await writeBrowserHistory(
    join(rootPath, "dedicated-profile"),
    `${workspaceOrigin}/ai-tool/generate?workspace=workspace-current-2`,
  );
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  const checkpoint = (ordinal: 1 | 2) => ({
    adapterVersion: "jimeng-browser/v1" as const,
    phase: "submitted" as const,
    shotId: `shot_fixture_00${ordinal}`,
    generationInputSha256: (ordinal === 1 ? "a" : "b").repeat(64),
    submissionId: `submission_raw_${createHash("sha256")
      .update(`workspace-current-${ordinal}`)
      .digest("hex")}`,
  });
  try {
    await adapter.open();
    const first = await adapter.generate(generationRequest(), checkpoint(1));
    expect(first.status).toBe("completed");
    const secondRequest = {
      ...generationRequest(),
      shotId: "shot_fixture_002",
      generationInputSha256: "b".repeat(64),
    };
    const second = await adapter.generate(secondRequest, checkpoint(2));
    expect(second.status).toBe("completed");
    expect(fixture.workspaceLoads).toBe(2);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selectors hash a long opaque native task ID in the pre-click baseline", async () => {
  const legacyTaskId = `task-history-${"x".repeat(256)}`;
  const fixture = await startJimengFixture({
    currentToolbarControls: true,
    currentToolbarLegacyTask: legacyTaskId,
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-toolbar-baseline-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await fixture.setLoginReady();
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });

    await expect(adapter.generate(generationRequest())).resolves.toMatchObject({
      status: "submitting",
      checkpoint: {
        baselineSubmissionIds: [
          `submission_raw_${createHash("sha256")
            .update(legacyTaskId)
            .digest("hex")}`,
        ],
      },
    });
    expect(fixture.submissions).toEqual([]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("production selectors classify an oversized native task identifier before configuration", async () => {
  const fixture = await startJimengFixture({
    currentToolbarControls: true,
    currentToolbarLegacyTask: `task-history-${"x".repeat(513)}`,
  });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-current-toolbar-invalid-task-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    2_000,
    typedProductionSelectors,
  );
  try {
    await fixture.setLoginReady();
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });
    await expect(adapter.generate(generationRequest())).rejects.toMatchObject({
      code: "browser.page_state_invalid",
      retryable: false,
    });
    expect(fixture.submissions).toEqual([]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("a rejected session inspection remains a page problem instead of a Chrome problem", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-page-problem-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url, [], undefined, 5_000, {
    ...fixtureSelectors,
    adapterVersion: "jimeng-browser/v1",
    states: {
      ...fixtureSelectors.states,
      verificationRequired: "[data-invalid=",
    },
  });
  try {
    await expect(adapter.open()).rejects.toMatchObject({
      code: "browser.page_unavailable",
    });
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("a rejected generation control selector remains a page problem", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-generation-page-problem-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url, [], undefined, 5_000, {
    ...fixtureSelectors,
    adapterVersion: "jimeng-browser/v1",
    controls: {
      ...fixtureSelectors.controls,
      model: "[data-invalid=",
    },
  });
  try {
    await fixture.setLoginReady();
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });
    await expect(adapter.generate(generationRequest())).rejects.toMatchObject({
      code: "browser.page_unavailable",
    });
    expect(fixture.submissions).toEqual([]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("a generation page that disappears during configuration remains a page problem", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-configuration-page-problem-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url, [], undefined, 500);
  try {
    await fixture.setLoginReady();
    await fixture.makePageUnavailableDuringConfiguration();
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });
    await expect(adapter.generate(generationRequest())).rejects.toMatchObject({
      code: "browser.page_unavailable",
    });
    expect(fixture.submissions).toEqual([]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("a delayed login state blocks a live submitting permit before any paid click", async () => {
  const fixture = await startJimengFixture({ initialStateDelayMs: 500 });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-delayed-paid-auth-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    5_000,
    productionAuthenticationFixtureSelectors,
    1_000,
  );
  try {
    await fixture.setLoginReady();
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });
    const submitting = await adapter.generate(generationRequest());
    expect(submitting.status).toBe("submitting");
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }
    await fixture.setLoginExpired();
    await expect(
      adapter.generate(generationRequest(), submitting.checkpoint),
    ).resolves.toEqual({ status: "login_required" });
    expect(fixture.submissions).toEqual([]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("an editor that disappears during authentication settling is never cached as ready", async () => {
  const fixture = await startJimengFixture({ transientReadyDisappearMs: 250 });
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-transient-ready-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    fixture.url,
    [],
    undefined,
    5_000,
    productionAuthenticationFixtureSelectors,
    500,
  );
  try {
    await expect(adapter.open()).rejects.toMatchObject({
      code: "browser.page_unavailable",
    });
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("a paid generation durably exposes submitting and submitted checkpoints before polling", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-checkpoint-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url);
  try {
    await fixture.setLoginReady();
    await adapter.open();

    const submitting = await adapter.generate(generationRequest());
    expect(submitting).toMatchObject({
      status: "submitting",
      checkpoint: {
        adapterVersion: "jimeng-browser/v1",
        phase: "submitting",
        shotId: "shot_fixture_001",
        generationInputSha256: "a".repeat(64),
        baselineSubmissionIds: [],
      },
    });
    expect(fixture.submissions).toEqual([]);
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }

    const submitted = await adapter.generate(
      generationRequest(),
      submitting.checkpoint,
    );
    expect(submitted).toEqual({
      status: "submitted",
      checkpoint: {
        adapterVersion: "jimeng-browser/v1",
        phase: "submitted",
        shotId: "shot_fixture_001",
        generationInputSha256: "a".repeat(64),
        submissionId: "submission_1",
      },
    });
    expect(fixture.submissions).toHaveLength(1);
    if (submitted.status !== "submitted") {
      throw new Error("expected post-click checkpoint");
    }

    await expect(
      adapter.generate(generationRequest(), submitted.checkpoint),
    ).resolves.toEqual({
      status: "verification_required",
      checkpoint: submitted.checkpoint,
    });
    expect(fixture.submissions).toHaveLength(1);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("a paid submission waits for restored JiMeng login and consumes its live permit exactly once", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-login-gate-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url);
  try {
    await fixture.setLoginReady();
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });

    const submitting = await adapter.generate(generationRequest());
    expect(submitting).toMatchObject({
      status: "submitting",
      checkpoint: { phase: "submitting" },
    });
    expect(fixture.submissions).toEqual([]);
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }

    await fixture.setLoginExpired();
    await expect(
      adapter.generate(generationRequest(), submitting.checkpoint),
    ).resolves.toEqual({ status: "login_required" });
    expect(fixture.submissions).toEqual([]);

    await fixture.setLoginReady();
    await expect(adapter.acknowledgeHumanTakeover()).resolves.toEqual({
      status: "ready",
    });
    const submitted = await adapter.generate(
      generationRequest(),
      submitting.checkpoint,
    );
    expect(submitted).toMatchObject({
      status: "submitted",
      checkpoint: { phase: "submitted", submissionId: "submission_1" },
    });
    expect(fixture.submissions).toHaveLength(1);
    if (submitted.status !== "submitted") {
      throw new Error("expected post-click checkpoint");
    }

    await fixture.setLoginExpired();
    await expect(
      adapter.generate(generationRequest(), submitted.checkpoint),
    ).resolves.toEqual({ status: "login_required" });
    expect(fixture.submissions).toHaveLength(1);

    await fixture.setLoginReady();
    await expect(adapter.acknowledgeHumanTakeover()).resolves.toEqual({
      status: "ready",
    });
    await expect(
      adapter.generate(generationRequest(), submitted.checkpoint),
    ).resolves.toEqual({
      status: "verification_required",
      checkpoint: submitted.checkpoint,
    });
    expect(fixture.submissions).toHaveLength(1);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("a login that expires during configuration preserves the live permit without a paid click", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-config-login-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url, [], undefined, 500);
  try {
    await fixture.setLoginReady();
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });

    const submitting = await adapter.generate(generationRequest());
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }
    await fixture.expireLoginDuringConfiguration();

    await expect(
      adapter.generate(generationRequest(), submitting.checkpoint),
    ).resolves.toEqual({ status: "login_required" });
    expect(fixture.submissions).toEqual([]);

    await fixture.setLoginReady();
    await expect(adapter.acknowledgeHumanTakeover()).resolves.toEqual({
      status: "ready",
    });
    await expect(
      adapter.generate(generationRequest(), submitting.checkpoint),
    ).resolves.toMatchObject({
      status: "submitted",
      checkpoint: { phase: "submitted", submissionId: "submission_1" },
    });
    expect(fixture.submissions).toHaveLength(1);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("a first configuration login expiry restarts safely without a paid click", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-first-config-login-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url, [], undefined, 500);
  try {
    await fixture.setLoginReady();
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });
    await fixture.expireLoginDuringConfiguration();

    await expect(adapter.generate(generationRequest())).resolves.toEqual({
      status: "login_required",
    });
    expect(fixture.submissions).toEqual([]);

    await fixture.setLoginReady();
    await expect(adapter.acknowledgeHumanTakeover()).resolves.toEqual({
      status: "ready",
    });
    const restarted = await adapter.generate(generationRequest());
    expect(restarted).toMatchObject({
      status: "submitting",
      checkpoint: { phase: "submitting" },
    });
    expect(fixture.submissions).toEqual([]);
    if (restarted.status !== "submitting") {
      throw new Error("expected restarted pre-click checkpoint");
    }
    await expect(
      adapter.generate(generationRequest(), restarted.checkpoint),
    ).resolves.toMatchObject({
      status: "submitted",
      checkpoint: { phase: "submitted", submissionId: "submission_1" },
    });
    expect(fixture.submissions).toHaveLength(1);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("an unbound CAPTCHA pauses the consumed paid submission and resumes without another click", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-captcha-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url);
  try {
    await fixture.setLoginReady();
    await fixture.makeVerificationUnbound();
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });

    const submitting = await adapter.generate(generationRequest());
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }
    const waiting = await adapter.generate(
      generationRequest(),
      submitting.checkpoint,
    );
    expect(waiting).toEqual({
      status: "verification_required",
      checkpoint: submitting.checkpoint,
    });
    expect(fixture.submissions).toHaveLength(1);
    if (waiting.status !== "verification_required") {
      throw new Error("expected unbound verification");
    }

    await fixture.completeVerification();
    await expect(adapter.acknowledgeHumanTakeover()).resolves.toEqual({
      status: "ready",
    });
    const adopted = await adapter.generate(
      generationRequest(),
      waiting.checkpoint,
    );
    expect(adopted).toMatchObject({
      status: "submitted",
      checkpoint: { phase: "submitted", submissionId: "submission_1" },
    });
    expect(fixture.submissions).toHaveLength(1);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("a global CAPTCHA without a task ID is a session takeover instead of an invalid result", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-global-captcha-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url);
  try {
    await fixture.setLoginReady();
    await fixture.showGlobalVerification();
    await expect(adapter.open()).resolves.toEqual({
      status: "verification_required",
    });
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("a historical task cannot hide a global CAPTCHA or authorize a paid click", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-mixed-captcha-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url);
  try {
    await fixture.setLoginReady();
    await fixture.showLegacyCompleted();
    await fixture.showGlobalVerification();
    await expect(adapter.open()).resolves.toEqual({
      status: "verification_required",
    });

    const waiting = await adapter.generate(generationRequest());
    expect(waiting).toMatchObject({
      status: "verification_required",
      checkpoint: { phase: "submitting" },
    });
    expect(fixture.submissions).toEqual([]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("two new task IDs observed immediately after one paid click require recovery", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-ambiguous-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url);
  try {
    await fixture.setLoginReady();
    await fixture.showAdditionalSubmissionAfterClick();
    await adapter.open();
    const submitting = await adapter.generate(generationRequest());
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }

    await expect(
      adapter.generate(generationRequest(), submitting.checkpoint),
    ).resolves.toEqual({
      status: "recovery_required",
      checkpoint: submitting.checkpoint,
    });
    expect(fixture.submissions).toHaveLength(1);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("an uncertain submitting checkpoint never clicks again when no unique submission can be claimed", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-recovery-"),
  );
  temporaryRoots.push(rootPath);
  const first = testAdapter(rootPath, fixture.url);
  let recovered: ReturnType<typeof testAdapter> | null = null;
  try {
    await fixture.setLoginReady();
    await first.open();
    const submitting = await first.generate(generationRequest());
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }
    await first.close();

    recovered = testAdapter(rootPath, fixture.url);
    await recovered.open();
    await expect(
      recovered.generate(generationRequest(), submitting.checkpoint),
    ).resolves.toEqual({
      status: "recovery_required",
      checkpoint: submitting.checkpoint,
    });
    expect(fixture.submissions).toEqual([]);
  } finally {
    await first.close();
    await recovered?.close();
    await fixture.close();
  }
}, 30_000);

test("a reference capability snapshots authorized bytes before caller mutation", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-reference-bytes-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url);
  const callerBytes = Buffer.from(png);
  const expectedSha256 = createHash("sha256").update(png).digest("hex");
  try {
    await fixture.setLoginReady();
    await adapter.open();
    const grant = {
      uploadId:
        "reference_upload_00000000-0000-4000-8000-000000000001" as const,
      expectedSha256,
      byteLength: callerBytes.byteLength,
      mediaType: "image/png" as const,
      bytes: callerBytes,
    };
    const capability = await adapter.authorizeReferenceUpload(grant);
    callerBytes.fill(0);

    await runPaidGeneration(adapter, {
      ...generationRequest(),
      referenceUploads: [capability],
    });
    expect(fixture.submissions).toEqual([
      expect.objectContaining({ referenceSha256: expectedSha256 }),
    ]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("reference authorization rejects mismatched hashes and invalid image bytes", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-reference-invalid-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, "http://127.0.0.1:1/studio");
  try {
    await expect(
      adapter.authorizeReferenceUpload({
        uploadId: "reference_upload_00000000-0000-4000-8000-000000000002",
        expectedSha256: "0".repeat(64),
        byteLength: png.byteLength,
        mediaType: "image/png",
        bytes: png,
      }),
    ).rejects.toMatchObject({
      code: "browser.reference_invalid",
      retryable: false,
    });
    await expect(
      adapter.authorizeReferenceUpload({
        uploadId: "reference_upload_00000000-0000-4000-8000-000000000007",
        expectedSha256: createHash("sha256").update(png).digest("hex"),
        byteLength: png.byteLength,
        mediaType: "image/jpeg",
        bytes: png,
      }),
    ).rejects.toMatchObject({
      code: "browser.reference_invalid",
      retryable: false,
    });
    const invalidBytes = Buffer.from("not-an-image", "utf8");
    await expect(
      adapter.authorizeReferenceUpload({
        uploadId: "reference_upload_00000000-0000-4000-8000-000000000003",
        expectedSha256: createHash("sha256").update(invalidBytes).digest("hex"),
        byteLength: invalidBytes.byteLength,
        mediaType: "image/png",
        bytes: invalidBytes,
      }),
    ).rejects.toMatchObject({
      code: "browser.reference_invalid",
      retryable: false,
    });
  } finally {
    await adapter.close();
  }
});

test("reference capability admission enforces a bounded aggregate before copying", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-reference-budget-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(
    rootPath,
    "http://127.0.0.1:1/studio",
    [],
    png.byteLength,
  );
  const authorize = (suffix: string) =>
    adapter.authorizeReferenceUpload({
      uploadId: `reference_upload_00000000-0000-4000-8000-${suffix}`,
      expectedSha256: createHash("sha256").update(png).digest("hex"),
      byteLength: png.byteLength,
      mediaType: "image/png",
      bytes: png,
    });
  try {
    const first = await authorize("000000000004");
    await expect(authorize("000000000005")).rejects.toMatchObject({
      code: "browser.resource_limit",
      retryable: false,
    });
    await adapter.releaseReferenceUpload(first.token);
    await expect(authorize("000000000006")).resolves.toMatchObject({
      adapterVersion: "jimeng-browser/v1",
    });
  } finally {
    await adapter.close();
  }
});

test("closing the last dedicated Chrome page reuses its live context and foregrounds a replacement", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-page-reopen-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url);
  try {
    await fixture.setLoginReady();
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });
    await adapter.closeActivePageForTesting();
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("a dedicated JiMeng fixture pauses for login and verification, retains partial downloads, and retries one Shot", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-adapter-"),
  );
  temporaryRoots.push(rootPath);
  const profileDirectory = join(rootPath, "dedicated-profile");
  const adapter = createJimengBrowserImageGeneratorForTesting({
    allowedDownloadOrigins: [new URL(fixture.url).origin],
    chromeExecutablePath,
    headless: true,
    pollIntervalMs: 10,
    profileDirectory,
    profileRoot: rootPath,
    selectorPack: fixtureSelectors as typeof fixtureSelectors & {
      adapterVersion: "jimeng-browser/v1";
    },
    stagingRoot: join(rootPath, "candidate-staging"),
    startUrl: fixture.url,
    timeoutMs: 5_000,
  });

  try {
    await expect(adapter.open()).resolves.toEqual({ status: "login_required" });
    await fixture.setLoginReady();
    await expect(adapter.acknowledgeHumanTakeover()).resolves.toEqual({
      status: "ready",
    });

    const uploadId = "reference_upload_00000000-0000-4000-8000-000000000001";
    const referenceUpload = await adapter.authorizeReferenceUpload({
      byteLength: png.byteLength,
      bytes: png,
      expectedSha256: createHash("sha256").update(png).digest("hex"),
      mediaType: "image/png",
      uploadId,
    });
    const request = {
      generationInputSha256: "a".repeat(64),
      shotId: "shot_fixture_001",
      model: "jimeng-4.6" as const,
      quality: "2k" as const,
      sourceRatio: "9:16" as const,
      prompt: "玄衣剑客立于雪夜城楼",
      negativePrompt: "",
      referenceUploads: [referenceUpload],
      requestedCandidates: 4 as const,
    };
    const waiting = await runPaidGeneration(adapter, request);
    expect(waiting).toMatchObject({
      status: "verification_required",
      checkpoint: {
        adapterVersion: "jimeng-browser/v1",
        generationInputSha256: "a".repeat(64),
        shotId: "shot_fixture_001",
        submissionId: "submission_1",
      },
    });
    if (waiting.status !== "verification_required") {
      throw new Error("expected fixture verification");
    }

    await fixture.completeVerification();
    await adapter.acknowledgeHumanTakeover();
    const partial = await adapter.generate(request, waiting.checkpoint);
    expect(partial.status).toBe("completed");
    if (partial.status !== "completed") {
      throw new Error("expected completed fixture generation");
    }
    expect(partial.candidates.map(({ ordinal }) => ordinal)).toEqual([1, 3]);
    expect(partial.failedOrdinals).toEqual([2, 4]);
    expect(
      partial.candidates.every(({ sha256 }) => /^[a-f0-9]{64}$/u.test(sha256)),
    ).toBe(true);
    expect(
      partial.candidates.every(
        ({ width, height }) => width === 9 && height === 16,
      ),
    ).toBe(true);
    const canonicalStagingRoot = await realpath(
      join(rootPath, "candidate-staging"),
    );
    expect(
      partial.candidates.every(({ stagingPath }) =>
        stagingPath.startsWith(`${canonicalStagingRoot}/`),
      ),
    ).toBe(true);

    const retried = await runPaidGeneration(adapter, request);
    expect(retried.status).toBe("completed");
    if (retried.status !== "completed") {
      throw new Error("expected completed fixture retry");
    }
    expect(retried.candidates.map(({ ordinal }) => ordinal)).toEqual([1, 2]);
    expect(retried.failedOrdinals).toEqual([3, 4]);
    expect(fixture.submissions).toEqual([
      {
        model: "jimeng-4.6",
        negativePrompt: "",
        prompt: "玄衣剑客立于雪夜城楼",
        quality: "2k",
        referenceCount: 1,
        referenceSha256: createHash("sha256").update(png).digest("hex"),
        sourceRatio: "9:16",
      },
      {
        model: "jimeng-4.6",
        negativePrompt: "",
        prompt: "玄衣剑客立于雪夜城楼",
        quality: "2k",
        referenceCount: 1,
        referenceSha256: createHash("sha256").update(png).digest("hex"),
        sourceRatio: "9:16",
      },
    ]);

    const marker = JSON.parse(
      await readFile(
        join(profileDirectory, ".staticcomic-browser-profile.json"),
        "utf8",
      ),
    ) as unknown;
    expect(marker).toEqual({
      adapterVersion: "jimeng-browser/v1",
      profileKind: "dedicated_jimeng",
    });
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("a new Shot ignores a legacy verification container and checkpoints only its own submission", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-jimeng-stale-"));
  temporaryRoots.push(rootPath);
  const adapter = createJimengBrowserImageGeneratorForTesting({
    allowedDownloadOrigins: [new URL(fixture.url).origin],
    chromeExecutablePath,
    headless: true,
    pollIntervalMs: 10,
    profileDirectory: join(rootPath, "dedicated-profile"),
    profileRoot: rootPath,
    selectorPack: fixtureSelectors as typeof fixtureSelectors & {
      adapterVersion: "jimeng-browser/v1";
    },
    stagingRoot: join(rootPath, "candidate-staging"),
    startUrl: fixture.url,
    timeoutMs: 5_000,
  });
  try {
    await fixture.setLoginReady();
    await fixture.showLegacyVerification();
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });
    await expect(
      runPaidGeneration(adapter, generationRequest()),
    ).resolves.toMatchObject({
      status: "verification_required",
      checkpoint: {
        generationInputSha256: "a".repeat(64),
        shotId: "shot_fixture_001",
        submissionId: "submission_1",
      },
    });
    expect(fixture.submissions).toHaveLength(1);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("opening an existing dedicated Chrome page only foregrounds it without reloading", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-foreground-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url);
  try {
    await fixture.setLoginReady();
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });
    const loadsBeforeForeground = fixture.studioLoads;
    await expect(adapter.open()).resolves.toEqual({ status: "ready" });
    expect(fixture.studioLoads).toBe(loadsBeforeForeground);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("the dedicated browser accepts only one generation operation at a time", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-jimeng-single-"));
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url);
  try {
    await fixture.setLoginReady();
    await fixture.setSubmissionDelay(250);
    await adapter.open();
    const prepared = await adapter.generate(generationRequest());
    if (prepared.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }
    const first = adapter.generate(generationRequest(), prepared.checkpoint);
    const second = adapter.generate({
      ...generationRequest(),
      generationInputSha256: "b".repeat(64),
      shotId: "shot_fixture_002",
    });
    await expect(second).rejects.toMatchObject({
      code: "browser.operation_in_progress",
    });
    await expect(first).resolves.toMatchObject({
      status: "submitted",
    });
    expect(fixture.submissions).toHaveLength(1);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("completed candidates are read only from the checkpoint submission container", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-jimeng-scope-"));
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url);
  try {
    await fixture.setLoginReady();
    await fixture.showLegacyCompleted();
    await adapter.open();
    const waiting = await runPaidGeneration(adapter, generationRequest());
    if (waiting.status !== "verification_required") {
      throw new Error("expected verification checkpoint");
    }
    await fixture.completeVerification();
    const completed = await adapter.generate(
      generationRequest(),
      waiting.checkpoint,
    );
    expect(completed.status).toBe("completed");
    if (completed.status !== "completed") {
      throw new Error("expected completed generation");
    }
    expect(completed.submissionId).toBe("submission_1");
    expect(completed.candidates.map(({ ordinal }) => ordinal)).toEqual([1, 3]);
    expect(completed.failedOrdinals).toEqual([2, 4]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("one failed download and a missing ordinal preserve other candidates", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-partial-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url);
  try {
    await fixture.setLoginReady();
    await fixture.setBadCandidateOrdinal(3);
    await fixture.setOmittedCandidateOrdinal(4);
    await adapter.open();
    const waiting = await runPaidGeneration(adapter, generationRequest());
    if (waiting.status !== "verification_required") {
      throw new Error("expected verification checkpoint");
    }
    await fixture.completeVerification();
    const completed = await adapter.generate(
      generationRequest(),
      waiting.checkpoint,
    );
    expect(completed.status).toBe("completed");
    if (completed.status !== "completed") {
      throw new Error("expected partial generation");
    }
    expect(completed.candidates.map(({ ordinal }) => ordinal)).toEqual([1]);
    expect(completed.failedOrdinals).toEqual([2, 3, 4]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("candidate downloads reject an origin that Main did not explicitly allow", async () => {
  const external = await startImageFixture();
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-jimeng-origin-"));
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url);
  try {
    await fixture.setLoginReady();
    fixture.setCandidateUrl(3, external.url);
    await adapter.open();
    const waiting = await runPaidGeneration(adapter, generationRequest());
    if (waiting.status !== "verification_required") {
      throw new Error("expected verification checkpoint");
    }
    await fixture.completeVerification();
    const completed = await adapter.generate(
      generationRequest(),
      waiting.checkpoint,
    );
    if (completed.status !== "completed") {
      throw new Error("expected partial generation");
    }
    expect(completed.candidates.map(({ ordinal }) => ordinal)).toEqual([1]);
    expect(completed.failedOrdinals).toEqual([2, 3, 4]);
    expect(external.requests).toBe(0);
  } finally {
    await adapter.close();
    await fixture.close();
    await external.close();
  }
}, 30_000);

test("an explicitly allowed cross-origin candidate never receives JiMeng cookies", async () => {
  const external = await startImageFixture();
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-jimeng-cookie-"));
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url, [
    new URL(external.url).origin,
  ]);
  try {
    await fixture.setLoginReady();
    fixture.setCandidateUrl(3, external.url);
    await adapter.open();
    const waiting = await runPaidGeneration(adapter, generationRequest());
    if (waiting.status !== "verification_required") {
      throw new Error("expected verification checkpoint");
    }
    await fixture.completeVerification();
    const completed = await adapter.generate(
      generationRequest(),
      waiting.checkpoint,
    );
    if (completed.status !== "completed") {
      throw new Error("expected completed generation");
    }
    expect(completed.candidates.map(({ ordinal }) => ordinal)).toEqual([1, 3]);
    expect(external.cookieHeaders).toEqual([undefined]);
  } finally {
    await adapter.close();
    await fixture.close();
    await external.close();
  }
}, 30_000);

test("a truncated image with a valid PNG header is recorded as a failed candidate", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-truncated-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url);
  try {
    await fixture.setLoginReady();
    fixture.setCandidateBody(3, png.subarray(0, 24));
    await adapter.open();
    const waiting = await runPaidGeneration(adapter, generationRequest());
    if (waiting.status !== "verification_required") {
      throw new Error("expected verification checkpoint");
    }
    await fixture.completeVerification();
    const completed = await adapter.generate(
      generationRequest(),
      waiting.checkpoint,
    );
    if (completed.status !== "completed") {
      throw new Error("expected partial generation");
    }
    expect(completed.candidates.map(({ ordinal }) => ordinal)).toEqual([1]);
    expect(completed.failedOrdinals).toEqual([2, 3, 4]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("the low-level test factory rejects a symlinked Chrome executable", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-jimeng-chrome-"));
  temporaryRoots.push(rootPath);
  const chromeLink = join(rootPath, "chrome-link");
  await symlink(chromeExecutablePath, chromeLink);
  const adapter = createJimengBrowserImageGeneratorForTesting({
    allowedDownloadOrigins: [new URL(fixture.url).origin],
    chromeExecutablePath: chromeLink,
    headless: true,
    profileDirectory: join(rootPath, "dedicated-profile"),
    profileRoot: rootPath,
    selectorPack: fixtureSelectors as typeof fixtureSelectors & {
      adapterVersion: "jimeng-browser/v1";
    },
    stagingRoot: join(rootPath, "candidate-staging"),
    startUrl: fixture.url,
  });
  try {
    await expect(adapter.open()).rejects.toMatchObject({
      code: "browser.chrome_unavailable",
      retryable: false,
    });
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("concurrent open calls share one browser launch and one session projection", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-opening-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url);
  try {
    const sessions = await Promise.all([adapter.open(), adapter.open()]);
    expect(sessions).toEqual([
      { status: "login_required" },
      { status: "login_required" },
    ]);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("aborting an in-flight generation tears down the browser operation", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-jimeng-abort-"));
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url);
  try {
    await fixture.setLoginReady();
    await fixture.setSubmissionDelay(500);
    await adapter.open();
    const controller = new AbortController();
    const prepared = await adapter.generate(generationRequest());
    if (prepared.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }
    const generation = adapter.generate(
      generationRequest(),
      prepared.checkpoint,
      controller.signal,
    );
    controller.abort(new Error("fixture abort"));
    await expect(generation).rejects.toMatchObject({
      code: "browser.aborted",
      retryable: true,
    });
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("closing during generation rejects the operation as aborted and releases Chrome", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-jimeng-close-"));
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url);
  try {
    await fixture.setLoginReady();
    await fixture.setSubmissionDelay(500);
    await adapter.open();
    const prepared = await adapter.generate(generationRequest());
    if (prepared.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }
    const generation = adapter.generate(
      generationRequest(),
      prepared.checkpoint,
    );
    const rejection = expect(generation).rejects.toMatchObject({
      code: "browser.aborted",
      retryable: true,
    });
    await adapter.close();
    await rejection;
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("candidate staging removes only abandoned adapter files before downloading", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-jimeng-orphan-"));
  temporaryRoots.push(rootPath);
  const stagingRoot = join(rootPath, "candidate-staging");
  await mkdir(stagingRoot, { mode: 0o700 });
  const orphanPath = join(
    stagingRoot,
    "image_stage_00000000-0000-4000-8000-000000000001.png",
  );
  const unrelatedPath = join(stagingRoot, "keep-me.txt");
  await writeFile(orphanPath, png, { flag: "wx", mode: 0o600 });
  await writeFile(unrelatedPath, "keep", { flag: "wx", mode: 0o600 });
  const adapter = testAdapter(rootPath, fixture.url);
  try {
    await fixture.setLoginReady();
    await adapter.open();
    const waiting = await runPaidGeneration(adapter, generationRequest());
    if (waiting.status !== "verification_required") {
      throw new Error("expected verification checkpoint");
    }
    await fixture.completeVerification();
    await adapter.generate(generationRequest(), waiting.checkpoint);
    await expect(readFile(orphanPath)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(readFile(unrelatedPath, "utf8")).resolves.toBe("keep");
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("the paid click rejects a released capability and reads exact fresh bytes", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-submit-reference-"),
  );
  temporaryRoots.push(rootPath);
  const adapter = testAdapter(rootPath, fixture.url);
  try {
    await fixture.setLoginReady();
    await adapter.open();
    const firstUploadId =
      "reference_upload_00000000-0000-4000-8000-000000000101";
    const firstCapability = await adapter.authorizeReferenceUpload({
      uploadId: firstUploadId,
      expectedSha256: createHash("sha256").update(png).digest("hex"),
      byteLength: png.byteLength,
      mediaType: "image/png",
      bytes: png,
    });
    const request = {
      ...generationRequest(),
      referenceUploads: [firstCapability],
    };
    const submitting = await adapter.generate(request);
    if (submitting.status !== "submitting") {
      throw new Error("expected pre-click checkpoint");
    }
    await adapter.releaseReferenceUpload(firstCapability.token);
    await expect(
      adapter.generate(request, submitting.checkpoint),
    ).rejects.toMatchObject({
      code: "browser.reference_invalid",
      retryable: false,
    });
    expect(fixture.submissions).toEqual([]);

    const secondUploadId =
      "reference_upload_00000000-0000-4000-8000-000000000102";
    const freshReference = freshReferencePng;
    const secondCapability = await adapter.authorizeReferenceUpload({
      uploadId: secondUploadId,
      expectedSha256: createHash("sha256").update(freshReference).digest("hex"),
      byteLength: freshReference.byteLength,
      mediaType: "image/png",
      bytes: freshReference,
    });

    await expect(
      adapter.generate(
        { ...generationRequest(), referenceUploads: [secondCapability] },
        submitting.checkpoint,
      ),
    ).resolves.toMatchObject({ status: "submitted" });
    expect(fixture.submissions).toEqual([
      expect.objectContaining({
        referenceCount: 1,
        referenceSha256: createHash("sha256")
          .update(freshReference)
          .digest("hex"),
      }),
    ]);
    await adapter.releaseReferenceUpload(secondCapability.token);
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

test("a pre-existing Chrome profile without the app marker is never claimed", async () => {
  const fixture = await startJimengFixture();
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-jimeng-profile-"),
  );
  temporaryRoots.push(rootPath);
  await mkdir(join(rootPath, "dedicated-profile"), { mode: 0o700 });
  const adapter = testAdapter(rootPath, fixture.url);
  try {
    await expect(adapter.open()).rejects.toMatchObject({
      code: "browser.profile_invalid",
      retryable: false,
    });
  } finally {
    await adapter.close();
    await fixture.close();
  }
}, 30_000);

interface CurrentWorkspaceFixture {
  readonly url: string;
  readonly startPageLoads: number;
  readonly workspaceLoads: number;
  readonly submitRequests: number;
  readonly recentWorkspaceActivations: number;
  readonly originalDownloadRequests: number;
  readonly originalDownloadCancellations: number;
  close(): Promise<void>;
}

async function startCurrentWorkspaceFixture(
  options: {
    actionIcon?: boolean;
    candidateOrdinals?: readonly number[];
    candidateBody?: Buffer;
    candidateMediaType?: "image/png" | "image/webp";
    originalCandidateBody?: Buffer;
    originalCandidateMediaType?: "image/png" | "image/webp";
    directOriginalDownload?: boolean;
    originalDownloadDelayMs?: number;
    originalDeclaredLengthBytes?: number;
    clickableCandidates?: boolean;
    completedMarkerTag?: "button" | "span";
    delayedCandidates?: boolean;
    draftPrompt?: string;
    duplicateTaskCards?: boolean;
    omitCompletedMarker?: boolean;
    verificationDelayMs?: number;
    recentWorkspaceLinks?: readonly string[];
    recentWorkspaceEntries?: ReadonlyArray<{
      label: string;
      workspace: string;
    }>;
    resultPrompt?: string;
    resultPromptsByWorkspace?: Readonly<Record<string, string>>;
    recentWorkspaceSessionByWorkspace?: Readonly<
      Record<string, "login_required" | "verification_required">
    >;
    staleWorkspaceOnFirstLoad?: boolean;
    staleSubmittedWorkspaceWithMatchingRecentResult?: boolean;
    startAtWorkspace?: string;
    terminalFailure?: "SystemBusy";
    trailingSingleResult?: boolean;
    transientBlankWorkspaceAfterSubmit?: boolean;
  } = {},
): Promise<CurrentWorkspaceFixture> {
  let startPageLoads = 0;
  let workspaceLoads = 0;
  let submitRequests = 0;
  let recentWorkspaceActivations = 0;
  let originalDownloadRequests = 0;
  let originalDownloadCancellations = 0;
  const server = createServer((request, response) => {
    if (
      request.method === "POST" &&
      request.url === "/current-workspace-submit"
    ) {
      submitRequests += 1;
      respondJson(response, { ok: true });
      return;
    }
    if (request.method === "GET" && request.url === "/current-workspace") {
      startPageLoads += 1;
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(currentWorkspaceStartHtml(options));
      return;
    }
    const requestUrl = new URL(request.url ?? "/", "http://fixture.local");
    const recentWorkspace = requestUrl.searchParams.get("workspace");
    if (
      request.method === "GET" &&
      requestUrl.pathname === "/ai-tool/generate" &&
      requestUrl.searchParams.get("from") === "recent" &&
      recentWorkspace !== null
    ) {
      workspaceLoads += 1;
      recentWorkspaceActivations += 1;
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      const resultPrompt =
        options.resultPromptsByWorkspace?.[recentWorkspace] ??
        options.resultPrompt;
      const sessionState =
        options.recentWorkspaceSessionByWorkspace?.[recentWorkspace];
      if (sessionState === "login_required") {
        response.end("<!doctype html><html><body><div>登录</div></body></html>");
        return;
      }
      if (sessionState === "verification_required") {
        response.end(
          '<!doctype html><html><body><div class="captcha-production-fixture">安全验证</div></body></html>',
        );
        return;
      }
      response.end(
        currentWorkspaceResultHtml({
          ...options,
          ...(resultPrompt === undefined ? {} : { resultPrompt }),
        }),
      );
      return;
    }
    if (
      request.method === "GET" &&
      requestUrl.pathname === "/ai-tool/generate" &&
      recentWorkspace !== null &&
      /^workspace-current-[0-9]+$/u.test(recentWorkspace)
    ) {
      workspaceLoads += 1;
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      const staleSubmittedWorkspace =
        options.staleSubmittedWorkspaceWithMatchingRecentResult === true &&
        request.url?.startsWith(
          "/ai-tool/generate?workspace=workspace-current-1",
        ) === true;
      const transientEmptyWorkspace =
        options.transientBlankWorkspaceAfterSubmit === true &&
        request.url?.startsWith(
          "/ai-tool/generate?workspace=workspace-current-1",
        ) === true;
      const resultPrompt =
        options.resultPromptsByWorkspace?.[recentWorkspace] ??
        options.resultPrompt;
      response.end(
        staleSubmittedWorkspace ||
          transientEmptyWorkspace ||
          (options.staleWorkspaceOnFirstLoad === true && workspaceLoads === 1)
          ? currentWorkspaceStartHtml({
              ...(options.recentWorkspaceLinks === undefined
                ? {}
                : { recentWorkspaceLinks: options.recentWorkspaceLinks }),
              ...(options.recentWorkspaceEntries === undefined
                ? {}
                : { recentWorkspaceEntries: options.recentWorkspaceEntries }),
              ...(transientEmptyWorkspace
                ? { redirectWorkspace: "workspace-current-2" }
                : {}),
            })
          : currentWorkspaceResultHtml({
              ...options,
              ...(resultPrompt === undefined ? {} : { resultPrompt }),
            }),
      );
      return;
    }
    if (
      request.method === "GET" &&
      request.url?.startsWith("/candidate/current-workspace/original/") === true
    ) {
      originalDownloadRequests += 1;
      const candidateBody =
        options.originalCandidateBody ?? options.candidateBody ?? png;
      response.writeHead(200, {
        "content-length":
          options.originalDeclaredLengthBytes ?? candidateBody.byteLength,
        "content-type":
          options.originalCandidateMediaType ??
          options.candidateMediaType ??
          "image/png",
      });
      if ((options.originalDownloadDelayMs ?? 0) > 0) {
        const split = Math.min(8, candidateBody.byteLength);
        let completed = false;
        response.write(candidateBody.subarray(0, split));
        const finish = setTimeout(() => {
          if (!response.destroyed) {
            completed = true;
            response.end(candidateBody.subarray(split));
          }
        }, options.originalDownloadDelayMs);
        response.once("close", () => {
          clearTimeout(finish);
          if (!completed) originalDownloadCancellations += 1;
        });
      } else {
        response.end(candidateBody);
      }
      return;
    }
    if (
      request.method === "GET" &&
      request.url?.startsWith("/candidate/current-workspace/") === true
    ) {
      const candidateBody = options.candidateBody ?? png;
      response.writeHead(200, {
        "content-length": candidateBody.byteLength,
        "content-type": options.candidateMediaType ?? "image/png",
      });
      response.end(candidateBody);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once("error", onError);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", onError);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("current workspace fixture address unavailable");
  }
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    url:
      options.startAtWorkspace === undefined
        ? `${origin}/current-workspace`
        : `${origin}/ai-tool/generate?workspace=${options.startAtWorkspace}`,
    get startPageLoads() {
      return startPageLoads;
    },
    get workspaceLoads() {
      return workspaceLoads;
    },
    get submitRequests() {
      return submitRequests;
    },
    get recentWorkspaceActivations() {
      return recentWorkspaceActivations;
    },
    get originalDownloadRequests() {
      return originalDownloadRequests;
    },
    get originalDownloadCancellations() {
      return originalDownloadCancellations;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) =>
          error === undefined ? resolve() : reject(error),
        );
      }),
  };
}

interface JimengFixture {
  readonly url: string;
  readonly submissions: Array<Record<string, unknown>>;
  readonly studioLoads: number;
  setLoginExpired(): Promise<void>;
  setLoginReady(): Promise<void>;
  expireLoginDuringConfiguration(): Promise<void>;
  makePageUnavailableDuringConfiguration(): Promise<void>;
  makeVerificationUnbound(): Promise<void>;
  showGlobalVerification(): Promise<void>;
  showAdditionalSubmissionAfterClick(): Promise<void>;
  showLegacyVerification(): Promise<void>;
  showLegacyCompleted(): Promise<void>;
  setSubmissionDelay(milliseconds: number): Promise<void>;
  setBadCandidateOrdinal(ordinal: number): Promise<void>;
  setOmittedCandidateOrdinal(ordinal: number): Promise<void>;
  setCandidateUrl(ordinal: number, url: string): void;
  setCandidateBody(ordinal: number, body: Buffer): void;
  completeVerification(): Promise<void>;
  close(): Promise<void>;
}

async function startJimengFixture(
  options: {
    currentToolbarControls?: boolean;
    currentToolbarAlreadyConfigured?: boolean;
    currentToolbarLegacyTask?: string;
    currentToolbarModelOptionOverlay?: boolean;
    currentToolbarPromotionOverlay?: boolean;
    currentToolbarRequestedModelOption?: string;
    initialStateDelayMs?: number;
    transientReadyDisappearMs?: number;
  } = {},
): Promise<JimengFixture> {
  let loginReady = false;
  let expireLoginDuringConfiguration = false;
  let pageUnavailableDuringConfiguration = false;
  let verificationRequired = false;
  let verificationComplete = false;
  let verificationTaskBound = true;
  let legacyVerification = false;
  let legacyCompleted = false;
  let additionalSubmissionAfterClick = false;
  let studioLoads = 0;
  let attempt = 0;
  let submissionDelayMs = 0;
  let badCandidateOrdinal: number | null = null;
  let omittedCandidateOrdinal: number | null = null;
  const candidateUrls = new Map<number, string>();
  const candidateBodies = new Map<number, Buffer>();
  const submissions: Array<Record<string, unknown>> = [];
  const server = createServer(async (request, response) => {
    try {
      if (request.method === "POST" && request.url === "/submit") {
        submissions.push(
          JSON.parse(await readRequestBody(request)) as Record<string, unknown>,
        );
        if (submissionDelayMs > 0) {
          await new Promise((resolve) =>
            setTimeout(resolve, submissionDelayMs),
          );
        }
        attempt += 1;
        verificationRequired = attempt === 1;
        verificationComplete = attempt > 1;
        respondJson(response, { submissionId: `submission_${attempt}` });
        return;
      }
      if (request.method === "POST" && request.url === "/control/login-ready") {
        loginReady = true;
        respondJson(response, { ok: true });
        return;
      }
      if (
        request.method === "POST" &&
        request.url === "/control/login-expired"
      ) {
        loginReady = false;
        respondJson(response, { ok: true });
        return;
      }
      if (
        request.method === "POST" &&
        request.url === "/control/expire-login-during-configuration"
      ) {
        expireLoginDuringConfiguration = true;
        respondJson(response, { ok: true });
        return;
      }
      if (
        request.method === "POST" &&
        request.url === "/control/page-unavailable-during-configuration"
      ) {
        pageUnavailableDuringConfiguration = true;
        respondJson(response, { ok: true });
        return;
      }
      if (
        request.method === "POST" &&
        request.url === "/control/configuration-login-expired"
      ) {
        loginReady = false;
        expireLoginDuringConfiguration = false;
        respondJson(response, { ok: true });
        return;
      }
      if (request.method === "POST" && request.url === "/control/verified") {
        verificationRequired = false;
        verificationComplete = true;
        respondJson(response, { ok: true });
        return;
      }
      if (
        request.method === "POST" &&
        request.url === "/control/unbound-verification"
      ) {
        verificationTaskBound = false;
        respondJson(response, { ok: true });
        return;
      }
      if (
        request.method === "POST" &&
        request.url === "/control/global-verification"
      ) {
        verificationRequired = true;
        verificationTaskBound = false;
        respondJson(response, { ok: true });
        return;
      }
      if (
        request.method === "POST" &&
        request.url === "/control/additional-submission"
      ) {
        additionalSubmissionAfterClick = true;
        respondJson(response, { ok: true });
        return;
      }
      if (
        request.method === "POST" &&
        request.url === "/control/legacy-verification"
      ) {
        legacyVerification = true;
        respondJson(response, { ok: true });
        return;
      }
      if (
        request.method === "POST" &&
        request.url?.startsWith("/control/submission-delay/") === true
      ) {
        submissionDelayMs = Number(
          request.url.slice("/control/submission-delay/".length),
        );
        respondJson(response, { ok: true });
        return;
      }
      if (
        request.method === "POST" &&
        request.url === "/control/legacy-completed"
      ) {
        legacyCompleted = true;
        respondJson(response, { ok: true });
        return;
      }
      if (
        request.method === "POST" &&
        request.url?.startsWith("/control/bad-candidate/") === true
      ) {
        badCandidateOrdinal = Number(
          request.url.slice("/control/bad-candidate/".length),
        );
        respondJson(response, { ok: true });
        return;
      }
      if (
        request.method === "POST" &&
        request.url?.startsWith("/control/omit-candidate/") === true
      ) {
        omittedCandidateOrdinal = Number(
          request.url.slice("/control/omit-candidate/".length),
        );
        respondJson(response, { ok: true });
        return;
      }
      if (
        request.method === "GET" &&
        request.url?.startsWith("/candidate/") === true
      ) {
        const ordinal = Number(request.url.split("/").at(-1)?.split(".", 1)[0]);
        const body =
          candidateBodies.get(ordinal) ??
          (ordinal === badCandidateOrdinal ? Buffer.from("not an image") : png);
        response.writeHead(200, {
          "content-length": body.byteLength,
          "content-type": "image/png",
        });
        response.end(body);
        return;
      }
      if (request.method === "GET" && request.url === "/studio") {
        studioLoads += 1;
        response.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "set-cookie":
            "private_session=fixture; Path=/; HttpOnly; SameSite=Lax",
        });
        const state = {
          attempt,
          loginReady,
          legacyVerification,
          legacyCompleted,
          omittedCandidateOrdinal,
          candidateUrls,
          additionalSubmissionAfterClick,
          expireLoginDuringConfiguration,
          pageUnavailableDuringConfiguration,
          verificationComplete,
          verificationRequired,
          verificationTaskBound,
        };
        if (!loginReady && (options.initialStateDelayMs ?? 0) > 0) {
          response.end(
            fixtureHtml({ ...state, loginReady: true }).replace(
              "</body>",
              `<script>
            setTimeout(() => {
              document.body.insertAdjacentHTML('beforeend', '<div data-jimeng-state="login-required">登录</div>');
            }, ${options.initialStateDelayMs});
          </script></body>`,
            ),
          );
          return;
        }
        if (!loginReady && (options.transientReadyDisappearMs ?? 0) > 0) {
          response.end(
            fixtureHtml({ ...state, loginReady: true }).replace(
              "</body>",
              `<script>
            setTimeout(() => {
              document.querySelectorAll('[class*="prompt-editor-container"]').forEach((element) => element.remove());
            }, ${options.transientReadyDisappearMs});
          </script></body>`,
            ),
          );
          return;
        }
        if (loginReady && options.currentToolbarControls === true) {
          response.end(
            currentToolbarFixtureHtml({
              attempt,
              legacyTask: options.currentToolbarLegacyTask ?? null,
              modelOptionOverlay:
                options.currentToolbarModelOptionOverlay === true,
              alreadyConfigured:
                options.currentToolbarAlreadyConfigured === true,
              promotionOverlay: options.currentToolbarPromotionOverlay === true,
              requestedModelOption:
                options.currentToolbarRequestedModelOption ?? "图片 4.6",
              verificationRequired,
            }),
          );
          return;
        }
        response.end(fixtureHtml(state));
        return;
      }
      response.writeHead(404);
      response.end();
    } catch {
      response.writeHead(500);
      response.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once("error", onError);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", onError);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("fixture address unavailable");
  }
  const origin = `http://127.0.0.1:${address.port}`;
  const postControl = async (path: string) => {
    const response = await fetch(`${origin}${path}`, { method: "POST" });
    if (!response.ok) {
      throw new Error("fixture control failed");
    }
  };
  return {
    url: `${origin}/studio`,
    submissions,
    get studioLoads() {
      return studioLoads;
    },
    setLoginExpired: () => postControl("/control/login-expired"),
    setLoginReady: () => postControl("/control/login-ready"),
    expireLoginDuringConfiguration: () =>
      postControl("/control/expire-login-during-configuration"),
    makePageUnavailableDuringConfiguration: () =>
      postControl("/control/page-unavailable-during-configuration"),
    makeVerificationUnbound: () => postControl("/control/unbound-verification"),
    showGlobalVerification: () => postControl("/control/global-verification"),
    showAdditionalSubmissionAfterClick: () =>
      postControl("/control/additional-submission"),
    showLegacyVerification: () => postControl("/control/legacy-verification"),
    showLegacyCompleted: () => postControl("/control/legacy-completed"),
    setSubmissionDelay: (milliseconds) =>
      postControl(`/control/submission-delay/${milliseconds}`),
    setBadCandidateOrdinal: (ordinal) =>
      postControl(`/control/bad-candidate/${ordinal}`),
    setOmittedCandidateOrdinal: (ordinal) =>
      postControl(`/control/omit-candidate/${ordinal}`),
    setCandidateUrl: (ordinal, url) => candidateUrls.set(ordinal, url),
    setCandidateBody: (ordinal, body) => candidateBodies.set(ordinal, body),
    completeVerification: () => postControl("/control/verified"),
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) =>
          error === undefined ? resolve() : reject(error),
        );
      }),
  };
}

function fixtureHtml(state: {
  attempt: number;
  loginReady: boolean;
  legacyVerification: boolean;
  legacyCompleted: boolean;
  omittedCandidateOrdinal: number | null;
  candidateUrls: ReadonlyMap<number, string>;
  additionalSubmissionAfterClick: boolean;
  expireLoginDuringConfiguration: boolean;
  pageUnavailableDuringConfiguration: boolean;
  verificationComplete: boolean;
  verificationRequired: boolean;
  verificationTaskBound: boolean;
}): string {
  if (!state.loginReady) {
    return '<!doctype html><html><body><div data-jimeng-state="login-required">登录</div></body></html>';
  }
  const successfulOrdinals = state.attempt === 1 ? [1, 3] : [1, 2];
  const failedOrdinals = state.attempt === 1 ? [2, 4] : [3, 4];
  const results = state.verificationComplete
    ? [
        ...successfulOrdinals.map(
          (ordinal) =>
            `<a data-jimeng-candidate=\"${ordinal}\" data-status=\"success\" href=\"${state.candidateUrls.get(ordinal) ?? `/candidate/${state.attempt}/${ordinal}.png`}\">候选 ${ordinal}</a>`,
        ),
        ...failedOrdinals.map(
          (ordinal) =>
            `<span data-jimeng-candidate=\"${ordinal}\" data-status=\"failed\">失败 ${ordinal}</span>`,
        ),
      ]
        .filter(
          (html) =>
            !html.includes(
              `data-jimeng-candidate="${state.omittedCandidateOrdinal ?? "none"}"`,
            ),
        )
        .join("")
    : "";
  return `<!doctype html>
    <html><body>
      <div data-jimeng-state="ready">就绪</div>
      <div class="prompt-editor-container-production-fixture">
        <div class="tiptap ProseMirror" role="textbox" contenteditable="true">上传参考图、输入文字或主体，描述你想生成的图片。</div>
      </div>
      <div class="prompt-editor-container-production-fixture collapsed-production-fixture">
        <div class="tiptap ProseMirror" role="textbox" contenteditable="true">上传参考图、输入文字或主体，描述你想生成的图片。</div>
      </div>
      ${state.legacyVerification ? `<div data-jimeng-state="verification-required" data-submission-id="submission_legacy">旧验证</div>` : ""}
      ${state.legacyCompleted ? `<div data-jimeng-state="completed" data-submission-id="submission_legacy"><a data-jimeng-candidate="4" data-status="success" href="/candidate/legacy/4.png">旧候选</a></div>` : ""}
      ${state.verificationRequired ? `<div data-jimeng-state="verification-required"${state.verificationTaskBound ? ` data-submission-id="submission_${state.attempt}"` : ""}>验证</div>` : ""}
      ${state.verificationComplete ? `<div data-jimeng-state="completed" data-submission-id="submission_${state.attempt}">${results}</div>` : ""}
      ${state.additionalSubmissionAfterClick && state.attempt > 0 ? `<div data-jimeng-state="completed" data-submission-id="submission_shadow_${state.attempt}"><a data-jimeng-candidate="1" data-status="success" href="/candidate/shadow/1.png">并发候选</a></div>` : ""}
      <select data-jimeng-control="model"><option>jimeng-4.0</option><option>jimeng-4.1</option><option>jimeng-4.5</option><option>jimeng-4.6</option></select>
      <select data-jimeng-control="quality"><option>2k</option></select>
      <select data-jimeng-control="ratio"><option>9:16</option><option>16:9</option><option>21:9</option><option>3:4</option><option>4:3</option></select>
      <textarea data-jimeng-control="prompt"></textarea>
      <textarea data-jimeng-control="negative-prompt"></textarea>
      <input data-jimeng-control="references" type="file" multiple>
      <button data-jimeng-action="submit" type="button">生成</button>
      ${
        state.expireLoginDuringConfiguration
          ? `<script>
        document.querySelector('[data-jimeng-control="model"]').addEventListener('change', () => {
          void fetch('/control/configuration-login-expired', { method: 'POST' });
          document.body.innerHTML = '<div data-jimeng-state="login-required">登录</div><div data-jimeng-control="quality"></div>';
        }, { once: true });
      </script>`
          : ""
      }
      ${
        state.pageUnavailableDuringConfiguration
          ? `<script>
        document.querySelector('[data-jimeng-control="model"]').addEventListener('change', () => {
          document.body.innerHTML = '';
        }, { once: true });
      </script>`
          : ""
      }
      <script>
        document.querySelector('[data-jimeng-action="submit"]').addEventListener('click', async () => {
          const value = (name) => document.querySelector('[data-jimeng-control="' + name + '"]').value;
          const references = document.querySelector('[data-jimeng-control="references"]');
          const firstReference = references.files.item(0);
          const referenceBytes = firstReference === null
            ? null
            : await firstReference.arrayBuffer();
          const referenceSha256 = referenceBytes === null
            ? null
            : Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', referenceBytes)))
                .map((byte) => byte.toString(16).padStart(2, '0'))
                .join('');
          await fetch('/submit', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              model: value('model'),
              quality: value('quality'),
              sourceRatio: value('ratio'),
              prompt: value('prompt'),
              negativePrompt: value('negative-prompt'),
              referenceCount: references.files.length,
              referenceSha256,
            }),
          });
          location.reload();
        });
      </script>
    </body></html>`;
}

function currentToolbarFixtureHtml(state: {
  attempt: number;
  alreadyConfigured: boolean;
  legacyTask: string | null;
  modelOptionOverlay: boolean;
  promotionOverlay: boolean;
  requestedModelOption: string;
  verificationRequired: boolean;
}): string {
  const model = state.alreadyConfigured ? "图片 4.0" : "图片 5.0 Pro";
  const modelOption = state.alreadyConfigured
    ? "图片 4.0"
    : state.requestedModelOption;
  const settings = state.alreadyConfigured ? "9:16 2K 4" : "智能比例 2K 2";
  return `<!doctype html><html><body>
    <div class="dimension-layout-production-fixture default-layout-production-fixture">
      <div class="prompt-editor-container-production-fixture">
        <div class="tiptap ProseMirror" contenteditable="true">上传参考图、输入文字或主体，描述你想生成的图片。</div>
      </div>
      <div class="toolbar-settings-production-fixture">
        <div class="toolbar-settings-content-production-fixture">
          <div role="combobox" data-current-control="mode">图片生成</div>
          <div role="combobox" tabindex="0" data-current-control="model">${model}</div>
          <button type="button" data-current-control="settings">${settings}</button>
          <input type="file" accept="image/jpeg,image/png,image/webp" multiple>
        </div>
      </div>
      <div role="listbox">
        <button type="button" role="option" data-model="${modelOption}">${modelOption} 人像一致性保持更好，性价比更高</button>
      </div>
      <div role="tooltip" data-current-settings-popover>
        <button type="button" data-current-setting="ratio">9:16</button>
        <button type="button" data-current-setting="quality">高清 2K</button>
        <button type="button" data-current-setting="count">4</button>
      </div>
      <div class="toolbar-actions-production-fixture">
        <button type="button" class="lv-btn-primary submit-button-production-fixture"></button>
      </div>
    </div>
    ${
      state.modelOptionOverlay
        ? `<div data-current-model-option-overlay style="pointer-events: none; position: fixed; inset: 0; z-index: 1"></div>`
        : ""
    }
    ${
      state.promotionOverlay
        ? `<div role="dialog" data-current-promotion-overlay style="position: fixed; inset: 0; z-index: 2">即梦活动</div>
           <script>
             document.addEventListener('keydown', (event) => {
               if (event.key === 'Escape') {
                 document.querySelector('[data-current-promotion-overlay]')?.remove();
               }
             }, { once: true });
           </script>`
        : ""
    }
    ${state.legacyTask === null ? "" : `<article class="result-card-production-fixture" data-task-id="${state.legacyTask}"></article>`}
    ${state.verificationRequired ? `<div class="captcha-production-fixture" data-task-id="task-20260803-00${state.attempt}">安全验证</div>` : ""}
    <script>
      const selection = {
        model: '${model}',
        quality: '高清 2K',
        sourceRatio: '${state.alreadyConfigured ? "9:16" : "智能"}',
        requestedCandidates: '${state.alreadyConfigured ? "4" : "2"}',
      };
      const modelOptionOverlay = document.querySelector('[data-current-model-option-overlay]');
      document.querySelector('[data-current-control="model"]').addEventListener('click', () => {
        if (modelOptionOverlay !== null) {
          modelOptionOverlay.style.pointerEvents = 'auto';
        }
      });
      document.querySelector('[data-model="${modelOption}"]').addEventListener('click', () => {
        selection.model = '${modelOption}';
        if (modelOptionOverlay !== null) {
          modelOptionOverlay.style.pointerEvents = 'none';
        }
      });
      document.querySelector('[data-current-setting="ratio"]').addEventListener('click', () => {
        selection.sourceRatio = '9:16';
      });
      document.querySelector('[data-current-setting="quality"]').addEventListener('click', () => {
        selection.quality = '高清 2K';
      });
      document.querySelector('[data-current-setting="count"]').addEventListener('click', () => {
        selection.requestedCandidates = '4';
      });
      document.querySelector('.submit-button-production-fixture').addEventListener('click', async () => {
        await fetch('/submit', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            ...selection,
            prompt: document.querySelector('[contenteditable="true"]').textContent,
          }),
        });
        location.reload();
      });
    </script>
  </body></html>`;
}

function currentWorkspaceStartHtml(
  options: {
    recentWorkspaceLinks?: readonly string[];
    recentWorkspaceEntries?: ReadonlyArray<{
      label: string;
      workspace: string;
    }>;
    redirectWorkspace?: string;
  } = {},
): string {
  return `<!doctype html><html><body>
    <div>开启你的新创作</div>
    <div class="dimension-layout-production-fixture default-layout-production-fixture">
      <div class="prompt-editor-container-production-fixture">
        <div class="tiptap ProseMirror" contenteditable="true">上传参考图、输入文字或主体，描述你想生成的图片。</div>
      </div>
      <div class="toolbar-settings-production-fixture">
        <div class="toolbar-settings-content-production-fixture">
          <div role="combobox" data-current-control="mode">图片生成</div>
          <div role="combobox" data-current-control="model">图片 5.0 Pro</div>
          <button type="button" data-current-control="settings">智能比例 2K 2</button>
          <input type="file" accept="image/jpeg,image/png,image/webp" multiple>
        </div>
      </div>
      <div role="listbox">
        <button type="button" role="option" data-model="图片 4.6">图片 4.6 人像一致性保持更好，性价比更高</button>
      </div>
      <div role="radiogroup" data-setting="ratio">
        <button type="button" role="radio" aria-label="9:16">9:16</button>
        <button type="button" role="radio" aria-label="16:9">16:9</button>
      </div>
      <div role="radiogroup" data-setting="quality">
        <button type="button" role="radio" aria-label="高清 2K">高清 2K</button>
      </div>
      <div role="radiogroup" data-setting="count">
        <button type="button" role="radio" aria-label="4">4</button>
      </div>
      <div class="toolbar-actions-production-fixture">
        <button type="button" class="lv-btn-primary submit-button-production-fixture"></button>
      </div>
      ${(options.recentWorkspaceLinks ?? [])
        .map(
          (workspace) =>
            `<a href="/ai-tool/generate?workspace=${workspace}">最近任务</a>`,
        )
        .join("")}
      ${(options.recentWorkspaceEntries ?? [])
        .map(
          ({ label, workspace }) =>
            `<div class="conversation-item-production-fixture" data-workspace="${workspace}"><img src="/recent-thumbnail.png" alt=""><span>${label}</span></div>`,
        )
        .join("")}
    </div>
    <script>
      document.querySelectorAll('.conversation-item-production-fixture').forEach((entry) => {
        entry.addEventListener('click', () => {
          const target = new URL('/ai-tool/generate', location.href);
          target.searchParams.set('workspace', entry.dataset.workspace);
          target.searchParams.set('from', 'recent');
          location.href = target.href;
        });
      });
      ${
        options.redirectWorkspace === undefined
          ? ""
          : `setTimeout(() => {
        const target = new URL('/ai-tool/generate', location.href);
        target.searchParams.set('workspace', '${options.redirectWorkspace}');
        location.href = target.href;
      }, 75);`
      }
      document.querySelector('.submit-button-production-fixture').addEventListener('click', async () => {
        await fetch('/current-workspace-submit', { method: 'POST' });
        location.href = '/ai-tool/generate?workspace=workspace-current-1';
      });
    </script>
  </body></html>`;
}

function currentWorkspaceResultHtml(
  options: {
    actionIcon?: boolean;
    candidateOrdinals?: readonly number[];
    clickableCandidates?: boolean;
    completedMarkerTag?: "button" | "span";
    delayedCandidates?: boolean;
    draftPrompt?: string;
    duplicateTaskCards?: boolean;
    omitCompletedMarker?: boolean;
    verificationDelayMs?: number;
    terminalFailure?: "SystemBusy";
    trailingSingleResult?: boolean;
    originalCandidateBody?: Buffer;
    directOriginalDownload?: boolean;
    recentWorkspaceLinks?: readonly string[];
    recentWorkspaceEntries?: ReadonlyArray<{
      label: string;
      workspace: string;
    }>;
    resultPrompt?: string;
  } = {},
): string {
  const initiallyVisibleCandidates =
    options.candidateOrdinals ??
    (options.delayedCandidates ? [1] : [1, 2, 3, 4]);
  const delayedCandidates = options.delayedCandidates
    ? [2, 3, 4]
        .map((ordinal) =>
          workspaceCandidateHtml(ordinal, options.duplicateTaskCards, true),
        )
        .join("")
    : "";
  const verification =
    options.verificationDelayMs === undefined
      ? ""
      : `<div class="captcha-production-fixture">完成验证</div>
         <script>setTimeout(() => document.querySelector('.captcha-production-fixture')?.remove(), ${options.verificationDelayMs});</script>`;
  const completionMarker = options.omitCompletedMarker
    ? ""
    : options.completedMarkerTag === "span"
      ? "<span>重新编辑</span>"
      : '<button type="button">重新编辑</button>';
  return `<!doctype html><html><body>
    <style>
      .current-workspace-candidates-production-fixture img {
        width: 120px;
        height: 180px;
      }
      .current-workspace-actions-production-fixture img {
        width: 18px;
        height: 18px;
      }
    </style>
    <div class="prompt-editor-container-production-fixture">
      <div class="tiptap ProseMirror" contenteditable="true">${options.draftPrompt ?? "继续创作"}</div>
    </div>
    <article class="current-workspace-result-production-fixture">
      ${options.resultPrompt === undefined ? "" : `<p class="prompt-value-container-production-fixture">${options.resultPrompt}</p>`}
      <div class="current-workspace-candidates-production-fixture">
        ${
          options.terminalFailure === undefined
            ? initiallyVisibleCandidates
                .map((ordinal) =>
                  workspaceCandidateHtml(
                    ordinal,
                    options.duplicateTaskCards,
                    true,
                  ),
                )
                .join("")
            : [1, 2, 3, 4]
                .map((ordinal) =>
                  initiallyVisibleCandidates.includes(ordinal)
                    ? workspaceCandidateHtml(
                        ordinal,
                        options.duplicateTaskCards,
                        true,
                      )
                    : `<span class="workspace-terminal-failure-production-fixture">${options.terminalFailure}</span>`,
                )
                .join("")
        }
      </div>
      <div class="current-workspace-actions-production-fixture">
        ${
          options.actionIcon
            ? '<img src="/candidate/current-workspace/action-icon.png" alt="操作图标">'
            : ""
        }
        ${completionMarker}
      </div>
      <button type="button">再次生成</button>
    </article>
    ${
      options.trailingSingleResult
        ? `<article class="current-workspace-derivative-production-fixture">
             <img src="/candidate/current-workspace/derivative.png" alt="衍生结果" style="width:240px;height:135px">
             <button type="button">重新编辑</button>
           </article>`
        : ""
    }
    ${`<dialog role="dialog" class="original-preview-production-fixture">
             <button type="button" data-original-download><span>下</span><span>载</span><span aria-hidden="true">原图</span></button>
           </dialog>
           <script>
             const originalDialog = document.querySelector('.original-preview-production-fixture');
             let activeOriginalOrdinal = 1;
             document.addEventListener('click', (event) => {
               const candidate = event.target.closest('[data-workspace-candidate-ordinal]');
               if (candidate === null) return;
               activeOriginalOrdinal = Number(candidate.dataset.workspaceCandidateOrdinal);
               originalDialog.showModal();
             });
             document.querySelector('[data-original-download]').addEventListener('click', async () => {
               const originalUrl = '/candidate/current-workspace/original/' + activeOriginalOrdinal + '.webp';
               let blobUrl = null;
               if (${options.directOriginalDownload === true ? "false" : "true"}) {
                 const response = await fetch(originalUrl);
                 blobUrl = URL.createObjectURL(await response.blob());
               }
               const anchor = document.createElement('a');
               anchor.href = blobUrl ?? originalUrl;
               anchor.download = 'candidate-' + activeOriginalOrdinal + '.webp';
               document.body.append(anchor);
               anchor.click();
               anchor.remove();
               if (blobUrl !== null) {
                 setTimeout(() => URL.revokeObjectURL(blobUrl), 0);
               }
             });
           </script>`}
    ${verification}
    ${(options.recentWorkspaceLinks ?? [])
      .map(
        (workspace) =>
          `<a href="/ai-tool/generate?workspace=${workspace}">最近任务</a>`,
      )
      .join("")}
    ${(options.recentWorkspaceEntries ?? [])
      .map(
        ({ label, workspace }) =>
          `<div class="conversation-item-production-fixture" data-workspace="${workspace}"><img src="/recent-thumbnail.png" alt=""><span>${label}</span></div>`,
      )
      .join("")}
    <script>
      document.querySelectorAll('.conversation-item-production-fixture').forEach((entry) => {
        entry.addEventListener('click', () => {
          const target = new URL('/ai-tool/generate', location.href);
          target.searchParams.set('workspace', entry.dataset.workspace);
          target.searchParams.set('from', 'recent');
          location.href = target.href;
        });
      });
    </script>
    ${
      delayedCandidates.length === 0
        ? ""
        : `<script>setTimeout(() => document.querySelector('.current-workspace-candidates-production-fixture')?.insertAdjacentHTML('beforeend', ${JSON.stringify(delayedCandidates)}), 2_500);</script>`
    }
  </body></html>`;
}

function workspaceCandidateHtml(
  ordinal: number,
  duplicateTaskCards: boolean | undefined,
  clickableCandidate: boolean | undefined,
): string {
  const image = `<img src="/candidate/current-workspace/${ordinal}.png" alt="候选 ${ordinal}">`;
  const candidate = clickableCandidate
    ? `<button type="button" role="button" class="clickable-result-production-fixture" data-workspace-candidate-ordinal="${ordinal}">${image}</button>`
    : image;
  return duplicateTaskCards
    ? `<div class="result-card-production-fixture" data-task-id="workspace-current-1">${candidate}</div>`
    : candidate;
}

function sizedFixtureWebp(width: number, height: number): Buffer {
  const bytes = Buffer.from(
    "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
    "base64",
  );
  bytes.writeUInt16LE(width, 26);
  bytes.writeUInt16LE(height, 28);
  return bytes;
}

function generationRequest() {
  return {
    generationInputSha256: "a".repeat(64),
    shotId: "shot_fixture_001",
    model: "jimeng-4.6" as const,
    quality: "2k" as const,
    sourceRatio: "9:16" as const,
    prompt: "玄衣剑客立于雪夜城楼",
    negativePrompt: "",
    referenceUploads: [],
    requestedCandidates: 4 as const,
  };
}

function submittedWorkspaceCheckpoint(
  request: ReturnType<typeof generationRequest>,
) {
  return {
    adapterVersion: "jimeng-browser/v1" as const,
    phase: "submitted" as const,
    shotId: request.shotId,
    generationInputSha256: request.generationInputSha256,
    submissionId: `submission_raw_${createHash("sha256")
      .update("workspace-current-1")
      .digest("hex")}`,
  };
}

async function runPaidGeneration(
  adapter: ReturnType<typeof testAdapter>,
  request: JimengBrowserAutomationGenerationRequest,
) {
  const submitting = await adapter.generate(request);
  if (submitting.status !== "submitting") {
    throw new Error("expected pre-click checkpoint");
  }
  const submitted = await adapter.generate(request, submitting.checkpoint);
  if (submitted.status !== "submitted") {
    throw new Error("expected post-click checkpoint");
  }
  return adapter.generate(request, submitted.checkpoint);
}

function testAdapter(
  rootPath: string,
  startUrl: string,
  additionalAllowedDownloadOrigins: readonly string[] = [],
  maximumReferenceCapabilityBytes?: number,
  timeoutMs = 5_000,
  selectorPack: Parameters<
    typeof createJimengBrowserImageGeneratorForTesting
  >[0]["selectorPack"] = fixtureSelectors as typeof fixtureSelectors & {
    adapterVersion: "jimeng-browser/v1";
  },
  authenticationSettleMs = 0,
) {
  return createJimengBrowserImageGeneratorForTesting({
    allowedDownloadOrigins: [
      new URL(startUrl).origin,
      ...additionalAllowedDownloadOrigins,
    ],
    chromeExecutablePath,
    headless: true,
    ...(maximumReferenceCapabilityBytes === undefined
      ? {}
      : { maximumReferenceCapabilityBytes }),
    pollIntervalMs: 10,
    authenticationSettleMs,
    profileDirectory: join(rootPath, "dedicated-profile"),
    profileRoot: rootPath,
    selectorPack,
    stagingRoot: join(rootPath, "candidate-staging"),
    startUrl,
    timeoutMs,
  });
}

async function writeBrowserHistory(
  profileDirectory: string,
  workspaceUrl: string,
): Promise<void> {
  const defaultDirectory = join(profileDirectory, "Default");
  await mkdir(defaultDirectory, { recursive: true });
  const escapedUrl = workspaceUrl.replaceAll("'", "''");
  await execFileAsync("/usr/bin/sqlite3", [
    join(defaultDirectory, "History"),
    `INSERT INTO urls (url, title, visit_count, typed_count, last_visit_time, hidden) VALUES ('${escapedUrl}', '', 1, 0, 1, 0);`,
  ]);
}

function readRequestBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    request.once("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.once("error", reject);
  });
}

function respondJson(response: ServerResponse, value: unknown): void {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

async function startImageFixture(): Promise<{
  url: string;
  readonly requests: number;
  readonly cookieHeaders: Array<string | undefined>;
  close(): Promise<void>;
}> {
  let requests = 0;
  const cookieHeaders: Array<string | undefined> = [];
  const server = createServer((request, response) => {
    requests += 1;
    cookieHeaders.push(request.headers.cookie);
    response.writeHead(200, {
      "content-length": png.byteLength,
      "content-type": "image/png",
    });
    response.end(png);
  });
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once("error", onError);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", onError);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("image fixture address unavailable");
  }
  return {
    url: `http://127.0.0.1:${address.port}/candidate.png`,
    get requests() {
      return requests;
    },
    cookieHeaders,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) =>
          error === undefined ? resolve() : reject(error),
        );
      }),
  };
}
