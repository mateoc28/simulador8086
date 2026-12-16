import { AssembledProgram } from './assembler';
import { DevicesSnapshot, VirtualDevicesController } from './devices';
import { FlagName, Flags, FlagsSnapshot } from './flags';
import { hex8, hex16, toSigned8, toSigned16 } from './formatters';
import { BufferedIoDevice, BufferedIoSnapshot, IoDevice, PendingInputState } from './io';
import { getScanCodeForChar } from './keyboard';
import { Memory, MemorySnapshot } from './memory';
import { REG16, regFromCode, segFromCode } from './modrm';
import { MouseSnapshot, MouseState } from './mouse';
import { RegisterName } from './register';
import { Registers, RegistersSnapshot } from './registers';
import { DOS_ERR, VirtualFileSystem } from './vfs';
import { VideoController, VideoSnapshot } from './video';

export interface CpuExecutionSnapshot {
  readonly registers: RegistersSnapshot;
  readonly flags: FlagsSnapshot;
  readonly memory: MemorySnapshot;
  readonly video: VideoSnapshot;
  readonly mouse: MouseSnapshot;
  readonly devices: DevicesSnapshot;
  readonly io: BufferedIoSnapshot | null;
  readonly halted: boolean;
  readonly haltReason: string;
  readonly lastInstructionIp: number;
  readonly executedInstructions: number;
  readonly pendingInput: PendingInputState | null;
  readonly pendingDelayMs: number;
  readonly rebootRequested: boolean;
}

export interface ModRmTarget {
  readonly regField: number;
  readonly isRegister: boolean;
  readonly register: RegisterName | null;
  readonly segment: RegisterName | null;
  readonly offset: number;
}

const FLOPPY_BYTES = 80 * 2 * 18 * 512; // 1.44 MB
const TICKS_PER_SECOND = 18.20648148;
const TICKS_PER_DAY = 0x1800b0;

export class Cpu8086 {
  static readonly DEFAULT_MAX_STEPS = 100_000;

  private readonly registers = new Registers();
  private readonly flags = new Flags();
  private readonly memory = new Memory();
  private readonly video = new VideoController();
  private readonly mouse = new MouseState();
  private readonly vfs = new VirtualFileSystem();
  private readonly devices = new VirtualDevicesController();
  private readonly breakpoints = new Set<number>();
  private readonly floppyImages: Array<Uint8Array | null> = [null, null, null, null];

  private ioDevice: IoDevice;
  private halted = false;
  private haltReason = '';
  private lastInstructionIp = 0x0100;
  private executedInstructions = 0;
  private pendingInput: PendingInputState | null = null;
  private pendingDelayMs = 0;
  private rebootRequested = false;
  private lastTickDay = new Date().toDateString();
  private midnightOverflow = 0;

  constructor(ioDevice?: IoDevice) {
    this.ioDevice = ioDevice ?? new BufferedIoDevice();
    this.reset();
  }

  reset(): void {
    this.registers.reset();
    this.flags.reset();
    this.memory.reset();
    this.video.reset();
    this.mouse.reset();
    this.vfs.closeAllHandles();
    this.devices.reset();
    this.initSystemMemoryTables(0x0700, true);
    this.halted = false;
    this.haltReason = '';
    this.lastInstructionIp = this.registers.get('IP', false);
    this.executedInstructions = 0;
    this.pendingInput = null;
    this.pendingDelayMs = 0;
    this.rebootRequested = false;
  }

  resetExecutionState(startIp: number): void {
    this.registers.reset({ ip: startIp });
    this.registers.snapshotBeforeStep();
    this.flags.reset();
    this.memory.clearLastWrite();
    this.memory.clearProgramWrites();
    this.memory.setRecordProgramWrites(true);
    this.video.reset();
    this.mouse.reset();
    this.vfs.closeAllHandles();
    this.devices.reset();
    this.halted = false;
    this.haltReason = '';
    this.lastInstructionIp = startIp & 0xffff;
    this.executedInstructions = 0;
    this.pendingInput = null;
    this.pendingDelayMs = 0;
    this.rebootRequested = false;
  }

  loadProgram(program: AssembledProgram): void {
    this.memory.reset();
    this.video.reset();
    this.mouse.reset();
    this.vfs.closeAllHandles();
    this.devices.reset();
    this.devices.applyDeclaredPeripherals(program.declaredPeripherals);

    const pspSegment =
      program.programType === 'COM'
        ? program.codeSegment
        : Math.max(0, program.codeSegment - 0x10);

    this.initSystemMemoryTables(pspSegment, program.programType === 'COM');

    this.memory.loadBytes(program.codeSegment, program.orgOffset, program.machineCode);
    if (program.programType === 'EXE' && program.dataCode.length > 0) {
      this.memory.loadBytes(program.dataSegment, 0x0000, program.dataCode);
    }

    const dsInit =
      program.programType === 'EXE'
        ? program.usesAtData
          ? 0x06f0
          : program.dataSegment
        : program.codeSegment;

    const spInit = program.programType === 'COM' ? 0xfffe : program.initialSp;
    if (program.programType === 'COM') {
      // MS-DOS .COM: empuja 0000h en SS:FFFEh para que un RET final salte a PSP:0000h (INT 20h)
      this.memory.writeWord(program.stackSegment, spInit, 0x0000);
    }

    this.registers.reset({
      cs: program.codeSegment,
      ds: dsInit,
      es: dsInit,
      ss: program.stackSegment,
      ip: program.initialIp,
      sp: spInit,
    });
    this.registers.snapshotBeforeStep();
    this.flags.reset();
    this.memory.clearLastWrite();
    this.memory.clearProgramWrites();
    this.memory.setRecordProgramWrites(true);
    this.halted = false;
    this.haltReason = '';
    this.lastInstructionIp = program.initialIp & 0xffff;
    this.executedInstructions = 0;
    this.pendingInput = null;
    this.pendingDelayMs = 0;
    this.rebootRequested = false;
  }

  private initSystemMemoryTables(pspSegment: number, setupComPsp: boolean): void {
    // Tabla de Vectores de Interrupción (0000h:0000h..03FFh)
    for (let intVec = 0; intVec < 256; intVec++) {
      this.memory.writeWord(0x0000, intVec * 4, intVec * 4);
      this.memory.writeWord(0x0000, intVec * 4 + 2, 0xf000);
    }

    // BIOS Data Area (0040h:0000h)
    this.memory.writeWord(0x0040, 0x0010, 0x4021); // Equipment list: 1 floppy, color 80x25, 1 LPT
    this.memory.writeWord(0x0040, 0x0013, 640); // Base memory: 640 KB
    this.memory.writeByte(0x0040, 0x0049, 0x03); // Video mode 03h
    this.memory.writeWord(0x0040, 0x004a, 80); // Columns

    // PSP (Program Segment Prefix) 256 bytes (0000h..00FFh)
    if (setupComPsp) {
      this.memory.writeByte(pspSegment, 0x0000, 0xcd); // INT 20h
      this.memory.writeByte(pspSegment, 0x0001, 0x20);
      this.memory.writeWord(pspSegment, 0x0002, 0x9fff); // Top of memory segment
      this.memory.writeWord(pspSegment, 0x002c, 0x06e0); // Environment segment
      this.memory.writeByte(pspSegment, 0x0050, 0xcd); // INT 21h
      this.memory.writeByte(pspSegment, 0x0051, 0x21);
      this.memory.writeByte(pspSegment, 0x0052, 0xcb); // RETF
      this.memory.writeByte(pspSegment, 0x0080, 0x00); // Command tail length
      this.memory.writeByte(pspSegment, 0x0081, 0x0d); // CR
    }
  }

  getRegisters(): Registers {
    return this.registers;
  }

  getFlags(): Flags {
    return this.flags;
  }

  getMemory(): Memory {
    return this.memory;
  }

  getVideo(): VideoController {
    return this.video;
  }

  getMouse(): MouseState {
    return this.mouse;
  }

  getVfs(): VirtualFileSystem {
    return this.vfs;
  }

  getDevices(): VirtualDevicesController {
    return this.devices;
  }

  getIoDevice(): IoDevice {
    return this.ioDevice;
  }

  setIoDevice(ioDevice: IoDevice): void {
    this.ioDevice = ioDevice;
  }

  isHalted(): boolean {
    return this.halted;
  }

  getHaltReason(): string {
    return this.haltReason;
  }

  getLastInstructionIp(): number {
    return this.lastInstructionIp;
  }

  getExecutedInstructions(): number {
    return this.executedInstructions;
  }

  getPendingInput(): PendingInputState | null {
    return this.pendingInput;
  }

  consumePendingDelayMs(): number {
    const d = this.pendingDelayMs;
    this.pendingDelayMs = 0;
    return d;
  }

  isRebootRequested(): boolean {
    return this.rebootRequested;
  }

  consumeRebootRequest(): boolean {
    const r = this.rebootRequested;
    this.rebootRequested = false;
    return r;
  }

  addBreakpoint(ipOffset: number): void {
    this.breakpoints.add(ipOffset & 0xffff);
  }

  removeBreakpoint(ipOffset: number): void {
    this.breakpoints.delete(ipOffset & 0xffff);
  }

  clearBreakpoints(): void {
    this.breakpoints.clear();
  }

  setBreakpoints(offsets: Iterable<number>): void {
    this.breakpoints.clear();
    for (const off of offsets) {
      this.breakpoints.add(off & 0xffff);
    }
  }

  getBreakpoints(): ReadonlySet<number> {
    return this.breakpoints;
  }

  provideInputChar(ch: string, scanCode?: number): void {
    if (!this.pendingInput) return;
    if (this.pendingInput.kind === 'char') {
      const code = ch.length > 0 ? ch.charCodeAt(0) & 0xff : 0;
      this.registers.set('AL', code);
      if (this.pendingInput.echo !== false && code !== 0) {
        this.emitStdoutChar(code);
      }
      this.pendingInput = null;
      this.executedInstructions++;
      return;
    }
    if (this.pendingInput.kind === 'key') {
      const code = ch.length > 0 ? ch.charCodeAt(0) & 0xff : 0;
      const sc = (scanCode ?? getScanCodeForChar(ch)) & 0xff;
      this.registers.set('AL', code);
      this.registers.set('AH', sc);
      this.pendingInput = null;
      this.executedInstructions++;
    }
  }

