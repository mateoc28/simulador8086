export type VideoMode = 0x00 | 0x01 | 0x03 | 0x13;

export interface TextCell {
  char: number;
  attr: number;
}

export interface CursorPosition {
  row: number;
  col: number;
}

/** Paleta estándar CGA/EGA de 16 colores (0h..Fh). */
export const EGA_16_PALETTE: readonly string[] = [
  '#000000', // 0: Black
  '#0000AA', // 1: Blue
  '#00AA00', // 2: Green
  '#00AAAA', // 3: Cyan
  '#AA0000', // 4: Red
  '#AA00AA', // 5: Magenta
  '#AA5500', // 6: Brown
  '#AAAAAA', // 7: Light Gray
  '#555555', // 8: Dark Gray
  '#5555FF', // 9: Light Blue
  '#55FF55', // A: Light Green
  '#55FFFF', // B: Light Cyan
  '#FF5555', // C: Light Red
  '#FF55FF', // D: Light Magenta
  '#FFFF55', // E: Yellow
  '#FFFFFF', // F: White
];

/** Construye la paleta VGA de 256 colores para modo 13h (320x200). */
export const VGA_256_PALETTE: readonly [number, number, number][] = (() => {
  const pal: [number, number, number][] = [];
  // 0..15: EGA 16 colors
  for (const hex of EGA_16_PALETTE) {
    pal.push([
      Number.parseInt(hex.slice(1, 3), 16),
      Number.parseInt(hex.slice(3, 5), 16),
      Number.parseInt(hex.slice(5, 7), 16),
    ]);
  }
  // 16..31: Grayscale ramp
  for (let i = 0; i < 16; i++) {
    const v = Math.round((i * 255) / 15);
    pal.push([v, v, v]);
  }
  // 32..247: 6x6x6 RGB color cube
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        pal.push([Math.round((r * 255) / 5), Math.round((g * 255) / 5), Math.round((b * 255) / 5)]);
      }
    }
  }
  // 248..255: Black padding
  while (pal.length < 256) {
    pal.push([0, 0, 0]);
  }
  return pal;
})();

export class VideoController {
  mode: VideoMode = 0x03;
  cols = 80;
  rows = 25;
  activePage = 0;
  cursorStart = 6;
  cursorEnd = 7;
  cursorHidden = false;
  blinkEnabled = true;
  usesScreenAddressing = false;
  hasTextOutput = false;

  private pages: TextCell[][][] = [];
  private cursors: CursorPosition[] = [];
  readonly graphicsBuffer = new Uint8Array(320 * 200);

  constructor() {
    this.reset();
  }

  reset(): void {
    this.setMode(0x03);
    this.blinkEnabled = true;
    this.cursorStart = 6;
    this.cursorEnd = 7;
    this.cursorHidden = false;
    this.usesScreenAddressing = false;
    this.hasTextOutput = false;
  }

  markScreenAddressing(): void {
    this.usesScreenAddressing = true;
  }

  setMode(modeNum: number): void {
    const m = (modeNum & 0x7f) as VideoMode;
    if (m === 0x00 || m === 0x01) {
      this.mode = m;
      this.cols = 40;
      this.rows = 25;
    } else if (m === 0x13) {
      this.mode = 0x13;
      this.cols = 40;
      this.rows = 25;
    } else {
      this.mode = 0x03;
      this.cols = 80;
      this.rows = 25;
    }

    this.activePage = 0;
    const pageCount = this.mode === 0x13 ? 1 : 8;
    this.pages = [];
    this.cursors = [];

    for (let p = 0; p < pageCount; p++) {
      const grid: TextCell[][] = [];
      for (let r = 0; r < this.rows; r++) {
        const row: TextCell[] = [];
        for (let c = 0; c < this.cols; c++) {
          row.push({ char: 0x20, attr: 0x07 });
        }
        grid.push(row);
      }
      this.pages.push(grid);
      this.cursors.push({ row: 0, col: 0 });
    }
    this.graphicsBuffer.fill(0);
  }

