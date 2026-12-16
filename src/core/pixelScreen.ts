import { clampByte } from './formatters';
import { IoPortDevice, IoPortRange } from './ports';
import { VGA_256_PALETTE } from './video';

export interface PixelCursorState {
  readonly x: number;
  readonly y: number;
  readonly visible: boolean;
}

export interface PixelScreenResolution {
  readonly width: number;
  readonly height: number;
  readonly label: string;
}

export const PIXEL_SCREEN_PRESETS: readonly PixelScreenResolution[] = [
  { width: 16, height: 16, label: '16×16' },
  { width: 32, height: 32, label: '32×32' },
  { width: 48, height: 32, label: '48×32' },
  { width: 64, height: 48, label: '64×48' },
];

export const PIXEL_PORTS = {
  X: 0x40,
  Y: 0x41,
  R: 0x42,
  G: 0x43,
  B: 0x44,
  CMD: 0x45,
  PALETTE_PLOT: 0x46,
  CURSOR_MOVE: 0x47,
  WIDTH: 0x48,
  HEIGHT: 0x49,
} as const;

export const PIXEL_CMD = {
  PLOT: 0x01,
  PLOT_ADVANCE: 0x02,
  FILL_RGB: 0x03,
  SHOW_CURSOR: 0x04,
  HIDE_CURSOR: 0x05,
  CLEAR_HOME: 0x06,
  SAMPLE_PIXEL: 0x07,
} as const;

export const PIXEL_MOVE = {
  UP: 0x00,
  DOWN: 0x01,
  LEFT: 0x02,
  RIGHT: 0x03,
  HOME: 0x04,
} as const;

export class PixelScreenDevice implements IoPortDevice {
  readonly id = 'pixel-screen';
  readonly name = 'Pantalla Gráfica RGB (40h–49h)';
  readonly ranges: readonly IoPortRange[] = [{ start: 0x40, end: 0x49 }];

  private width: number;
  private height: number;
  private pixels: Uint8Array;
  private cursorX = 0;
  private cursorY = 0;
  private cursorVisible = true;
  private colorR = 255;
  private colorG = 255;
  private colorB = 255;
  private lastPaletteIndex = 15;
  private hasDrawnPixels = false;
  private version = 0;

  constructor(width = 32, height = 32) {
    this.width = Math.max(8, Math.min(64, width));
    this.height = Math.max(8, Math.min(64, height));
    this.pixels = new Uint8Array(this.width * this.height * 3);
  }

  reset(keepDimensions = true): void {
    if (!keepDimensions) {
      this.width = 32;
      this.height = 32;
      this.pixels = new Uint8Array(this.width * this.height * 3);
    } else {
      this.pixels.fill(0);
    }
    this.cursorX = 0;
    this.cursorY = 0;
    this.cursorVisible = true;
    this.colorR = 255;
    this.colorG = 255;
    this.colorB = 255;
    this.lastPaletteIndex = 15;
    this.hasDrawnPixels = false;
    this.version++;
  }

  resize(nextWidth: number, nextHeight: number): void {
    const w = Math.max(8, Math.min(64, Math.round(nextWidth)));
    const h = Math.max(8, Math.min(64, Math.round(nextHeight)));
    if (w === this.width && h === this.height) return;

    const nextBuf = new Uint8Array(w * h * 3);
    const copyW = Math.min(w, this.width);
    const copyH = Math.min(h, this.height);
    for (let y = 0; y < copyH; y++) {
      for (let x = 0; x < copyW; x++) {
        const srcIdx = (y * this.width + x) * 3;
        const dstIdx = (y * w + x) * 3;
        nextBuf[dstIdx] = this.pixels[srcIdx];
        nextBuf[dstIdx + 1] = this.pixels[srcIdx + 1];
        nextBuf[dstIdx + 2] = this.pixels[srcIdx + 2];
      }
    }

    this.width = w;
    this.height = h;
    this.pixels = nextBuf;
    this.setCursor(this.cursorX, this.cursorY);
    this.version++;
  }

  getWidth(): number {
    return this.width;
  }

  getHeight(): number {
    return this.height;
  }

  getVersion(): number {
    return this.version;
  }

  hasActivity(): boolean {
    return this.hasDrawnPixels;
  }

  getCursor(): PixelCursorState {
    return {
      x: this.cursorX,
      y: this.cursorY,
      visible: this.cursorVisible,
    };
  }

