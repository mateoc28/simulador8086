export class MouseState {
  installed = true;
  visible = false;
  x = 0;
  y = 0;
  minX = 0;
  maxX = 639;
  minY = 0;
  maxY = 199;
  /** Bit 0 = izquierdo (1), Bit 1 = derecho (2), Ambos = 3 */
  buttons = 0;
  readonly buttonCount = 2;

  reset(): void {
    this.visible = false;
    this.x = 0;
    this.y = 0;
    this.minX = 0;
    this.maxX = 639;
    this.minY = 0;
    this.maxY = 199;
    this.buttons = 0;
  }

  setPosition(x: number, y: number): void {
    const lowX = Math.min(this.minX, this.maxX);
    const highX = Math.max(this.minX, this.maxX);
    const lowY = Math.min(this.minY, this.maxY);
    const highY = Math.max(this.minY, this.maxY);
    this.x = Math.max(lowX, Math.min(highX, Math.round(x)));
    this.y = Math.max(lowY, Math.min(highY, Math.round(y)));
  }

  setHorizontalRange(minX: number, maxX: number): void {
    this.minX = Math.max(0, Math.min(639, minX));
    this.maxX = Math.max(0, Math.min(639, maxX));
    this.setPosition(this.x, this.y);
  }

  setVerticalRange(minY: number, maxY: number): void {
    this.minY = Math.max(0, Math.min(199, minY));
    this.maxY = Math.max(0, Math.min(199, maxY));
    this.setPosition(this.x, this.y);
  }

  setButtons(buttonsMask: number): void {
    this.buttons = buttonsMask & 0x03;
  }

  createSnapshot(): MouseSnapshot {
    return {
      installed: this.installed,
      visible: this.visible,
      x: this.x,
      y: this.y,
      minX: this.minX,
      maxX: this.maxX,
      minY: this.minY,
      maxY: this.maxY,
      buttons: this.buttons,
    };
  }

  restoreSnapshot(snap: MouseSnapshot): void {
    this.installed = snap.installed;
    this.visible = snap.visible;
    this.x = snap.x;
    this.y = snap.y;
    this.minX = snap.minX;
    this.maxX = snap.maxX;
    this.minY = snap.minY;
    this.maxY = snap.maxY;
    this.buttons = snap.buttons;
  }
}

export interface MouseSnapshot {
  readonly installed: boolean;
  readonly visible: boolean;
  readonly x: number;
  readonly y: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly buttons: number;
}
