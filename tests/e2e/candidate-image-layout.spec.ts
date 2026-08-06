import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import type { CandidateImageSourceRatio } from "../../src/shared/candidate-image-api";
import { launchIsolatedPackagedApp } from "./isolated-packaged-app";

const executablePath = join(
  process.cwd(),
  "out",
  "静态漫工作台-darwin-arm64",
  "静态漫工作台.app",
  "Contents",
  "MacOS",
  "静态漫工作台",
);

test("candidate review cards remain orderly across tab widths and source ratios", async () => {
  const css = await readFile(
    join(process.cwd(), "src/renderer/candidate-images-workspace.css"),
    "utf8",
  );
  const { electronApplication, close } =
    await launchIsolatedPackagedApp(executablePath);

  try {
    const page = await electronApplication.firstWindow();
    for (const fixture of [
      { width: 920, ratio: "16:9", view: "list", expectedRows: 2 },
      { width: 597, ratio: "16:9", view: "list", expectedRows: 2 },
      {
        width: 597,
        ratio: "16:9",
        view: "list",
        expectedRows: 2,
        readyOrdinals: [1, 3],
      },
      { width: 430, ratio: "16:9", view: "list", expectedRows: 2 },
      { width: 920, ratio: "16:9", view: "grid", expectedRows: 2 },
      { width: 597, ratio: "16:9", view: "grid", expectedRows: 2 },
      { width: 430, ratio: "16:9", view: "grid", expectedRows: 2 },
      { width: 597, ratio: "9:16", view: "list", expectedRows: 1 },
      { width: 430, ratio: "9:16", view: "grid", expectedRows: 1 },
      { width: 597, ratio: "3:4", view: "list", expectedRows: 1 },
      { width: 597, ratio: "4:3", view: "list", expectedRows: 2 },
      { width: 597, ratio: "21:9", view: "list", expectedRows: 2 },
    ] satisfies ReadonlyArray<{
      width: number;
      ratio: CandidateImageSourceRatio;
      view: "list" | "grid";
      expectedRows: number;
      readyOrdinals?: readonly number[];
    }>) {
      await page.setContent(candidateLayoutFixture(css, fixture));
      const chromeLayout = await page
        .locator(".candidate-images-workspace")
        .evaluate((element) => {
          const rectangle = (selector: string) => {
            const target = element.querySelector(selector);
            if (!(target instanceof HTMLElement)) {
              throw new Error(`missing ${selector}`);
            }
            const rect = target.getBoundingClientRect();
            return {
              left: rect.left,
              top: rect.top,
              right: rect.right,
              bottom: rect.bottom,
              clientHeight: target.clientHeight,
              scrollHeight: target.scrollHeight,
            };
          };
          return {
            header: rectangle(".candidate-images-header"),
            summary: rectangle(".candidate-images-summary"),
            toolbar: rectangle(".candidate-gallery-toolbar"),
            contactSheet: rectangle(".candidate-contact-sheet"),
          };
        });
      const virtualRows = await page
        .locator(".candidate-virtual-row")
        .evaluateAll((elements) =>
          elements.map((element) => {
            const rect = element.getBoundingClientRect();
            return { top: rect.top, bottom: rect.bottom };
          }),
        );
      const row = page.locator(".candidate-shot-row").first();
      const layout = await row.evaluate((element) => {
        const rectangle = (selector: string) => {
          const target = element.querySelector(selector);
          if (!(target instanceof HTMLElement)) {
            throw new Error(`missing ${selector}`);
          }
          const rect = target.getBoundingClientRect();
          return {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
            clientWidth: target.clientWidth,
            scrollWidth: target.scrollWidth,
            clientHeight: target.clientHeight,
            scrollHeight: target.scrollHeight,
          };
        };
        const cardTops = [
          ...element.querySelectorAll(".candidate-contact-strip > li"),
        ].map((card) => Math.round(card.getBoundingClientRect().top));
        return {
          row: {
            clientWidth: element.clientWidth,
            scrollWidth: element.scrollWidth,
            clientHeight: element.clientHeight,
            scrollHeight: element.scrollHeight,
          },
          heading: rectangle(".candidate-shot-heading"),
          index: rectangle(".candidate-shot-index"),
          state: rectangle(".candidate-shot-state"),
          copy: rectangle(".candidate-shot-copy"),
          technical: rectangle(".candidate-shot-technical"),
          strip: rectangle(".candidate-contact-strip"),
          cardTops,
          previewRatios: [
            ...element.querySelectorAll(".candidate-contact-preview"),
          ].map((preview) => {
            const rect = preview.getBoundingClientRect();
            return rect.width / rect.height;
          }),
          imageObjectFits: [
            ...element.querySelectorAll(".candidate-contact-preview img"),
          ].map((image) => getComputedStyle(image).objectFit),
        };
      });

      expect(layout.row.scrollWidth, `${fixture.width}px row overflow`).toBeLessThanOrEqual(
        layout.row.clientWidth + 1,
      );
      expect(layout.row.scrollHeight, `${fixture.width}px row height`).toBeLessThanOrEqual(
        layout.row.clientHeight + 1,
      );
      expect(virtualRows).toHaveLength(2);
      expect(virtualRows[0]!.bottom).toBeLessThanOrEqual(virtualRows[1]!.top + 1);
      expect(chromeLayout.header.scrollHeight).toBeLessThanOrEqual(
        chromeLayout.header.clientHeight + 1,
      );
      expect(intersects(chromeLayout.header, chromeLayout.summary)).toBe(false);
      expect(intersects(chromeLayout.summary, chromeLayout.toolbar)).toBe(false);
      expect(intersects(chromeLayout.toolbar, chromeLayout.contactSheet)).toBe(false);
      expect(layout.index.width, `${fixture.width}px shot identity`).toBeGreaterThan(64);
      expect(contained(layout.index, layout.heading)).toBe(true);
      expect(contained(layout.state, layout.heading)).toBe(true);
      expect(intersects(layout.heading, layout.copy)).toBe(false);
      expect(intersects(layout.copy, layout.technical)).toBe(false);
      expect(layout.strip.scrollHeight).toBeLessThanOrEqual(
        layout.strip.clientHeight + 1,
      );
      expect(new Set(layout.cardTops).size).toBe(fixture.expectedRows);
      const [expectedWidth = 1, expectedHeight = 1] = fixture.ratio
        .split(":")
        .map(Number);
      for (const previewRatio of layout.previewRatios) {
        expect(previewRatio).toBeCloseTo(expectedWidth / expectedHeight, 2);
      }
      expect(layout.imageObjectFits).toEqual(
        Array(fixture.readyOrdinals?.length ?? 4).fill("contain"),
      );
    }
  } finally {
    await close();
  }
});

