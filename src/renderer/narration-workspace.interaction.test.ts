/** @vitest-environment happy-dom */

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  NarrationWorkspace,
  type NarrationWorkspaceProps,
  type NarrationWorkspaceSettings,
} from "./narration-workspace";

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

test("classifying a provider-unassigned voice immediately selects it", async () => {
  const onAssignVoiceGender = vi.fn().mockResolvedValue(true);
  const onChangeSettings = vi.fn();

  await act(async () => {
    root.render(
      createElement(NarrationWorkspace, {
        ...workspaceProps(),
        voiceOptions: [
          {
            id: "clone_han_li",
            name: "韩立克隆声",
            gender: null,
            origin: "cloned",
          },
        ],
        onAssignVoiceGender,
        onChangeSettings,
      }),
    );
  });

  await act(async () => button("归为女声").click());

  expect(onAssignVoiceGender).toHaveBeenCalledWith("clone_han_li", "female");
  expect(onChangeSettings).toHaveBeenCalledWith(
    {
      ...settings,
      voiceId: "clone_han_li",
      voiceGender: "female",
    },
    { confirmLockedMasterInvalidation: false },
  );
});

test("each voice fingerprint exposes an accessible name", async () => {
  await act(async () => {
    root.render(
      createElement(NarrationWorkspace, {
        ...workspaceProps(),
        voiceOptions: [
          {
            id: "clone_han_li",
            name: "韩立克隆声",
            gender: "female",
            origin: "cloned",
          },
        ],
      }),
    );
  });

  expect(
    container.querySelector(
      'svg[role="img"][aria-label="韩立克隆声的声音标识"]',
    ),
  ).not.toBeNull();
});

test("an unselected voice exposes an explicit named selection action", async () => {
  const onChangeSettings = vi.fn();

  await act(async () => {
    root.render(
      createElement(NarrationWorkspace, {
        ...workspaceProps(),
        voiceOptions: [
          {
            id: "Chinese (Mandarin)_Warm_Friend",
            name: "温暖女声",
            gender: "female",
            origin: "system",
          },
        ],
        onChangeSettings,
      }),
    );
  });

  const select = container.querySelector<HTMLButtonElement>(
    'button[aria-label="选择音色：温暖女声"]',
  );
  expect(select).not.toBeNull();
  expect(select?.textContent).toContain("选择");

  await act(async () => select!.click());
  expect(onChangeSettings).toHaveBeenCalledWith(
    {
      ...settings,
      voiceId: "Chinese (Mandarin)_Warm_Friend",
      voiceGender: "female",
    },
    { confirmLockedMasterInvalidation: false },
  );
});

test("retime recovery retries the requested speed instead of only reloading", async () => {
  const onReload = vi.fn();
  const onRetimeDraft = vi.fn();

  await act(async () => {
    root.render(
      createElement(NarrationWorkspace, {
        ...workspaceProps(),
        problemCode: "narration.retime_tools_missing",
        onReload,
        onRetimeDraft,
      }),
    );
  });

  await act(async () => button("重新应用").click());

  expect(onRetimeDraft).toHaveBeenCalledOnce();
  expect(onReload).not.toHaveBeenCalled();
});

const settings: NarrationWorkspaceSettings = {
  voiceId: "Chinese (Mandarin)_Gentleman",
  voiceGender: "male",
  preferredCharactersPerMinute: 320,
  pausesSeconds: {
    intraSentence: 0.1,
    interSentence: 0.1,
    paragraph: 0.1,
  },
  pronunciationDictionary: [],
};

function workspaceProps(): NarrationWorkspaceProps {
  return {
    snapshot: {
      status: "ready",
      preTaskResubmissionAllowed: false,
      preTaskConfigurationCorrectionAllowed: false,
      existingDownloadRetryAllowed: false,
      draftReview: null,
      pronunciationDictionary: [],
      settings: {
        voice: { id: settings.voiceId, gender: settings.voiceGender },
        preferredCharactersPerMinute: 320,
        charactersPerMinute: 320,
        pausesSeconds: settings.pausesSeconds,
      },
      estimatedDurationSeconds: 300,
      usedFallback: false,
      manualPaddingGap: null,
      master: null,
      problem: null,
      preview: { status: "idle" },
    },
    settings,
    scriptAnalysisCurrent: true,
    onChangeSettings: vi.fn(),
    onPreview: vi.fn(),
    onGenerate: vi.fn(),
    onCancel: vi.fn(),
    onRetry: vi.fn(),
    onLock: vi.fn(),
    onConfirmLockedMasterInvalidation: vi.fn().mockResolvedValue(true),
    onConfirmUncertainSubmission: vi.fn().mockResolvedValue(true),
  };
}

function button(label: string): HTMLButtonElement {
  const element = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  expect(element, `missing ${label} button`).toBeDefined();
  return element!;
}
