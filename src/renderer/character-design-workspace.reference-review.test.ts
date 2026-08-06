/** @vitest-environment happy-dom */

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type {
  CharacterDesignCatalogChange,
  CharacterDesignsSnapshot,
} from "../shared/character-design-contract";
import {
  CharacterDesignWorkspace,
  type CharacterDesignWorkspaceProps,
} from "./character-design-workspace";

const references = [1, 2, 3, 4].map((index) => ({
  id: `local_reference_young_${index}`,
  relativePath:
    `characters/references/character_design_young/` +
    `reference-${index}.png`,
  sha256: String(index).repeat(64),
  mediaType: "image/png" as const,
}));

const snapshot: CharacterDesignsSnapshot = {
  sourceId: "source_fixture",
  status: "unapproved",
  problem: null,
  catalog: {
    schemaVersion: 1,
    projectId: "project_fixture",
    sourceId: "source_fixture",
    sourceSha256: "a".repeat(64),
    analysisSha256: "b".repeat(64),
    agentRunId: "agent_run_fixture",
    revision: 3,
    protagonists: [
      {
        id: "protagonist_aqing",
        name: "阿青",
        aliases: [],
        states: [
          {
            id: "character_state_young",
            label: "少年",
            triggerDescription: "离开山村前",
            characterDesignId: "character_design_young",
          },
        ],
      },
    ],
    characterDesigns: [
      {
        id: "character_design_young",
        stateId: "character_state_young",
        identityPrompt: "黑色束发，靛青短衫",
        localReferences: references,
        approvalStatus: "unapproved",
        userEdited: false,
      },
    ],
    textIdentities: [],
  },
};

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
});

function workspaceProps(
  onChange: (change: CharacterDesignCatalogChange) => void,
): CharacterDesignWorkspaceProps {
  return {
    sourceOptions: [{ id: "source_fixture", label: "第一集.txt" }],
    selectedSourceId: "source_fixture",
    snapshot,
    loading: false,
    running: false,
    mutating: false,
    generationReady: true,
    problemCode: null,
    invalidation: null,
    selectedIdentity: {
      kind: "character_design",
      id: "character_design_young",
    },
    referencePreviews: Object.fromEntries(
      references.map(({ id }) => [
        id,
        { status: "ready" as const, url: `blob:${id}` },
      ]),
    ),
    onSelectSource: vi.fn(),
    onGenerate: vi.fn(),
    onCreateManual: vi.fn(),
    onReload: vi.fn(),
    onOpenSettings: vi.fn(),
    onChange,
    onImportReference: vi.fn(),
    onGenerateReference: vi.fn(),
    onContinueReference: vi.fn(),
    onAbandonReference: vi.fn(),
    onRetryReferencePreviews: vi.fn(),
    onSelectIdentity: vi.fn(),
  };
}

function referenceTab(index: number): HTMLButtonElement {
  return container.querySelector<HTMLButtonElement>(
    `#character-reference-tab-local_reference_young_${index}`,
  )!;
}

test("切换审核参考图后完整舞台更新，当前使用项保持明确标记", async () => {
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      createElement(CharacterDesignWorkspace, workspaceProps(onChange)),
    ),
  );

  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(4);
  expect(referenceTab(1).getAttribute("aria-selected")).toBe("true");

  await act(async () => referenceTab(2).click());

  expect(referenceTab(2).getAttribute("aria-selected")).toBe("true");
  expect(
    container
      .querySelector('[role="tabpanel"]')
      ?.getAttribute("data-review-reference-id"),
  ).toBe("local_reference_young_2");
  expect(referenceTab(1).closest("figure")?.textContent).toContain("当前使用");
  expect(onChange).not.toHaveBeenCalled();

  const useButton = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === "使用此图",
  );
  await act(async () => useButton?.click());

  expect(onChange).toHaveBeenCalledWith({
    type: "character_design.reference.select",
    characterDesignId: "character_design_young",
    localReferenceId: "local_reference_young_2",
  });
});

test("方向键移动审核 Tab 与键盘焦点，但不改写当前使用项", async () => {
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      createElement(CharacterDesignWorkspace, workspaceProps(onChange)),
    ),
  );
  referenceTab(1).focus();

  await act(async () => {
    referenceTab(1).dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
  });

  expect(referenceTab(2).getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(referenceTab(2));
  expect(referenceTab(1).closest("figure")?.textContent).toContain("当前使用");
  expect(onChange).not.toHaveBeenCalled();
});
