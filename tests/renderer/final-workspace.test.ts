import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import {
  FinalWorkspace,
  deliveryProblemPresentation,
  finalProblemPresentation,
  type FinalWorkspaceProps,
  type FinalWorkspaceSnapshot,
} from "../../src/renderer/final-workspace";

function renderFinalWorkspace(
  overrides: Partial<FinalWorkspaceProps> = {},
): string {
  return renderToStaticMarkup(
    createElement(FinalWorkspace, {
      snapshot: {
        episodeId: "episode_fixture",
        status: "not_started",
        activeTarget: null,
        retryTarget: null,
        runId: null,
        completedShotCount: 0,
        totalShotCount: 0,
        timeline: null,
        preview: null,
        final: null,
        manualPaddingSeconds: null,
        problem: null,
      },
      loading: false,
      operation: null,
      problemCode: null,
      videoUrl: null,
      videoKind: null,
      safeAreaEnabled: true,
      delivery: null,
      deliveryLoading: false,
      deliveryProblemCode: null,
      deliveryProblemRetryable: null,
      onGeneratePreview: vi.fn(),
      onRenderFinal: vi.fn(),
      onCancel: vi.fn(),
      onRetry: vi.fn(),
      onReload: vi.fn(),
      onRevealFinal: vi.fn(),
      onExportDelivery: vi.fn(),
      onReloadDelivery: vi.fn(),
      onToggleSafeArea: vi.fn(),
      onOpenProjectLibrary: vi.fn(),
      ...overrides,
    }),
  );
}

test("成片未开始时可直接生成预览或渲染成片，不要求浏览器登录", () => {
  const markup = renderFinalWorkspace();

  expect(markup).toContain('data-render-phase="not_started"');
  expect(markup).toContain("尚未开始");
  expect(markup).toContain(">生成预览<");
  expect(markup).toContain(">渲染成片<");
  expect(markup).not.toContain("Chrome");
  expect(markup).not.toContain("登录");
});

test("成片完成后提供返回项目库的明确出口", () => {
  const markup = renderFinalWorkspace({
    snapshot: {
      episodeId: "episode_fixture",
      status: "final",
      activeTarget: null,
      retryTarget: null,
      runId: null,
      completedShotCount: 8,
      totalShotCount: 8,
      timeline: null,
      preview: null,
      final: {
        kind: "final",
        frameCount: 9_000,
        width: 1_440,
        height: 2_560,
      },
      manualPaddingSeconds: null,
      problem: null,
    },
  });

  expect(markup).toContain(">项目库<");
});

test("素材包导出期间暂时禁止离开当前 Project", () => {
  const markup = renderFinalWorkspace({
    snapshot: {
      episodeId: "episode_fixture",
      status: "final",
      activeTarget: null,
      retryTarget: null,
      runId: null,
      completedShotCount: 8,
      totalShotCount: 8,
      timeline: null,
      preview: null,
      final: {
        kind: "final",
        frameCount: 9_000,
        width: 1_440,
        height: 2_560,
      },
      manualPaddingSeconds: null,
      problem: null,
    },
    operation: "delivery",
  });

  expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>项目库<\/button>/u);
});

test("渲染中同时显示视频、Timeline 摘要、Shot 进度与非阻塞人工补时", () => {
  const snapshot = {
    episodeId: "episode_fixture",
    status: "running",
    activeTarget: "final",
    retryTarget: null,
    runId: "render_run_fixture",
    completedShotCount: 7,
    totalShotCount: 12,
    timeline: {
      durationFrames: 9_375,
      fps: 30,
      width: 2_560,
      height: 1_440,
      shotCount: 12,
      subtitleCount: 48,
    },
    preview: {
      kind: "preview",
      frameCount: 9_375,
      width: 2_560,
      height: 1_440,
    },
    final: null,
    manualPaddingSeconds: 12.7,
    problem: null,
  } satisfies FinalWorkspaceSnapshot;
  const markup = renderFinalWorkspace({
    snapshot,
    videoUrl: "static-comic-media://video/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    videoKind: "preview",
  });

  expect(markup).toContain('data-render-phase="running"');
  expect(markup).toContain(
    'src="static-comic-media://video/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"',
  );
  expect(markup).toContain("时长");
  expect(markup).toContain("05:12:15");
  expect(markup).toContain("12 个镜头");
  expect(markup).toContain("48 个字幕块");
  expect(markup).toContain("16:9");
  expect(markup).toContain("2560 × 1440");
  expect(markup).toContain("30 CFR");
  expect(markup).toContain('已完成 7 / 12 个镜头');
  expect(markup).toContain('role="progressbar"');
  expect(markup).toContain('aria-valuenow="7"');
  expect(markup).toContain('data-safe-area="visible"');
  expect(markup).toContain("字幕安全区");
  expect(markup).toContain("需人工补足 12.7 秒");
  expect(markup).toContain('data-blocking="false"');
  expect(markup).toContain("缺口不会阻断后续制作");
  expect(markup).toContain(">取消<");
  expect(markup).not.toContain(">渲染成片<");
});

