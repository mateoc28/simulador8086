import { describe, expect, it } from 'vitest';
import {
  Assembler8086,
  BufferedIoDevice,
  Cpu8086,
  Flags,
  Memory,
  parseNumberLiteral,
  Registers,
} from '../index';

describe('Core 8086 — Registers, Memory & Flags', () => {
  it('synchronizes 16-bit registers and 8-bit halves and tracks reads/changes', () => {
    const regs = new Registers();
    regs.snapshotBeforeStep();
    regs.setReadTracking(true);

    regs.set('AX', 0x198c);
    expect(regs.get('AH')).toBe(0x19);
    expect(regs.get('AL')).toBe(0x8c);

    regs.set('AL', 0xab);
    expect(regs.get('AX')).toBe(0x19ab);

    const changed = regs.getChangedRegisters();
    expect(changed.has('AX')).toBe(true);
    expect(changed.has('AL')).toBe(true);
    expect(changed.has('AH')).toBe(true);
    expect(changed.has('BX')).toBe(false);

    const read = regs.getReadRegisters();
    expect(read.has('AH')).toBe(true);
    expect(read.has('AL')).toBe(true);
    expect(read.has('AX')).toBe(true);
  });

  it('computes 20-bit physical addresses with wrap-around and Little-Endian words', () => {
    const mem = new Memory();
    expect(Memory.physicalAddress(0x0700, 0x0100)).toBe(0x07100);
    expect(Memory.physicalAddress(0xffff, 0x0010)).toBe(0x00000);

    mem.writeWord(0x0700, 0x0010, 0xabcd);
    expect(mem.readByte(0x0700, 0x0010)).toBe(0xcd);
    expect(mem.readByte(0x0700, 0x0011)).toBe(0xab);
    expect(mem.readWord(0x0700, 0x0010)).toBe(0xabcd);
  });

  it('updates arithmetic and logic flags accurately', () => {
    const flags = new Flags();
    flags.snapshotBeforeStep();

    flags.updateAdd(0x7fff, 0x0001, 0, true);
    expect(flags.get('OF')).toBe(true);
    expect(flags.get('SF')).toBe(true);
    expect(flags.get('CF')).toBe(false);
    expect(flags.get('ZF')).toBe(false);

    flags.updateSub(0x0005, 0x0005, 0, true);
    expect(flags.get('ZF')).toBe(true);
    expect(flags.get('CF')).toBe(false);

    flags.updateSub(0x0003, 0x0005, 0, true);
    expect(flags.get('CF')).toBe(true);
    expect(flags.get('SF')).toBe(true);
    expect(flags.getChangedFlags().has('CF')).toBe(true);
  });
});

describe('Assembler8086 — Literals & Diagnostics', () => {
  it('parses emu8086 literals (hex, 0x, binary, octal, decimal, char)', () => {
    expect(parseNumberLiteral('0ABCDh').value).toBe(0xabcd);
    expect(parseNumberLiteral('0198Ch').value).toBe(0x198c);
    expect(parseNumberLiteral('0xFF').value).toBe(0xff);
    expect(parseNumberLiteral('11001111b').value).toBe(0b11001111);
    expect(parseNumberLiteral('77o').value).toBe(0o77);
    expect(parseNumberLiteral('77q').value).toBe(0o77);
    expect(parseNumberLiteral('-5').value).toBe(-5);
    expect(parseNumberLiteral("'A'").value).toBe(65);

    const badHex = parseNumberLiteral('ABCDh');
    expect(badHex.valid).toBe(false);
    expect(badHex.suggestion).toContain('0ABCDh');
  });

  it('produces clear line-numbered diagnostics for invalid 8086 code', () => {
    const asm = new Assembler8086();
    const badCode = [
      'ORG 100h',
      'MOV [SI], [DI]',
      'MOV AX, [CX]',
      'MOV AX, [BX+BP]',
      'MOV AX, BL',
      'MOV AX, ABCDh',
    ].join('\n');

    const res = asm.assemble(badCode);
    expect(res.success).toBe(false);
    expect(res.diagnostics.length).toBe(5);
    expect(res.diagnostics[0].lineNumber).toBe(2);
    expect(res.diagnostics[0].message).toContain('memoria a memoria');
    expect(res.diagnostics[1].lineNumber).toBe(3);
    expect(res.diagnostics[1].message).toContain('CX');
    expect(res.diagnostics[2].lineNumber).toBe(4);
    expect(res.diagnostics[3].lineNumber).toBe(5);
    expect(res.diagnostics[4].lineNumber).toBe(6);
    expect(res.diagnostics[4].suggestion).toContain('0ABCDh');
  });
});

