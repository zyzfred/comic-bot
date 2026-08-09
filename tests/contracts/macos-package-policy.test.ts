import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import { createForgeConfig } from "../../forge.config";

describe("macOS package policy", () => {
  test("makes a DMG the primary delivery and retains the ZIP fallback", () => {
    const makers = createForgeConfig().makers.map(
      ({ name, platforms, config }) => ({ name, platforms, config }),
    );

    expect(makers).toEqual([
      {
        name: "@electron-forge/maker-dmg",
        platforms: ["darwin"],
        config: {
          format: "ULFO",
          overwrite: true,
        },
      },
      {
        name: "@electron-forge/maker-zip",
        platforms: ["darwin"],
        config: undefined,
      },
    ]);
  });

  test("pins the DMG maker to the shared Electron Forge version", async () => {
    const manifest = JSON.parse(
      await readFile(new URL("../../package.json", import.meta.url), "utf8"),
    ) as { devDependencies: Record<string, string> };

    expect(manifest.devDependencies["@electron-forge/maker-dmg"]).toBe(
      manifest.devDependencies["@electron-forge/maker-zip"],
    );
  });

  test("allows the DMG helpers to build their required native modules", async () => {
    const manifest = JSON.parse(
      await readFile(new URL("../../package.json", import.meta.url), "utf8"),
    ) as { pnpm: { onlyBuiltDependencies: string[] } };

    expect(manifest.pnpm.onlyBuiltDependencies).toEqual(
      expect.arrayContaining(["fs-xattr", "macos-alias"]),
    );
  });

  test("keeps system-facing permission copy in Simplified Chinese and disables arbitrary transport loads", () => {
    const config = createForgeConfig();

    expect(config.packagerConfig.extendInfo).toEqual({
      NSAppTransportSecurity: {
        NSAllowsArbitraryLoads: false,
      },
      NSAudioCaptureUsageDescription: "仅在你主动开始音频采集时访问音频输入。",
      NSBluetoothAlwaysUsageDescription: "仅在你主动连接蓝牙设备时使用蓝牙。",
      NSBluetoothPeripheralUsageDescription:
        "仅在你主动连接蓝牙设备时使用蓝牙。",
      NSCameraUsageDescription: "仅在你主动使用拍摄功能时访问相机。",
      NSMicrophoneUsageDescription: "仅在你主动开始录音时访问麦克风。",
    });
  });

  test("ships the local default BGM beside the packaged utility runtime", async () => {
    const resourcePath = "资产/古风静态漫bgm.wav";
    expect(createForgeConfig().packagerConfig.extraResource).toEqual(
      expect.arrayContaining([resourcePath]),
    );
    await expect(stat(join(process.cwd(), resourcePath))).resolves.toMatchObject({
      size: 29_073_452,
    });
  });

  test("packages only the native node-pty prebuild for the target architecture", () => {
    const ignore = createForgeConfig().packagerConfig.ignore;

    expect(
      ignore("/node_modules/node-pty/prebuilds/darwin-arm64"),
    ).toBe(false);
    expect(
      ignore("/node_modules/node-pty/prebuilds/darwin-arm64/pty.node"),
    ).toBe(false);
    expect(
      ignore("/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper"),
    ).toBe(false);
    expect(
      ignore("/node_modules/node-pty/prebuilds/darwin-x64/pty.node"),
    ).toBe(true);
    expect(
      ignore("/node_modules/node-pty/prebuilds/win32-arm64/pty.node"),
    ).toBe(true);
    expect(
      ignore("/node_modules/node-pty/prebuilds/win32-x64/pty.node"),
    ).toBe(true);
    expect(
      ignore(
        "/node_modules/node-pty/prebuilds/win32-x64/conpty_console_list.node",
      ),
    ).toBe(true);
    expect(ignore("/node_modules/node-pty/package.json")).toBe(false);
  });

  test("excludes Windows-only node-pty payload from the arm64 macOS package", () => {
    const ignore = createForgeConfig().packagerConfig.ignore;

    expect(ignore("/node_modules/node-pty/third_party/conpty")).toBe(true);
    expect(
      ignore(
        "/node_modules/node-pty/third_party/conpty/1.23.251008001/win10-arm64/conpty.dll",
      ),
    ).toBe(true);
    expect(
      ignore(
        "/node_modules/node-pty/third_party/conpty/1.23.251008001/win10-x64/OpenConsole.exe",
      ),
    ).toBe(true);
    expect(ignore("/node_modules/node-pty/deps/winpty")).toBe(true);
    expect(
      ignore("/node_modules/node-pty/deps/winpty/src/agent/Agent.cc"),
    ).toBe(true);
  });
});
