import { getScanCodeForChar, KeyboardBuffer, KeyPress } from './keyboard';

export interface PendingInputState {
  readonly kind: 'char' | 'key' | 'line';
  readonly maxLength: number;
  readonly echo?: boolean;
  readonly bufferSeg?: number;
  readonly bufferOff?: number;
}

/**
 * Abstracción de Entrada/Salida para interrupciones del sistema (INT 21h / INT 10h / INT 16h).
 * Desacopla el núcleo 8086 de la interfaz React o consola de pruebas.
 */
export interface IoDevice {
  printChar(c: string): void;
  printString(text: string): void;
  printPrinterChar?(c: string): void;
  clearScreen?(): void;
  setCursor?(row: number, col: number): void;
  /** Devuelve un carácter si está disponible en cola, o null si debe esperar entrada del usuario. */
  tryReadChar(): string | null;
  /** Devuelve una tecla completa (ASCII + ScanCode) o null si la cola está vacía. */
  tryReadKey?(): KeyPress | null;
  peekKey?(): KeyPress | null;
  hasKey?(): boolean;
  clearInputBuffer?(): void;
  /** Devuelve una línea si está disponible en cola, o null si debe esperar entrada del usuario. */
  tryReadLine(maxLength: number): string | null;
  onProgramExit(exitCode: number): void;
}

/**
 * Implementación en memoria reutilizable para pruebas unitarias y consola web.
 */
export class BufferedIoDevice implements IoDevice {
  private output = '';
  private printerOutput = '';
  private readonly keyboard = new KeyboardBuffer();
  private lineQueue: string[] = [];
  private exited = false;
  private exitCode = 0;
  private cursorRow = 0;
  private cursorCol = 0;
  private videoMode = 0x03;

  printChar(c: string): void {
    const ch = c.length > 0 ? c[0] : '';
    if (ch === '\r') {
      this.cursorCol = 0;
      return;
    }
    if (ch === '\b') {
      if (this.output.length > 0) {
        this.output = this.output.slice(0, -1);
      }
      this.cursorCol = Math.max(0, this.cursorCol - 1);
      return;
    }
    this.output += ch;
    if (ch === '\n') {
      this.cursorRow++;
      this.cursorCol = 0;
    } else {
      this.cursorCol++;
      if (this.cursorCol >= 80) {
        this.cursorCol = 0;
        this.cursorRow++;
      }
    }
  }

  printString(text: string): void {
    for (let i = 0; i < text.length; i++) {
      this.printChar(text[i]);
    }
  }

  printPrinterChar(c: string): void {
    if (c.length > 0) {
      this.printerOutput += c[0];
    }
  }

  clearScreen(): void {
    this.output = '';
    this.cursorRow = 0;
    this.cursorCol = 0;
  }

  setCursor(row: number, col: number): void {
    this.cursorRow = row & 0xff;
    this.cursorCol = col & 0xff;
  }

  setVideoMode(mode: number): void {
    this.videoMode = mode & 0xff;
    this.clearScreen();
  }

  getVideoMode(): number {
    return this.videoMode;
  }

  getCursor(): { row: number; col: number } {
    return { row: this.cursorRow, col: this.cursorCol };
  }

  queueInputKey(ascii: number, scanCode?: number): void {
    this.keyboard.pushKey(ascii, scanCode);
  }

  queueInputChar(c: string): void {
    if (c.length > 0) {
      this.keyboard.pushChar(c[0]);
    }
  }

  queueInputLine(line: string): void {
    this.lineQueue.push(line);
  }

  hasKey(): boolean {
    return this.keyboard.hasKey() || this.lineQueue.length > 0;
  }

  peekKey(): KeyPress | null {
    const k = this.keyboard.peek();
    if (k) return k;
    if (this.lineQueue.length > 0) {
      const nextLine = this.lineQueue[0];
      const ch = nextLine.length > 0 ? nextLine[0] : '\r';
      return {
        ascii: ch.charCodeAt(0) & 0xff,
        scanCode: getScanCodeForChar(ch),
      };
    }
    return null;
  }

