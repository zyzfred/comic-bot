/** @vitest-environment happy-dom */

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { App } from "./app";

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

test("应用启动时读取并展示本地项目库", async () => {
  const getProjectCatalog = vi.fn().mockResolvedValue({
    ok: true,
    value: {
      projects: [
        {
          projectId: "project_first",
          title: "第一部",
          packagePath: "/projects/第一部.staticcomic",
          primaryAspectRatio: "9:16",
          lastOpenedAt: "2026-08-12T09:00:00.000Z",
        },
      ],
    },
  });
  installDesktopApi({ getProjectCatalog });

  await act(async () => root.render(createElement(App)));
  await act(async () => Promise.resolve());

  expect(getProjectCatalog).toHaveBeenCalledOnce();
  expect(container.textContent).toContain("项目库");
  expect(container.textContent).toContain("第一部");
  expect(container.textContent).toContain("/projects/第一部.staticcomic");
});

test("用户可以从项目库直接进入任意已记录 Project", async () => {
  const snapshot = writableProjectSnapshot();
  const openCatalogProject = vi.fn().mockResolvedValue({
    ok: true,
    value: snapshot,
  });
  installDesktopApi({
    getProjectCatalog: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        projects: [
          {
            projectId: snapshot.project.id,
            title: snapshot.project.title,
            packagePath: snapshot.project.packagePath,
            primaryAspectRatio: snapshot.project.primaryAspectRatio,
            lastOpenedAt: "2026-08-13T00:00:00.000Z",
          },
        ],
      },
    }),
    openCatalogProject,
  });

  await act(async () => root.render(createElement(App)));
  await flushEffects();
  await act(async () => buttonWithText("第一部").click());

  expect(openCatalogProject).toHaveBeenCalledWith({
    projectId: "project_first",
  });
});

test("制作侧边栏关闭当前 Project 后返回项目库", async () => {
  const snapshot = writableProjectSnapshot();
  const getProjectCatalog = vi.fn().mockResolvedValue({
    ok: true,
    value: {
      projects: [
        {
          projectId: snapshot.project.id,
          title: snapshot.project.title,
          packagePath: snapshot.project.packagePath,
          primaryAspectRatio: snapshot.project.primaryAspectRatio,
          lastOpenedAt: "2026-08-13T00:00:00.000Z",
        },
      ],
    },
  });
  const closeProject = vi.fn().mockResolvedValue({ ok: true, value: null });
  installDesktopApi({
    getProjectCatalog,
    openCatalogProject: vi.fn().mockResolvedValue({
      ok: true,
      value: snapshot,
    }),
    closeProject,
  });

  await act(async () => root.render(createElement(App)));
  await flushEffects();
  await act(async () => buttonWithText("第一部").click());
  await flushEffects();
  await act(async () => buttonWithText("项目库", true).click());
  await flushEffects();

  expect(closeProject).toHaveBeenCalledOnce();
  expect(container.textContent).toContain("选择一个项目继续制作");
});

function installDesktopApi(overrides: Record<string, unknown>): void {
  const fallback = vi.fn().mockResolvedValue({
    ok: false,
    problem: { code: "test.unused" },
  });
  const api = new Proxy(
    {
      bridgeVersion: 1 as const,
      onEngineProblem: vi.fn(() => () => undefined),
      onProductionEvent: vi.fn(() => () => undefined),
      onAgentTerminalEvent: vi.fn(() => () => undefined),
      ...overrides,
    },
    {
      get(target, property) {
        return Reflect.has(target, property)
          ? Reflect.get(target, property)
          : fallback;
      },
    },
  );
  Object.defineProperty(window, "staticComic", {
    configurable: true,
    value: api,
  });
}

async function flushEffects(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function buttonWithText(label: string, exact = false): HTMLButtonElement {
  const control = Array.from(container.querySelectorAll("button")).find(
    (candidate) =>
      exact
        ? candidate.textContent?.trim() === label
        : candidate.textContent?.includes(label),
  );
  expect(control, `missing button ${label}`).toBeDefined();
  return control!;
}

function writableProjectSnapshot() {
  return {
    revision: "a".repeat(64),
    eventCursor: 4,
    project: {
      id: "project_first",
      title: "第一部",
      packagePath: "/projects/第一部.staticcomic",
      primaryAspectRatio: "9:16" as const,
      createdAt: "2026-08-13T00:00:00.000Z",
      updatedAt: "2026-08-13T00:00:00.000Z",
      output: { width: 1_440, height: 2_560, fps: 30 as const },
    },
  };
}
