import { randomUUID } from "node:crypto";
import {
  appendFile,
  link,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  ProductionEventStore,
  ProductionEventStoreProblem,
} from "../../src/project-store/production-event-store";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((path) => rm(path, { recursive: true })),
  );
});

test("opening a legacy Project creates an empty private production log for delivery", async () => {
  const packagePath = await createPackage();
  const eventPath = join(packagePath, "logs/production.jsonl");
  const store = new ProductionEventStore();

  expect(await store.open(packagePath, "project_empty_log")).toEqual({
    cursor: 0,
    events: [],
  });
  expect(await readFile(eventPath, "utf8")).toBe("");
  expect((await stat(eventPath)).mode & 0o777).toBe(0o600);
  await store.close(packagePath);
});

test("a reopened Project replays durable production events and continues its cursor", async () => {
  const packagePath = await createPackage();
  const firstStore = new ProductionEventStore();

  expect(await firstStore.open(packagePath, "project_event_resume")).toEqual({
    cursor: 0,
    events: [],
  });
  expect(
    firstStore.append(packagePath, {
      type: "source.imported",
      projectId: "project_event_resume",
      sourceId: "source_first",
      occurredAt: "2026-07-29T01:02:03.000Z",
    }),
  ).toEqual({
    cursor: 1,
    type: "source.imported",
    projectId: "project_event_resume",
    sourceId: "source_first",
    occurredAt: "2026-07-29T01:02:03.000Z",
  });
  await firstStore.close(packagePath);

  const reopenedStore = new ProductionEventStore();
  expect(await reopenedStore.open(packagePath, "project_event_resume")).toEqual({
    cursor: 1,
    events: [
      {
        cursor: 1,
        type: "source.imported",
        projectId: "project_event_resume",
        sourceId: "source_first",
        occurredAt: "2026-07-29T01:02:03.000Z",
      },
    ],
  });
  expect(
    reopenedStore.append(packagePath, {
      type: "script.analysis.started",
      projectId: "project_event_resume",
      sourceId: "source_first",
      occurredAt: "2026-07-29T01:02:04.000Z",
    }).cursor,
  ).toBe(2);
  await reopenedStore.close(packagePath);
});

test("delivery operation identity survives the strict production event log boundary", async () => {
  const packagePath = await createPackage();
  const operationId = `operation_${"a".repeat(64)}`;
  const deliveryId = `delivery_${"b".repeat(64)}`;
  const store = new ProductionEventStore();
  await store.open(packagePath, "project_delivery_operation");

  expect(
    store.append(packagePath, {
      type: "episode.delivery.started",
      projectId: "project_delivery_operation",
      episodeId: "episode_first",
      operationId,
      occurredAt: "2026-07-29T01:03:00.000Z",
    }),
  ).toMatchObject({ cursor: 1, operationId });
  expect(
    store.append(packagePath, {
      type: "episode.delivery.completed",
      projectId: "project_delivery_operation",
      episodeId: "episode_first",
      deliveryId,
      operationId,
      occurredAt: "2026-07-29T01:03:01.000Z",
    }),
  ).toMatchObject({ cursor: 2, deliveryId, operationId });
  await store.close(packagePath);

  const reopened = new ProductionEventStore();
  await expect(
    reopened.open(packagePath, "project_delivery_operation"),
  ).resolves.toMatchObject({
    cursor: 2,
    events: [
      expect.objectContaining({
        type: "episode.delivery.started",
        operationId,
      }),
      expect.objectContaining({
        type: "episode.delivery.completed",
        deliveryId,
        operationId,
      }),
    ],
  });
  await reopened.close(packagePath);
});

test("Script Analysis run identity survives the strict production event log boundary", async () => {
  const packagePath = await createPackage();
  const runId = "agent_run_cancel_resume_fixture";
  const store = new ProductionEventStore();
  await store.open(packagePath, "project_script_run_event");

  expect(
    store.append(packagePath, {
      type: "script.analysis.started",
      projectId: "project_script_run_event",
      sourceId: "source_first",
      runId,
      occurredAt: "2026-07-29T01:04:00.000Z",
    }),
  ).toMatchObject({ cursor: 1, runId });
  await store.close(packagePath);

  const reopened = new ProductionEventStore();
  await expect(
    reopened.open(packagePath, "project_script_run_event"),
  ).resolves.toMatchObject({
    cursor: 1,
    events: [expect.objectContaining({ runId })],
  });
  await reopened.close(packagePath);
});