  tryReadKey(): KeyPress | null {
    const k = this.keyboard.pop();
    if (k) return k;
    if (this.lineQueue.length > 0) {
      const nextLine = this.lineQueue.shift()!;
      if (nextLine.length > 0) {
        const ch = nextLine[0];
        if (nextLine.length > 1) {
          this.lineQueue.unshift(nextLine.slice(1));
        }
        return {
          ascii: ch.charCodeAt(0) & 0xff,
          scanCode: getScanCodeForChar(ch),
        };
      }
      return { ascii: 0x0d, scanCode: 0x1c };
    }
    return null;
  }

  tryReadChar(): string | null {
    const key = this.tryReadKey();
    if (!key) return null;
    return String.fromCharCode(key.ascii);
  }

  tryReadLine(maxLength: number): string | null {
    if (this.lineQueue.length > 0) {
      const line = this.lineQueue.shift()!;
      return line.slice(0, Math.max(0, maxLength));
    }
    if (this.keyboard.hasKey()) {
      let acc = '';
      let foundEnter = false;
      while (this.keyboard.hasKey()) {
        const k = this.keyboard.peek()!;
        if (k.ascii === 0x0d || k.ascii === 0x0a) {
          this.keyboard.pop();
          foundEnter = true;
          break;
        }
        this.keyboard.pop();
        if (acc.length < maxLength) {
          acc += String.fromCharCode(k.ascii);
        }
      }
      if (foundEnter) {
        return acc;
      }
      // Restore buffered characters if Enter hasn't arrived yet
      this.keyboard.pushString(acc);
    }
    return null;
  }

  clearInputBuffer(): void {
    this.keyboard.clear();
    this.lineQueue = [];
  }

  getKeyboardBuffer(): KeyboardBuffer {
    return this.keyboard;
  }

  onProgramExit(exitCode: number): void {
    this.exited = true;
    this.exitCode = exitCode & 0xff;
  }

  getOutput(): string {
    return this.output;
  }

  getPrinterOutput(): string {
    return this.printerOutput;
  }

  isExited(): boolean {
    return this.exited;
  }

  getExitCode(): number {
    return this.exitCode;
  }

  reset(): void {
    this.output = '';
    this.printerOutput = '';
    this.keyboard.clear();
    this.lineQueue = [];
    this.exited = false;
    this.exitCode = 0;
    this.cursorRow = 0;
    this.cursorCol = 0;
    this.videoMode = 0x03;
  }

  createSnapshot(): BufferedIoSnapshot {
    return {
      output: this.output,
      printerOutput: this.printerOutput,
      keyboard: this.keyboard.createSnapshot(),
      lineQueue: [...this.lineQueue],
      exited: this.exited,
      exitCode: this.exitCode,
      cursorRow: this.cursorRow,
      cursorCol: this.cursorCol,
      videoMode: this.videoMode,
    };
  }

  restoreSnapshot(snap: BufferedIoSnapshot): void {
    this.output = snap.output;
    this.printerOutput = snap.printerOutput;
    this.keyboard.restoreSnapshot(snap.keyboard);
    this.lineQueue = [...snap.lineQueue];
    this.exited = snap.exited;
    this.exitCode = snap.exitCode;
    this.cursorRow = snap.cursorRow;
    this.cursorCol = snap.cursorCol;
    this.videoMode = snap.videoMode;
  }
}

export interface BufferedIoSnapshot {
  readonly output: string;
  readonly printerOutput: string;
  readonly keyboard: KeyPress[];
  readonly lineQueue: string[];
  readonly exited: boolean;
  readonly exitCode: number;
  readonly cursorRow: number;
  readonly cursorCol: number;
  readonly videoMode: number;
}
