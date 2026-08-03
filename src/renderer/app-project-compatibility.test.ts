import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import type {
  ReadOnlyCompatibilityProjectSnapshot,
  WritableProjectSnapshot,
} from "../shared/production-contract";
import { ProjectSnapshotBoundary } from "./app";

const futureProject: ReadOnlyCompatibilityProjectSnapshot = {
  revision: "future-project-read-only",
  eventCursor: 0,
  access: {
    mode: "read_only_compatibility",
    schemaVersion: 7,
    supportedSchemaVersion: 2,
    reason: "newer_project_version",
  },
  project: {
    id: "project_future_fixture",
    title: "未来格式项目",
    packagePath: "/Projects/Future.staticcomic",
  },
};

const writableProject: WritableProjectSnapshot = {
  revision: "a".repeat(64),
  eventCursor: 12,
  project: {
    id: "project_v2_fixture",
    title: "当前格式项目",
    packagePath: "/Projects/Current.staticcomic",
    primaryAspectRatio: "16:9",
    createdAt: "2026-07-29T00:00:00.000Z",
    updatedAt: "2026-07-29T00:00:00.000Z",
    output: { width: 2_560, height: 1_440, fps: 30 },
  },
};

test("未来格式只渲染独立兼容页，不挂载工作区或触发内容查询", () => {
  const queryProjectContent = vi.fn();
  const renderWritableWorkspace = vi.fn(() => {
    queryProjectContent();
    return createElement("div", { "data-view": "project" }, "制作工作区");
  });

  const markup = renderToStaticMarkup(
    createElement(ProjectSnapshotBoundary, {
      snapshot: futureProject,
      opening: false,
      problemCode: null,
      onOpenOtherProject: vi.fn(),
      renderWritableWorkspace,
    }),
  );

  expect(renderWritableWorkspace).not.toHaveBeenCalled();
  expect(queryProjectContent).not.toHaveBeenCalled();
  expect(markup).toContain('data-view="read-only-compatibility"');
  expect(markup).toContain('class="window-control-bar"');
  expect(markup).toContain("项目来自较新版本");
  expect(markup).toContain("项目格式 7 · 当前支持 2");
  expect(markup).toContain("打开其他项目…");
  expect(markup).not.toContain('data-view="project"');
  expect(markup).not.toContain(">设置<");
  expect(markup).not.toContain("Agent");
  expect(markup).not.toContain("生成");
  expect(markup).not.toContain("导出");
});

test("v2 项目仍进入完整制作工作区", () => {
  const renderWritableWorkspace = vi.fn((snapshot) =>
    createElement(
      "div",
      { "data-view": "project" },
      `${snapshot.project.title} · 制作工作区`,
    ),
  );

  const markup = renderToStaticMarkup(
    createElement(ProjectSnapshotBoundary, {
      snapshot: writableProject,
      opening: false,
      problemCode: null,
      onOpenOtherProject: vi.fn(),
      renderWritableWorkspace,
    }),
  );

  expect(renderWritableWorkspace).toHaveBeenCalledOnce();
  expect(renderWritableWorkspace).toHaveBeenCalledWith(writableProject);
  expect(markup).toContain('data-view="project"');
  expect(markup).toContain("当前格式项目 · 制作工作区");
  expect(markup).not.toContain("项目来自较新版本");
});

test("打开其他项目失败时兼容页保留唯一操作，并以内联信息说明问题", () => {
  const markup = renderToStaticMarkup(
    createElement(ProjectSnapshotBoundary, {
      snapshot: futureProject,
      opening: false,
      problemCode: "project.document_invalid",
      onOpenOtherProject: vi.fn(),
      renderWritableWorkspace: vi.fn(),
    }),
  );

  expect(markup.match(/<button/g)).toHaveLength(1);
  expect(markup).toContain("无法打开项目");
});

test("只读写入拒绝在兼容页映射为同一升级指引且不增加操作", () => {
  const markup = renderToStaticMarkup(
    createElement(ProjectSnapshotBoundary, {
      snapshot: futureProject,
      opening: false,
      problemCode: "project.read_only",
      onOpenOtherProject: vi.fn(),
      renderWritableWorkspace: vi.fn(),
    }),
  );

  expect(markup.match(/<button/g)).toHaveLength(1);
  expect(markup).toContain("项目来自较新版本");
  expect(markup).toContain("请更新“静态漫工作台”后继续编辑");
});