test("the production event boundary rejects a raw delivery command id", async () => {
  const packagePath = await createPackage();
  const store = new ProductionEventStore();
  await store.open(packagePath, "project_raw_delivery_command");

  expect(() =>
    store.append(packagePath, {
      type: "episode.delivery.started",
      projectId: "project_raw_delivery_command",
      episodeId: "episode_first",
      operationId: "command_export_real_project_delivery",
      occurredAt: "2026-07-29T01:04:00.000Z",
    }),
  ).toThrow(expect.objectContaining({ code: "production_event.invalid" }));
  await store.close(packagePath);

  expect(await readFile(join(packagePath, "logs/production.jsonl"), "utf8")).toBe(
    "",
  );
});

test("reopening removes only an incomplete crash tail before continuing the event log", async () => {
  const packagePath = await createPackage();
  const eventPath = join(packagePath, "logs/production.jsonl");
  const firstStore = new ProductionEventStore();
  await firstStore.open(packagePath, "project_crash_tail");
  firstStore.append(packagePath, {
    type: "source.imported",
    projectId: "project_crash_tail",
    sourceId: "source_first",
    occurredAt: "2026-07-29T02:00:00.000Z",
  });
  await firstStore.close(packagePath);
  const durablePrefix = await readFile(eventPath, "utf8");
  await appendFile(eventPath, '{"cursor":2,"type":"script.analysis', "utf8");

  const reopenedStore = new ProductionEventStore();
  expect(await reopenedStore.open(packagePath, "project_crash_tail")).toEqual({
    cursor: 1,
    events: [
      {
        cursor: 1,
        type: "source.imported",
        projectId: "project_crash_tail",
        sourceId: "source_first",
        occurredAt: "2026-07-29T02:00:00.000Z",
      },
    ],
  });
  expect(await readFile(eventPath, "utf8")).toBe(durablePrefix);
  expect(
    reopenedStore.append(packagePath, {
      type: "script.analysis.started",
      projectId: "project_crash_tail",
      sourceId: "source_first",
      occurredAt: "2026-07-29T02:00:01.000Z",
    }).cursor,
  ).toBe(2);
  await reopenedStore.close(packagePath);

  const finalStore = new ProductionEventStore();
  expect((await finalStore.open(packagePath, "project_crash_tail")).cursor).toBe(
    2,
  );
  await finalStore.close(packagePath);
});

test("reopening rejects production records outside the strict event contract", async () => {
  const packagePath = await createPackage();
  await writeFile(
    join(packagePath, "logs/production.jsonl"),
    `${JSON.stringify({
      cursor: 1,
      type: "script.analysis.progress",
      projectId: "project_strict_events",
      sourceId: "source_first",
      occurredAt: "2026-07-29T03:00:00.000Z",
      phase: "provider_raw",
      diagnostic: "unsupported event detail",
    })}\n`,
    "utf8",
  );

  await expect(
    new ProductionEventStore().open(packagePath, "project_strict_events"),
  ).rejects.toBeInstanceOf(ProductionEventStoreProblem);
  await expect(
    new ProductionEventStore().open(packagePath, "project_strict_events"),
  ).rejects.toMatchObject({ code: "production_event.invalid" });
});

test("flush rejects an external log mutation instead of writing a duplicate cursor", async () => {
  const packagePath = await createPackage();
  const eventPath = join(packagePath, "logs/production.jsonl");
  const store = new ProductionEventStore();
  await store.open(packagePath, "project_event_conflict");
  store.append(packagePath, {
    type: "source.imported",
    projectId: "project_event_conflict",
    sourceId: "source_first",
    occurredAt: "2026-07-29T04:00:00.000Z",
  });
  await store.flush(packagePath);
  await appendFile(
    eventPath,
    `${JSON.stringify({
      cursor: 2,
      type: "script.analysis.started",
      projectId: "project_event_conflict",
      sourceId: "source_first",
      occurredAt: "2026-07-29T04:00:01.000Z",
    })}\n`,
    "utf8",
  );

  expect(
    store.append(packagePath, {
      type: "script.analysis.progress",
      projectId: "project_event_conflict",
      sourceId: "source_first",
      occurredAt: "2026-07-29T04:00:02.000Z",
      phase: "preparing",
    }).cursor,
  ).toBe(2);
  await expect(store.flush(packagePath)).rejects.toMatchObject({
    code: "production_event.conflict",
  });

  const recovered = new ProductionEventStore();
  expect(
    (await recovered.open(packagePath, "project_event_conflict")).events,
  ).toHaveLength(2);
  await recovered.close(packagePath);
});

