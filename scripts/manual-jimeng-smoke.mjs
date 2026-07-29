import { access, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";

import { createServer } from "vite";

const usage = `即梦浏览器适配器手动验收

用法：pnpm smoke:jimeng:manual

运行前请先退出静态漫工作台，避免两个进程同时占用专用 Profile。
此脚本会打开与应用共用同一专用 Chrome Profile，检查登录/验证/就绪状态；
不会提交生成，不会读取命令行凭据，也不会把登录信息写入项目或日志。
`;

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  stdout.write(usage);
  process.exit(0);
}
if (process.argv.length !== 2) {
  stdout.write(usage);
  process.exitCode = 2;
} else {
  await runManualSmoke();
}

async function runManualSmoke() {
  const chromePath = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const supportDirectory = join(
    homedir(),
    "Library",
    "Application Support",
    "静态漫工作台",
  );
  await access(chromePath);
  await mkdir(supportDirectory, { recursive: true, mode: 0o700 });

  const vite = await createServer({
    appType: "custom",
    logLevel: "error",
    server: { middlewareMode: true },
  });
  let adapter;
  const controller = new AbortController();
  const stop = () => controller.abort(new Error("manual smoke stopped"));
  process.once("SIGINT", stop);
  try {
    const module = await vite.ssrLoadModule(
      "/src/images/jimeng-browser-adapter.ts",
    );
    adapter = module.createProductionJimengBrowserImageGenerator({
      applicationSupportDirectory: supportDirectory,
      trustedChromeExecutablePath: chromePath,
    });
    stdout.write("正在打开即梦专用 Chrome…\n");
    let state = await adapter.open(controller.signal);
    if (state.status !== "ready") {
      stdout.write(
        state.status === "login_required"
          ? "请在 Chrome 中完成登录，完成后回到终端按回车。\n"
          : "请在 Chrome 中完成安全验证，完成后回到终端按回车。\n",
      );
      const input = createInterface({ input: stdin, output: stdout });
      await input.question("");
      input.close();
      state = await adapter.acknowledgeHumanTakeover(controller.signal);
    }
    stdout.write(
      state.status === "ready"
        ? "验收通过：即梦页面已就绪，未提交任何生成。\n"
        : "验收未完成：页面仍需人工操作，可稍后重试。\n",
    );
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error
      ? String(error.code)
      : "browser.page_unavailable";
    stdout.write(`验收未完成：${manualProblemMessage(code)}\n`);
    process.exitCode = 1;
  } finally {
    process.removeListener("SIGINT", stop);
    await adapter?.close().catch(() => undefined);
    await vite.close();
  }
}

function manualProblemMessage(code) {
  if (code === "browser.chrome_unavailable") return "未找到可用的 Google Chrome。";
  if (code === "browser.profile_invalid") return "专用 Chrome Profile 无法安全打开。";
  if (code === "browser.aborted") return "验收已取消。";
  return "即梦页面结构与当前适配器不匹配。";
}
