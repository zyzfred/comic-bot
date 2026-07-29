export type CandidateGalleryView = "list" | "grid";

export interface CandidateGalleryVirtualWindowInput {
  shotCount: number;
  view: CandidateGalleryView;
  scrollTop: number;
  viewportHeight: number;
  rowHeight: number;
  overscanRows: number;
}

export interface CandidateGalleryVirtualRow {
  rowIndex: number;
  offsetTop: number;
  startShotIndex: number;
  endShotIndexExclusive: number;
}

export interface CandidateGalleryVirtualWindow {
  columns: 1 | 2;
  rowCount: number;
  totalHeight: number;
  startRowIndex: number;
  endRowIndexExclusive: number;
  rows: CandidateGalleryVirtualRow[];
}

export function candidateGalleryVirtualWindow(
  input: CandidateGalleryVirtualWindowInput,
): CandidateGalleryVirtualWindow {
  const columns: 1 | 2 = input.view === "list" ? 1 : 2;
  const rowCount = Math.ceil(input.shotCount / columns);
  const totalHeight = rowCount * input.rowHeight;
  if (input.viewportHeight === 0 || rowCount === 0) {
    return {
      columns,
      rowCount,
      totalHeight,
      startRowIndex: 0,
      endRowIndexExclusive: 0,
      rows: [],
    };
  }
  const scrollTop = Math.min(
    Math.max(0, input.scrollTop),
    Math.max(0, totalHeight - input.viewportHeight),
  );
  const startRowIndex = Math.max(
    0,
    Math.floor(scrollTop / input.rowHeight) - input.overscanRows,
  );
  const endRowIndexExclusive = Math.min(
    rowCount,
    Math.ceil((scrollTop + input.viewportHeight) / input.rowHeight) +
      input.overscanRows,
  );
  const rows = Array.from(
    { length: endRowIndexExclusive - startRowIndex },
    (_, offset): CandidateGalleryVirtualRow => {
      const rowIndex = startRowIndex + offset;
      return {
        rowIndex,
        offsetTop: rowIndex * input.rowHeight,
        startShotIndex: rowIndex * columns,
        endShotIndexExclusive: Math.min(
          input.shotCount,
          (rowIndex + 1) * columns,
        ),
      };
    },
  );
  return {
    columns,
    rowCount,
    totalHeight,
    startRowIndex,
    endRowIndexExclusive,
    rows,
  };
}