test("缺少已选图片时给出中文恢复路径而不显示原始问题码", () => {
  const markup = renderFinalWorkspace({
    snapshot: {
      episodeId: "episode_fixture",
      status: "failed",
      activeTarget: null,
      retryTarget: "final",
      runId: null,
      completedShotCount: 0,
      totalShotCount: 12,
      timeline: null,
      preview: null,
      final: null,
      manualPaddingSeconds: null,
      problem: { code: "render.inputs_missing", retryable: true },
    },
    problemCode: "render.inputs_missing",
  });

  expect(markup).toContain('role="alert"');
  expect(markup).toContain("成片素材还不完整");
  expect(markup).toContain("请先补齐每个镜头的已选图片");
  expect(markup).toContain(">重新载入<");
  expect(markup).not.toContain("render.inputs_missing");
  expect(markup).not.toContain(">渲染成片<");
});

test("最终快照尚不可用时仍说明缺少已选图片", () => {
  const markup = renderFinalWorkspace({
    snapshot: null,
    problemCode: "render.inputs_missing",
  });

  expect(markup).toContain('role="alert"');
  expect(markup).toContain("成片素材还不完整");
  expect(markup).toContain("请先补齐每个镜头的已选图片");
  expect(markup).toContain(">重新载入<");
  expect(markup).not.toContain("成片暂时不可用");
  expect(markup).not.toContain("render.inputs_missing");
});

test("不可自动重试的成片失败仍提供显式重试而不是重新载入死循环", () => {
  const markup = renderFinalWorkspace({
    snapshot: {
      episodeId: "episode_fixture",
      status: "failed",
      activeTarget: null,
      retryTarget: "final",
      runId: null,
      completedShotCount: 0,
      totalShotCount: 12,
      timeline: null,
      preview: null,
      final: null,
      manualPaddingSeconds: null,
      problem: { code: "render.request_invalid", retryable: false },
    },
    problemCode: "render.request_invalid",
  });

  expect(markup).toContain('data-render-phase="failed"');
  expect(markup).toContain(">再试一次<");
  expect(markup).not.toContain(">重新载入<");
  expect(markup).not.toContain("render.request_invalid");
});

test("预览、成片与已取消状态用对应的中文结果文案", () => {
  const states = [
    ["preview", "预览已生成"],
    ["final", "成片已生成"],
    ["cancelled", "渲染已取消"],
  ] as const;

  for (const [status, expected] of states) {
    const markup = renderFinalWorkspace({
      snapshot: {
        episodeId: "episode_fixture",
        status,
        activeTarget: null,
        retryTarget: status === "cancelled" ? "final" : null,
        runId: null,
        completedShotCount: 0,
        totalShotCount: 0,
        timeline: null,
        preview: null,
        final: null,
        manualPaddingSeconds: null,
        problem: null,
      },
    });

    expect(markup).toContain(`data-render-phase="${status}"`);
    expect(markup).toContain(expected);
  }
});

test("已完成 authority 只展示下一步动作，避免重复提交同输入渲染", () => {
  const previewMarkup = renderFinalWorkspace({
    snapshot: {
      episodeId: "episode_fixture",
      status: "preview",
      activeTarget: null,
      retryTarget: null,
      runId: null,
      completedShotCount: 8,
      totalShotCount: 8,
      timeline: null,
      preview: {
        kind: "preview",
        frameCount: 9_000,
        width: 1_440,
        height: 2_560,
      },
      final: null,
      manualPaddingSeconds: null,
      problem: null,
    },
  });
  const finalMarkup = renderFinalWorkspace({
    snapshot: {
      episodeId: "episode_fixture",
      status: "final",
      activeTarget: null,
      retryTarget: null,
      runId: null,
      completedShotCount: 8,
      totalShotCount: 8,
      timeline: null,
      preview: null,
      final: {
        kind: "final",
        frameCount: 9_000,
        width: 1_440,
        height: 2_560,
      },
      manualPaddingSeconds: null,
      problem: null,
    },
  });

  expect(previewMarkup).toContain(">渲染成片<");
  expect(previewMarkup).not.toContain(">生成预览<");
  expect(finalMarkup).not.toContain(">生成预览<");
  expect(finalMarkup).not.toContain(">渲染成片<");
});