interface Rectangle {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function contained(inner: Rectangle, outer: Rectangle): boolean {
  return (
    inner.left >= outer.left - 1 &&
    inner.right <= outer.right + 1 &&
    inner.top >= outer.top - 1 &&
    inner.bottom <= outer.bottom + 1
  );
}

function intersects(first: Rectangle, second: Rectangle): boolean {
  return (
    first.left < second.right &&
    first.right > second.left &&
    first.top < second.bottom &&
    first.bottom > second.top
  );
}

function candidateLayoutFixture(
  css: string,
  fixture: {
    width: number;
    ratio: CandidateImageSourceRatio;
    view: "list" | "grid";
    readyOrdinals?: readonly number[];
  },
): string {
  const [ratioWidth = 1, ratioHeight = 1] = fixture.ratio
    .split(":")
    .map(Number);
  const contactColumns =
    fixture.ratio === "9:16" || fixture.ratio === "3:4" ? 4 : 2;
  const contactStyle = [
    `--candidate-contact-columns:${contactColumns}`,
    "--candidate-contact-gap:12px",
    `--candidate-image-ratio:${ratioWidth} / ${ratioHeight}`,
    "--candidate-meta-height:44px",
  ].join(";");
  const readyOrdinals = fixture.readyOrdinals ?? [1, 2, 3, 4];
  const compact = expectedShotWidth(fixture) <= 520;
  const candidates = Array.from({ length: 4 }, (_, index) => {
    const ordinal = index + 1;
    return readyOrdinals.includes(ordinal)
      ? `
      <li class="selection-media-card" data-candidate-state="ready">
        <button class="candidate-contact-choice" type="button">
          <span class="candidate-contact-preview">
            <img alt="" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1600' height='900'/%3E" />
          </span>
          <span class="candidate-contact-meta">
            <span class="candidate-contact-ordinal">0${ordinal}</span>
            <strong>1600 × 900</strong>
            <code>0123456789</code>
          </span>
        </button>
      </li>`
      : `<li class="selection-media-card" data-candidate-state="empty"><span>0${ordinal}</span><span>等待生成</span></li>`;
  }).join("");
  const virtualRowHeight = expectedVirtualRowHeight(fixture, readyOrdinals);
  const shot = `
    <div class="candidate-shot-cell" data-compact="${compact}">
      <article class="candidate-shot-row" data-shot-status="failed">
        <header class="candidate-shot-heading">
          <div class="candidate-shot-index">
            <span>06</span>
            <div><strong>镜头 06</strong><small>${readyOrdinals.length} 张候选图</small></div>
          </div>
          <div class="candidate-shot-state">
            <span>未能生成</span>
            <button type="button">继续获取已有结果</button>
            <button type="button">重新生成本镜</button>
          </div>
        </header>
        <div class="candidate-shot-copy">
          <div class="candidate-shot-problem">
            <strong>已有即梦任务等待获取结果</strong>
            <p>继续获取不会重复提交。如需全新结果，可重新生成本镜。</p>
          </div>
          <p class="candidate-shot-prompt">二次元仙侠世界，延续上一个画面，带有视觉锚点的长提示词。</p>
        </div>
        <div class="candidate-shot-technical"><span>jimeng-5.0-lite</span><span>${fixture.ratio}</span></div>
        <ol class="candidate-contact-strip" data-image-ratio="${fixture.ratio}" style="${contactStyle}">${candidates}</ol>
      </article>
    </div>`;
  return `<!doctype html>
    <meta charset="utf-8" />
    <style>
      :root {
        --active: #df5f21;
        --canvas: #f7f7f4;
        --danger: #c34132;
        --line: #d8d8d3;
        --line-strong: #b9b9b3;
        --muted: #686862;
        --selected: #6b5cce;
        --surface: #ffffff;
        --surface-secondary: #f2f2ee;
        --text: #181816;
        --warning: #b17819;
      }
      * { box-sizing: border-box; }
      body { margin: 0; background: var(--canvas); }
      ${css}
    </style>
    <main class="candidate-images-workspace" style="width:${fixture.width}px;height:680px;padding:12px">
      <header class="candidate-images-header">
        <div><p class="eyebrow">即梦候选图</p><h2>生成图片</h2><p>按镜头生成并保存所有成功候选，失败项可单独重试。</p></div>
        <label><span>当前分集</span><select><option>第 01 集</option></select></label>
        <div class="candidate-images-style"><span>画面风格</span><strong>二次元仙侠世界</strong></div>
        <label><span>即梦模型</span><select><option>即梦 5.0 Lite</option></select></label>
      </header>
      <div class="candidate-images-summary"><strong>已完成 18 / 62 个镜头</strong><div class="candidate-images-summary-actions"><button>打开 Chrome</button><button>重试失败项</button></div></div>
      <div class="candidate-gallery-toolbar"><div class="candidate-gallery-segmented"><button>列表</button><button>网格</button></div><div class="candidate-gallery-filters"><button>全部 62</button><button>缺图 41</button><button>生成失败 3</button><button>默认 18</button></div></div>
      <div class="candidate-contact-sheet">
      <div class="candidate-virtual-canvas" style="height:${virtualRowHeight * 2}px">
        <div class="candidate-virtual-row" data-view="${fixture.view}" style="height:${virtualRowHeight}px;transform:translateY(0)">${shot}</div>
        <div class="candidate-virtual-row" data-view="${fixture.view}" style="height:${virtualRowHeight}px;transform:translateY(${virtualRowHeight}px)">${shot}</div>
      </div>
      </div>
    </main>`;
}

function expectedVirtualRowHeight(
  fixture: {
    width: number;
    ratio: CandidateImageSourceRatio;
    view: "list" | "grid";
  },
  readyOrdinals: readonly number[],
): number {
  const shotWidth = expectedShotWidth(fixture);
  const [ratioWidth = 1, ratioHeight = 1] = fixture.ratio
    .split(":")
    .map(Number);
  const contactColumns =
    fixture.ratio === "9:16" || fixture.ratio === "3:4" ? 4 : 2;
  const imageWidth = Math.max(
    48,
    (Math.max(180, shotWidth - 34) - (contactColumns - 1) * 12) /
      contactColumns,
  );
  const rows = 4 / contactColumns;
  const metadataRows = new Set(
    readyOrdinals.map((ordinal) =>
      Math.floor((ordinal - 1) / contactColumns),
    ),
  ).size;
  const contactHeight =
    rows * imageWidth * (ratioHeight / ratioWidth) +
    metadataRows * 44 +
    (rows - 1) * 12;
  const chromeHeight = shotWidth <= 520 ? 196 : 136;
  const fallback = fixture.view === "list" ? 190 : 232;
  return Math.max(fallback, Math.ceil(contactHeight + chromeHeight)) + 8;
}

function expectedShotWidth(fixture: {
  width: number;
  view: "list" | "grid";
}): number {
  const viewportWidth = fixture.width - 24;
  const viewColumns = fixture.view === "list" ? 1 : 2;
  return Math.max(
    320,
    (viewportWidth - (viewColumns - 1) * 8) / viewColumns,
  );
}