  private clampPage(page: number): number {
    const maxPage = this.pages.length - 1;
    if (page < 0 || page > maxPage) return this.activePage;
    return page;
  }

  getCursor(page = this.activePage): CursorPosition {
    const p = this.clampPage(page);
    return { ...this.cursors[p] };
  }

  setCursor(row: number, col: number, page = this.activePage): void {
    const p = this.clampPage(page);
    this.cursors[p] = {
      row: Math.max(0, Math.min(this.rows - 1, row)),
      col: Math.max(0, Math.min(this.cols - 1, col)),
    };
  }

  setActivePage(page: number): void {
    if (page >= 0 && page < this.pages.length) {
      this.activePage = page;
    }
  }

  setCursorShape(ch: number, cl: number): void {
    this.cursorHidden = (ch & 0x20) !== 0;
    this.cursorStart = ch & 0x1f;
    this.cursorEnd = cl & 0x1f;
  }

  getCell(row: number, col: number, page = this.activePage): TextCell {
    const p = this.clampPage(page);
    const r = Math.max(0, Math.min(this.rows - 1, row));
    const c = Math.max(0, Math.min(this.cols - 1, col));
    return this.pages[p][r][c];
  }

  getPageGrid(page = this.activePage): readonly (readonly TextCell[])[] {
    const p = this.clampPage(page);
    return this.pages[p];
  }

  writeCharAtCursor(charCode: number, attr: number | null, count: number, page = this.activePage): void {
    const p = this.clampPage(page);
    const cur = this.cursors[p];
    let r = cur.row;
    let c = cur.col;
    const n = Math.min(count & 0xffff, this.rows * this.cols);

    for (let i = 0; i < n; i++) {
      const cell = this.pages[p][r][c];
      cell.char = charCode & 0xff;
      if (attr !== null) {
        cell.attr = attr & 0xff;
      }
      c++;
      if (c >= this.cols) {
        c = 0;
        r++;
        if (r >= this.rows) break;
      }
    }
  }

  teletypeChar(charCode: number, page = this.activePage, attr?: number): void {
    const p = this.clampPage(page);
    const cur = this.cursors[p];
    const ch = charCode & 0xff;

    if (ch === 0x0d) {
      cur.col = 0;
      return;
    }
    if (ch === 0x0a) {
      cur.row++;
      if (cur.row >= this.rows) {
        this.scrollUp(1, 0x07, 0, 0, this.rows - 1, this.cols - 1, p);
        cur.row = this.rows - 1;
      }
      return;
    }
    if (ch === 0x08) {
      if (cur.col > 0) {
        cur.col--;
        this.pages[p][cur.row][cur.col].char = 0x20;
      }
      return;
    }
    if (ch === 0x09) {
      const nextTab = Math.min(this.cols - 1, ((cur.col >> 3) + 1) << 3);
      cur.col = nextTab;
      return;
    }

    const cell = this.pages[p][cur.row][cur.col];
    cell.char = ch;
    if (attr !== undefined) {
      cell.attr = attr & 0xff;
    }

    cur.col++;
    if (cur.col >= this.cols) {
      cur.col = 0;
      cur.row++;
      if (cur.row >= this.rows) {
        this.scrollUp(1, 0x07, 0, 0, this.rows - 1, this.cols - 1, p);
        cur.row = this.rows - 1;
      }
    }
  }