describe('Cpu8086 — Execution, Interrupts, Strings, Segmented .EXE', () => {
  it('assembles and executes .COM program with CALL, LOOP, stack, and INT 21h', () => {
    const source = `
      ; Programa de prueba completo compatible con emu8086
      ORG 100h
      MOV AX, 0
      MOV CX, 5
      CALL sumar_serie
      PUSH AX
      POP BX
      MOV DX, OFFSET saludo
      MOV AH, 09h
      INT 21h
      MOV DL, '!'
      MOV AH, 02h
      INT 21h
      MOV AL, 0
      MOV DX, dato
      MOV AH, 4Ch
      INT 21h

      sumar_serie:
      ciclo:
          ADD AX, CX
          LOOP ciclo
          RET

      saludo DB 'Hola 8086$'
      dato   DW 0198Ch
    `;

    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);

    const io = new BufferedIoDevice();
    const cpu = new Cpu8086(io);
    cpu.loadProgram(prog);
    const steps = cpu.run();

    expect(steps).toBeGreaterThan(0);
    expect(cpu.isHalted()).toBe(true);
    expect(io.isExited()).toBe(true);
    expect(io.getExitCode()).toBe(0);
    expect(cpu.getRegisters().get('BX')).toBe(15);
    expect(cpu.getRegisters().get('DX')).toBe(0x198c);
    expect(io.getOutput()).toBe('Hola 8086!');

    const datoAddr = prog.symbolTable['DATO'];
    const cs = cpu.getRegisters().get('CS', false);
    expect(cpu.getMemory().readByte(cs, datoAddr)).toBe(0x8c);
    expect(cpu.getMemory().readByte(cs, datoAddr + 1)).toBe(0x19);
  });

  it('supports breakpoints, single step, and preserves CF on INC', () => {
    const source = [
      'ORG 100h',
      'MOV AX, 10',
      'STC',
      'INC AX',
      'HLT',
    ].join('\n');

    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);

    const cpu = new Cpu8086();
    cpu.loadProgram(prog);
    const line4Addr = prog.lineToAddress[4];
    cpu.addBreakpoint(line4Addr);

    cpu.run();
    expect(cpu.isHalted()).toBe(false);
    expect(cpu.getRegisters().get('IP', false)).toBe(line4Addr);
    expect(cpu.getRegisters().get('AX', false)).toBe(10);
    expect(cpu.getFlags().get('CF')).toBe(true);

    cpu.step();
    expect(cpu.getRegisters().get('AX', false)).toBe(11);
    expect(cpu.getFlags().get('CF')).toBe(true);
    expect(cpu.getRegisters().getChangedRegisters().has('AX')).toBe(true);
    expect(cpu.getFlags().getTouchedFlags().has('CF')).toBe(false);
  });

  it('supports INT 21h AH=01h and AH=0Ah both queued and interactively paused', () => {
    const source = `
      ORG 100h
      MOV AH, 01h
      INT 21h
      MOV CL, AL
      MOV DX, OFFSET buffer
      MOV AH, 0Ah
      INT 21h
      HLT
      buffer DB 10, 0, 10 DUP(0)
    `;

    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);

    // Flujo asíncrono sin entrada previa en cola (como en el navegador)
    const io = new BufferedIoDevice();
    const cpu = new Cpu8086(io);
    cpu.loadProgram(prog);
    cpu.run();

    expect(cpu.getPendingInput()?.kind).toBe('char');
    cpu.provideInputChar('Z');
    cpu.run();

    expect(cpu.getPendingInput()?.kind).toBe('line');
    cpu.provideInputLine('8086');
    cpu.run();

    expect(cpu.isHalted()).toBe(true);
    expect(cpu.getRegisters().get('CL')).toBe('Z'.charCodeAt(0));
    const cs = cpu.getRegisters().get('CS', false);
    const bufAddr = prog.symbolTable['BUFFER'];
    expect(cpu.getMemory().readByte(cs, bufAddr + 1)).toBe(4);
    expect(cpu.getMemory().readByte(cs, bufAddr + 2)).toBe('8'.charCodeAt(0));
    expect(cpu.getMemory().readByte(cs, bufAddr + 6)).toBe(0x0d);
  });

  it('executes string instructions (REP MOVSB, LODSB, STOSB), LDS/LES, and INT 10h', () => {
    const source = `
      ORG 100h
      CLD
      MOV SI, OFFSET src
      MOV DI, OFFSET dst
      MOV CX, 4
      REP MOVSB

      MOV DI, OFFSET fillbuf
      MOV AL, 'X'
      MOV CX, 3
      REP STOSB

      MOV SI, OFFSET fillbuf
      LODSB
      MOV BL, AL

      LES DI, ptr32
      LDS SI, ptr32

      MOV AH, 0Eh
      MOV AL, 'K'
      INT 10h
      HLT

      src     DB 'ABCD'
      dst     DB 4 DUP(0)
      fillbuf DB 3 DUP(0)
      ptr32   DW 1234h, 0500h
    `;

    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);

    const io = new BufferedIoDevice();
    const cpu = new Cpu8086(io);
    cpu.loadProgram(prog);
    cpu.run();

    expect(cpu.isHalted()).toBe(true);
    const cs = cpu.getRegisters().get('CS', false);
    const dstAddr = prog.symbolTable['DST'];
    expect(cpu.getMemory().readByte(cs, dstAddr)).toBe('A'.charCodeAt(0));
    expect(cpu.getMemory().readByte(cs, dstAddr + 3)).toBe('D'.charCodeAt(0));
    expect(cpu.getRegisters().get('BL')).toBe('X'.charCodeAt(0));
    expect(cpu.getRegisters().get('SI')).toBe(0x1234);
    expect(cpu.getRegisters().get('DS')).toBe(0x0500);
    expect(cpu.getRegisters().get('DI')).toBe(0x1234);
    expect(cpu.getRegisters().get('ES')).toBe(0x0500);
    expect(io.getOutput()).toBe('K');
  });

  it('assembles and runs .EXE segmented programs (.MODEL SMALL, .STACK, .DATA, .CODE, @DATA)', () => {
    const source = `
      .MODEL SMALL
      .STACK 100h
      .DATA
          msg DB 'Modo EXE OK$'
          num DW 42
      .CODE
      main PROC
          MOV AX, @DATA
          MOV DS, AX
          MOV DX, OFFSET msg
          MOV AH, 09h
          INT 21h
          MOV BX, num
          MOV AH, 4Ch
          INT 21h
      main ENDP
      END main
    `;

    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);
    expect(prog.programType).toBe('EXE');

    const io = new BufferedIoDevice();
    const cpu = new Cpu8086(io);
    cpu.loadProgram(prog);
    cpu.run();

    expect(cpu.isHalted()).toBe(true);
    expect(io.getOutput()).toBe('Modo EXE OK');
    expect(cpu.getRegisters().get('BX')).toBe(42);
    expect(cpu.getRegisters().get('DS')).toBe(prog.dataSegment);
  });

  it('executes arithmetic, signed jumps, shifts, and rotates accurately', () => {
    const source = `
      ORG 100h
      MOV AX, -5
      NEG AX          ; AX = 5
      MOV BX, 3
      IMUL BX         ; AX = 15
      MOV CL, 2
      SHL AX, CL      ; AX = 60
      MOV DX, 0
      MOV BX, 10
      DIV BX          ; AX = 6, DX = 0
      CMP AX, 5
      JG mayor
      MOV CX, 99
      JMP fin
      mayor:
      MOV CX, 1
      fin:
      MOV AL, 10000001b
      ROL AL, 1       ; AL = 00000011b = 3, CF = 1
      HLT
    `;
    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);

    const cpu = new Cpu8086();
    cpu.loadProgram(prog);
    cpu.run();

    expect(cpu.isHalted()).toBe(true);
    expect(cpu.getRegisters().get('CX')).toBe(1);
    expect(cpu.getRegisters().get('AL')).toBe(3);
    expect(cpu.getFlags().get('CF')).toBe(true);
  });
});