test("成片完成后展示素材包动作、完成清单与五项验证", () => {
  const bundleId = `delivery_${"d".repeat(64)}`;
  const markup = renderFinalWorkspace({
    snapshot: {
      episodeId: "episode_fixture",
      status: "final",
      activeTarget: null,
      retryTarget: null,
      runId: null,
      completedShotCount: 8,
      totalShotCount: 8,
      timeline: {
        durationFrames: 9_000,
        fps: 30,
        width: 1_440,
        height: 2_560,
        shotCount: 8,
        subtitleCount: 32,
      },
      preview: null,
      final: {
        kind: "final",
        frameCount: 9_000,
        width: 1_440,
        height: 2_560,
      },
      manualPaddingSeconds: null,
      problem: null,
    },
    delivery: {
      projectRevision: "a".repeat(64),
      timelineRevision: 7,
      episodeId: "episode_fixture",
      status: "complete",
      bundleId,
      bundleName: `第 1 集.${bundleId.slice(0, 21)}.staticcomic-delivery`,
      fileCount: 18,
      totalBytes: 12_345,
      verification: {
        schemasValid: true,
        filesPresent: true,
        videoPlayable: true,
        videoPropertiesMatch: true,
        secretsScanPassed: true,
      },
      warning: {
        code: "delivery.manual_padding_required",
        frames: 45,
        seconds: 1.5,
        blocking: false,
      },
      problem: null,
    },
  });

  expect(markup).toContain(">导出素材包<");
  expect(markup).toContain(">预览成片<");
  expect(markup).toContain(">在 Finder 中显示<");
  expect(markup).toContain("交付素材包");
  expect(markup).toContain("已导出 18 个文件");
  expect(markup).toContain("成片与旁白");
  expect(markup).toContain("音乐与节拍");
  expect(markup).toContain("Timeline 与字幕");
  expect(markup).toContain("生图记录");
  expect(markup).toContain("生产记录");
  for (const verification of [
    "Schema 校验通过",
    "文件齐全",
    "视频可播放",
    "成片参数一致",
    "密钥扫描通过",
  ]) {
    expect(markup).toContain(verification);
  }
  expect(markup).toContain("需人工补足 1.5 秒");
  expect(markup).toContain('data-blocking="false"');
  expect(markup).not.toContain("packagePath");
  expect(markup).not.toContain("/Users/");
});

test("交付警告以秒和帧保留 Manual Padding 的精确缺口", () => {
  const markup = renderFinalWorkspace({
    snapshot: {
      episodeId: "episode_fixture",
      status: "final",
      activeTarget: null,
      retryTarget: null,
      runId: null,
      completedShotCount: 1,
      totalShotCount: 1,
      timeline: {
        durationFrames: 8_999,
        fps: 30,
        width: 1_440,
        height: 2_560,
        shotCount: 1,
        subtitleCount: 1,
      },
      preview: null,
      final: {
        kind: "final",
        frameCount: 8_999,
        width: 1_440,
        height: 2_560,
      },
      manualPaddingSeconds: null,
      problem: null,
    },
    delivery: {
      projectRevision: "a".repeat(64),
      timelineRevision: 7,
      episodeId: "episode_fixture",
      status: "ready",
      bundleId: null,
      bundleName: null,
      fileCount: 0,
      totalBytes: 0,
      verification: null,
      warning: {
        code: "delivery.manual_padding_required",
        frames: 1,
        seconds: 1 / 30,
        blocking: false,
      },
      problem: null,
    },
  });

  expect(markup).toContain("需人工补足 0.03 秒（1 帧）");
  expect(markup).toContain('data-blocking="false"');
});

