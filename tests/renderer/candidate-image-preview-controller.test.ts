import { expect, test, vi } from "vitest";

import {
  CandidateImagePreviewGrantController,
  type CandidateImagePreviewDescriptor,
} from "../../src/renderer/candidate-image-preview-controller";

function descriptor(index: number): CandidateImagePreviewDescriptor {
  return {
    key: `preview-${index}`,
    projectSessionId: "project_fixture",
    episodeId: "episode_fixture",
    shotId: `shot-${index}`,
    candidateId: `candidate-${index}`,
    expectedProjectRevision: "a".repeat(64),
    expectedCandidateManifestRevision: 3,
    expectedCandidateSha256: String(index).padStart(64, "0"),
  };
}

test("可见窗口预览最多并发申请四个 opaque grant，Renderer 不读取图片字节", async () => {
  const pending: Array<() => void> = [];
  let active = 0;
  let maximumActive = 0;
  const getEpisodeCandidateImagePreview = vi.fn(
    (request: CandidateImagePreviewDescriptor) =>
      new Promise<{
        ok: true;
        value: {
          mediaUrl: string;
          mediaType: "image/png";
          byteLength: number;
        };
      }>((resolve) => {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        pending.push(() => {
          active -= 1;
          resolve({
            ok: true,
            value: {
              mediaUrl: `static-comic-media://image/${request.expectedCandidateSha256.slice(0, 32)}`,
              mediaType: "image/png",
              byteLength: 128,
            },
          });
        });
      }),
  );
  const fetchImage = vi.fn();
  vi.stubGlobal("fetch", fetchImage);
  const controller = new CandidateImagePreviewGrantController({
    boundary: {
      getEpisodeCandidateImagePreview,
      releaseEpisodeCandidateImagePreview: vi
        .fn()
        .mockResolvedValue({ ok: true, value: null }),
    },
    onChange: vi.fn(),
  });

  try {
    controller.replace(Array.from({ length: 6 }, (_, index) => descriptor(index)));

    expect(getEpisodeCandidateImagePreview).toHaveBeenCalledTimes(4);
    expect(maximumActive).toBe(4);

    pending.shift()?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(getEpisodeCandidateImagePreview).toHaveBeenCalledTimes(5);
    expect(maximumActive).toBe(4);
    expect(getEpisodeCandidateImagePreview.mock.calls[0]?.[0]).not.toHaveProperty(
      "key",
    );
    expect(fetchImage).not.toHaveBeenCalled();
  } finally {
    controller.dispose();
    vi.unstubAllGlobals();
  }
});

test("失败预览可单独重试，成功后只保留 opaque URL", async () => {
  const getEpisodeCandidateImagePreview = vi
    .fn()
    .mockResolvedValueOnce({
      ok: false,
      problem: { code: "images.preview_unavailable", retryable: true },
    })
    .mockResolvedValueOnce({
      ok: true,
      value: {
        mediaUrl: `static-comic-media://image/${"b".repeat(32)}`,
        mediaType: "image/jpeg",
        byteLength: 256,
      },
    });
  const controller = new CandidateImagePreviewGrantController({
    boundary: {
      getEpisodeCandidateImagePreview,
      releaseEpisodeCandidateImagePreview: vi
        .fn()
        .mockResolvedValue({ ok: true, value: null }),
    },
    onChange: vi.fn(),
  });

  controller.replace([descriptor(1)]);
  await Promise.resolve();
  await Promise.resolve();
  expect(controller.stateFor("preview-1")).toEqual({ status: "failed" });

  controller.retry("preview-1");
  await Promise.resolve();
  await Promise.resolve();

  expect(getEpisodeCandidateImagePreview).toHaveBeenCalledTimes(2);
  expect(controller.stateFor("preview-1")).toEqual({
    status: "ready",
    mediaUrl: `static-comic-media://image/${"b".repeat(32)}`,
  });
  controller.dispose();
});

