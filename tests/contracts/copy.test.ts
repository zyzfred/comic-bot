import { readFile } from "node:fs/promises";

import { expect, test } from "vitest";

import copy from "../../docs/copy.zh-CN.json";

const requiredTicketOneKeys = [
  "app.name",
  "welcome.title",
  "welcome.body",
  "project.new",
  "project.open",
  "project.recent",
  "project.empty",
  "project.name",
  "project.imageStyle",
  "project.imageStyleHint",
  "project.location",
  "project.chooseLocation",
  "project.ratio.vertical",
  "project.ratio.horizontal",
  "project.ratio.lockedHint"
] as const;

test("ticket 01 product copy is complete and follows the calm Chinese copy rules", () => {
  for (const key of requiredTicketOneKeys) {
    expect(copy[key].trim(), key).not.toBe("");
  }
  for (const [key, value] of Object.entries(copy)) {
    expect(value, key).not.toContain("!");
    expect(value, key).not.toContain("！");
  }
});

test("即梦人工接管文案分别说明登录、安全验证与任务检查", () => {
  expect(copy["images.status.waiting"]).toBe("等待人工操作");
  expect(copy["browser.login.title"]).toBe("在 Chrome 中登录即梦");
  expect(copy["browser.login.body"]).toBe(
    "请在专用 Chrome 窗口中登录。登录状态只保存在浏览器中。",
  );
  expect(copy["browser.login.done"]).toBe("我已登录");
  expect(copy["browser.verification.title"]).toBe("需要完成安全验证");
  expect(copy["browser.verification.body"]).toBe(
    "请在 Chrome 中完成即梦的安全验证。完成后回到这里继续。",
  );
  expect(copy["browser.verification.done"]).toBe("我已完成验证");
  expect(copy["browser.recovery.title"]).toBe("需要检查即梦任务");
  expect(copy["browser.recovery.check"]).toBe("重新检查");
});

test("the Renderer contains no inline Chinese product copy", async () => {
  const sources = await Promise.all([
    readFile("src/renderer/app.tsx", "utf8"),
    readFile("src/renderer/main.tsx", "utf8"),
    readFile("index.html", "utf8")
  ]);
  expect(sources.join("\n")).not.toMatch(/[\u3400-\u9fff]/u);
});
