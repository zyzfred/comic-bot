/** @vitest-environment happy-dom */

import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";

import {
  ProjectNavigation,
  type ProjectWorkspaceView,
} from "./app";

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

test("点击当前项目会从辅助工作区返回制作阶段", async () => {
  await renderNavigation();

  expect(button("当前项目").getAttribute("aria-current")).toBeNull();
  await act(async () => button("当前项目").click());

  expect(state().dataset.workspaceView).toBe("stage");
  expect(button("当前项目").getAttribute("aria-current")).toBe("page");
});

test("点击 Agent 会切换同一个底部控制台", async () => {
  await renderNavigation();

  expect(button("Agent").getAttribute("aria-expanded")).toBe("false");
  expect(button("Agent").getAttribute("aria-controls")).toBe("agent-console");
  expect(agentConsole().hidden).toBe(true);

  await act(async () => button("Agent").click());

  expect(button("Agent").getAttribute("aria-expanded")).toBe("true");
  expect(agentConsole().hidden).toBe(false);
});

test("本地角色库位于侧边栏，角色设计仍由制作流程承载", async () => {
  await renderNavigation();

  expect(button("本地角色库").getAttribute("aria-current")).toBeNull();
  await act(async () => button("本地角色库").click());

  expect(state().dataset.workspaceView).toBe("library");
  expect(
    Array.from(container.querySelectorAll("button")).map((control) =>
      control.textContent?.trim(),
    ),
  ).not.toContain("素材库");
});

test("分集由制作流程承载，不在左侧重复列出", async () => {
  await renderNavigation();

  expect(
    Array.from(container.querySelectorAll("button")).map((control) =>
      control.textContent?.trim(),
    ),
  ).not.toContain("分集");
});

function NavigationHarness() {
  const [workspaceView, setWorkspaceView] =
    useState<ProjectWorkspaceView>("settings");
  const [consoleOpen, setConsoleOpen] = useState(false);

  return createElement(
    "div",
    null,
    createElement(ProjectNavigation, {
      projectTitle: "静态漫测试",
      ratioLabel: "横屏 16:9",
      workspaceView,
      consoleOpen,
      onNavigate: setWorkspaceView,
      onToggleAgentConsole: () => setConsoleOpen((open) => !open),
    }),
    createElement("output", {
      "data-testid": "navigation-state",
      "data-workspace-view": workspaceView,
    }),
    createElement("section", {
      id: "agent-console",
      hidden: !consoleOpen,
    }),
  );
}

async function renderNavigation(): Promise<void> {
  await act(async () => root.render(createElement(NavigationHarness)));
}

function button(label: string): HTMLButtonElement {
  const control = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  expect(control, `missing button ${label}`).toBeDefined();
  return control!;
}

function state(): HTMLOutputElement {
  const output = container.querySelector<HTMLOutputElement>(
    '[data-testid="navigation-state"]',
  );
  expect(output).not.toBeNull();
  return output!;
}

function agentConsole(): HTMLElement {
  const consoleElement = container.querySelector<HTMLElement>("#agent-console");
  expect(consoleElement).not.toBeNull();
  return consoleElement!;
}
