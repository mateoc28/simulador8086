import { AssembledProgram } from './assembler';
import { FlagName, Flags } from './flags';
import { BufferedIoDevice, IoDevice, PendingInputState } from './io';
import { Memory } from './memory';
import { REG16, regFromCode, segFromCode } from './modrm';
import { RegisterName } from './register';
import { Registers } from './registers';

export interface ModRmTarget {
  readonly regField: number;
  readonly isRegister: boolean;
  readonly register: RegisterName | null;
  readonly segment: RegisterName | null;
  readonly offset: number;
}

export class Cpu8086 {
  static readonly DEFAULT_MAX_STEPS = 100_000;

  private readonly registers = new Registers();
  private readonly flags = new Flags();
  private readonly memory = new Memory();
  private readonly breakpoints = new Set<number>();

  private ioDevice: IoDevice;
  private halted = false;
  private haltReason = '';
  private lastInstructionIp = 0x0100;
  private executedInstructions = 0;
  private pendingInput: PendingInputState | null = null;

  constructor(ioDevice?: IoDevice) {
    this.ioDevice = ioDevice ?? new BufferedIoDevice();
    this.reset();
  }

  reset(): void {
    this.registers.reset();
    this.flags.reset();
    this.memory.reset();
    this.halted = false;
    this.haltReason = '';
    this.lastInstructionIp = this.registers.get('IP', false);
    this.executedInstructions = 0;
    this.pendingInput = null;
  }

  resetExecutionState(startIp: number): void {
    this.registers.reset({ ip: startIp });
    this.registers.snapshotBeforeStep();
    this.flags.reset();
    this.memory.clearLastWrite();
    this.halted = false;
    this.haltReason = '';
    this.lastInstructionIp = startIp & 0xffff;
    this.executedInstructions = 0;
    this.pendingInput = null;
  }