  getCurrentRgb(): { r: number; g: number; b: number } {
    return { r: this.colorR, g: this.colorG, b: this.colorB };
  }

  getPixelBuffer(): Uint8Array {
    return this.pixels;
  }

  setCursor(x: number, y: number): void {
    this.cursorX = Math.max(0, Math.min(this.width - 1, Math.trunc(x)));
    this.cursorY = Math.max(0, Math.min(this.height - 1, Math.trunc(y)));
    this.version++;
  }

  moveCursor(dx: number, dy: number): void {
    this.setCursor(this.cursorX + dx, this.cursorY + dy);
  }

  setCursorVisible(visible: boolean): void {
    this.cursorVisible = visible;
    this.version++;
  }

  setCurrentRgb(r: number, g: number, b: number): void {
    this.colorR = clampByte(r);
    this.colorG = clampByte(g);
    this.colorB = clampByte(b);
  }

  setPixelRgb(x: number, y: number, r: number, g: number, b: number): void {
    if (x < 0 || x >= this.width || y < 0 || y >= this.height) return;
    const idx = (y * this.width + x) * 3;
    this.pixels[idx] = clampByte(r);
    this.pixels[idx + 1] = clampByte(g);
    this.pixels[idx + 2] = clampByte(b);
    this.hasDrawnPixels = true;
    this.version++;
  }

  getPixelRgb(x: number, y: number): { r: number; g: number; b: number } {
    if (x < 0 || x >= this.width || y < 0 || y >= this.height) {
      return { r: 0, g: 0, b: 0 };
    }
    const idx = (y * this.width + x) * 3;
    return {
      r: this.pixels[idx],
      g: this.pixels[idx + 1],
      b: this.pixels[idx + 2],
    };
  }

  fillRgb(r: number, g: number, b: number): void {
    const cr = clampByte(r);
    const cg = clampByte(g);
    const cb = clampByte(b);
    for (let i = 0; i < this.pixels.length; i += 3) {
      this.pixels[i] = cr;
      this.pixels[i + 1] = cg;
      this.pixels[i + 2] = cb;
    }
    this.hasDrawnPixels = cr !== 0 || cg !== 0 || cb !== 0;
    this.version++;
  }

  advanceCursor(): void {
    let nx = this.cursorX + 1;
    let ny = this.cursorY;
    if (nx >= this.width) {
      nx = 0;
      ny = (ny + 1) % this.height;
    }
    this.cursorX = nx;
    this.cursorY = ny;
    this.version++;
  }

  onPortRead(port: number, isWord: boolean): number {
    const p = port & 0xffff;
    if (isWord) {
      const lo = this.readRegisterByte(p);
      const hi = this.readRegisterByte((p + 1) & 0xffff);
      return ((hi << 8) | lo) & 0xffff;
    }
    return this.readRegisterByte(p);
  }

  onPortWrite(port: number, value: number, isWord: boolean): void {
    const p = port & 0xffff;
    if (isWord) {
      this.writeRegisterByte(p, value & 0xff);
      this.writeRegisterByte((p + 1) & 0xffff, (value >> 8) & 0xff);
      return;
    }
    this.writeRegisterByte(p, value & 0xff);
  }

  private readRegisterByte(port: number): number {
    switch (port) {
      case PIXEL_PORTS.X:
        return this.cursorX & 0xff;
      case PIXEL_PORTS.Y:
        return this.cursorY & 0xff;
      case PIXEL_PORTS.R:
        return this.colorR & 0xff;
      case PIXEL_PORTS.G:
        return this.colorG & 0xff;
      case PIXEL_PORTS.B:
        return this.colorB & 0xff;
      case PIXEL_PORTS.CMD:
        return (this.cursorVisible ? 0x01 : 0x00) | (this.hasDrawnPixels ? 0x02 : 0x00);
      case PIXEL_PORTS.PALETTE_PLOT:
        return this.lastPaletteIndex & 0xff;
      case PIXEL_PORTS.WIDTH:
        return this.width & 0xff;
      case PIXEL_PORTS.HEIGHT:
        return this.height & 0xff;
      default:
        return 0;
    }
  }