  provideInputLine(line: string): void {
    if (!this.pendingInput || this.pendingInput.kind !== 'line') return;
    const {
      maxLength,
      bufferSeg = this.registers.get('DS', false),
      bufferOff = this.registers.get('DX', false),
    } = this.pendingInput;
    const trimmed = line.slice(0, Math.max(0, maxLength));
    this.memory.writeByte(bufferSeg, (bufferOff + 1) & 0xffff, trimmed.length);
    for (let i = 0; i < trimmed.length; i++) {
      this.memory.writeByte(bufferSeg, (bufferOff + 2 + i) & 0xffff, trimmed.charCodeAt(i) & 0xff);
    }
    const maxLenByte = this.memory.readByte(bufferSeg, bufferOff);
    if (maxLenByte > 0) {
      this.memory.writeByte(bufferSeg, (bufferOff + 2 + trimmed.length) & 0xffff, 0x0d);
    }
    this.emitStdoutString(`${trimmed}\r\n`);
    this.pendingInput = null;
    this.executedInstructions++;
  }

  run(maxSteps = Cpu8086.DEFAULT_MAX_STEPS): number {
    let steps = 0;
    while (!this.halted && !this.pendingInput && steps < maxSteps) {
      if (steps > 0 && this.breakpoints.has(this.registers.get('IP', false))) {
        break;
      }
      this.step();
      steps++;
    }
    return steps;
  }

  step(): void {
    if (this.halted || this.pendingInput) {
      return;
    }

    this.registers.snapshotBeforeStep();
    this.flags.snapshotBeforeStep();
    this.memory.clearLastWrite();
    this.registers.setReadTracking(false);

    this.lastInstructionIp = this.registers.get('IP', false);

    let segmentOverride: RegisterName | null = null;
    let repMode: 'NONE' | 'REPZ' | 'REPNZ' = 'NONE';
    let opcode = this.fetchByte();

    // Prefijos de segmento y REP/REPNE
    while (
      opcode === 0x26 ||
      opcode === 0x2e ||
      opcode === 0x36 ||
      opcode === 0x3e ||
      opcode === 0xf2 ||
      opcode === 0xf3
    ) {
      if (opcode === 0x26) segmentOverride = 'ES';
      else if (opcode === 0x2e) segmentOverride = 'CS';
      else if (opcode === 0x36) segmentOverride = 'SS';
      else if (opcode === 0x3e) segmentOverride = 'DS';
      else if (opcode === 0xf2) repMode = 'REPNZ';
      else if (opcode === 0xf3) repMode = 'REPZ';
      opcode = this.fetchByte();
    }

    this.registers.setReadTracking(true);
    this.executeOpcode(opcode, segmentOverride, repMode);
    this.registers.setReadTracking(false);

    if (!this.pendingInput) {
      this.executedInstructions++;
    }
  }

