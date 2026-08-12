import { describe, expect, test } from "vitest";

import copy from "../../docs/copy.zh-CN.json";
import { problemCopyFor } from "./problem-copy";

describe("Project problem copy", () => {
  test.each(["project.path_invalid", "project.document_invalid"])(
    "%s explains that the selected Project is invalid",
    (code) => {
      const resolved = problemCopyFor(code, "open");

      expect(copy[resolved.title]).toBe("无法打开项目");
      expect(copy[resolved.body]).toBe(
        "请选择有效的静态漫项目，然后再试一次。"
      );
    }
  );

  test.each([
    "project.locked",
    "project.open_failed",
    "engine.process_unavailable",
    "engine.recovery_failed"
  ])("%s explains that the Project is temporarily unavailable", (code) => {
    const resolved = problemCopyFor(code, "open");

    expect(copy[resolved.title]).toBe("项目暂时不可用");
    expect(copy[resolved.body]).toBe(
      "请检查项目位置和访问权限，然后再试一次。"
    );
  });

  test("a failed automatic recovery explains that the Project can be retried", () => {
    const resolved = problemCopyFor("engine.recovery_failed", "engine");

    expect(copy[resolved.title]).toBe("无法恢复项目");
    expect(copy[resolved.body]).toBe(
      "项目位置暂时不可用。请恢复后再试一次。"
    );
  });

  test("a lost Project session explains that the package must be opened again", () => {
    const resolved = problemCopyFor("project.session_lost", "open");

    expect(copy[resolved.title]).toBe("项目会话需要恢复");
    expect(copy[resolved.body]).toBe(
      "当前项目状态无法确认。请重新选择项目包后继续。",
    );
  });

  test("a catalog path that now points at another Project asks for a valid package", () => {
    const resolved = problemCopyFor(
      "project.catalog_entry_mismatch",
      "open",
    );

    expect(copy[resolved.title]).toBe("无法打开项目");
    expect(copy[resolved.body]).toBe(
      "请选择有效的静态漫项目，然后再试一次。",
    );
  });

  test("a catalog persistence failure explains that manual open remains available", () => {
    const resolved = problemCopyFor("project.catalog_unavailable", "open");

    expect(copy[resolved.title]).toBe("项目库暂时不可用");
    expect(copy[resolved.body]).toBe(
      "仍可手动打开本地项目。请稍后再试一次。",
    );
  });

  test.each(["open", "engine"] as const)(
    "a read-only rejection in %s context uses the newer-version upgrade guidance",
    (context) => {
      expect(problemCopyFor("project.read_only", context)).toEqual({
        title: "project.readOnly.title",
        body: "project.readOnly.body",
      });
    },
  );

  test("an exhausted restart budget explains that the Production Engine is unavailable", () => {
    const resolved = problemCopyFor(
      "engine.process_unavailable",
      "engine"
    );

    expect(copy[resolved.title]).toBe("生产引擎暂时不可用");
    expect(copy[resolved.body]).toBe(
      "请再试一次。若问题仍然存在，请重新启动应用。"
    );
  });
});