  private writeRegisterByte(port: number, val: number): void {
    const v = val & 0xff;
    switch (port) {
      case PIXEL_PORTS.X:
        this.setCursor(v, this.cursorY);
        break;
      case PIXEL_PORTS.Y:
        this.setCursor(this.cursorX, v);
        break;
      case PIXEL_PORTS.R:
        this.colorR = v;
        break;
      case PIXEL_PORTS.G:
        this.colorG = v;
        break;
      case PIXEL_PORTS.B:
        this.colorB = v;
        break;
      case PIXEL_PORTS.CMD:
        this.executeCommand(v);
        break;
      case PIXEL_PORTS.PALETTE_PLOT: {
        this.lastPaletteIndex = v;
        const [pr, pg, pb] = VGA_256_PALETTE[v] ?? [255, 255, 255];
        this.colorR = pr;
        this.colorG = pg;
        this.colorB = pb;
        this.setPixelRgb(this.cursorX, this.cursorY, pr, pg, pb);
        break;
      }
      case PIXEL_PORTS.CURSOR_MOVE:
        if (v === PIXEL_MOVE.UP) this.moveCursor(0, -1);
        else if (v === PIXEL_MOVE.DOWN) this.moveCursor(0, 1);
        else if (v === PIXEL_MOVE.LEFT) this.moveCursor(-1, 0);
        else if (v === PIXEL_MOVE.RIGHT) this.moveCursor(1, 0);
        else if (v === PIXEL_MOVE.HOME) this.setCursor(0, 0);
        break;
      case PIXEL_PORTS.WIDTH:
        if (v >= 8 && v <= 64) this.resize(v, this.height);
        break;
      case PIXEL_PORTS.HEIGHT:
        if (v >= 8 && v <= 64) this.resize(this.width, v);
        break;
      default:
        break;
    }
  }

  private executeCommand(cmd: number): void {
    switch (cmd) {
      case PIXEL_CMD.PLOT:
        this.setPixelRgb(this.cursorX, this.cursorY, this.colorR, this.colorG, this.colorB);
        break;
      case PIXEL_CMD.PLOT_ADVANCE:
        this.setPixelRgb(this.cursorX, this.cursorY, this.colorR, this.colorG, this.colorB);
        this.advanceCursor();
        break;
      case PIXEL_CMD.FILL_RGB:
        this.fillRgb(this.colorR, this.colorG, this.colorB);
        break;
      case PIXEL_CMD.SHOW_CURSOR:
        this.setCursorVisible(true);
        break;
      case PIXEL_CMD.HIDE_CURSOR:
        this.setCursorVisible(false);
        break;
      case PIXEL_CMD.CLEAR_HOME:
        this.fillRgb(0, 0, 0);
        this.setCursor(0, 0);
        this.hasDrawnPixels = false;
        break;
      case PIXEL_CMD.SAMPLE_PIXEL: {
        const sampled = this.getPixelRgb(this.cursorX, this.cursorY);
        this.colorR = sampled.r;
        this.colorG = sampled.g;
        this.colorB = sampled.b;
        break;
      }
      default:
        break;
    }
  }

  createSnapshot(): PixelScreenSnapshot {
    return {
      width: this.width,
      height: this.height,
      pixels: new Uint8Array(this.pixels),
      cursorX: this.cursorX,
      cursorY: this.cursorY,
      cursorVisible: this.cursorVisible,
      colorR: this.colorR,
      colorG: this.colorG,
      colorB: this.colorB,
      lastPaletteIndex: this.lastPaletteIndex,
      hasDrawnPixels: this.hasDrawnPixels,
      version: this.version,
    };
  }

  restoreSnapshot(snap: PixelScreenSnapshot): void {
    this.width = snap.width;
    this.height = snap.height;
    this.pixels = new Uint8Array(snap.pixels);
    this.cursorX = snap.cursorX;
    this.cursorY = snap.cursorY;
    this.cursorVisible = snap.cursorVisible;
    this.colorR = snap.colorR;
    this.colorG = snap.colorG;
    this.colorB = snap.colorB;
    this.lastPaletteIndex = snap.lastPaletteIndex;
    this.hasDrawnPixels = snap.hasDrawnPixels;
    this.version = snap.version + 1;
  }
}

export interface PixelScreenSnapshot {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
  readonly cursorX: number;
  readonly cursorY: number;
  readonly cursorVisible: boolean;
  readonly colorR: number;
  readonly colorG: number;
  readonly colorB: number;
  readonly lastPaletteIndex: number;
  readonly hasDrawnPixels: boolean;
  readonly version: number;
}