  loadProgram(program: AssembledProgram): void {
    this.memory.reset();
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

    this.registers.reset({
      cs: program.codeSegment,
      ds: dsInit,
      es: dsInit,
      ss: program.stackSegment,
      ip: program.initialIp,
      sp: program.initialSp,
    });
    this.registers.snapshotBeforeStep();
    this.flags.reset();
    this.memory.clearLastWrite();
    this.halted = false;
    this.haltReason = '';
    this.lastInstructionIp = program.initialIp & 0xffff;
    this.executedInstructions = 0;
    this.pendingInput = null;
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

  provideInputChar(ch: string): void {
    if (!this.pendingInput || this.pendingInput.kind !== 'char') return;
    const code = ch.length > 0 ? ch.charCodeAt(0) & 0xff : 0;
    this.registers.set('AL', code);
    if (code !== 0) {
      this.ioDevice.printChar(String.fromCharCode(code));
    }
    this.pendingInput = null;
    this.executedInstructions++;
  }

  provideInputLine(line: string): void {
    if (!this.pendingInput || this.pendingInput.kind !== 'line') return;
    const { maxLength, bufferSeg = this.registers.get('DS', false), bufferOff = this.registers.get('DX', false) } =
      this.pendingInput;
    const trimmed = line.slice(0, Math.max(0, maxLength));
    this.memory.writeByte(bufferSeg, (bufferOff + 1) & 0xffff, trimmed.length);
    for (let i = 0; i < trimmed.length; i++) {
      this.memory.writeByte(bufferSeg, (bufferOff + 2 + i) & 0xffff, trimmed.charCodeAt(i) & 0xff);
    }
    const maxLenByte = this.memory.readByte(bufferSeg, bufferOff);
    if (maxLenByte > 0) {
      this.memory.writeByte(bufferSeg, (bufferOff + 2 + trimmed.length) & 0xffff, 0x0d);
    }
    this.ioDevice.printString(`${trimmed}\n`);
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

      // PUSHF / POPF
      case 0x9c:
        this.push16(this.flags.getValue());
        break;
      case 0x9d:
        this.flags.setValue(this.pop16());
        break;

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

      // RET / RET imm16
      case 0xc2: {
        const popBytes = this.fetchWord();
        this.registers.set('IP', this.pop16());
        this.registers.add('SP', popBytes);
        break;
      }
      case 0xc3:
        this.registers.set('IP', this.pop16());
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

      // INT imm8
      case 0xcd:
        this.handleInterrupt(this.fetchByte());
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

      // CALL rel16 | JMP rel16 | JMP rel8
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
      case 0xeb: {
        const rel = toSigned8(this.fetchByte());
        this.registers.set('IP', (this.registers.get('IP', false) + rel) & 0xffff);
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
        if (isWord) this.memory.writeWord(esVal, di, val);
        else this.memory.writeByte(esVal, di, val);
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
        if (isWord) this.memory.writeWord(esVal, di, val);
        else this.memory.writeByte(esVal, di, val);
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
        // NOT
        const mask = is16 ? 0xffff : 0xff;
        this.writeTarget(target, ~this.readTarget(target, is16) & mask, is16);
        break;
      }
      case 3: {
        // NEG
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
      case 4:
        this.registers.set('IP', this.readTarget(target, true));
        break;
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
      this.haltWithError('Error de división por cero (INT 00h)');
      return;
    }

    if (!is16) {
      const ax = this.registers.get('AX');
      if (!signed) {
        const q = Math.floor(ax / divVal);
        const r = ax % divVal;
        if (q > 0xff) {
          this.haltWithError('Desbordamiento en DIV (cociente > 255)');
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
          this.haltWithError('Desbordamiento en IDIV de 8 bits');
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
          this.haltWithError('Desbordamiento en DIV de 16 bits (cociente > 65535)');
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
          this.haltWithError('Desbordamiento en IDIV de 16 bits');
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
          // ROL
          cf = (val & signBit) !== 0;
          val = ((val << 1) | (cf ? 1 : 0)) & mask;
          break;
        }
        case 1: {
          // ROR
          cf = (val & 1) !== 0;
          val = ((val >>> 1) | (cf ? signBit : 0)) & mask;
          break;
        }
        case 2: {
          // RCL
          const newCf = (val & signBit) !== 0;
          val = ((val << 1) | (cf ? 1 : 0)) & mask;
          cf = newCf;
          break;
        }
        case 3: {
          // RCR
          const newCf = (val & 1) !== 0;
          val = ((val >>> 1) | (cf ? signBit : 0)) & mask;
          cf = newCf;
          break;
        }
        case 4:
        case 6: {
          // SHL / SAL
          cf = (val & signBit) !== 0;
          val = (val << 1) & mask;
          break;
        }
        case 5: {
          // SHR
          cf = (val & 1) !== 0;
          val = (val >>> 1) & mask;
          break;
        }
        case 7: {
          // SAR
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

  private handleInterrupt(intNumber: number): void {
    if (intNumber === 0x20) {
      this.halted = true;
      this.haltReason = 'INT 20h (Fin de programa .COM)';
      this.ioDevice.onProgramExit(0);
      return;
    }

    if (intNumber === 0x10) {
      this.handleBiosVideoInt10h();
      return;
    }

    if (intNumber !== 0x21) {
      this.haltWithError(
        `Interrupción INT ${intNumber.toString(16).toUpperCase().padStart(2, '0')}h no soportada aún`,
      );
      return;
    }

    const ah = this.registers.get('AH');
    switch (ah) {
      case 0x01: {
        // Leer carácter con eco
        const ch = this.ioDevice.tryReadChar();
        if (ch === null) {
          this.pendingInput = { kind: 'char', maxLength: 1 };
          return;
        }
        const code = ch.charCodeAt(0) & 0xff;
        this.registers.set('AL', code);
        if (code !== 0) {
          this.ioDevice.printChar(String.fromCharCode(code));
        }
        break;
      }
      case 0x02: {
        const dl = this.registers.get('DL');
        const ch = String.fromCharCode(dl & 0xff);
        this.ioDevice.printChar(ch);
        this.registers.set('AL', dl & 0xff);
        break;
      }
      case 0x09: {
        const ds = this.registers.get('DS');
        const dx = this.registers.get('DX');
        let text = '';
        for (let i = 0; i < 65536; i++) {
          const b = this.memory.readByte(ds, (dx + i) & 0xffff);
          if (b === 0x24) {
            // '$'
            break;
          }
          text += String.fromCharCode(b);
        }
        this.ioDevice.printString(text);
        this.registers.set('AL', 0x24);
        break;
      }
      case 0x0a: {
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
        break;
      }
      case 0x4c: {
        const exitCode = this.registers.get('AL');
        this.halted = true;
        this.haltReason = `INT 21h AH=4Ch (Código de salida: ${exitCode})`;
        this.ioDevice.onProgramExit(exitCode);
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
    switch (ah) {
      case 0x00: {
        // Establecer modo de video en AL (limpia pantalla)
        const mode = this.registers.get('AL');
        if (this.ioDevice instanceof BufferedIoDevice) {
          this.ioDevice.setVideoMode(mode);
        } else {
          this.ioDevice.clearScreen?.();
        }
        break;
      }
      case 0x02: {
        // Posicionar cursor: DH = fila, DL = columna
        const row = this.registers.get('DH');
        const col = this.registers.get('DL');
        this.ioDevice.setCursor?.(row, col);
        break;
      }
      case 0x06:
      case 0x07: {
        // Scroll arriba/abajo (AL = 0 -> limpiar pantalla)
        const al = this.registers.get('AL');
        if (al === 0) {
          this.ioDevice.clearScreen?.();
        }
        break;
      }
      case 0x09:
      case 0x0a: {
        // Escribir carácter AL, CX veces
        const ch = String.fromCharCode(this.registers.get('AL') & 0xff);
        const count = this.registers.get('CX');
        for (let i = 0; i < Math.min(count, 2000); i++) {
          this.ioDevice.printChar(ch);
        }
        break;
      }
      case 0x0e: {
        // Salida teletipo: imprime carácter en AL
        const ch = String.fromCharCode(this.registers.get('AL') & 0xff);
        this.ioDevice.printChar(ch);
        break;
      }
      case 0x0f: {
        // Obtener modo de video actual
        this.registers.set('AL', 0x03);
        this.registers.set('AH', 80);
        this.registers.set('BH', 0x00);
        break;
      }
      default:
        this.haltWithError(
          `Función INT 10h AH=${ah.toString(16).toUpperCase().padStart(2, '0')}h no soportada`,
        );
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
      this.memory.writeWord(segVal, target.offset, value);
    } else {
      this.memory.writeByte(segVal, target.offset, value);
    }
  }
}

export type { FlagName };

function toSigned8(v: number): number {
  const u = v & 0xff;
  return u >= 0x80 ? u - 0x100 : u;
}

function toSigned16(v: number): number {
  const u = v & 0xffff;
  return u >= 0x8000 ? u - 0x10000 : u;
}
