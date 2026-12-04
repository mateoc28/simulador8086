export class MouseState {
  visible = false;
  x = 0;
  y = 0;
  /** Bit 0 = izquierdo (1), Bit 1 = derecho (2), Ambos = 3 */
  buttons = 0;
  readonly buttonCount = 2;

  reset(): void {
    this.visible = false;
    this.x = 0;
    this.y = 0;
    this.buttons = 0;
  }

  setPosition(x: number, y: number): void {
    this.x = Math.max(0, Math.min(639, Math.round(x)));
    this.y = Math.max(0, Math.min(199, Math.round(y)));
  }

  setButtons(buttonsMask: number): void {
    this.buttons = buttonsMask & 0x03;
  }
}
