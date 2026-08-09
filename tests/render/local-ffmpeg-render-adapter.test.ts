import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import {
  access,
  chmod,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { deflateSync } from "node:zlib";

import { expect, test } from "vitest";

import { renderPunctuationFreeSrt } from "../../src/episodes/srt";
import { LocalFfmpegRenderAdapter } from "../../src/render/local-ffmpeg-render-adapter";
import type {
  RenderIntermediate,
  RenderRequest,
} from "../../src/render/render-adapter";

const execFileAsync = promisify(execFile);
const renderToolSearchDirectories = ["/opt/homebrew/bin", "/usr/local/bin"];

test("a short final render is a verified 2K MP4 whose embedded subtitles remove source punctuation", async () => {
  const stagingDirectory = await mkdtemp(
    join(tmpdir(), "static-comic-render-adapter-"),
  );
  const image = solidOneBitPng(160, 90);
  const audio = constantWave({
    durationFrames: 30,
    sampleRateHz: 48_000,
    channels: 2,
  });
  const sourceSubtitles = Buffer.from(
    "1\n00:00:00,000 --> 00:00:00,900\n字幕，测试！\n",
    "utf8",
  );
  const subtitles = Buffer.from(
    renderPunctuationFreeSrt(sourceSubtitles.toString("utf8")),
    "utf8",
  );
  await writeFile(join(stagingDirectory, "shot_0001.png"), image);
  await writeFile(join(stagingDirectory, "rough-mix.wav"), audio);
  await writeFile(
    join(stagingDirectory, "source-authority.srt"),
    sourceSubtitles,
  );
  await writeFile(join(stagingDirectory, "subtitles.srt"), subtitles);

  try {
    const adapter = await LocalFfmpegRenderAdapter.discover({
      searchDirectories: renderToolSearchDirectories,
      operationTimeoutMs: 30_000,
    });
    const output = await adapter.render({
      kind: "final",
      stagingDirectory,
      outputRelativePath: "final.mp4",
      fps: 30,
      primaryAspectRatio: "16:9",
      width: 2_560,
      height: 1_440,
      durationFrames: 30,
      audio: {
        relativePath: "rough-mix.wav",
        sha256: sha256(audio),
        mediaType: "audio/wav",
      },
      subtitles: {
        relativePath: "subtitles.srt",
        sha256: sha256(subtitles),
      },
      shots: [
        renderShot("push", 0, 7, "a", {
          type: "slow_push_in",
          startCrop: { x: 0, y: 0, width: 1, height: 1 },
          endCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
          easing: "linear",
        }),
        renderShot("pull", 7, 15, "b", {
          type: "slow_pull_out",
          startCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
          endCrop: { x: 0, y: 0, width: 1, height: 1 },
          easing: "ease_in_out",
        }),
        renderShot("pan_h", 15, 22, "c", {
          type: "pan_horizontal",
          startCrop: { x: 0, y: 0.1, width: 0.8, height: 0.8 },
          endCrop: { x: 0.2, y: 0.1, width: 0.8, height: 0.8 },
          easing: "linear",
        }),
        renderShot("pan_v", 22, 30, "d", {
          type: "pan_vertical",
          startCrop: { x: 0.1, y: 0, width: 0.8, height: 0.8 },
          endCrop: { x: 0.1, y: 0.2, width: 0.8, height: 0.8 },
          easing: "ease_in_out",
        }),
      ],
      reusableIntermediates: [],
    });

    expect(output).toMatchObject({
      relativePath: "final.mp4",
      mediaType: "video/mp4",
      width: 2_560,
      height: 1_440,
      fps: 30,
      durationFrames: 30,
      videoCodec: "h264",
      audioCodec: "aac",
      subtitleCodec: "mov_text",
      hasAudio: true,
      hasSubtitles: true,
    });
    expect(output.bytes).toBeGreaterThan(0);
    expect(output.sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(output.intermediates).toHaveLength(4);
    await expect(
      readFile(join(stagingDirectory, "source-authority.srt")),
    ).resolves.toEqual(sourceSubtitles);
    const { stdout: embeddedSrt } = await execFileAsync(
      await resolveRenderTool("ffmpeg"),
      [
        "-v",
        "error",
        "-i",
        join(stagingDirectory, output.relativePath),
        "-map",
        "0:s:0",
        "-f",
        "srt",
        "-",
      ],
      { encoding: "utf8", maxBuffer: 1024 * 1024 },
    );
    const embeddedText = embeddedSrt
      .split(/\r?\n/u)
      .filter(
        (line) =>
          line.length > 0 && !/^\d+$/u.test(line) && !line.includes("-->"),
      )
      .join("");
    expect(embeddedText).toBe("字幕测试");
    expect(embeddedText).not.toMatch(/\p{P}/u);
    const verifiedOutput = await open(
      join(stagingDirectory, output.relativePath),
      "r",
    );
    const wrongDimensionsOutput = await open(
      join(stagingDirectory, output.relativePath),
      "r",
    );
    try {
      await rename(
        join(stagingDirectory, output.relativePath),
        join(stagingDirectory, "opened-final.mp4"),
      );
      await writeFile(
        join(stagingDirectory, output.relativePath),
        Buffer.from(
          "the authority path was replaced after the file was opened",
        ),
      );

      await expect(
        adapter.verifyOutput({
          fileDescriptor: verifiedOutput.fd,
          width: 2_560,
          height: 1_440,
          fps: 30,
          durationFrames: 30,
        }),
      ).resolves.toBeUndefined();
      await expect(
        adapter.verifyOutput({
          fileDescriptor: wrongDimensionsOutput.fd,
          width: 1_440,
          height: 2_560,
          fps: 30,
          durationFrames: 30,
        }),
      ).rejects.toMatchObject({ code: "render.output_invalid" });
    } finally {
      await wrongDimensionsOutput.close();
      await verifiedOutput.close();
    }
  } finally {
    await rm(stagingDirectory, { recursive: true, force: true });
  }
}, 30_000);

test("all camera motions are monotonic, reach their endpoints, and rerender deterministically", async () => {
  // Project 5 uses long, eased shots. A low-resolution tracer makes this test
  // sensitive to the repeat-then-jump quantization that the 4x motion canvas
  // is intended to eliminate.
  const frameCount = 120;
  const totalFrames = frameCount * 4;
  const image = axisStripeOneBitPng(640, 360, 0.65, 4);
  const audio = constantWave({
    durationFrames: totalFrames,
    sampleRateHz: 48_000,
    channels: 2,
  });
  const subtitles = Buffer.from(
    "1\n00:00:00,000 --> 00:00:15,900\n平滑运镜测试\n",
    "utf8",
  );
  const roots: string[] = [];

  const render = async (label: string) => {
    const stagingDirectory = await mkdtemp(
      join(tmpdir(), `static-comic-render-motion-${label}-`),
    );
    roots.push(stagingDirectory);
    await writeFile(join(stagingDirectory, "axis-stripes.png"), image);
    await writeFile(join(stagingDirectory, "rough-mix.wav"), audio);
    await writeFile(join(stagingDirectory, "subtitles.srt"), subtitles);
    const adapter = await LocalFfmpegRenderAdapter.discover({
      searchDirectories: renderToolSearchDirectories,
      operationTimeoutMs: 120_000,
    });
    const imageBinding = {
      relativePath: "axis-stripes.png",
      sha256: sha256(image),
      mediaType: "image/png" as const,
      width: 640,
      height: 360,
    };
    const output = await adapter.render({
      kind: "preview",
      stagingDirectory,
      outputRelativePath: "preview.mp4",
      fps: 30,
      primaryAspectRatio: "16:9",
      width: 2_560,
      height: 1_440,
      durationFrames: totalFrames,
      audio: {
        relativePath: "rough-mix.wav",
        sha256: sha256(audio),
        mediaType: "audio/wav",
      },
      subtitles: {
        relativePath: "subtitles.srt",
        sha256: sha256(subtitles),
      },
      shots: [
        {
          ...renderShot("trace_push", 0, frameCount, "5", {
            type: "slow_push_in",
            startCrop: { x: 0, y: 0, width: 1, height: 1 },
            endCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
            easing: "ease_in_out",
          }),
          image: imageBinding,
        },
        {
          ...renderShot("trace_pull", frameCount, frameCount * 2, "6", {
            type: "slow_pull_out",
            startCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
            endCrop: { x: 0, y: 0, width: 1, height: 1 },
            easing: "ease_in_out",
          }),
          image: imageBinding,
        },
        {
          ...renderShot("trace_pan_h", frameCount * 2, frameCount * 3, "7", {
            type: "pan_horizontal",
            startCrop: { x: 0, y: 0.1, width: 0.8, height: 0.8 },
            endCrop: { x: 0.2, y: 0.1, width: 0.8, height: 0.8 },
            easing: "ease_in_out",
          }),
          image: imageBinding,
        },
        {
          ...renderShot("trace_pan_v", frameCount * 3, frameCount * 4, "8", {
            type: "pan_vertical",
            startCrop: { x: 0.1, y: 0, width: 0.8, height: 0.8 },
            endCrop: { x: 0.1, y: 0.2, width: 0.8, height: 0.8 },
            easing: "ease_in_out",
          }),
          image: imageBinding,
        },
      ],
      reusableIntermediates: [],
    });
    return { stagingDirectory, output };
  };

  try {
    const first = await render("first");
    const second = await render("second");
    expect(first.output.intermediates.map(({ sha256 }) => sha256)).toEqual(
      second.output.intermediates.map(({ sha256 }) => sha256),
    );

    const traces = new Map<
      string,
      { horizontal: number[]; vertical: number[] }
    >();
    for (const intermediate of first.output.intermediates) {
      traces.set(
        intermediate.shotId,
        await readAxisStripeTrace(
          first.stagingDirectory,
          intermediate.relativePath,
          frameCount,
        ),
      );
    }
    const eased = Array.from({ length: frameCount }, (_, frame) => {
      const progress = frame / (frameCount - 1);
      return progress * progress * (3 - 2 * progress);
    });
    const pushHorizontalExpected = eased.map(
      (progress) => ((0.65 - 0.1 * progress) / (1 - 0.2 * progress)) * 2_560,
    );
    const pushVerticalExpected = eased.map(
      (progress) => ((0.65 - 0.1 * progress) / (1 - 0.2 * progress)) * 1_440,
    );
    const pullHorizontalExpected = eased.map(
      (progress) => ((0.55 + 0.1 * progress) / (0.8 + 0.2 * progress)) * 2_560,
    );
    const pullVerticalExpected = eased.map(
      (progress) => ((0.55 + 0.1 * progress) / (0.8 + 0.2 * progress)) * 1_440,
    );
    const push = traces.get("shot_fixture_trace_push")!;
    assertSmoothTrajectory(
      push.horizontal,
      "increasing",
      pushHorizontalExpected,
    );
    assertSmoothTrajectory(push.vertical, "increasing", pushVerticalExpected);
    const pull = traces.get("shot_fixture_trace_pull")!;
    assertSmoothTrajectory(
      pull.horizontal,
      "decreasing",
      pullHorizontalExpected,
    );
    assertSmoothTrajectory(pull.vertical, "decreasing", pullVerticalExpected);
    const panHorizontal = traces.get("shot_fixture_trace_pan_h")!;
    assertSmoothTrajectory(
      panHorizontal.horizontal,
      "decreasing",
      eased.map((progress) => 2_080 - 640 * progress),
    );
    assertStableTrajectory(panHorizontal.vertical, 990);
    const panVertical = traces.get("shot_fixture_trace_pan_v")!;
    assertStableTrajectory(panVertical.horizontal, 1_760);
    assertSmoothTrajectory(
      panVertical.vertical,
      "decreasing",
      eased.map((progress) => 1_170 - 360 * progress),
    );
  } finally {
    await Promise.all(
      roots.map((root) => rm(root, { recursive: true, force: true })),
    );
  }
}, 180_000);

test("zoom motion distinguishes valid rounded-provider crops that differ only in height", async () => {
  const stagingDirectory = await mkdtemp(
    join(tmpdir(), "static-comic-render-rounded-height-"),
  );
  const frameCount = 48;
  const totalFrames = frameCount * 2;
  const image = axisStripeOneBitPng(360, 203, 0.65, 3);
  const audio = constantWave({
    durationFrames: totalFrames,
    sampleRateHz: 48_000,
    channels: 2,
  });
  const subtitles = Buffer.from(
    "1\n00:00:00,000 --> 00:00:03,100\n高度裁剪测试\n",
    "utf8",
  );
  await writeFile(join(stagingDirectory, "rounded-axis.png"), image);
  await writeFile(join(stagingDirectory, "rough-mix.wav"), audio);
  await writeFile(join(stagingDirectory, "subtitles.srt"), subtitles);
  const cropHeight = 162 / 203;

  try {
    const adapter = await LocalFfmpegRenderAdapter.discover({
      searchDirectories: renderToolSearchDirectories,
      operationTimeoutMs: 30_000,
    });
    const output = await adapter.render({
      kind: "preview",
      stagingDirectory,
      outputRelativePath: "preview.mp4",
      fps: 30,
      primaryAspectRatio: "16:9",
      width: 2_560,
      height: 1_440,
      durationFrames: totalFrames,
      audio: {
        relativePath: "rough-mix.wav",
        sha256: sha256(audio),
        mediaType: "audio/wav",
      },
      subtitles: {
        relativePath: "subtitles.srt",
        sha256: sha256(subtitles),
      },
      shots: [
        {
          ...renderShot("rounded_exact_height", 0, frameCount, "9", {
            type: "pan_horizontal",
            startCrop: { x: 0, y: 0.05, width: 0.8, height: cropHeight },
            endCrop: { x: 0.2, y: 0.05, width: 0.8, height: cropHeight },
            easing: "linear",
          }),
          image: {
            relativePath: "rounded-axis.png",
            sha256: sha256(image),
            mediaType: "image/png",
            width: 360,
            height: 203,
          },
        },
        {
          ...renderShot(
            "rounded_dimension_height",
            frameCount,
            totalFrames,
            "a",
            {
              type: "pan_horizontal",
              startCrop: { x: 0, y: 0.05, width: 0.8, height: 0.8 },
              endCrop: { x: 0.2, y: 0.05, width: 0.8, height: 0.8 },
              easing: "linear",
            },
          ),
          image: {
            relativePath: "rounded-axis.png",
            sha256: sha256(image),
            mediaType: "image/png",
            width: 360,
            height: 203,
          },
        },
      ],
      reusableIntermediates: [],
    });
    expect(output.intermediates[0]!.sha256).not.toBe(
      output.intermediates[1]!.sha256,
    );
    const exactHeightTrace = await readAxisStripeTrace(
      stagingDirectory,
      output.intermediates[0]!.relativePath,
      frameCount,
    );
    const dimensionHeightTrace = await readAxisStripeTrace(
      stagingDirectory,
      output.intermediates[1]!.relativePath,
      frameCount,
    );
    const mean = (values: readonly number[]) =>
      values.reduce((sum, value) => sum + value, 0) / values.length;
    expect(
      mean(exactHeightTrace.vertical) - mean(dimensionHeightTrace.vertical),
    ).toBeGreaterThan(0.5);
    expect(
      Math.max(...exactHeightTrace.vertical) -
        Math.min(...exactHeightTrace.vertical),
    ).toBeLessThanOrEqual(0.5);
    expect(
      Math.max(...dimensionHeightTrace.vertical) -
        Math.min(...dimensionHeightTrace.vertical),
    ).toBeLessThanOrEqual(0.5);
  } finally {
    await rm(stagingDirectory, { recursive: true, force: true });
  }
}, 60_000);

test("a rounded near-16:9 provider image renders at the locked 2K aspect ratio", async () => {
  const stagingDirectory = await mkdtemp(
    join(tmpdir(), "static-comic-render-rounded-ratio-"),
  );
  const image = solidOneBitPng(360, 203);
  const audio = constantWave({
    durationFrames: 30,
    sampleRateHz: 48_000,
    channels: 2,
  });
  const subtitles = Buffer.from(
    "1\n00:00:00,000 --> 00:00:00,900\n比例取整测试\n",
    "utf8",
  );
  await writeFile(join(stagingDirectory, "provider.png"), image);
  await writeFile(join(stagingDirectory, "rough-mix.wav"), audio);
  await writeFile(join(stagingDirectory, "subtitles.srt"), subtitles);

  try {
    const adapter = await LocalFfmpegRenderAdapter.discover({
      searchDirectories: renderToolSearchDirectories,
      operationTimeoutMs: 30_000,
    });
    const output = await adapter.render({
      kind: "final",
      stagingDirectory,
      outputRelativePath: "final.mp4",
      fps: 30,
      primaryAspectRatio: "16:9",
      width: 2_560,
      height: 1_440,
      durationFrames: 30,
      audio: {
        relativePath: "rough-mix.wav",
        sha256: sha256(audio),
        mediaType: "audio/wav",
      },
      subtitles: {
        relativePath: "subtitles.srt",
        sha256: sha256(subtitles),
      },
      shots: [
        {
          ...renderShot("rounded_ratio", 0, 30, "9", {
            type: "slow_push_in",
            startCrop: { x: 0, y: 0, width: 1, height: 1 },
            endCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
            easing: "ease_in_out",
          }),
          image: {
            relativePath: "provider.png",
            sha256: sha256(image),
            mediaType: "image/png",
            width: 360,
            height: 203,
          },
        },
      ],
      reusableIntermediates: [],
    });

    expect(output).toMatchObject({
      relativePath: "final.mp4",
      width: 2_560,
      height: 1_440,
      fps: 30,
      durationFrames: 30,
      videoCodec: "h264",
    });
  } finally {
    await rm(stagingDirectory, { recursive: true, force: true });
  }
}, 30_000);

test("a provider image outside dimension-rounding tolerance is rejected", async () => {
  const adapter = await LocalFfmpegRenderAdapter.discover({
    searchDirectories: renderToolSearchDirectories,
    operationTimeoutMs: 30_000,
  });

  await expect(
    adapter.render({
      kind: "final",
      stagingDirectory: tmpdir(),
      outputRelativePath: "final.mp4",
      fps: 30,
      primaryAspectRatio: "16:9",
      width: 2_560,
      height: 1_440,
      durationFrames: 30,
      audio: {
        relativePath: "rough-mix.wav",
        sha256: "a".repeat(64),
        mediaType: "audio/wav",
      },
      subtitles: {
        relativePath: "subtitles.srt",
        sha256: "b".repeat(64),
      },
      shots: [
        {
          ...renderShot("wrong_ratio", 0, 30, "8", {
            type: "slow_push_in",
            startCrop: { x: 0, y: 0, width: 1, height: 1 },
            endCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
            easing: "ease_in_out",
          }),
          image: {
            relativePath: "shot_0001.png",
            sha256: "c".repeat(64),
            mediaType: "image/png",
            width: 360,
            height: 200,
          },
        },
      ],
      reusableIntermediates: [],
    }),
  ).rejects.toMatchObject({ code: "render.request_invalid" });
});

test("verification rejects an opened render changed through the inherited descriptor", async () => {
  const fixtureDirectory = await mkdtemp(
    join(tmpdir(), "static-comic-render-fd-stability-"),
  );
  const ffmpegPath = join(fixtureDirectory, "ffmpeg");
  const ffprobePath = join(fixtureDirectory, "ffprobe");
  const renderPath = join(fixtureDirectory, "final.mp4");
  const validProbe = JSON.stringify({
    streams: [
      {
        codec_name: "h264",
        codec_type: "video",
        width: 2_560,
        height: 1_440,
        avg_frame_rate: "30/1",
        r_frame_rate: "30/1",
        nb_read_frames: "30",
        duration: "1",
      },
      {
        codec_name: "aac",
        codec_type: "audio",
        sample_rate: "48000",
        channels: 2,
      },
      { codec_name: "mov_text", codec_type: "subtitle" },
    ],
    format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "1" },
  });
  await writeFile(
    ffmpegPath,
    `#!${process.execPath}\nprocess.stdout.write("ffmpeg version fixture-fd-stability\\n");\n`,
  );
  await writeFile(
    ffprobePath,
    `#!${process.execPath}\nif (process.argv[2] === "-version") {\n  process.stdout.write("ffprobe version fixture-fd-stability\\n");\n} else {\n  require("node:fs").writeSync(3, Buffer.from("X"), 0, 1, 0);\n  process.stdout.write(${JSON.stringify(`${validProbe}\n`)});\n}\n`,
  );
  await Promise.all([chmod(ffmpegPath, 0o755), chmod(ffprobePath, 0o755)]);
  await writeFile(renderPath, Buffer.from("opened-render-authority", "utf8"));
  const openedRender = await open(renderPath, "r+");

  try {
    const adapter = await LocalFfmpegRenderAdapter.discover({
      environment: { PATH: fixtureDirectory },
      searchDirectories: [fixtureDirectory],
      operationTimeoutMs: 3_000,
    });
    await expect(
      adapter.verifyOutput({
        fileDescriptor: openedRender.fd,
        width: 2_560,
        height: 1_440,
        fps: 30,
        durationFrames: 30,
      }),
    ).rejects.toMatchObject({ code: "render.output_invalid" });
  } finally {
    await openedRender.close();
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

test("an aborted render resumes from its verified Shot intermediate", async () => {
  const stagingDirectory = await mkdtemp(
    join(tmpdir(), "static-comic-render-resume-"),
  );
  const image = solidOneBitPng(160, 90);
  const audio = constantWave({
    durationFrames: 30,
    sampleRateHz: 48_000,
    channels: 2,
  });
  const subtitles = Buffer.from(
    "1\n00:00:00,000 --> 00:00:00,900\n续渲测试\n",
    "utf8",
  );
  await writeFile(join(stagingDirectory, "shot_0001.png"), image);
  await writeFile(join(stagingDirectory, "rough-mix.wav"), audio);
  await writeFile(join(stagingDirectory, "subtitles.srt"), subtitles);

  try {
    const adapter = await LocalFfmpegRenderAdapter.discover({
      searchDirectories: renderToolSearchDirectories,
      operationTimeoutMs: 30_000,
    });
    const request: RenderRequest = {
      kind: "preview",
      stagingDirectory,
      outputRelativePath: "preview.mp4",
      fps: 30,
      primaryAspectRatio: "16:9",
      width: 2_560,
      height: 1_440,
      durationFrames: 30,
      audio: {
        relativePath: "rough-mix.wav",
        sha256: sha256(audio),
        mediaType: "audio/wav",
      },
      subtitles: {
        relativePath: "subtitles.srt",
        sha256: sha256(subtitles),
      },
      shots: [
        renderShot("resume_1", 0, 15, "e", {
          type: "slow_push_in",
          startCrop: { x: 0, y: 0, width: 1, height: 1 },
          endCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
          easing: "linear",
        }),
        renderShot("resume_2", 15, 30, "f", {
          type: "pan_horizontal",
          startCrop: { x: 0, y: 0.1, width: 0.8, height: 0.8 },
          endCrop: { x: 0.2, y: 0.1, width: 0.8, height: 0.8 },
          easing: "linear",
        }),
      ],
      reusableIntermediates: [],
    };
    const controller = new AbortController();
    let checkpoint: RenderIntermediate | undefined;

    await expect(
      adapter.render(
        {
          ...request,
          onIntermediate: async (intermediate) => {
            checkpoint = intermediate;
            controller.abort();
          },
        },
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: "render.aborted", retryable: true });
    expect(checkpoint).toMatchObject({
      shotId: "shot_fixture_resume_1",
      inputIdentity: "e".repeat(64),
      durationFrames: 15,
    });

    const newlyRendered: RenderIntermediate[] = [];
    const resumed = await adapter.render({
      ...request,
      reusableIntermediates: [checkpoint!],
      onIntermediate: async (intermediate) => {
        newlyRendered.push(intermediate);
      },
    });

    expect(resumed.intermediates[0]).toEqual(checkpoint);
    expect(newlyRendered.map(({ shotId }) => shotId)).toEqual([
      "shot_fixture_resume_2",
    ]);
    expect(resumed).toMatchObject({
      kind: "preview",
      durationFrames: 30,
      hasAudio: true,
      hasSubtitles: true,
    });
  } finally {
    await rm(stagingDirectory, { recursive: true, force: true });
  }
}, 30_000);

function renderShot(
  id: string,
  startFrame: number,
  endFrame: number,
  identityDigit: string,
  motion: {
    type: "slow_push_in" | "slow_pull_out" | "pan_horizontal" | "pan_vertical";
    startCrop: { x: number; y: number; width: number; height: number };
    endCrop: { x: number; y: number; width: number; height: number };
    easing: "linear" | "ease_in_out";
  },
) {
  return {
    shotId: `shot_fixture_${id}`,
    inputIdentity: identityDigit.repeat(64),
    startFrame,
    endFrame,
    image: {
      relativePath: "shot_0001.png",
      sha256: sha256(solidOneBitPng(160, 90)),
      mediaType: "image/png" as const,
      width: 160,
      height: 90,
    },
    motion,
  };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function constantWave(options: {
  durationFrames: number;
  sampleRateHz: number;
  channels: number;
}): Buffer {
  const sampleFrames = Math.round(
    (options.durationFrames * options.sampleRateHz) / 30,
  );
  const pcm = Buffer.alloc(sampleFrames * options.channels * 2);
  for (let frame = 0; frame < sampleFrames; frame += 1) {
    const value = Math.round(
      Math.sin((frame / options.sampleRateHz) * 880 * Math.PI * 2) * 1_200,
    );
    for (let channel = 0; channel < options.channels; channel += 1) {
      pcm.writeInt16LE(value, (frame * options.channels + channel) * 2);
    }
  }
  const header = Buffer.alloc(44);
  const blockAlign = options.channels * 2;
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.byteLength, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(options.channels, 22);
  header.writeUInt32LE(options.sampleRateHz, 24);
  header.writeUInt32LE(options.sampleRateHz * blockAlign, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([header, pcm]);
}

function solidOneBitPng(width: number, height: number): Buffer {
  const signature = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 1;
  header[9] = 0;
  const scanlineBytes = Math.ceil(width / 8) + 1;
  const imageData = deflateSync(Buffer.alloc(scanlineBytes * height));
  return Buffer.concat([
    signature,
    pngChunk("IHDR", header),
    pngChunk("IDAT", imageData),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function axisStripeOneBitPng(
  width: number,
  height: number,
  position: number,
  stripeWidth: number,
): Buffer {
  const signature = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 1;
  header[9] = 0;
  const rowBytes = Math.ceil(width / 8);
  const scanlines = Buffer.alloc((rowBytes + 1) * height);
  const verticalStart = Math.round(width * position - stripeWidth / 2);
  const horizontalStart = Math.round(height * position - stripeWidth / 2);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (rowBytes + 1) + 1;
    if (y >= horizontalStart && y < horizontalStart + stripeWidth) {
      scanlines.fill(0xff, rowStart, rowStart + rowBytes);
      continue;
    }
    for (let x = verticalStart; x < verticalStart + stripeWidth; x += 1) {
      if (x >= 0 && x < width) {
        scanlines[rowStart + Math.floor(x / 8)]! |= 1 << (7 - (x % 8));
      }
    }
  }
  return Buffer.concat([
    signature,
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(scanlines)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

async function readAxisStripeTrace(
  stagingDirectory: string,
  intermediateRelativePath: string,
  frameCount: number,
): Promise<{ horizontal: number[]; vertical: number[] }> {
  const ffmpegPath = await resolveRenderTool("ffmpeg");
  const token = sha256(Buffer.from(intermediateRelativePath)).slice(0, 12);
  const horizontalPath = join(stagingDirectory, `${token}-horizontal.gray`);
  const verticalPath = join(stagingDirectory, `${token}-vertical.gray`);
  const inputPath = join(stagingDirectory, intermediateRelativePath);
  await execFileAsync(
    ffmpegPath,
    [
      "-v",
      "error",
      "-i",
      inputPath,
      "-vf",
      "format=gray,crop=2560:1:0:100",
      "-frames:v",
      String(frameCount),
      "-f",
      "rawvideo",
      "-pix_fmt",
      "gray",
      "-y",
      horizontalPath,
    ],
    { timeout: 30_000 },
  );
  await execFileAsync(
    ffmpegPath,
    [
      "-v",
      "error",
      "-i",
      inputPath,
      "-vf",
      "format=gray,crop=1:1440:100:0",
      "-frames:v",
      String(frameCount),
      "-f",
      "rawvideo",
      "-pix_fmt",
      "gray",
      "-y",
      verticalPath,
    ],
    { timeout: 30_000 },
  );
  return {
    horizontal: stripeCenters(
      await readFile(horizontalPath),
      2_560,
      frameCount,
    ),
    vertical: stripeCenters(await readFile(verticalPath), 1_440, frameCount),
  };
}

async function resolveRenderTool(name: string): Promise<string> {
  for (const directory of renderToolSearchDirectories) {
    const candidate = join(directory, name);
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Keep searching the same directories used by adapter discovery.
    }
  }
  throw new Error(`${name} was not found in the render test search path.`);
}

function assertSmoothTrajectory(
  values: readonly number[],
  direction: "increasing" | "decreasing",
  expected: readonly number[],
): void {
  expect(values.length).toBeGreaterThan(2);
  expect(values).toHaveLength(expected.length);
  expect(
    Math.max(
      ...values.map((value, index) => Math.abs(value - expected[index]!)),
    ),
  ).toBeLessThanOrEqual(1.25);
  const sign = direction === "increasing" ? 1 : -1;
  const signedDeltas = values
    .slice(1)
    .map((value, index) => sign * (value - values[index]!));
  const expectedSignedDeltas = expected
    .slice(1)
    .map((value, index) => sign * (value - expected[index]!));
  expect(Math.min(...signedDeltas)).toBeGreaterThanOrEqual(-0.75);
  expect(Math.max(...signedDeltas)).toBeLessThanOrEqual(
    Math.max(...expectedSignedDeltas) + 0.7,
  );
  expect(
    Math.max(
      ...signedDeltas.map((delta, index) =>
        Math.abs(delta - expectedSignedDeltas[index]!),
      ),
    ),
  ).toBeLessThanOrEqual(0.7);
  expect(signedDeltas.filter((delta) => delta > 0.1).length).toBeGreaterThan(
    values.length / 2,
  );
}

function assertStableTrajectory(
  values: readonly number[],
  expected: number,
): void {
  expect(Math.abs(values[0]! - expected)).toBeLessThanOrEqual(2.5);
  expect(Math.abs(values.at(-1)! - expected)).toBeLessThanOrEqual(2.5);
  expect(Math.max(...values) - Math.min(...values)).toBeLessThanOrEqual(0.5);
}

function stripeCenters(
  bytes: Buffer,
  frameWidth: number,
  frameCount: number,
): number[] {
  expect(bytes.byteLength).toBe(frameWidth * frameCount);
  return Array.from({ length: frameCount }, (_, frame) => {
    const row = bytes.subarray(frame * frameWidth, (frame + 1) * frameWidth);
    let weightedPosition = 0;
    let weight = 0;
    for (let x = 0; x < row.length; x += 1) {
      const brightness = Math.max(0, row[x]! - 32);
      weightedPosition += brightness * x;
      weight += brightness;
    }
    expect(weight).toBeGreaterThan(0);
    return weightedPosition / weight;
  });
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const chunk = Buffer.alloc(12 + data.byteLength);
  chunk.writeUInt32BE(data.byteLength, 0);
  typeBytes.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 8 + data.length);
  return chunk;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 8) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}