test("导出失败只显示中文恢复行动，不显示问题码或工程路径", () => {
  const retryable = deliveryProblemPresentation(
    "delivery.secret_scan_failed",
    true,
  );
  const changed = deliveryProblemPresentation(
    "delivery.authority_changed",
    true,
  );
  const workspace = deliveryProblemPresentation(
    "delivery.workspace_failed",
    true,
  );
  const invalidBundle = deliveryProblemPresentation(
    "delivery.bundle_invalid",
    false,
  );

  expect(retryable).toEqual({
    title: "无法导出素材包",
    body: "请确认成片仍然有效，然后再试一次。",
    action: "retry",
    actionLabel: "再试一次",
  });
  expect(changed).toEqual({
    title: "素材包需要更新",
    body: "成片或项目内容已变化。重新载入后再导出。",
    action: "reload",
    actionLabel: "重新载入",
  });
  expect(workspace).toEqual({
    title: "无法读取素材包状态",
    body: "请重新载入。若问题仍然存在，请重新启动应用。",
    action: "reload",
    actionLabel: "重新载入",
  });
  expect(invalidBundle.action).toBe("reload");
  expect(invalidBundle.actionLabel).toBe("重新载入");
  expect(
    JSON.stringify({ retryable, changed, workspace, invalidBundle }),
  ).not.toMatch(
    /delivery\.|packagePath|\/Users\//u,
  );
});

test("读取交付状态与真正导出使用不同的进度文案", () => {
  const markup = renderFinalWorkspace({
    snapshot: {
      episodeId: "episode_fixture",
      status: "final",
      activeTarget: null,
      retryTarget: null,
      runId: null,
      completedShotCount: 1,
      totalShotCount: 1,
      timeline: null,
      preview: null,
      final: {
        kind: "final",
        frameCount: 9_000,
        width: 1_440,
        height: 2_560,
      },
      manualPaddingSeconds: null,
      problem: null,
    },
    delivery: null,
    deliveryLoading: true,
  });

  expect(markup).toContain("正在准备素材包…");
  expect(markup).not.toContain("正在导出…");
});

test("稳定渲染问题码映射到最短的中文恢复行动", () => {
  const tools = finalProblemPresentation("render.tools_missing");
  const authority = finalProblemPresentation("render.authority_changed");
  const timeout = finalProblemPresentation("render.timeout");
  const reveal = finalProblemPresentation("render.reveal_failed");

  expect(tools).toEqual({
    title: "视频工具尚未就绪",
    body: "请完成本机视频工具安装，安装完成后再试一次。",
    action: "retry",
    actionLabel: "再试一次",
  });
  expect(authority).toEqual({
    title: "成片需要更新",
    body: "项目内容已变化。重新载入后再生成。",
    action: "reload",
    actionLabel: "重新载入",
  });
  expect(timeout).toEqual({
    title: "本次渲染已停止",
    body: "已完成的镜头会保留。请再试一次。",
    action: "retry",
    actionLabel: "再试一次",
  });
  expect(reveal).toEqual({
    title: "无法在 Finder 中显示成片",
    body: "成片文件仍保留。请再试一次。",
    action: "retry",
    actionLabel: "再试一次",
  });
  expect(
    Object.values({ ...tools, ...authority, ...timeout, ...reveal }).join(" "),
  ).not.toContain("render.");
});

test("工作台初次载入失败时显示可操作错误且不提供无效生成按钮", () => {
  const markup = renderFinalWorkspace({
    snapshot: null,
    problemCode: "render.workspace_unavailable",
  });

  expect(markup).toContain('role="alert"');
  expect(markup).toContain("成片暂时不可用");
  expect(markup).toContain("请重新载入成片工作台");
  expect(markup).toContain(">重新载入<");
  expect(markup).not.toContain(">生成预览<");
  expect(markup).not.toContain(">渲染成片<");
  expect(markup).not.toContain(">再试一次<");
});

test("failed 快照暂无问题码时仍提供重试入口", () => {
  const markup = renderFinalWorkspace({
    snapshot: {
      episodeId: "episode_fixture",
      status: "failed",
      activeTarget: null,
      retryTarget: "preview",
      runId: null,
      completedShotCount: 3,
      totalShotCount: 8,
      timeline: null,
      preview: null,
      final: null,
      manualPaddingSeconds: null,
      problem: null,
    },
  });

  expect(markup).toContain('role="alert"');
  expect(markup).toContain(">再试一次<");
  expect(markup).not.toContain(">生成预览<");
});

