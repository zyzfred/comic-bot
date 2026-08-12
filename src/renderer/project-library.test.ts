/** @vitest-environment happy-dom */

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ProjectLibrary } from "./project-library";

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

test("项目库列出所有已记录 Project 并进入用户选择的一项", async () => {
  const onOpenProject = vi.fn();
  await renderLibrary({
    projects: [
      {
        projectId: "project_first",
        title: "第一部",
        packagePath: "/projects/第一部.staticcomic",
        primaryAspectRatio: "9:16",
        lastOpenedAt: "2026-08-12T09:00:00.000Z",
      },
      {
        projectId: "project_second",
        title: "第二部",
        packagePath: "/projects/第二部.staticcomic",
        primaryAspectRatio: "16:9",
        lastOpenedAt: "2026-08-12T08:00:00.000Z",
      },
    ],
    onOpenProject,
  });

  expect(button("第一部")).toBeDefined();
  expect(button("第二部")).toBeDefined();
  await act(async () => button("第二部").click());
  expect(onOpenProject).toHaveBeenCalledWith("project_second");
});

test("项目库同时提供新建与手动打开入口", async () => {
  const onCreateProject = vi.fn();
  const onBrowseProject = vi.fn();
  await renderLibrary({ onCreateProject, onBrowseProject });

  await act(async () => button("新建项目").click());
  await act(async () => button("打开项目").click());
  expect(onCreateProject).toHaveBeenCalledOnce();
  expect(onBrowseProject).toHaveBeenCalledOnce();
});

test("项目操作期间项目库拒绝重复操作", async () => {
  await renderLibrary({
    busy: true,
    projects: [
      {
        projectId: "project_first",
        title: "第一部",
        packagePath: "/projects/第一部.staticcomic",
        primaryAspectRatio: "9:16",
        lastOpenedAt: "2026-08-12T09:00:00.000Z",
      },
    ],
  });

  expect(button("新建项目").disabled).toBe(true);
  expect(button("打开项目").disabled).toBe(true);
  expect(button("第一部").disabled).toBe(true);
});

async function renderLibrary(
  overrides: Partial<Parameters<typeof ProjectLibrary>[0]> = {},
): Promise<void> {
  await act(async () => {
    root.render(
      createElement(ProjectLibrary, {
        projects: [],
        loading: false,
        problemCode: null,
        onOpenProject: vi.fn(),
        onCreateProject: vi.fn(),
        onBrowseProject: vi.fn(),
        onRetry: vi.fn(),
        ...overrides,
      }),
    );
  });
}

function button(label: string): HTMLButtonElement {
  const control = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.includes(label),
  );
  expect(control, `missing button ${label}`).toBeDefined();
  return control!;
}