  private executeOpcode(
    opcode: number,
    segOverride: RegisterName | null,
    repMode: 'NONE' | 'REPZ' | 'REPNZ',
  ): void {
    // 0x00..0x3F: ALU estándar (ADD=0, OR=1, ADC=2, SBB=3, AND=4, SUB=5, XOR=6, CMP=7)
    if ((opcode & 0xc0) === 0x00 && (opcode & 0x07) < 6) {
      const aluOp = (opcode >> 3) & 0x07;
      const mode = opcode & 0x07;
      if (mode <= 3) {
        const is16 = (mode & 0x01) !== 0;
        const regIsDest = (mode & 0x02) !== 0;
        const target = this.decodeModRm(is16, segOverride);
        const reg = regFromCode(target.regField, is16);
        if (regIsDest) {
          const dst = this.registers.get(reg);
          const src = this.readTarget(target, is16);
          const res = this.applyAlu(aluOp, dst, src, is16);
          if (aluOp !== 7) this.registers.set(reg, res);
        } else {
          const dst = this.readTarget(target, is16);
          const src = this.registers.get(reg);
          const res = this.applyAlu(aluOp, dst, src, is16);
          if (aluOp !== 7) this.writeTarget(target, res, is16);
        }
        return;
      } else {
        const is16 = mode === 5;
        const acc: RegisterName = is16 ? 'AX' : 'AL';
        const imm = is16 ? this.fetchWord() : this.fetchByte();
        const res = this.applyAlu(aluOp, this.registers.get(acc), imm, is16);
        if (aluOp !== 7) this.registers.set(acc, res);
        return;
      }
    }

    // 0x40..0x47: INC r16 | 0x48..0x4F: DEC r16
    if (opcode >= 0x40 && opcode <= 0x4f) {
      const reg = REG16[opcode & 0x07];
      const isInc = opcode < 0x48;
      const val = this.registers.get(reg);
      const res = this.performIncDec(val, isInc, true);
      this.registers.set(reg, res);
      return;
    }

    // 0x50..0x57: PUSH r16 | 0x58..0x5F: POP r16
    if (opcode >= 0x50 && opcode <= 0x57) {
      this.push16(this.registers.get(REG16[opcode & 0x07]));
      return;
    }
    if (opcode >= 0x58 && opcode <= 0x5f) {
      this.registers.set(REG16[opcode & 0x07], this.pop16());
      return;
    }

    // 0x70..0x7F: Jcc rel8
    if (opcode >= 0x70 && opcode <= 0x7f) {
      const rel = toSigned8(this.fetchByte());
      if (this.evaluateCondition(opcode & 0x0f)) {
        this.registers.set('IP', (this.registers.get('IP', false) + rel) & 0xffff);
      }
      return;
    }

    // 0x80..0x83: Grupo ALU inmediato
    if (opcode >= 0x80 && opcode <= 0x83) {
      const is16 = opcode !== 0x80 && opcode !== 0x82;
      const target = this.decodeModRm(is16, segOverride);
      const imm =
        opcode === 0x81
          ? this.fetchWord()
          : opcode === 0x83
            ? toSigned8(this.fetchByte()) & 0xffff
            : this.fetchByte();
      const dst = this.readTarget(target, is16);
      const res = this.applyAlu(target.regField, dst, imm, is16);
      if (target.regField !== 7) {
        this.writeTarget(target, res, is16);
      }
      return;
    }

    // 0xB0..0xBF: MOV reg, imm
    if (opcode >= 0xb0 && opcode <= 0xbf) {
      const is16 = opcode >= 0xb8;
      const reg = regFromCode(opcode & 0x07, is16);
      this.registers.set(reg, is16 ? this.fetchWord() : this.fetchByte());
      return;
    }

    // Instrucciones de cadena (0xA4..0xA7, 0xAA..0xAF) con soporte REP
    if ((opcode >= 0xa4 && opcode <= 0xa7) || (opcode >= 0xaa && opcode <= 0xaf)) {
      this.executeStringOp(opcode, segOverride, repMode);
      return;
    }

    switch (opcode) {
      case 0x06:
        this.push16(this.registers.get('ES'));
        break;
      case 0x07:
        this.registers.set('ES', this.pop16());
        break;
      case 0x0e:
        this.push16(this.registers.get('CS'));
        break;
      case 0x16:
        this.push16(this.registers.get('SS'));
        break;
      case 0x17:
        this.registers.set('SS', this.pop16());
        break;
      case 0x1e:
        this.push16(this.registers.get('DS'));
        break;
      case 0x1f:
        this.registers.set('DS', this.pop16());
        break;

      // DAA / DAS / AAA / AAS
      case 0x27:
        this.executeDaaDas(false);
        break;
      case 0x2f:
        this.executeDaaDas(true);
        break;
      case 0x37:
        this.executeAaaAas(false);
        break;
      case 0x3f:
        this.executeAaaAas(true);
        break;

      // TEST r/m, reg
      case 0x84:
      case 0x85: {
        const is16 = opcode === 0x85;
        const target = this.decodeModRm(is16, segOverride);
        const reg = regFromCode(target.regField, is16);
        const res = this.readTarget(target, is16) & this.registers.get(reg);
        this.flags.updateLogic(res, is16);
        break;
      }

      // XCHG r/m, reg
      case 0x86:
      case 0x87: {
        const is16 = opcode === 0x87;
        const target = this.decodeModRm(is16, segOverride);
        const reg = regFromCode(target.regField, is16);
        const a = this.readTarget(target, is16);
        const b = this.registers.get(reg);
        this.writeTarget(target, b, is16);
        this.registers.set(reg, a);
        break;
      }

      // MOV r/m <-> reg
      case 0x88:
      case 0x89: {
        const is16 = opcode === 0x89;
        const target = this.decodeModRm(is16, segOverride);
        const reg = regFromCode(target.regField, is16);
        this.writeTarget(target, this.registers.get(reg), is16);
        break;
      }
      case 0x8a:
      case 0x8b: {
        const is16 = opcode === 0x8b;
        const target = this.decodeModRm(is16, segOverride);
        const reg = regFromCode(target.regField, is16);
        this.registers.set(reg, this.readTarget(target, is16));
        break;
      }

      // MOV r/m16, segreg | MOV segreg, r/m16
      case 0x8c: {
        const target = this.decodeModRm(true, segOverride);
        const seg = segFromCode(target.regField);
        this.writeTarget(target, this.registers.get(seg), true);
        break;
      }
      case 0x8e: {
        const target = this.decodeModRm(true, segOverride);
        const seg = segFromCode(target.regField);
        this.registers.set(seg, this.readTarget(target, true));
        break;
      }

      // LEA reg16, mem
      case 0x8d: {
        const target = this.decodeModRm(true, segOverride);
        if (target.isRegister) {
          this.haltWithError('LEA requiere un operando de memoria válido');
          return;
        }
        const reg = regFromCode(target.regField, true);
        this.registers.set(reg, target.offset);
        break;
      }

      // POP r/m16
      case 0x8f: {
        const target = this.decodeModRm(true, segOverride);
        this.writeTarget(target, this.pop16(), true);
        break;
      }

      // NOP y XCHG AX, r16
      case 0x90:
        break;
      case 0x91:
      case 0x92:
      case 0x93:
      case 0x94:
      case 0x95:
      case 0x96:
      case 0x97: {
        const other = REG16[opcode & 0x07];
        const ax = this.registers.get('AX');
        this.registers.set('AX', this.registers.get(other));
        this.registers.set(other, ax);
        break;
      }

      // CBW / CWD
      case 0x98: {
        const al = this.registers.get('AL');
        this.registers.set('AH', (al & 0x80) !== 0 ? 0xff : 0x00);
        break;
      }
      case 0x99: {
        const ax = this.registers.get('AX');
        this.registers.set('DX', (ax & 0x8000) !== 0 ? 0xffff : 0x0000);
        break;
      }

      // CALL FAR ptr16:16 (0x9A) | PUSHF / POPF / SAHF / LAHF
      case 0x9a: {
        const off = this.fetchWord();
        const seg = this.fetchWord();
        this.push16(this.registers.get('CS', false));
        this.push16(this.registers.get('IP', false));
        this.registers.set('CS', seg);
        this.registers.set('IP', off);
        break;
      }
      case 0x9c:
        this.push16(this.flags.getValue());
        break;
      case 0x9d:
        this.flags.setValue(this.pop16());
        break;
      case 0x9e: {
        const ah = this.registers.get('AH');
        this.flags.set('SF', (ah & 0x80) !== 0);
        this.flags.set('ZF', (ah & 0x40) !== 0);
        this.flags.set('AF', (ah & 0x10) !== 0);
        this.flags.set('PF', (ah & 0x04) !== 0);
        this.flags.set('CF', (ah & 0x01) !== 0);
        break;
      }
      case 0x9f:
        this.registers.set('AH', this.flags.getValue() & 0xff);
        break;

      // MOV AL/AX, [moffs16] y MOV [moffs16], AL/AX
      case 0xa0:
      case 0xa1: {
        const is16 = opcode === 0xa1;
        const off = this.fetchWord();
        const seg = this.registers.get(segOverride ?? 'DS');
        const val = is16 ? this.memory.readWord(seg, off) : this.memory.readByte(seg, off);
        this.registers.set(is16 ? 'AX' : 'AL', val);
        break;
      }
      case 0xa2:
      case 0xa3: {
        const is16 = opcode === 0xa3;
        const off = this.fetchWord();
        const seg = this.registers.get(segOverride ?? 'DS');
        const val = this.registers.get(is16 ? 'AX' : 'AL');
        if (is16) this.writeMemoryWord(seg, off, val);
        else this.writeMemoryByte(seg, off, val);
        break;
      }

      // TEST AL/AX, imm
      case 0xa8:
      case 0xa9: {
        const is16 = opcode === 0xa9;
        const imm = is16 ? this.fetchWord() : this.fetchByte();
        const val = this.registers.get(is16 ? 'AX' : 'AL');
        this.flags.updateLogic(val & imm, is16);
        break;
      }

      // Rotaciones/Desplazamientos con imm8
      case 0xc0:
      case 0xc1: {
        const is16 = opcode === 0xc1;
        const target = this.decodeModRm(is16, segOverride);
        const count = this.fetchByte() & 0x1f;
        this.executeShift(target, target.regField, count, is16);
        break;
      }

      // RET / RET imm16 / RETF / IRET
      case 0xc2: {
        const popBytes = this.fetchWord();
        this.registers.set('IP', this.pop16());
        this.registers.add('SP', popBytes);
        break;
      }
      case 0xc3:
        this.registers.set('IP', this.pop16());
        break;
      case 0xcb:
        this.registers.set('IP', this.pop16());
        this.registers.set('CS', this.pop16());
        break;
      case 0xcf:
        this.registers.set('IP', this.pop16());
        this.registers.set('CS', this.pop16());
        this.flags.setValue(this.pop16());
        break;

      // LES (0xC4) / LDS (0xC5)
      case 0xc4:
      case 0xc5: {
        const target = this.decodeModRm(true, segOverride);
        if (target.isRegister || !target.segment) {
          this.haltWithError(`${opcode === 0xc4 ? 'LES' : 'LDS'} requiere un operando de memoria válido`);
          return;
        }
        const segReg: RegisterName = opcode === 0xc4 ? 'ES' : 'DS';
        const dstReg = regFromCode(target.regField, true);
        const memSegVal = this.registers.get(target.segment);
        const offVal = this.memory.readWord(memSegVal, target.offset);
        const segVal = this.memory.readWord(memSegVal, (target.offset + 2) & 0xffff);
        this.registers.set(dstReg, offVal);
        this.registers.set(segReg, segVal);
        break;
      }

      // MOV r/m, imm
      case 0xc6:
      case 0xc7: {
        const is16 = opcode === 0xc7;
        const target = this.decodeModRm(is16, segOverride);
        const imm = is16 ? this.fetchWord() : this.fetchByte();
        this.writeTarget(target, imm, is16);
        break;
      }

      // INT 3 | INT imm8 | INTO
      case 0xcc:
        this.handleInterrupt(0x03);
        break;
      case 0xcd:
        this.handleInterrupt(this.fetchByte());
        break;
      case 0xce:
        if (this.flags.get('OF')) {
          this.handleInterrupt(0x04);
        }
        break;

      // Desplazamientos por 1 o por CL (D0..D3)
      case 0xd0:
      case 0xd1:
      case 0xd2:
      case 0xd3: {
        const is16 = (opcode & 0x01) !== 0;
        const byCl = (opcode & 0x02) !== 0;
        const target = this.decodeModRm(is16, segOverride);
        const count = byCl ? this.registers.get('CL') & 0x1f : 1;
        this.executeShift(target, target.regField, count, is16);
        break;
      }

      // AAM / AAD / XLAT
      case 0xd4: {
        const base = this.fetchByte() || 10;
        const al = this.registers.get('AL');
        const ah = Math.floor(al / base) & 0xff;
        const rem = al % base;
        this.registers.set('AH', ah);
        this.registers.set('AL', rem);
        this.flags.updateSzp(rem, false);
        break;
      }
      case 0xd5: {
        const base = this.fetchByte() || 10;
        const al = this.registers.get('AL');
        const ah = this.registers.get('AH');
        const res = (al + ah * base) & 0xff;
        this.registers.set('AL', res);
        this.registers.set('AH', 0);
        this.flags.updateSzp(res, false);
        break;
      }
      case 0xd7: {
        const seg = this.registers.get(segOverride ?? 'DS');
        const off = (this.registers.get('BX') + this.registers.get('AL')) & 0xffff;
        this.registers.set('AL', this.memory.readByte(seg, off));
        break;
      }

      // LOOPNE / LOOPE / LOOP / JCXZ
      case 0xe0:
      case 0xe1:
      case 0xe2: {
        const rel = toSigned8(this.fetchByte());
        const cx = (this.registers.get('CX') - 1) & 0xffff;
        this.registers.set('CX', cx);
        const cond =
          opcode === 0xe0
            ? cx !== 0 && !this.flags.get('ZF')
            : opcode === 0xe1
              ? cx !== 0 && this.flags.get('ZF')
              : cx !== 0;
        if (cond) {
          this.registers.set('IP', (this.registers.get('IP', false) + rel) & 0xffff);
        }
        break;
      }
      case 0xe3: {
        const rel = toSigned8(this.fetchByte());
        if (this.registers.get('CX') === 0) {
          this.registers.set('IP', (this.registers.get('IP', false) + rel) & 0xffff);
        }
        break;
      }

      // IN / OUT imm8 (E4..E7)
      case 0xe4: {
        const port = this.fetchByte();
        this.registers.set('AL', this.devices.readPort8(port, this.getPortContext()));
        break;
      }
      case 0xe5: {
        const port = this.fetchByte();
        this.registers.set('AX', this.devices.readPort16(port, this.getPortContext()));
        break;
      }
      case 0xe6: {
        const port = this.fetchByte();
        this.devices.writePort8(port, this.registers.get('AL'), this.getPortContext());
        break;
      }
      case 0xe7: {
        const port = this.fetchByte();
        this.devices.writePort16(port, this.registers.get('AX'), this.getPortContext());
        break;
      }

      // CALL rel16 | JMP rel16 | JMP FAR ptr16:16 | JMP rel8
      case 0xe8: {
        const rel = toSigned16(this.fetchWord());
        this.push16(this.registers.get('IP', false));
        this.registers.set('IP', (this.registers.get('IP', false) + rel) & 0xffff);
        break;
      }
      case 0xe9: {
        const rel = toSigned16(this.fetchWord());
        this.registers.set('IP', (this.registers.get('IP', false) + rel) & 0xffff);
        break;
      }
      case 0xea: {
        const off = this.fetchWord();
        const seg = this.fetchWord();
        this.registers.set('CS', seg);
        this.registers.set('IP', off);
        break;
      }
      case 0xeb: {
        const rel = toSigned8(this.fetchByte());
        this.registers.set('IP', (this.registers.get('IP', false) + rel) & 0xffff);
        break;
      }

      // IN / OUT DX (EC..EF)
      case 0xec: {
        const port = this.registers.get('DX');
        this.registers.set('AL', this.devices.readPort8(port, this.getPortContext()));
        break;
      }
      case 0xed: {
        const port = this.registers.get('DX');
        this.registers.set('AX', this.devices.readPort16(port, this.getPortContext()));
        break;
      }
      case 0xee: {
        const port = this.registers.get('DX');
        this.devices.writePort8(port, this.registers.get('AL'), this.getPortContext());
        break;
      }
      case 0xef: {
        const port = this.registers.get('DX');
        this.devices.writePort16(port, this.registers.get('AX'), this.getPortContext());
        break;
      }

      // HLT y banderas
      case 0xf4:
        this.halted = true;
        this.haltReason = 'HLT ejecutado';
        this.ioDevice.onProgramExit(0);
        break;
      case 0xf5:
        this.flags.set('CF', !this.flags.get('CF'));
        break;
      case 0xf8:
        this.flags.set('CF', false);
        break;
      case 0xf9:
        this.flags.set('CF', true);
        break;
      case 0xfa:
        this.flags.set('IF', false);
        break;
      case 0xfb:
        this.flags.set('IF', true);
        break;
      case 0xfc:
        this.flags.set('DF', false);
        break;
      case 0xfd:
        this.flags.set('DF', true);
        break;

      // Grupo F6 / F7
      case 0xf6:
      case 0xf7:
        this.executeGroupF6F7(opcode === 0xf7, segOverride);
        break;

      // Grupo FE / FF
      case 0xfe:
      case 0xff:
        this.executeGroupFeFf(opcode === 0xff, segOverride);
        break;

      default:
        this.haltWithError(
          `Opcode no implementado o inválido: 0x${opcode.toString(16).toUpperCase().padStart(2, '0')} en CS:${this.lastInstructionIp.toString(16).toUpperCase().padStart(4, '0')}`,
        );
    }
  }

