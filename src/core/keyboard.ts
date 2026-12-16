export interface KeyPress {
  readonly ascii: number;
  readonly scanCode: number;
}

const CHAR_TO_SCANCODE: Record<string, number> = {
  '\r': 0x1c,
  '\n': 0x1c,
  '\b': 0x0e,
  '\t': 0x0f,
  '\x1b': 0x01,
  ' ': 0x39,
  '1': 0x02, '2': 0x03, '3': 0x04, '4': 0x05, '5': 0x06,
  '6': 0x07, '7': 0x08, '8': 0x09, '9': 0x0a, '0': 0x0b,
  a: 0x1e, b: 0x30, c: 0x2e, d: 0x20, e: 0x12, f: 0x21,
  g: 0x22, h: 0x23, i: 0x17, j: 0x24, k: 0x25, l: 0x26,
  m: 0x32, n: 0x31, o: 0x18, p: 0x19, q: 0x10, r: 0x13,
  s: 0x1f, t: 0x14, u: 0x16, v: 0x2f, w: 0x11, x: 0x2d,
  y: 0x15, z: 0x2c,
};

export function getScanCodeForChar(ch: string): number {
  if (!ch) return 0;
  const lower = ch[0].toLowerCase();
  return CHAR_TO_SCANCODE[lower] ?? 0x39;
}

export class KeyboardBuffer {
  private queue: KeyPress[] = [];

  pushKey(ascii: number, scanCode?: number): void {
    const ch = String.fromCharCode(ascii & 0xff);
    this.queue.push({
      ascii: ascii & 0xff,
      scanCode: (scanCode ?? getScanCodeForChar(ch)) & 0xff,
    });
  }

  pushChar(ch: string): void {
    if (!ch) return;
    const code = ch.charCodeAt(0) & 0xff;
    this.pushKey(code, getScanCodeForChar(ch[0]));
  }

  pushString(text: string): void {
    for (let i = 0; i < text.length; i++) {
      this.pushChar(text[i]);
    }
  }

  hasKey(): boolean {
    return this.queue.length > 0;
  }

  peek(): KeyPress | null {
    return this.queue.length > 0 ? this.queue[0] : null;
  }

  pop(): KeyPress | null {
    return this.queue.length > 0 ? this.queue.shift()! : null;
  }

  clear(): void {
    this.queue = [];
  }

  createSnapshot(): KeyPress[] {
    return this.queue.map((k) => ({ ...k }));
  }

  restoreSnapshot(entries: readonly KeyPress[]): void {
    this.queue = entries.map((k) => ({ ...k }));
  }
}