test("筛选、Project 切换与卸载会释放离开可见窗口的所有 grant", async () => {
  let resolveLate!: (result: {
    ok: true;
    value: {
      mediaUrl: string;
      mediaType: "image/png";
      byteLength: number;
    };
  }) => void;
  const late = new Promise<{
    ok: true;
    value: {
      mediaUrl: string;
      mediaType: "image/png";
      byteLength: number;
    };
  }>((resolve) => {
    resolveLate = resolve;
  });
  const releaseEpisodeCandidateImagePreview = vi
    .fn()
    .mockResolvedValue({ ok: true, value: null });
  const getEpisodeCandidateImagePreview = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      value: {
        mediaUrl: `static-comic-media://image/${"a".repeat(32)}`,
        mediaType: "image/png",
        byteLength: 128,
      },
    })
    .mockReturnValueOnce(late)
    .mockResolvedValueOnce({
      ok: true,
      value: {
        mediaUrl: `static-comic-media://image/${"c".repeat(32)}`,
        mediaType: "image/png",
        byteLength: 128,
      },
    });
  const controller = new CandidateImagePreviewGrantController({
    boundary: {
      getEpisodeCandidateImagePreview,
      releaseEpisodeCandidateImagePreview,
    },
    onChange: vi.fn(),
  });

  controller.replace([descriptor(1)]);
  await Promise.resolve();
  await Promise.resolve();
  controller.replace([descriptor(2)]);
  expect(releaseEpisodeCandidateImagePreview).toHaveBeenCalledWith({
    mediaUrl: `static-comic-media://image/${"a".repeat(32)}`,
  });

  controller.replace([]);
  resolveLate({
    ok: true,
    value: {
      mediaUrl: `static-comic-media://image/${"b".repeat(32)}`,
      mediaType: "image/png",
      byteLength: 128,
    },
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(releaseEpisodeCandidateImagePreview).toHaveBeenCalledWith({
    mediaUrl: `static-comic-media://image/${"b".repeat(32)}`,
  });

  controller.replace([descriptor(3)]);
  await Promise.resolve();
  await Promise.resolve();
  controller.dispose();
  expect(releaseEpisodeCandidateImagePreview).toHaveBeenCalledWith({
    mediaUrl: `static-comic-media://image/${"c".repeat(32)}`,
  });
});

test("相同 authority 的可见项重算不会丢弃正在申请的 grant", async () => {
  let resolvePreview!: (result: {
    ok: true;
    value: {
      mediaUrl: string;
      mediaType: "image/png";
      byteLength: number;
    };
  }) => void;
  const getEpisodeCandidateImagePreview = vi.fn(
    () =>
      new Promise<{
        ok: true;
        value: {
          mediaUrl: string;
          mediaType: "image/png";
          byteLength: number;
        };
      }>((resolve) => {
        resolvePreview = resolve;
      }),
  );
  const releaseEpisodeCandidateImagePreview = vi
    .fn()
    .mockResolvedValue({ ok: true, value: null });
  const controller = new CandidateImagePreviewGrantController({
    boundary: {
      getEpisodeCandidateImagePreview,
      releaseEpisodeCandidateImagePreview,
    },
    onChange: vi.fn(),
  });

  controller.replace([descriptor(4)]);
  controller.replace([{ ...descriptor(4) }]);
  resolvePreview({
    ok: true,
    value: {
      mediaUrl: `static-comic-media://image/${"d".repeat(32)}`,
      mediaType: "image/png",
      byteLength: 128,
    },
  });
  await Promise.resolve();
  await Promise.resolve();

  expect(getEpisodeCandidateImagePreview).toHaveBeenCalledTimes(1);
  expect(releaseEpisodeCandidateImagePreview).not.toHaveBeenCalled();
  expect(controller.stateFor("preview-4")).toEqual({
    status: "ready",
    mediaUrl: `static-comic-media://image/${"d".repeat(32)}`,
  });
  controller.dispose();
});

test.each([0, -1, 1.5, Number.POSITIVE_INFINITY])(
  "预览并发上限必须是正安全整数：%s",
  (maximumConcurrent) => {
    expect(
      () =>
        new CandidateImagePreviewGrantController({
          boundary: {
            getEpisodeCandidateImagePreview: vi.fn(),
            releaseEpisodeCandidateImagePreview: vi.fn(),
          },
          onChange: vi.fn(),
          maximumConcurrent,
        }),
    ).toThrow(RangeError);
  },
);