  private executeDaaDas(isSub: boolean): void {
    let al = this.registers.get('AL');
    const oldCf = this.flags.get('CF');
    const oldAf = this.flags.get('AF');
    let cf = false;
    let af = false;

    if ((al & 0x0f) > 9 || oldAf) {
      al = isSub ? al - 6 : al + 6;
      cf = oldCf || (isSub ? al < 0 : al > 0xff);
      al &= 0xff;
      af = true;
    }
    if ((this.registers.get('AL') > 0x99) || oldCf) {
      al = (isSub ? al - 0x60 : al + 0x60) & 0xff;
      cf = true;
    }
    this.registers.set('AL', al);
    this.flags.set('CF', cf);
    this.flags.set('AF', af);
    this.flags.updateSzp(al, false);
  }

  private executeAaaAas(isSub: boolean): void {
    let al = this.registers.get('AL');
    let ah = this.registers.get('AH');
    if ((al & 0x0f) > 9 || this.flags.get('AF')) {
      al = (isSub ? al - 6 : al + 6) & 0x0f;
      ah = (isSub ? ah - 1 : ah + 1) & 0xff;
      this.flags.set('AF', true);
      this.flags.set('CF', true);
    } else {
      al &= 0x0f;
      this.flags.set('AF', false);
      this.flags.set('CF', false);
    }
    this.registers.set('AL', al);
    this.registers.set('AH', ah);
  }

  private executeStringOp(
    opcode: number,
    segOverride: RegisterName | null,
    repMode: 'NONE' | 'REPZ' | 'REPNZ',
  ): void {
    const isWord = (opcode & 0x01) !== 0;
    const stepSize = (isWord ? 2 : 1) * (this.flags.get('DF') ? -1 : 1);
    const srcSeg = segOverride ?? 'DS';
    const isCompareOrScan = opcode === 0xa6 || opcode === 0xa7 || opcode === 0xae || opcode === 0xaf;

    const runOnce = (): void => {
      const si = this.registers.get('SI');
      const di = this.registers.get('DI');
      const dsVal = this.registers.get(srcSeg);
      const esVal = this.registers.get('ES');

      if (opcode === 0xa4 || opcode === 0xa5) {
        // MOVSB / MOVSW
        const val = isWord ? this.memory.readWord(dsVal, si) : this.memory.readByte(dsVal, si);
        if (isWord) this.writeMemoryWord(esVal, di, val);
        else this.writeMemoryByte(esVal, di, val);
        this.registers.set('SI', (si + stepSize) & 0xffff);
        this.registers.set('DI', (di + stepSize) & 0xffff);
      } else if (opcode === 0xac || opcode === 0xad) {
        // LODSB / LODSW
        const val = isWord ? this.memory.readWord(dsVal, si) : this.memory.readByte(dsVal, si);
        this.registers.set(isWord ? 'AX' : 'AL', val);
        this.registers.set('SI', (si + stepSize) & 0xffff);
      } else if (opcode === 0xaa || opcode === 0xab) {
        // STOSB / STOSW
        const val = this.registers.get(isWord ? 'AX' : 'AL');
        if (isWord) this.writeMemoryWord(esVal, di, val);
        else this.writeMemoryByte(esVal, di, val);
        this.registers.set('DI', (di + stepSize) & 0xffff);
      } else if (opcode === 0xa6 || opcode === 0xa7) {
        // CMPSB / CMPSW
        const v1 = isWord ? this.memory.readWord(dsVal, si) : this.memory.readByte(dsVal, si);
        const v2 = isWord ? this.memory.readWord(esVal, di) : this.memory.readByte(esVal, di);
        this.flags.updateSub(v1, v2, 0, isWord);
        this.registers.set('SI', (si + stepSize) & 0xffff);
        this.registers.set('DI', (di + stepSize) & 0xffff);
      } else if (opcode === 0xae || opcode === 0xaf) {
        // SCASB / SCASW
        const acc = this.registers.get(isWord ? 'AX' : 'AL');
        const v2 = isWord ? this.memory.readWord(esVal, di) : this.memory.readByte(esVal, di);
        this.flags.updateSub(acc, v2, 0, isWord);
        this.registers.set('DI', (di + stepSize) & 0xffff);
      }
    };

    if (repMode === 'NONE') {
      runOnce();
      return;
    }

    let cx = this.registers.get('CX');
    let guard = 0;
    while (cx !== 0 && guard < 65536) {
      runOnce();
      cx = (cx - 1) & 0xffff;
      this.registers.set('CX', cx);
      guard++;
      if (isCompareOrScan) {
        if (repMode === 'REPZ' && !this.flags.get('ZF')) break;
        if (repMode === 'REPNZ' && this.flags.get('ZF')) break;
      }
    }
  }

  private executeGroupF6F7(is16: boolean, segOverride: RegisterName | null): void {
    const target = this.decodeModRm(is16, segOverride);
    const op = target.regField;
    switch (op) {
      case 0:
      case 1: {
        const imm = is16 ? this.fetchWord() : this.fetchByte();
        this.flags.updateLogic(this.readTarget(target, is16) & imm, is16);
        break;
      }
      case 2: {
        const mask = is16 ? 0xffff : 0xff;
        this.writeTarget(target, ~this.readTarget(target, is16) & mask, is16);
        break;
      }
      case 3: {
        const val = this.readTarget(target, is16);
        const res = this.applyAlu(5, 0, val, is16);
        this.flags.set('CF', val !== 0);
        this.writeTarget(target, res, is16);
        break;
      }
      case 4:
        this.executeMul(this.readTarget(target, is16), is16, false);
        break;
      case 5:
        this.executeMul(this.readTarget(target, is16), is16, true);
        break;
      case 6:
        this.executeDiv(this.readTarget(target, is16), is16, false);
        break;
      case 7:
        this.executeDiv(this.readTarget(target, is16), is16, true);
        break;
      default:
        this.haltWithError(`Sub-opcode F6/F7 inválido: ${op}`);
    }
  }

  private executeGroupFeFf(is16: boolean, segOverride: RegisterName | null): void {
    const target = this.decodeModRm(is16, segOverride);
    const op = target.regField;
    switch (op) {
      case 0:
        this.writeTarget(target, this.performIncDec(this.readTarget(target, is16), true, is16), is16);
        break;
      case 1:
        this.writeTarget(target, this.performIncDec(this.readTarget(target, is16), false, is16), is16);
        break;
      case 2: {
        const dest = this.readTarget(target, true);
        this.push16(this.registers.get('IP', false));
        this.registers.set('IP', dest);
        break;
      }
      case 3: {
        if (target.isRegister || !target.segment) {
          this.haltWithError('CALL FAR indirecto requiere un puntero de 32 bits en memoria (DWORD)');
          return;
        }
        const memSegVal = this.registers.get(target.segment);
        const off = this.memory.readWord(memSegVal, target.offset);
        const seg = this.memory.readWord(memSegVal, (target.offset + 2) & 0xffff);
        this.push16(this.registers.get('CS', false));
        this.push16(this.registers.get('IP', false));
        this.registers.set('CS', seg);
        this.registers.set('IP', off);
        break;
      }
      case 4:
        this.registers.set('IP', this.readTarget(target, true));
        break;
      case 5: {
        if (target.isRegister || !target.segment) {
          this.haltWithError('JMP FAR indirecto requiere un puntero de 32 bits en memoria (DWORD)');
          return;
        }
        const memSegVal = this.registers.get(target.segment);
        const off = this.memory.readWord(memSegVal, target.offset);
        const seg = this.memory.readWord(memSegVal, (target.offset + 2) & 0xffff);
        this.registers.set('CS', seg);
        this.registers.set('IP', off);
        break;
      }
      case 6:
        this.push16(this.readTarget(target, true));
        break;
      default:
        this.haltWithError(`Sub-opcode FE/FF no soportado: ${op}`);
    }
  }

  private executeMul(src: number, is16: boolean, signed: boolean): void {
    if (!is16) {
      const al = this.registers.get('AL');
      const res = signed ? toSigned8(al) * toSigned8(src) : al * (src & 0xff);
      this.registers.set('AX', res & 0xffff);
      const overflow = signed ? res !== toSigned8(res) : (res & 0xff00) !== 0;
      this.flags.set('CF', overflow);
      this.flags.set('OF', overflow);
    } else {
      const ax = this.registers.get('AX');
      if (!signed) {
        const res = ax * (src & 0xffff);
        const low = res & 0xffff;
        const high = Math.floor(res / 0x10000) & 0xffff;
        this.registers.set('AX', low);
        this.registers.set('DX', high);
        const overflow = high !== 0;
        this.flags.set('CF', overflow);
        this.flags.set('OF', overflow);
      } else {
        const res = toSigned16(ax) * toSigned16(src);
        this.registers.set('AX', res & 0xffff);
        this.registers.set('DX', (res >> 16) & 0xffff);
        const overflow = res < -32768 || res > 32767;
        this.flags.set('CF', overflow);
        this.flags.set('OF', overflow);
      }
    }
  }

  private executeDiv(divisor: number, is16: boolean, signed: boolean): void {
    const divVal = is16 ? divisor & 0xffff : divisor & 0xff;
    if (divVal === 0) {
      if (!this.tryDispatchInstalledVector(0x00)) {
        this.haltWithError('Error de división por cero (INT 00h)');
      }
      return;
    }

    if (!is16) {
      const ax = this.registers.get('AX');
      if (!signed) {
        const q = Math.floor(ax / divVal);
        const r = ax % divVal;
        if (q > 0xff) {
          if (!this.tryDispatchInstalledVector(0x00)) {
            this.haltWithError('Desbordamiento en DIV (cociente > 255)');
          }
          return;
        }
        this.registers.set('AL', q);
        this.registers.set('AH', r);
      } else {
        const dividend = toSigned16(ax);
        const d = toSigned8(divVal);
        const q = Math.trunc(dividend / d);
        const r = dividend % d;
        if (q < -128 || q > 127) {
          if (!this.tryDispatchInstalledVector(0x00)) {
            this.haltWithError('Desbordamiento en IDIV de 8 bits');
          }
          return;
        }
        this.registers.set('AL', q & 0xff);
        this.registers.set('AH', r & 0xff);
      }
    } else {
      const dx = this.registers.get('DX');
      const ax = this.registers.get('AX');
      if (!signed) {
        const dividend = dx * 0x10000 + ax;
        const q = Math.floor(dividend / divVal);
        const r = dividend % divVal;
        if (q > 0xffff) {
          if (!this.tryDispatchInstalledVector(0x00)) {
            this.haltWithError('Desbordamiento en DIV de 16 bits (cociente > 65535)');
          }
          return;
        }
        this.registers.set('AX', q & 0xffff);
        this.registers.set('DX', r & 0xffff);
      } else {
        const signedDiv = (dx << 16) | ax;
        const d = toSigned16(divVal);
        const q = Math.trunc(signedDiv / d);
        const r = signedDiv % d;
        if (q < -32768 || q > 32767) {
          if (!this.tryDispatchInstalledVector(0x00)) {
            this.haltWithError('Desbordamiento en IDIV de 16 bits');
          }
          return;
        }
        this.registers.set('AX', q & 0xffff);
        this.registers.set('DX', r & 0xffff);
      }
    }
  }