test("视频授权不可用时保留预览已生成状态并建议重新载入", () => {
  const markup = renderFinalWorkspace({
    snapshot: {
      episodeId: "episode_fixture",
      status: "preview",
      activeTarget: null,
      retryTarget: null,
      runId: null,
      completedShotCount: 8,
      totalShotCount: 8,
      timeline: null,
      preview: {
        kind: "preview",
        frameCount: 9_000,
        width: 1_440,
        height: 2_560,
      },
      final: null,
      manualPaddingSeconds: null,
      problem: null,
    },
    problemCode: "render.video_unavailable",
  });

  expect(markup).toContain("预览已生成");
  expect(markup).toContain("暂时无法显示视频");
  expect(markup).toContain("成片文件已保留");
  expect(markup).toContain(">重新载入<");
  expect(markup).not.toContain(">再试一次<");
});

test("成片预览授权暂不可用时仍保留预览、Finder 与导出动作", () => {
  const markup = renderFinalWorkspace({
    snapshot: {
      episodeId: "episode_fixture",
      status: "final",
      activeTarget: null,
      retryTarget: null,
      runId: null,
      completedShotCount: 8,
      totalShotCount: 8,
      timeline: {
        durationFrames: 9_000,
        fps: 30,
        width: 1_440,
        height: 2_560,
        shotCount: 8,
        subtitleCount: 32,
      },
      preview: null,
      final: {
        kind: "final",
        frameCount: 9_000,
        width: 1_440,
        height: 2_560,
      },
      manualPaddingSeconds: null,
      problem: null,
    },
    problemCode: "render.video_unavailable",
    delivery: {
      projectRevision: "a".repeat(64),
      timelineRevision: 7,
      episodeId: "episode_fixture",
      status: "ready",
      bundleId: null,
      bundleName: null,
      fileCount: 0,
      totalBytes: 0,
      verification: null,
      warning: null,
      problem: null,
    },
  });

  expect(markup).toContain("暂时无法显示视频");
  expect(markup).toContain(">预览成片<");
  expect(markup).toContain(">在 Finder 中显示<");
  expect(markup).toContain(">导出素材包<");
  expect(markup).toContain(">重新载入<");
});

test("Finder 定位期间成片权威变化时显示原因与重新载入动作", () => {
  const markup = renderFinalWorkspace({
    snapshot: {
      episodeId: "episode_fixture",
      status: "final",
      activeTarget: null,
      retryTarget: null,
      runId: null,
      completedShotCount: 8,
      totalShotCount: 8,
      timeline: null,
      preview: null,
      final: {
        kind: "final",
        frameCount: 9_000,
        width: 2_560,
        height: 1_440,
      },
      manualPaddingSeconds: null,
      problem: null,
    },
    problemCode: "render.video_stale",
  });

  expect(markup).toContain("成片已更新");
  expect(markup).toContain("当前成片已发生变化。请重新载入后再试。");
  expect(markup).toContain(">重新载入<");
  expect(markup).toContain(">在 Finder 中显示<");
});

test("取消后使用显式 retryTarget 恢复原成片任务", () => {
  const markup = renderFinalWorkspace({
    snapshot: {
      episodeId: "episode_fixture",
      status: "cancelled",
      activeTarget: null,
      retryTarget: "final",
      runId: null,
      completedShotCount: 5,
      totalShotCount: 12,
      timeline: null,
      preview: null,
      final: null,
      manualPaddingSeconds: null,
      problem: { code: "render.cancelled", retryable: true },
    },
  });

  expect(markup).toContain("渲染已取消");
  expect(markup).toContain(">再试一次<");
  expect(markup).not.toContain(">渲染成片<");
});

test("应用重开后的 interrupted 快照说明渲染中断并保留精确重试", () => {
  const markup = renderFinalWorkspace({
    snapshot: {
      episodeId: "episode_fixture",
      status: "cancelled",
      activeTarget: null,
      retryTarget: "final",
      runId: null,
      completedShotCount: 5,
      totalShotCount: 12,
      timeline: null,
      preview: null,
      final: null,
      manualPaddingSeconds: null,
      problem: { code: "render.interrupted", retryable: true },
    },
  });

  expect(markup).toContain("渲染已中断");
  expect(markup).toContain("可继续重试");
  expect(markup).toContain(">再试一次<");
  expect(markup).not.toContain("渲染已取消");
});