  scrollUp(
    lines: number,
    attr: number,
    topRow: number,
    leftCol: number,
    bottomRow: number,
    rightCol: number,
    page = this.activePage,
  ): void {
    const p = this.clampPage(page);
    const r0 = Math.max(0, Math.min(this.rows - 1, topRow));
    const r1 = Math.max(r0, Math.min(this.rows - 1, bottomRow));
    const c0 = Math.max(0, Math.min(this.cols - 1, leftCol));
    const c1 = Math.max(c0, Math.min(this.cols - 1, rightCol));
    const count = lines === 0 ? r1 - r0 + 1 : Math.min(lines, r1 - r0 + 1);

    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        if (r + count <= r1) {
          this.pages[p][r][c] = { ...this.pages[p][r + count][c] };
        } else {
          this.pages[p][r][c] = { char: 0x20, attr: attr & 0xff };
        }
      }
    }
  }

  scrollDown(
    lines: number,
    attr: number,
    topRow: number,
    leftCol: number,
    bottomRow: number,
    rightCol: number,
    page = this.activePage,
  ): void {
    const p = this.clampPage(page);
    const r0 = Math.max(0, Math.min(this.rows - 1, topRow));
    const r1 = Math.max(r0, Math.min(this.rows - 1, bottomRow));
    const c0 = Math.max(0, Math.min(this.cols - 1, leftCol));
    const c1 = Math.max(c0, Math.min(this.cols - 1, rightCol));
    const count = lines === 0 ? r1 - r0 + 1 : Math.min(lines, r1 - r0 + 1);

    for (let r = r1; r >= r0; r--) {
      for (let c = c0; c <= c1; c++) {
        if (r - count >= r0) {
          this.pages[p][r][c] = { ...this.pages[p][r - count][c] };
        } else {
          this.pages[p][r][c] = { char: 0x20, attr: attr & 0xff };
        }
      }
    }
  }

  putPixel(x: number, y: number, color: number): void {
    if (x >= 0 && x < 320 && y >= 0 && y < 200) {
      this.graphicsBuffer[y * 320 + x] = color & 0xff;
    }
  }

  getPixel(x: number, y: number): number {
    if (x >= 0 && x < 320 && y >= 0 && y < 200) {
      return this.graphicsBuffer[y * 320 + x] & 0xff;
    }
    return 0;
  }

  createSnapshot(): VideoSnapshot {
    return {
      mode: this.mode,
      cols: this.cols,
      rows: this.rows,
      activePage: this.activePage,
      cursorStart: this.cursorStart,
      cursorEnd: this.cursorEnd,
      cursorHidden: this.cursorHidden,
      blinkEnabled: this.blinkEnabled,
      usesScreenAddressing: this.usesScreenAddressing,
      hasTextOutput: this.hasTextOutput,
      pages: this.pages.map((grid) => grid.map((row) => row.map((cell) => ({ ...cell })))),
      cursors: this.cursors.map((c) => ({ ...c })),
      graphicsBuffer: new Uint8Array(this.graphicsBuffer),
    };
  }

  restoreSnapshot(snap: VideoSnapshot): void {
    this.mode = snap.mode;
    this.cols = snap.cols;
    this.rows = snap.rows;
    this.activePage = snap.activePage;
    this.cursorStart = snap.cursorStart;
    this.cursorEnd = snap.cursorEnd;
    this.cursorHidden = snap.cursorHidden;
    this.blinkEnabled = snap.blinkEnabled;
    this.usesScreenAddressing = snap.usesScreenAddressing;
    this.hasTextOutput = snap.hasTextOutput;
    this.pages = snap.pages.map((grid) => grid.map((row) => row.map((cell) => ({ ...cell }))));
    this.cursors = snap.cursors.map((c) => ({ ...c }));
    this.graphicsBuffer.set(snap.graphicsBuffer);
  }
}

export interface VideoSnapshot {
  readonly mode: VideoMode;
  readonly cols: number;
  readonly rows: number;
  readonly activePage: number;
  readonly cursorStart: number;
  readonly cursorEnd: number;
  readonly cursorHidden: boolean;
  readonly blinkEnabled: boolean;
  readonly usesScreenAddressing: boolean;
  readonly hasTextOutput: boolean;
  readonly pages: TextCell[][][];
  readonly cursors: CursorPosition[];
  readonly graphicsBuffer: Uint8Array;
}
