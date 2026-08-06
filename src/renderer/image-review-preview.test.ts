/** @vitest-environment happy-dom */

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ImageReviewPreview } from "./image-review-preview";

let container: HTMLDivElement;
let root: Root;
const reactActEnvironment = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT: boolean;
};

beforeEach(() => {
  reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  container.style.overflow = "hidden";
  container.style.transform = "translateY(-1px)";
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
});

test("完整图片审阅挂载到页面顶层，不受角色卡片的裁切与变换影响", async () => {
  await act(async () =>
    root.render(
      createElement(ImageReviewPreview, {
        src: "blob:reference-preview",
        alt: "阿青 · 少年 · 参考图 1",
        closeLabel: "缩小参考图",
        onClose: vi.fn(),
      }),
    ),
  );

  const dialog = document.body.querySelector<HTMLElement>(
    '[role="dialog"][aria-label="阿青 · 少年 · 参考图 1"]',
  );
  expect(dialog).not.toBeNull();
  expect(dialog?.parentElement).toBe(document.body);
  expect(container.querySelector('[role="dialog"]')).toBeNull();
});

test("完整图片审阅将焦点限制在弹窗内，并在关闭后归还给触发按钮", async () => {
  const trigger = document.createElement("button");
  trigger.textContent = "放大参考图";
  document.body.append(trigger);
  trigger.focus();

  await act(async () =>
    root.render(
      createElement(ImageReviewPreview, {
        src: "blob:reference-preview",
        alt: "阿青 · 少年 · 参考图 1",
        closeLabel: "缩小参考图",
        onClose: vi.fn(),
      }),
    ),
  );

  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
  const closeButton = dialog.querySelector<HTMLButtonElement>(
    ".image-review-preview-close",
  )!;
  const stageButton = dialog.querySelector<HTMLButtonElement>(
    ".image-review-preview-stage",
  )!;
  expect(document.activeElement).toBe(closeButton);

  closeButton.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }),
  );
  expect(document.activeElement).toBe(stageButton);
  stageButton.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
  );
  expect(document.activeElement).toBe(closeButton);

  await act(async () => root.render(null));
  expect(document.activeElement).toBe(trigger);
  trigger.remove();
});