  private executeShift(target: ModRmTarget, op: number, count: number, is16: boolean): void {
    if (count === 0) return;
    const mask = is16 ? 0xffff : 0xff;
    const signBit = is16 ? 0x8000 : 0x80;
    const initialVal = this.readTarget(target, is16) & mask;
    let val = initialVal;
    let cf = this.flags.get('CF');

    for (let i = 0; i < count; i++) {
      switch (op) {
        case 0: {
          cf = (val & signBit) !== 0;
          val = ((val << 1) | (cf ? 1 : 0)) & mask;
          break;
        }
        case 1: {
          cf = (val & 1) !== 0;
          val = ((val >>> 1) | (cf ? signBit : 0)) & mask;
          break;
        }
        case 2: {
          const newCf = (val & signBit) !== 0;
          val = ((val << 1) | (cf ? 1 : 0)) & mask;
          cf = newCf;
          break;
        }
        case 3: {
          const newCf = (val & 1) !== 0;
          val = ((val >>> 1) | (cf ? signBit : 0)) & mask;
          cf = newCf;
          break;
        }
        case 4:
        case 6: {
          cf = (val & signBit) !== 0;
          val = (val << 1) & mask;
          break;
        }
        case 5: {
          cf = (val & 1) !== 0;
          val = (val >>> 1) & mask;
          break;
        }
        case 7: {
          cf = (val & 1) !== 0;
          const sign = val & signBit;
          val = ((val >>> 1) | sign) & mask;
          break;
        }
        default:
          break;
      }
    }

    this.flags.set('CF', cf);
    if (op >= 4) {
      this.flags.updateSzp(val, is16);
    }
    if (count === 1) {
      let of = false;
      if (op === 0 || op === 2 || op === 4 || op === 6) {
        of = ((val & signBit) !== 0) !== cf;
      } else if (op === 5) {
        of = (initialVal & signBit) !== 0;
      } else if (op === 1 || op === 3) {
        of = ((val & signBit) !== 0) !== ((val & (signBit >>> 1)) !== 0);
      }
      this.flags.set('OF', of);
    }
    this.writeTarget(target, val, is16);
  }

  private applyAlu(aluOp: number, dst: number, src: number, is16: boolean): number {
    const mask = is16 ? 0xffff : 0xff;
    const carry = this.flags.get('CF') ? 1 : 0;
    switch (aluOp) {
      case 0:
        this.flags.updateAdd(dst, src, 0, is16);
        return (dst + src) & mask;
      case 1: {
        const r = (dst | src) & mask;
        this.flags.updateLogic(r, is16);
        return r;
      }
      case 2:
        this.flags.updateAdd(dst, src, carry, is16);
        return (dst + src + carry) & mask;
      case 3:
        this.flags.updateSub(dst, src, carry, is16);
        return (dst - src - carry) & mask;
      case 4: {
        const r = (dst & src) & mask;
        this.flags.updateLogic(r, is16);
        return r;
      }
      case 5:
      case 7:
        this.flags.updateSub(dst, src, 0, is16);
        return (dst - src) & mask;
      case 6: {
        const r = (dst ^ src) & mask;
        this.flags.updateLogic(r, is16);
        return r;
      }
      default:
        return dst & mask;
    }
  }

  private performIncDec(val: number, isInc: boolean, is16: boolean): number {
    const savedCf = this.flags.get('CF');
    const res = isInc ? this.applyAlu(0, val, 1, is16) : this.applyAlu(5, val, 1, is16);
    this.flags.set('CF', savedCf, false);
    return res;
  }

  private evaluateCondition(condCode: number): boolean {
    const of = this.flags.get('OF');
    const cf = this.flags.get('CF');
    const zf = this.flags.get('ZF');
    const sf = this.flags.get('SF');
    const pf = this.flags.get('PF');

    switch (condCode) {
      case 0x0:
        return of;
      case 0x1:
        return !of;
      case 0x2:
        return cf;
      case 0x3:
        return !cf;
      case 0x4:
        return zf;
      case 0x5:
        return !zf;
      case 0x6:
        return cf || zf;
      case 0x7:
        return !cf && !zf;
      case 0x8:
        return sf;
      case 0x9:
        return !sf;
      case 0xa:
        return pf;
      case 0xb:
        return !pf;
      case 0xc:
        return sf !== of;
      case 0xd:
        return sf === of;
      case 0xe:
        return zf || sf !== of;
      case 0xf:
        return !zf && sf === of;
      default:
        return false;
    }
  }

  private getPortContext() {
    return {
      cs: this.registers.get('CS', false),
      ip: this.lastInstructionIp,
      origin: 'CPU' as const,
    };
  }

  private tryDispatchInstalledVector(intNumber: number): boolean {
    const vecNum = intNumber & 0xff;
    const ivtOff = this.memory.readWord(0x0000, vecNum * 4);
    const ivtSeg = this.memory.readWord(0x0000, vecNum * 4 + 2);
    if (ivtSeg !== 0xf000 || ivtOff !== vecNum * 4) {
      this.push16(this.flags.getValue());
      this.push16(this.registers.get('CS', false));
      this.push16(this.registers.get('IP', false));
      this.flags.set('IF', false);
      this.flags.set('TF', false);
      this.registers.set('CS', ivtSeg);
      this.registers.set('IP', ivtOff);
      return true;
    }
    return false;
  }

  private handleInterrupt(intNumber: number): void {
    const vecNum = intNumber & 0xff;
    // Si el usuario instaló un vector personalizado via INT 21h AH=25h, transferimos el control allí
    if (this.tryDispatchInstalledVector(vecNum)) {
      return;
    }

    switch (vecNum) {
      case 0x00:
        this.haltWithError('Error de división por cero / desbordamiento (INT 00h)');
        return;
      case 0x03:
        this.haltWithError(`INT 03h (Punto de interrupción en CS:${hex16(this.lastInstructionIp)})`);
        return;
      case 0x04:
        // INT 04h (INTO): en MS-DOS por defecto es un IRET si no se instaló manejador
        return;
      case 0x10:
        this.handleBiosVideoInt10h();
        return;
      case 0x11:
        this.registers.set('AX', this.memory.readWord(0x0040, 0x0010));
        return;
      case 0x12:
        this.registers.set('AX', this.memory.readWord(0x0040, 0x0013));
        return;
      case 0x13:
        this.handleBiosDiskInt13h();
        return;
      case 0x15:
        this.handleBiosSystemInt15h();
        return;
      case 0x16:
        this.handleBiosKeyboardInt16h();
        return;
      case 0x19:
        this.halted = true;
        this.rebootRequested = true;
        this.haltReason = 'INT 19h (Reinicio del sistema)';
        this.ioDevice.onProgramExit(0);
        return;
      case 0x1a:
        this.handleBiosClockInt1Ah();
        return;
      case 0x20:
        this.halted = true;
        this.haltReason = 'INT 20h (Fin de programa .COM)';
        this.ioDevice.onProgramExit(0);
        return;
      case 0x21:
        this.handleDosInt21h();
        return;
      case 0x33:
        this.handleMouseInt33h();
        return;
      default:
        this.haltWithError(
          `Interrupción INT ${hex8(vecNum)}h no soportada aún`,
        );
    }
  }

  private handleDosInt21h(): void {
    const ah = this.registers.get('AH');
    this.executeDosInt21hFunction(ah);
  }

