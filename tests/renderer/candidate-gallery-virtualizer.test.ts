import { expect, test } from "vitest";

import { candidateGalleryVirtualWindow } from "../../src/renderer/candidate-gallery-virtualizer";

test("500 个 Shot 的列表首屏只返回可视行与两行预载范围", () => {
  const window = candidateGalleryVirtualWindow({
    shotCount: 500,
    view: "list",
    scrollTop: 0,
    viewportHeight: 300,
    rowHeight: 100,
    overscanRows: 2,
  });

  expect(window).toEqual({
    columns: 1,
    rowCount: 500,
    totalHeight: 50_000,
    startRowIndex: 0,
    endRowIndexExclusive: 5,
    rows: [
      {
        rowIndex: 0,
        offsetTop: 0,
        startShotIndex: 0,
        endShotIndexExclusive: 1,
      },
      {
        rowIndex: 1,
        offsetTop: 100,
        startShotIndex: 1,
        endShotIndexExclusive: 2,
      },
      {
        rowIndex: 2,
        offsetTop: 200,
        startShotIndex: 2,
        endShotIndexExclusive: 3,
      },
      {
        rowIndex: 3,
        offsetTop: 300,
        startShotIndex: 3,
        endShotIndexExclusive: 4,
      },
      {
        rowIndex: 4,
        offsetTop: 400,
        startShotIndex: 4,
        endShotIndexExclusive: 5,
      },
    ],
  });
});

test("500 个 Shot 的双列网格在中段返回正确 Shot 范围与绝对位置", () => {
  const window = candidateGalleryVirtualWindow({
    shotCount: 500,
    view: "grid",
    scrollTop: 10_000,
    viewportHeight: 300,
    rowHeight: 100,
    overscanRows: 2,
  });

  expect(window.columns).toBe(2);
  expect(window.rowCount).toBe(250);
  expect(window.totalHeight).toBe(25_000);
  expect(window.startRowIndex).toBe(98);
  expect(window.endRowIndexExclusive).toBe(105);
  expect(window.rows).toHaveLength(7);
  expect(window.rows[0]).toEqual({
    rowIndex: 98,
    offsetTop: 9_800,
    startShotIndex: 196,
    endShotIndexExclusive: 198,
  });
  expect(window.rows[6]).toEqual({
    rowIndex: 104,
    offsetTop: 10_400,
    startShotIndex: 208,
    endShotIndexExclusive: 210,
  });
});

test("500 个 Shot 的列表在越过末尾时稳定钳制到最后五行", () => {
  const window = candidateGalleryVirtualWindow({
    shotCount: 500,
    view: "list",
    scrollTop: 99_999,
    viewportHeight: 300,
    rowHeight: 100,
    overscanRows: 2,
  });

  expect(window.startRowIndex).toBe(495);
  expect(window.endRowIndexExclusive).toBe(500);
  expect(window.rows).toHaveLength(5);
  expect(window.rows[0]).toEqual({
    rowIndex: 495,
    offsetTop: 49_500,
    startShotIndex: 495,
    endShotIndexExclusive: 496,
  });
  expect(window.rows[4]).toEqual({
    rowIndex: 499,
    offsetTop: 49_900,
    startShotIndex: 499,
    endShotIndexExclusive: 500,
  });
});

test("viewport 尚未测量时不返回虚拟行", () => {
  const window = candidateGalleryVirtualWindow({
    shotCount: 500,
    view: "grid",
    scrollTop: 0,
    viewportHeight: 0,
    rowHeight: 100,
    overscanRows: 2,
  });

  expect(window.rowCount).toBe(250);
  expect(window.totalHeight).toBe(25_000);
  expect(window.startRowIndex).toBe(0);
  expect(window.endRowIndexExclusive).toBe(0);
  expect(window.rows).toEqual([]);
});
