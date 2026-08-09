import { spawn } from "node:child_process";

interface ForgeCompositionOptions {
  appBundleId: string;
  appName: string;
  mainEntry: string;
  productionUtilityEntry: string;
}

const releaseComposition: ForgeCompositionOptions = {
  appBundleId: "com.staticcomic.studio",
  appName: "静态漫工作台",
  mainEntry: "src/main.ts",
  productionUtilityEntry: "src/production-utility.ts",
};

const nodePtyPrebuildsRoot = "/node_modules/node-pty/prebuilds";
const nodePtyDarwinArm64Root = `${nodePtyPrebuildsRoot}/darwin-arm64`;
const nodePtyWindowsPayloadRoots = [
  "/node_modules/node-pty/deps/winpty",
  "/node_modules/node-pty/third_party/conpty",
];

function isPathAtOrBelow(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

function shouldIgnorePackagedPath(path: string): boolean {
  if (
    nodePtyWindowsPayloadRoots.some((root) => isPathAtOrBelow(path, root))
  ) {
    return true;
  }

  if (
    path.startsWith(`${nodePtyPrebuildsRoot}/`) &&
    path !== nodePtyDarwinArm64Root &&
    !path.startsWith(`${nodePtyDarwinArm64Root}/`)
  ) {
    return true;
  }

  return (
    path.length > 0 &&
    !(
      path.startsWith("/.vite") ||
      path === "/package.json" ||
      path === "/node_modules" ||
      path.startsWith("/node_modules/node-pty") ||
      path.startsWith("/node_modules/playwright-core")
    )
  );
}

export function createForgeConfig(
  composition: ForgeCompositionOptions = releaseComposition,
) {
  return {
    // node-pty 1.1.0 ships a Node-API prebuild compatible with Electron 43.
    // Rebuilding would discard that verified artifact and require a compiler at
    // package time, so the packaged smoke test is the compatibility gate.
    rebuildConfig: {
      onlyModules: [],
    },
    packagerConfig: {
      extraResource: [
        ".native-build/static-comic-safe-delivery-fs",
        "资产/古风静态漫bgm.wav",
      ],
      extendInfo: {
        NSAppTransportSecurity: {
          NSAllowsArbitraryLoads: false,
        },
        NSAudioCaptureUsageDescription:
          "仅在你主动开始音频采集时访问音频输入。",
        NSBluetoothAlwaysUsageDescription:
          "仅在你主动连接蓝牙设备时使用蓝牙。",
        NSBluetoothPeripheralUsageDescription:
          "仅在你主动连接蓝牙设备时使用蓝牙。",
        NSCameraUsageDescription: "仅在你主动使用拍摄功能时访问相机。",
        NSMicrophoneUsageDescription: "仅在你主动开始录音时访问麦克风。",
      },
      asar: {
        unpack: "**/node_modules/node-pty/prebuilds/**/*",
      },
      ignore: shouldIgnorePackagedPath,
      name: composition.appName,
      executableName: composition.appName,
      appBundleId: composition.appBundleId,
      appCategoryType: "public.app-category.video",
    },
    hooks: {
      async generateAssets() {
        await new Promise<void>((resolveBuild, rejectBuild) => {
          const child = spawn(
            process.execPath,
            ["scripts/build-safe-delivery-fs.mjs"],
            { cwd: process.cwd(), stdio: "inherit" },
          );
          child.once("error", rejectBuild);
          child.once("exit", (code, signal) => {
            if (code === 0) {
              resolveBuild();
              return;
            }
            rejectBuild(
              new Error(
                `Delivery file-system helper build failed (${String(
                  signal ?? code,
                )}).`,
              ),
            );
          });
        });
      },
    },
    makers: [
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
      },
    ],
    plugins: [
      {
        name: "@electron-forge/plugin-vite",
        config: {
          concurrent: false,
          build: [
            {
              entry: composition.mainEntry,
              config: "vite.main.config.ts",
            },
            {
              entry: "src/preload.ts",
              config: "vite.preload.config.ts",
            },
            {
              entry: composition.productionUtilityEntry,
              config: "vite.utility.config.ts",
            },
            {
              entry: "src/agent-utility.ts",
              config: "vite.utility.config.ts",
            },
            {
              entry: "src/minimax-narration-decoder-worker.ts",
              config: "vite.utility.config.ts",
            },
          ],
          renderer: [
            {
              name: "main_window",
              config: "vite.renderer.config.ts",
            },
          ],
        },
      },
    ],
  };
}

const config = createForgeConfig();

export default config;