  private executeDosInt21hFunction(ah: number): void {
    switch (ah) {
      case 0x01: {
        // Leer carácter con eco
        const key = this.tryPopKeyFromDevice();
        if (!key) {
          this.pendingInput = { kind: 'char', echo: true, maxLength: 1 };
          return;
        }
        this.registers.set('AL', key.ascii);
        if (key.ascii !== 0) {
          this.emitStdoutChar(key.ascii);
        }
        break;
      }

      case 0x02: {
        // Escribir carácter DL en salida estándar; AL = DL
        const dl = this.registers.get('DL') & 0xff;
        this.emitStdoutChar(dl);
        this.registers.set('AL', dl);
        break;
      }

      case 0x05: {
        // Enviar carácter DL a impresora; AL = DL
        const dl = this.registers.get('DL') & 0xff;
        this.ioDevice.printPrinterChar?.(String.fromCharCode(dl));
        this.registers.set('AL', dl);
        break;
      }

      case 0x06: {
        // Entrada/salida directa de consola
        const dl = this.registers.get('DL') & 0xff;
        if (dl === 0xff) {
          const key = this.tryPopKeyFromDevice();
          if (key) {
            this.flags.set('ZF', false);
            this.registers.set('AL', key.ascii);
          } else {
            this.flags.set('ZF', true);
            this.registers.set('AL', 0x00);
          }
        } else {
          this.emitStdoutChar(dl);
          this.registers.set('AL', dl);
        }
        break;
      }

      case 0x07:
      case 0x08: {
        // Entrada de carácter sin eco a AL
        const key = this.tryPopKeyFromDevice();
        if (!key) {
          this.pendingInput = { kind: 'char', echo: false, maxLength: 1 };
          return;
        }
        this.registers.set('AL', key.ascii);
        break;
      }

      case 0x09: {
        // Imprimir cadena terminada en '$' en DS:DX
        const ds = this.registers.get('DS');
        const dx = this.registers.get('DX');
        let text = '';
        for (let i = 0; i < 65536; i++) {
          const b = this.memory.readByte(ds, (dx + i) & 0xffff);
          if (b === 0x24) {
            break;
          }
          text += String.fromCharCode(b);
        }
        this.emitStdoutString(text);
        this.registers.set('AL', 0x24);
        break;
      }

      case 0x0a: {
        // Entrada de cadena con buffer en DS:DX
        const ds = this.registers.get('DS');
        const dx = this.registers.get('DX');
        const maxLen = this.memory.readByte(ds, dx);
        const usableMax = Math.max(0, maxLen - 1);
        const line = this.ioDevice.tryReadLine(usableMax);
        if (line === null) {
          this.pendingInput = {
            kind: 'line',
            maxLength: usableMax,
            bufferSeg: ds,
            bufferOff: dx,
          };
          return;
        }
        this.memory.writeByte(ds, (dx + 1) & 0xffff, line.length);
        for (let i = 0; i < line.length; i++) {
          this.memory.writeByte(ds, (dx + 2 + i) & 0xffff, line.charCodeAt(i) & 0xff);
        }
        if (maxLen > 0) {
          this.memory.writeByte(ds, (dx + 2 + line.length) & 0xffff, 0x0d);
        }
        this.emitStdoutString(`${line}\r\n`);
        break;
      }

      case 0x0b: {
        // Estado de entrada
        const available = this.hasKeyInDevice();
        this.registers.set('AL', available ? 0xff : 0x00);
        break;
      }

      case 0x0c: {
        // Limpiar buffer e invocar función AL si es 01h, 06h, 07h, 08h o 0Ah
        this.clearDeviceInputBuffer();
        const subFn = this.registers.get('AL') & 0xff;
        if (
          subFn === 0x01 ||
          subFn === 0x06 ||
          subFn === 0x07 ||
          subFn === 0x08 ||
          subFn === 0x0a
        ) {
          this.executeDosInt21hFunction(subFn);
        }
        break;
      }

      case 0x0e: {
        // Seleccionar unidad por defecto (DL: 0=A:, 1=B:, 2=C:)
        const dl = this.registers.get('DL') & 0xff;
        const count = this.vfs.setCurrentDrive(dl);
        this.registers.set('AL', count);
        break;
      }

      case 0x19: {
        // Obtener unidad por defecto actual en AL
        this.registers.set('AL', this.vfs.getCurrentDrive());
        break;
      }

      case 0x25: {
        // Establecer vector de interrupción: AL = intNum, DS:DX = handler
        const intVec = this.registers.get('AL') & 0xff;
        const dx = this.registers.get('DX');
        const ds = this.registers.get('DS');
        this.memory.writeWord(0x0000, intVec * 4, dx);
        this.memory.writeWord(0x0000, intVec * 4 + 2, ds);
        break;
      }

      case 0x2a: {
        // Obtener fecha del sistema
        const now = new Date();
        this.registers.set('CX', now.getFullYear());
        this.registers.set('DH', now.getMonth() + 1);
        this.registers.set('DL', now.getDate());
        this.registers.set('AL', now.getDay());
        break;
      }

      case 0x2c: {
        // Obtener hora del sistema
        const now = new Date();
        this.registers.set('CH', now.getHours());
        this.registers.set('CL', now.getMinutes());
        this.registers.set('DH', now.getSeconds());
        this.registers.set('DL', Math.floor(now.getMilliseconds() / 10));
        break;
      }

      case 0x35: {
        // Obtener vector de interrupción: AL = intNum -> ES:BX
        const intVec = this.registers.get('AL') & 0xff;
        const off = this.memory.readWord(0x0000, intVec * 4);
        const seg = this.memory.readWord(0x0000, intVec * 4 + 2);
        this.registers.set('BX', off);
        this.registers.set('ES', seg);
        break;
      }

      case 0x39: {
        // Crear directorio (DS:DX -> ASCIZ)
        const path = this.readAsciz(this.registers.get('DS'), this.registers.get('DX'));
        const res = this.vfs.createDirectory(path);
        if (res.ok) {
          this.flags.set('CF', false);
        } else {
          this.flags.set('CF', true);
          this.registers.set('AX', res.errorCode);
        }
        break;
      }

      case 0x3a: {
        // Eliminar directorio vacío (DS:DX -> ASCIZ)
        const path = this.readAsciz(this.registers.get('DS'), this.registers.get('DX'));
        const res = this.vfs.removeDirectory(path);
        if (res.ok) {
          this.flags.set('CF', false);
        } else {
          this.flags.set('CF', true);
          this.registers.set('AX', res.errorCode);
        }
        break;
      }

      case 0x3b: {
        // Cambiar directorio actual (DS:DX -> ASCIZ, hasta 64 bytes)
        const path = this.readAsciz(this.registers.get('DS'), this.registers.get('DX'), 64);
        const res = this.vfs.changeDirectory(path);
        if (res.ok) {
          this.flags.set('CF', false);
        } else {
          this.flags.set('CF', true);
          this.registers.set('AX', res.errorCode);
        }
        break;
      }

      case 0x3c: {
        // Crear o truncar archivo (CX = atributos, DS:DX -> ASCIZ)
        const attr = this.registers.get('CX');
        const path = this.readAsciz(this.registers.get('DS'), this.registers.get('DX'));
        const res = this.vfs.createOrTruncateFile(path, attr);
        if (res.ok) {
          this.flags.set('CF', false);
          this.registers.set('AX', res.value);
        } else {
          this.flags.set('CF', true);
          this.registers.set('AX', res.errorCode);
        }
        break;
      }

      case 0x3d: {
        // Abrir archivo existente (AL = modo, DS:DX -> ASCIZ)
        const mode = this.registers.get('AL');
        const path = this.readAsciz(this.registers.get('DS'), this.registers.get('DX'));
        const res = this.vfs.openFile(path, mode);
        if (res.ok) {
          this.flags.set('CF', false);
          this.registers.set('AX', res.value);
        } else {
          this.flags.set('CF', true);
          this.registers.set('AX', res.errorCode);
        }
        break;
      }

      case 0x3e: {
        // Cerrar archivo (BX = handle)
        const handle = this.registers.get('BX');
        const res = this.vfs.closeHandle(handle);
        if (res.ok) {
          this.flags.set('CF', false);
        } else {
          this.flags.set('CF', true);
          this.registers.set('AX', res.errorCode);
        }
        break;
      }

      case 0x3f: {
        // Leer desde archivo (BX = handle, CX = bytes, DS:DX -> buffer)
        const handle = this.registers.get('BX');
        const count = this.registers.get('CX');
        const ds = this.registers.get('DS');
        const dx = this.registers.get('DX');
        const res = this.vfs.readHandle(handle, count);
        if (res.ok) {
          for (let i = 0; i < res.value.length; i++) {
            this.writeMemoryByte(ds, (dx + i) & 0xffff, res.value[i]);
          }
          this.flags.set('CF', false);
          this.registers.set('AX', res.value.length);
        } else {
          this.flags.set('CF', true);
          this.registers.set('AX', res.errorCode);
        }
        break;
      }

      case 0x40: {
        // Escribir en archivo (BX = handle, CX = bytes, DS:DX -> datos)
        const handle = this.registers.get('BX');
        const count = this.registers.get('CX');
        const ds = this.registers.get('DS');
        const dx = this.registers.get('DX');

        if (handle === 1 || handle === 2) {
          let text = '';
          for (let i = 0; i < count; i++) {
            text += String.fromCharCode(this.memory.readByte(ds, (dx + i) & 0xffff));
          }
          this.emitStdoutString(text);
          this.flags.set('CF', false);
          this.registers.set('AX', count);
          break;
        }

        const buf = new Uint8Array(count);
        for (let i = 0; i < count; i++) {
          buf[i] = this.memory.readByte(ds, (dx + i) & 0xffff);
        }
        const res = this.vfs.writeHandle(handle, buf);
        if (res.ok) {
          this.flags.set('CF', false);
          this.registers.set('AX', res.value);
        } else {
          this.flags.set('CF', true);
          this.registers.set('AX', res.errorCode);
        }
        break;
      }

      case 0x41: {
        // Eliminar archivo (DS:DX -> ASCIZ)
        const path = this.readAsciz(this.registers.get('DS'), this.registers.get('DX'));
        const res = this.vfs.deleteFile(path);
        if (res.ok) {
          this.flags.set('CF', false);
        } else {
          this.flags.set('CF', true);
          this.registers.set('AX', res.errorCode);
        }
        break;
      }

      case 0x42: {
        // Mover puntero de archivo / SEEK (AL = origen, BX = handle, CX:DX = desplazamiento 32-bit)
        const origin = this.registers.get('AL') & 0xff;
        const handle = this.registers.get('BX');
        const cx = this.registers.get('CX');
        const dx = this.registers.get('DX');
        const signedOffset = (toSigned16(cx) * 65536) + (dx & 0xffff);
        const res = this.vfs.seekHandle(handle, origin, signedOffset);
        if (res.ok) {
          const pos = res.value >>> 0;
          this.flags.set('CF', false);
          this.registers.set('DX', (pos >>> 16) & 0xffff);
          this.registers.set('AX', pos & 0xffff);
        } else {
          this.flags.set('CF', true);
          this.registers.set('AX', res.errorCode);
        }
        break;
      }

      case 0x47: {
        // Obtener directorio actual (DL = unidad 0=actual, 1=A:..; DS:SI -> buffer 64 bytes)
        const dl = this.registers.get('DL') & 0xff;
        const ds = this.registers.get('DS');
        const si = this.registers.get('SI');
        const res = this.vfs.getCurrentDirectory(dl);
        if (res.ok) {
          const dirStr = res.value.slice(0, 63);
          for (let i = 0; i < dirStr.length; i++) {
            this.writeMemoryByte(ds, (si + i) & 0xffff, dirStr.charCodeAt(i) & 0xff);
          }
          this.writeMemoryByte(ds, (si + dirStr.length) & 0xffff, 0x00);
          this.flags.set('CF', false);
          this.registers.set('AX', 0x0100);
        } else {
          this.flags.set('CF', true);
          this.registers.set('AX', DOS_ERR.INVALID_DRIVE);
        }
        break;
      }

      case 0x4c: {
        // Terminar programa
        const exitCode = this.registers.get('AL');
        this.halted = true;
        this.haltReason = `INT 21h AH=4Ch (Código de salida: ${exitCode})`;
        this.ioDevice.onProgramExit(exitCode);
        break;
      }

      case 0x56: {
        // Renombrar / mover archivo (DS:DX -> origen ASCIZ, ES:DI -> destino ASCIZ)
        const oldPath = this.readAsciz(this.registers.get('DS'), this.registers.get('DX'));
        const newPath = this.readAsciz(this.registers.get('ES'), this.registers.get('DI'));
        const res = this.vfs.renameFile(oldPath, newPath);
        if (res.ok) {
          this.flags.set('CF', false);
        } else {
          this.flags.set('CF', true);
          this.registers.set('AX', res.errorCode);
        }
        break;
      }

      default:
        this.haltWithError(
          `Función INT 21h AH=${ah.toString(16).toUpperCase().padStart(2, '0')}h no soportada`,
        );
    }
  }