test("flush rejects an in-place same-size rewrite of an opened event log", async () => {
  const packagePath = await createPackage();
  const eventPath = join(packagePath, "logs/production.jsonl");
  const store = new ProductionEventStore();
  await store.open(packagePath, "project_event_rewrite");
  store.append(packagePath, {
    type: "source.imported",
    projectId: "project_event_rewrite",
    sourceId: "source_first",
    occurredAt: "2026-07-29T04:30:00.000Z",
  });
  await store.flush(packagePath);
  const original = await readFile(eventPath, "utf8");
  const rewritten = original.replace("source_first", "source_other");
  expect(Buffer.byteLength(rewritten)).toBe(Buffer.byteLength(original));
  await writeFile(eventPath, rewritten, "utf8");

  store.append(packagePath, {
    type: "script.analysis.started",
    projectId: "project_event_rewrite",
    sourceId: "source_other",
    occurredAt: "2026-07-29T04:30:01.000Z",
  });
  await expect(store.flush(packagePath)).rejects.toMatchObject({
    code: "production_event.conflict",
  });
  expect(await readFile(eventPath, "utf8")).toBe(rewritten);
});

test("append rejects a secret-bearing field before any production record is stored", async () => {
  const packagePath = await createPackage();
  const eventPath = join(packagePath, "logs/production.jsonl");
  const runtimeMarker = `runtime-marker-${randomUUID()}`;
  const store = new ProductionEventStore();
  await store.open(packagePath, "project_secret_boundary");

  expect(() =>
    store.append(packagePath, {
      type: "script.analysis.progress",
      projectId: "project_secret_boundary",
      sourceId: "source_first",
      occurredAt: "2026-07-29T05:00:00.000Z",
      phase: "agent",
      authorization: runtimeMarker,
    } as never),
  ).toThrow(
    expect.objectContaining({ code: "production_event.secret_detected" }),
  );
  await store.flush(packagePath);
  expect(await readFile(eventPath, "utf8")).toBe("");

  expect(
    store.append(packagePath, {
      type: "script.analysis.progress",
      projectId: "project_secret_boundary",
      sourceId: "source_first",
      occurredAt: "2026-07-29T05:00:01.000Z",
      phase: "agent",
    }).cursor,
  ).toBe(1);
  await store.close(packagePath);
  expect(await readFile(eventPath, "utf8")).not.toContain(runtimeMarker);
});

test.each([
  [
    "symbolic link",
    async (path: string, outsidePath: string) => symlink(outsidePath, path),
  ],
  [
    "hard link",
    async (path: string, outsidePath: string) => link(outsidePath, path),
  ],
])("open refuses a production log exposed through a %s", async (_label, expose) => {
  const packagePath = await createPackage();
  const outsidePath = join(packagePath, "outside-production.jsonl");
  await writeFile(outsidePath, "", "utf8");
  await expose(join(packagePath, "logs/production.jsonl"), outsidePath);

  await expect(
    new ProductionEventStore().open(packagePath, "project_link_boundary"),
  ).rejects.toMatchObject({ code: "production_event.layout_invalid" });
});

test("close rejects late events and waits for every event already accepted", async () => {
  const packagePath = await createPackage();
  const store = new ProductionEventStore();
  await store.open(packagePath, "project_event_close");
  store.append(packagePath, {
    type: "source.imported",
    projectId: "project_event_close",
    sourceId: "source_first",
    occurredAt: "2026-07-29T06:00:00.000Z",
  });

  const closing = store.close(packagePath);
  expect(() =>
    store.append(packagePath, {
      type: "script.analysis.started",
      projectId: "project_event_close",
      sourceId: "source_first",
      occurredAt: "2026-07-29T06:00:01.000Z",
    }),
  ).toThrow(expect.objectContaining({ code: "production_event.not_open" }));
  await closing;

  const reopened = new ProductionEventStore();
  expect((await reopened.open(packagePath, "project_event_close")).cursor).toBe(
    1,
  );
  await reopened.close(packagePath);
});

test("open rejects a JSONL record-count bomb within the byte limit", async () => {
  const packagePath = await createPackage();
  await writeFile(
    join(packagePath, "logs/production.jsonl"),
    "\n".repeat(131_073),
    "utf8",
  );

  await expect(
    new ProductionEventStore().open(packagePath, "project_event_limit"),
  ).rejects.toMatchObject({ code: "production_event.resource_limit" });
});

async function createPackage(): Promise<string> {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-events-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "Production.staticcomic");
  await mkdir(join(packagePath, "logs"), { recursive: true });
  return packagePath;
}
