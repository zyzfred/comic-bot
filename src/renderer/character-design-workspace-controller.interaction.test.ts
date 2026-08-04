/** @vitest-environment happy-dom */

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type {
  DesktopProductionEvent,
  StaticComicDesktopApi,
} from "../shared/desktop-api";
import type { CharacterDesignsSnapshot } from "../shared/character-design-contract";
import { useCharacterDesignWorkspace } from "./character-design-workspace-controller";

let container: HTMLDivElement;
let root: Root;
const reactActEnvironment = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT: boolean;
};

beforeEach(() => {
  reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
  vi.unstubAllGlobals();
});

test("a completed Character Reference event reloads all four local candidates", async () => {
  let productionListener: ((event: DesktopProductionEvent) => void) | null =
    null;
  const getCharacterDesigns = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, value: snapshotWithReferences(0) })
    .mockResolvedValue({ ok: true, value: snapshotWithReferences(4) });
  const boundary = {
    getCharacterDesigns,
    getCharacterReferenceImage: vi.fn().mockResolvedValue({
      ok: false,
      problem: { code: "character_reference.preview_unavailable" },
    }),
    onProductionEvent: vi.fn((listener) => {
      productionListener = listener;
      return () => {};
    }),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  await act(async () => root.render(createElement(CharacterWorkspaceHarness)));
  await vi.waitFor(() =>
    expect(controllerState().dataset.referenceCount).toBe("0"),
  );

  await act(async () => {
    productionListener?.({
      cursor: 1,
      type: "character_reference.completed",
      projectId: "project_fixture",
      sourceId: "source_fixture",
      occurredAt: "2026-08-04T00:00:00.000Z",
    });
  });

  await vi.waitFor(() =>
    expect(controllerState().dataset.referenceCount).toBe("4"),
  );
  expect(getCharacterDesigns).toHaveBeenCalledTimes(2);
});

function CharacterWorkspaceHarness() {
  const controller = useCharacterDesignWorkspace({
    projectRevision: "a".repeat(64),
    selectedSource: {
      id: "source_fixture",
      relativePath: "sources/source_fixture.txt",
      originalFilename: "第一集.txt",
      sha256: "b".repeat(64),
      importedAt: "2026-08-04T00:00:00.000Z",
      analysisStatus: "complete",
    },
    onProjectStateChanged: async () => {},
  });
  const referenceCount =
    controller.snapshot?.catalog?.characterDesigns[0]?.localReferences.length ??
    0;
  return createElement("div", {
    id: "character-controller-state",
    "data-reference-count": String(referenceCount),
  });
}

function controllerState(): HTMLDivElement {
  return container.querySelector("#character-controller-state")!;
}

function snapshotWithReferences(referenceCount: number): CharacterDesignsSnapshot {
  return {
    sourceId: "source_fixture",
    status: "ready",
    problem: null,
    catalog: {
      schemaVersion: 1,
      projectId: "project_fixture",
      sourceId: "source_fixture",
      sourceSha256: "b".repeat(64),
      analysisSha256: "c".repeat(64),
      agentRunId: "agent_run_fixture",
      revision: 3 + referenceCount,
      protagonists: [
        {
          id: "protagonist_fixture",
          name: "主角",
          aliases: [],
          states: [
            {
              id: "state_fixture",
              label: "少年",
              triggerDescription: "当前状态",
              characterDesignId: "design_fixture",
            },
          ],
        },
      ],
      characterDesigns: [
        {
          id: "design_fixture",
          stateId: "state_fixture",
          identityPrompt: "少年主角",
          localReferences: Array.from({ length: referenceCount }, (_, index) => ({
            id: `local_reference_${index + 1}`,
            relativePath:
              `characters/references/design_fixture/${String(index + 1).padStart(64, "0")}.webp`,
            sha256: String(index + 1).padStart(64, "0"),
            mediaType: "image/webp" as const,
          })),
          ...(referenceCount === 0
            ? {}
            : { selectedLocalReferenceId: "local_reference_1" }),
          approvalStatus: "approved",
          userEdited: true,
        },
      ],
      textIdentities: [],
    },
  };
}