  private handleBiosVideoInt10h(): void {
    const ah = this.registers.get('AH');
    if (
      ah === 0x00 ||
      ah === 0x02 ||
      ah === 0x05 ||
      ah === 0x06 ||
      ah === 0x07 ||
      ah === 0x09 ||
      ah === 0x0a ||
      ah === 0x0c ||
      ah === 0x13
    ) {
      this.video.markScreenAddressing();
    }
    switch (ah) {
      case 0x00: {
        const mode = this.registers.get('AL') & 0xff;
        this.video.setMode(mode);
        this.video.markScreenAddressing();
        this.memory.writeByte(0x0040, 0x0049, this.video.mode);
        this.memory.writeWord(0x0040, 0x004a, this.video.cols);
        if (this.ioDevice instanceof BufferedIoDevice) {
          this.ioDevice.setVideoMode(mode);
        } else {
          this.ioDevice.clearScreen?.();
        }
        break;
      }

      case 0x01: {
        const ch = this.registers.get('CH');
        const cl = this.registers.get('CL');
        this.video.setCursorShape(ch, cl);
        break;
      }

      case 0x02: {
        const row = this.registers.get('DH');
        const col = this.registers.get('DL');
        const page = this.registers.get('BH');
        this.video.setCursor(row, col, page);
        this.ioDevice.setCursor?.(row, col);
        break;
      }

      case 0x03: {
        const page = this.registers.get('BH');
        const cur = this.video.getCursor(page);
        this.registers.set('DH', cur.row);
        this.registers.set('DL', cur.col);
        this.registers.set(
          'CH',
          (this.video.cursorStart & 0x1f) | (this.video.cursorHidden ? 0x20 : 0),
        );
        this.registers.set('CL', this.video.cursorEnd & 0x1f);
        break;
      }

      case 0x05: {
        const page = this.registers.get('AL');
        this.video.setActivePage(page);
        break;
      }

      case 0x06:
      case 0x07: {
        const lines = this.registers.get('AL');
        const attr = this.registers.get('BH');
        const topRow = this.registers.get('CH');
        const leftCol = this.registers.get('CL');
        const bottomRow = this.registers.get('DH');
        const rightCol = this.registers.get('DL');
        if (ah === 0x06) {
          this.video.scrollUp(lines, attr, topRow, leftCol, bottomRow, rightCol);
        } else {
          this.video.scrollDown(lines, attr, topRow, leftCol, bottomRow, rightCol);
        }
        if (
          lines === 0 &&
          topRow === 0 &&
          leftCol === 0 &&
          bottomRow >= this.video.rows - 1 &&
          rightCol >= this.video.cols - 1
        ) {
          this.ioDevice.clearScreen?.();
        }
        break;
      }

      case 0x08: {
        const page = this.registers.get('BH');
        const cur = this.video.getCursor(page);
        const cell = this.video.getCell(cur.row, cur.col, page);
        this.registers.set('AL', cell.char);
        this.registers.set('AH', cell.attr);
        break;
      }

      case 0x09: {
        const charCode = this.registers.get('AL') & 0xff;
        const page = this.registers.get('BH');
        const attr = this.registers.get('BL') & 0xff;
        const count = this.registers.get('CX');
        this.video.writeCharAtCursor(charCode, attr, count, page);
        this.video.hasTextOutput = true;
        break;
      }

      case 0x0a: {
        const charCode = this.registers.get('AL') & 0xff;
        const page = this.registers.get('BH');
        const count = this.registers.get('CX');
        this.video.writeCharAtCursor(charCode, null, count, page);
        this.video.hasTextOutput = true;
        break;
      }

      case 0x0c: {
        const color = this.registers.get('AL') & 0xff;
        const x = this.registers.get('CX');
        const y = this.registers.get('DX');
        this.video.putPixel(x, y, color);
        if (x >= 0 && x < 320 && y >= 0 && y < 200) {
          this.memory.writeByte(0xa000, y * 320 + x, color);
        }
        break;
      }

      case 0x0d: {
        const x = this.registers.get('CX');
        const y = this.registers.get('DX');
        this.registers.set('AL', this.video.getPixel(x, y));
        break;
      }

      case 0x0e: {
        const charCode = this.registers.get('AL') & 0xff;
        const page = this.registers.get('BH');
        this.video.teletypeChar(charCode, page);
        this.video.hasTextOutput = true;
        this.ioDevice.printChar(String.fromCharCode(charCode));
        break;
      }

      case 0x0f: {
        this.registers.set('AL', this.video.mode);
        this.registers.set('AH', this.video.cols);
        this.registers.set('BH', this.video.activePage);
        break;
      }

      case 0x10: {
        const al = this.registers.get('AL') & 0xff;
        if (al === 0x03) {
          const bl = this.registers.get('BL') & 0xff;
          this.video.blinkEnabled = (bl & 0x01) !== 0;
        }
        break;
      }

      case 0x13: {
        const mode = this.registers.get('AL') & 0xff;
        const page = this.registers.get('BH');
        const defaultAttr = this.registers.get('BL') & 0xff;
        const count = this.registers.get('CX');
        const startRow = this.registers.get('DH');
        const startCol = this.registers.get('DL');
        const es = this.registers.get('ES');
        let bp = this.registers.get('BP');

        const savedCur = this.video.getCursor(page);
        this.video.setCursor(startRow, startCol, page);

        const updateCursor = (mode & 0x01) !== 0;
        const inlineAttr = (mode & 0x02) !== 0;

        for (let i = 0; i < count; i++) {
          const ch = this.memory.readByte(es, bp);
          bp = (bp + 1) & 0xffff;
          let attr = defaultAttr;
          if (inlineAttr) {
            attr = this.memory.readByte(es, bp);
            bp = (bp + 1) & 0xffff;
          }
          this.video.teletypeChar(ch, page, attr);
          this.ioDevice.printChar(String.fromCharCode(ch));
        }
        this.video.hasTextOutput = true;

        if (!updateCursor) {
          this.video.setCursor(savedCur.row, savedCur.col, page);
        }
        break;
      }

      default:
        this.haltWithError(
          `Función INT 10h AH=${ah.toString(16).toUpperCase().padStart(2, '0')}h no soportada`,
        );
    }
  }

  private handleBiosDiskInt13h(): void {
    const ah = this.registers.get('AH');
    const dl = this.registers.get('DL') & 0xff;

    if (ah === 0x00) {
      this.flags.set('CF', false);
      this.registers.set('AH', 0x00);
      return;
    }

    if (ah !== 0x02 && ah !== 0x03) {
      this.flags.set('CF', true);
      this.registers.set('AH', 0x01);
      return;
    }

    const sectorCount = this.registers.get('AL') & 0xff;
    const cyl = this.registers.get('CH') & 0xff;
    const sector = this.registers.get('CL') & 0x3f;
    const head = this.registers.get('DH') & 0xff;
    const es = this.registers.get('ES');
    const bx = this.registers.get('BX');

    if (dl > 3 || cyl >= 80 || head >= 2 || sector < 1 || sector > 18 || sectorCount === 0) {
      this.flags.set('CF', true);
      this.registers.set('AH', 0x01);
      this.registers.set('AL', 0x00);
      return;
    }

    const disk = this.getOrInitFloppy(dl);
    const lbaStart = (cyl * 2 + head) * 18 + (sector - 1);
    const byteStart = lbaStart * 512;
    const byteCount = sectorCount * 512;

    if (byteStart + byteCount > FLOPPY_BYTES) {
      this.flags.set('CF', true);
      this.registers.set('AH', 0x04);
      this.registers.set('AL', 0x00);
      return;
    }

    if (ah === 0x02) {
      for (let i = 0; i < byteCount; i++) {
        this.writeMemoryByte(es, (bx + i) & 0xffff, disk[byteStart + i]);
      }
    } else {
      for (let i = 0; i < byteCount; i++) {
        disk[byteStart + i] = this.memory.readByte(es, (bx + i) & 0xffff);
      }
    }

    this.flags.set('CF', false);
    this.registers.set('AH', 0x00);
    this.registers.set('AL', sectorCount);
  }

  private getOrInitFloppy(drive: number): Uint8Array {
    let img = this.floppyImages[drive];
    if (!img) {
      img = new Uint8Array(FLOPPY_BYTES);
      this.floppyImages[drive] = img;
    }
    return img;
  }

  private handleBiosSystemInt15h(): void {
    const ah = this.registers.get('AH');
    if (ah === 0x86) {
      const cx = this.registers.get('CX');
      const dx = this.registers.get('DX');
      const microSeconds = cx * 65536 + dx;
      this.pendingDelayMs = Math.min(2000, Math.max(0, Math.round(microSeconds / 1000)));
      this.flags.set('CF', false);
      this.registers.set('AH', 0x00);
      return;
    }
    this.flags.set('CF', true);
    this.registers.set('AH', 0x86);
  }

  private handleBiosKeyboardInt16h(): void {
    const ah = this.registers.get('AH');
    if (ah === 0x00) {
      const key = this.tryPopKeyFromDevice();
      if (!key) {
        this.pendingInput = { kind: 'key', echo: false, maxLength: 1 };
        return;
      }
      this.registers.set('AL', key.ascii);
      this.registers.set('AH', key.scanCode);
      return;
    }

    if (ah === 0x01) {
      const key = this.peekKeyFromDevice();
      if (!key) {
        this.flags.set('ZF', true);
        return;
      }
      this.flags.set('ZF', false);
      this.registers.set('AL', key.ascii);
      this.registers.set('AH', key.scanCode);
      return;
    }

    this.haltWithError(
      `Función INT 16h AH=${ah.toString(16).toUpperCase().padStart(2, '0')}h no soportada`,
    );
  }

