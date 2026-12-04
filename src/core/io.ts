export interface PendingInputState {
  readonly kind: 'char' | 'line';
  readonly maxLength: number;
  readonly bufferSeg?: number;
  readonly bufferOff?: number;
}

/**
 * Abstracción de Entrada/Salida para interrupciones del sistema (INT 21h / INT 10h).
 * Desacopla el núcleo 8086 de la interfaz React o consola de pruebas.
 */
export interface IoDevice {
  printChar(c: string): void;
  printString(text: string): void;
  clearScreen?(): void;
  setCursor?(row: number, col: number): void;
  /** Devuelve un carácter si está disponible en cola, o null si debe esperar entrada del usuario. */
  tryReadChar(): string | null;
  /** Devuelve una línea si está disponible en cola, o null si debe esperar entrada del usuario. */
  tryReadLine(maxLength: number): string | null;
  onProgramExit(exitCode: number): void;
}

/**
 * Implementación en memoria reutilizable para pruebas unitarias y consola web.
 */
export class BufferedIoDevice implements IoDevice {
  private output = '';
  private charQueue: string[] = [];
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

  queueInputChar(c: string): void {
    if (c.length > 0) {
      this.charQueue.push(c[0]);
    }
  }

  queueInputLine(line: string): void {
    this.lineQueue.push(line);
  }

  tryReadChar(): string | null {
    if (this.charQueue.length > 0) {
      return this.charQueue.shift()!;
    }
    if (this.lineQueue.length > 0) {
      const nextLine = this.lineQueue.shift()!;
      if (nextLine.length > 0) {
        const ch = nextLine[0];
        if (nextLine.length > 1) {
          this.lineQueue.unshift(nextLine.slice(1));
        }
        return ch;
      }
      return '\r';
    }
    return null;
  }

  tryReadLine(maxLength: number): string | null {
    if (this.lineQueue.length > 0) {
      const line = this.lineQueue.shift()!;
      return line.slice(0, Math.max(0, maxLength));
    }
    return null;
  }

  onProgramExit(exitCode: number): void {
    this.exited = true;
    this.exitCode = exitCode & 0xff;
  }

  getOutput(): string {
    return this.output;
  }

  isExited(): boolean {
    return this.exited;
  }

  getExitCode(): number {
    return this.exitCode;
  }

  reset(): void {
    this.output = '';
    this.charQueue = [];
    this.lineQueue = [];
    this.exited = false;
    this.exitCode = 0;
    this.cursorRow = 0;
    this.cursorCol = 0;
    this.videoMode = 0x03;
  }
}