test("带 query 或非 32 位十六进制 token 的预览 URL 不会进入 img", async () => {
  const releaseEpisodeCandidateImagePreview = vi
    .fn()
    .mockResolvedValue({ ok: true, value: null });
  const controller = new CandidateImagePreviewGrantController({
    boundary: {
      getEpisodeCandidateImagePreview: vi.fn().mockResolvedValue({
        ok: true,
        value: {
          mediaUrl: `static-comic-media://image/${"a".repeat(32)}?path=leak`,
          mediaType: "image/png",
          byteLength: 128,
        },
      }),
      releaseEpisodeCandidateImagePreview,
    },
    onChange: vi.fn(),
  });

  controller.replace([descriptor(5)]);
  await Promise.resolve();
  await Promise.resolve();

  expect(controller.stateFor("preview-5")).toEqual({ status: "failed" });
  expect(releaseEpisodeCandidateImagePreview).toHaveBeenCalledWith({
    mediaUrl: `static-comic-media://image/${"a".repeat(32)}?path=leak`,
  });
  controller.dispose();
});

test("同 key 的 authority 变化会先释放旧 grant，再申请新 grant", async () => {
  const getEpisodeCandidateImagePreview = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      value: {
        mediaUrl: `static-comic-media://image/${"a".repeat(32)}`,
        mediaType: "image/png",
        byteLength: 128,
      },
    })
    .mockResolvedValueOnce({
      ok: true,
      value: {
        mediaUrl: `static-comic-media://image/${"b".repeat(32)}`,
        mediaType: "image/png",
        byteLength: 128,
      },
    });
  const releaseEpisodeCandidateImagePreview = vi
    .fn()
    .mockResolvedValue({ ok: true, value: null });
  const controller = new CandidateImagePreviewGrantController({
    boundary: {
      getEpisodeCandidateImagePreview,
      releaseEpisodeCandidateImagePreview,
    },
    onChange: vi.fn(),
  });
  const original = descriptor(6);
  const revised = {
    ...original,
    expectedProjectRevision: "f".repeat(64),
  };

  controller.replace([original]);
  await Promise.resolve();
  await Promise.resolve();
  controller.replace([revised]);
  await Promise.resolve();
  await Promise.resolve();

  expect(releaseEpisodeCandidateImagePreview).toHaveBeenCalledWith({
    mediaUrl: `static-comic-media://image/${"a".repeat(32)}`,
  });
  expect(getEpisodeCandidateImagePreview).toHaveBeenCalledTimes(2);
  expect(
    releaseEpisodeCandidateImagePreview.mock.invocationCallOrder[0],
  ).toBeLessThan(getEpisodeCandidateImagePreview.mock.invocationCallOrder[1]!);
  expect(controller.stateFor("preview-6")).toEqual({
    status: "ready",
    mediaUrl: `static-comic-media://image/${"b".repeat(32)}`,
  });
  controller.dispose();
});

test("同一候选图切换项目会释放旧授权，并且项目身份不跨 IPC", async () => {
  const getEpisodeCandidateImagePreview = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      value: {
        mediaUrl: `static-comic-media://image/${"a".repeat(32)}`,
        mediaType: "image/png",
        byteLength: 128,
      },
    })
    .mockResolvedValueOnce({
      ok: true,
      value: {
        mediaUrl: `static-comic-media://image/${"b".repeat(32)}`,
        mediaType: "image/png",
        byteLength: 128,
      },
    });
  const releaseEpisodeCandidateImagePreview = vi
    .fn()
    .mockResolvedValue({ ok: true, value: null });
  const controller = new CandidateImagePreviewGrantController({
    boundary: {
      getEpisodeCandidateImagePreview,
      releaseEpisodeCandidateImagePreview,
    },
    onChange: vi.fn(),
  });
  const firstProject = descriptor(7);
  const secondProject = {
    ...firstProject,
    projectSessionId: "project_second",
  };

  controller.replace([firstProject]);
  await Promise.resolve();
  await Promise.resolve();
  controller.replace([secondProject]);
  await Promise.resolve();
  await Promise.resolve();

  expect(releaseEpisodeCandidateImagePreview).toHaveBeenCalledWith({
    mediaUrl: `static-comic-media://image/${"a".repeat(32)}`,
  });
  expect(getEpisodeCandidateImagePreview).toHaveBeenCalledTimes(2);
  expect(getEpisodeCandidateImagePreview.mock.calls[1]?.[0]).not.toHaveProperty(
    "projectSessionId",
  );
  controller.dispose();
});