  private handleBiosClockInt1Ah(): void {
    const ah = this.registers.get('AH');
    if (ah === 0x00) {
      const now = new Date();
      const today = now.toDateString();
      if (today !== this.lastTickDay) {
        this.midnightOverflow = 1;
        this.lastTickDay = today;
      }
      const secondsSinceMidnight =
        now.getHours() * 3600 +
        now.getMinutes() * 60 +
        now.getSeconds() +
        now.getMilliseconds() / 1000;
      const ticks = Math.floor(secondsSinceMidnight * TICKS_PER_SECOND) % TICKS_PER_DAY;
      this.registers.set('CX', (ticks >>> 16) & 0xffff);
      this.registers.set('DX', ticks & 0xffff);
      this.registers.set('AL', this.midnightOverflow);
      this.midnightOverflow = 0;
      return;
    }
    this.flags.set('CF', true);
  }

  private handleMouseInt33h(): void {
    const ax = this.registers.get('AX');
    switch (ax) {
      case 0x0000: {
        if (!this.mouse.installed) {
          this.registers.set('AX', 0x0000);
          return;
        }
        this.mouse.reset();
        this.registers.set('AX', 0xffff);
        this.registers.set('BX', this.mouse.buttonCount);
        break;
      }
      case 0x0001:
        this.mouse.visible = true;
        break;
      case 0x0002:
        this.mouse.visible = false;
        break;
      case 0x0003: {
        this.registers.set('BX', this.mouse.buttons);
        const cx =
          this.video.mode === 0x13
            ? Math.min(639, this.mouse.x * 2)
            : this.mouse.x;
        this.registers.set('CX', cx & 0xffff);
        this.registers.set('DX', this.mouse.y & 0xffff);
        break;
      }
      case 0x0004: {
        const cx = this.registers.get('CX');
        const dx = this.registers.get('DX');
        const targetX = this.video.mode === 0x13 ? Math.floor(cx / 2) : cx;
        this.mouse.setPosition(targetX, dx);
        break;
      }
      case 0x0007: {
        this.mouse.setHorizontalRange(this.registers.get('CX'), this.registers.get('DX'));
        break;
      }
      case 0x0008: {
        this.mouse.setVerticalRange(this.registers.get('CX'), this.registers.get('DX'));
        break;
      }
      default:
        break;
    }
  }

  private emitStdoutChar(charCode: number): void {
    const ch = charCode & 0xff;
    this.video.teletypeChar(ch);
    this.video.hasTextOutput = true;
    this.ioDevice.printChar(String.fromCharCode(ch));
  }

  private emitStdoutString(text: string): void {
    for (let i = 0; i < text.length; i++) {
      this.video.teletypeChar(text.charCodeAt(i) & 0xff);
    }
    if (text.length > 0) this.video.hasTextOutput = true;
    this.ioDevice.printString(text);
  }

  private tryPopKeyFromDevice(): { ascii: number; scanCode: number } | null {
    if (this.ioDevice.tryReadKey) {
      return this.ioDevice.tryReadKey();
    }
    const ch = this.ioDevice.tryReadChar();
    if (ch === null) return null;
    const ascii = ch.length > 0 ? ch.charCodeAt(0) & 0xff : 0;
    return { ascii, scanCode: getScanCodeForChar(ch) };
  }

  private peekKeyFromDevice(): { ascii: number; scanCode: number } | null {
    if (this.ioDevice.peekKey) {
      return this.ioDevice.peekKey();
    }
    return null;
  }

  private hasKeyInDevice(): boolean {
    if (this.ioDevice.hasKey) {
      return this.ioDevice.hasKey();
    }
    return this.peekKeyFromDevice() !== null;
  }

  private clearDeviceInputBuffer(): void {
    this.ioDevice.clearInputBuffer?.();
  }

  private readAsciz(segment: number, offset: number, maxBytes = 256): string {
    let out = '';
    for (let i = 0; i < maxBytes; i++) {
      const b = this.memory.readByte(segment, (offset + i) & 0xffff);
      if (b === 0) break;
      out += String.fromCharCode(b);
    }
    return out;
  }

  private writeMemoryByte(segment: number, offset: number, value: number): void {
    this.memory.writeByte(segment, offset, value, true);
    if ((segment & 0xffff) === 0xa000 && (offset & 0xffff) < 64000) {
      this.video.graphicsBuffer[offset & 0xffff] = value & 0xff;
    }
  }

  private writeMemoryWord(segment: number, offset: number, value: number): void {
    this.memory.writeWord(segment, offset, value, true);
    if ((segment & 0xffff) === 0xa000) {
      const off0 = offset & 0xffff;
      const off1 = (offset + 1) & 0xffff;
      if (off0 < 64000) this.video.graphicsBuffer[off0] = value & 0xff;
      if (off1 < 64000) this.video.graphicsBuffer[off1] = (value >> 8) & 0xff;
    }
  }

  private push16(value: number): void {
    const sp = (this.registers.get('SP') - 2) & 0xffff;
    this.registers.set('SP', sp);
    this.memory.writeWord(this.registers.get('SS'), sp, value & 0xffff);
  }

  private pop16(): number {
    const sp = this.registers.get('SP');
    const value = this.memory.readWord(this.registers.get('SS'), sp);
    this.registers.set('SP', (sp + 2) & 0xffff);
    return value;
  }

  private fetchByte(): number {
    const cs = this.registers.get('CS', false);
    const ip = this.registers.get('IP', false);
    const val = this.memory.readByte(cs, ip);
    this.registers.set('IP', (ip + 1) & 0xffff);
    return val;
  }

  private fetchWord(): number {
    const low = this.fetchByte();
    const high = this.fetchByte();
    return ((high << 8) | low) & 0xffff;
  }

  private haltWithError(message: string): void {
    this.halted = true;
    this.haltReason = message;
  }

  private decodeModRm(is16: boolean, segOverride: RegisterName | null): ModRmTarget {
    const modrm = this.fetchByte();
    const mod = (modrm >> 6) & 0x03;
    const reg = (modrm >> 3) & 0x07;
    const rm = modrm & 0x07;

    if (mod === 3) {
      return {
        regField: reg,
        isRegister: true,
        register: regFromCode(rm, is16),
        segment: null,
        offset: 0,
      };
    }

    const disp =
      mod === 1
        ? toSigned8(this.fetchByte())
        : mod === 2
          ? toSigned16(this.fetchWord())
          : rm === 6
            ? this.fetchWord()
            : 0;

    let defaultSeg: RegisterName = 'DS';
    let baseOffset = 0;

    if (mod === 0 && rm === 6) {
      baseOffset = disp & 0xffff;
    } else {
      switch (rm) {
        case 0:
          baseOffset = this.registers.get('BX') + this.registers.get('SI');
          break;
        case 1:
          baseOffset = this.registers.get('BX') + this.registers.get('DI');
          break;
        case 2:
          defaultSeg = 'SS';
          baseOffset = this.registers.get('BP') + this.registers.get('SI');
          break;
        case 3:
          defaultSeg = 'SS';
          baseOffset = this.registers.get('BP') + this.registers.get('DI');
          break;
        case 4:
          baseOffset = this.registers.get('SI');
          break;
        case 5:
          baseOffset = this.registers.get('DI');
          break;
        case 6:
          defaultSeg = 'SS';
          baseOffset = this.registers.get('BP');
          break;
        case 7:
          baseOffset = this.registers.get('BX');
          break;
      }
      baseOffset = (baseOffset + disp) & 0xffff;
    }

    const effectiveSeg = segOverride ?? defaultSeg;
    return {
      regField: reg,
      isRegister: false,
      register: null,
      segment: effectiveSeg,
      offset: baseOffset,
    };
  }

  private readTarget(target: ModRmTarget, is16: boolean): number {
    if (target.isRegister && target.register) {
      return this.registers.get(target.register);
    }
    const segVal = this.registers.get(target.segment!);
    return is16
      ? this.memory.readWord(segVal, target.offset)
      : this.memory.readByte(segVal, target.offset);
  }

  private writeTarget(target: ModRmTarget, value: number, is16: boolean): void {
    if (target.isRegister && target.register) {
      this.registers.set(target.register, value);
      return;
    }
    const segVal = this.registers.get(target.segment!);
    if (is16) {
      this.writeMemoryWord(segVal, target.offset, value);
    } else {
      this.writeMemoryByte(segVal, target.offset, value);
    }
  }

  createSnapshot(): CpuExecutionSnapshot {
    return {
      registers: this.registers.createSnapshot(),
      flags: this.flags.createSnapshot(),
      memory: this.memory.createSnapshot(),
      video: this.video.createSnapshot(),
      mouse: this.mouse.createSnapshot(),
      devices: this.devices.createSnapshot(),
      io: this.ioDevice instanceof BufferedIoDevice ? this.ioDevice.createSnapshot() : null,
      halted: this.halted,
      haltReason: this.haltReason,
      lastInstructionIp: this.lastInstructionIp,
      executedInstructions: this.executedInstructions,
      pendingInput: this.pendingInput ? { ...this.pendingInput } : null,
      pendingDelayMs: this.pendingDelayMs,
      rebootRequested: this.rebootRequested,
    };
  }

  restoreSnapshot(snap: CpuExecutionSnapshot): void {
    this.registers.restoreSnapshot(snap.registers);
    this.flags.restoreSnapshot(snap.flags);
    this.memory.restoreSnapshot(snap.memory);
    this.video.restoreSnapshot(snap.video);
    this.mouse.restoreSnapshot(snap.mouse);
    this.devices.restoreSnapshot(snap.devices);
    if (snap.io && this.ioDevice instanceof BufferedIoDevice) {
      this.ioDevice.restoreSnapshot(snap.io);
    }
    this.halted = snap.halted;
    this.haltReason = snap.haltReason;
    this.lastInstructionIp = snap.lastInstructionIp;
    this.executedInstructions = snap.executedInstructions;
    this.pendingInput = snap.pendingInput ? { ...snap.pendingInput } : null;
    this.pendingDelayMs = snap.pendingDelayMs;
    this.rebootRequested = snap.rebootRequested;
  }
}

export type { FlagName };
