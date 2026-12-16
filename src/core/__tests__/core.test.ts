import { describe, expect, it } from 'vitest';
import {
  Assembler8086,
  ATM_CARD_CMD,
  ATM_CARD_STATUS,
  ATM_CASH_CMD,
  ATM_CASH_STATUS,
  ATM_KEY_CODES,
  ATM_PORTS,
  ATM_RECEIPT_CMD,
  ATM_RECEIPT_STATUS,
  ATM_SIDE_BITS,
  BufferedIoDevice,
  Cpu8086,
  detectDeviceFromPorts,
  Flags,
  hasAtmPorts,
  IO_PORTS,
  Memory,
  parseNumberLiteral,
  PIXEL_PORTS,
  PortBusManager,
  PortCollisionError,
  Registers,
} from '../index';
import { EXAMPLE_TEMPLATES, PROJECT_TEMPLATES } from '../../ide/templates';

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

import {
  createDefaultComHelloWorldProject,
  loadWorkspaceFromStorage,
} from '../../ide/storage';
import { COM_HELLO_WORLD_TEMPLATE } from '../../ide/templates';

describe('Startup & .COM Hola Mundo Template', () => {
  it('starts with an empty workspace when no saved projects exist', () => {
    const ws = loadWorkspaceFromStorage();
    expect(ws.projects).toEqual([]);
    expect(ws.activeProjectId).toBeNull();
  });

  it('creates a valid .COM Hola Mundo project that assembles and prints Hola mundo!', () => {
    const project = createDefaultComHelloWorldProject();
    expect(project.files.length).toBe(1);
    expect(project.files[0].content).toContain('ORG 100h');
    expect(project.files[0].content).toContain('INT 21h');

    const prog = new Assembler8086().assemble(COM_HELLO_WORLD_TEMPLATE.files[0].content);
    expect(prog.success).toBe(true);
    expect(prog.programType).toBe('COM');
    expect(prog.initialIp).toBe(0x0100);

    const io = new BufferedIoDevice();
    const cpu = new Cpu8086(io);
    cpu.loadProgram(prog);
    cpu.run();

    expect(cpu.isHalted()).toBe(true);
    expect(io.isExited()).toBe(true);
    expect(io.getExitCode()).toBe(0);
    expect(io.getOutput()).toContain('Hola mundo!');
  });
});

describe('.COM Memory Layout, PSP & Top-Level RET', () => {
  it('initializes CS=DS=ES=SS, IP=0100h, SP=FFFEh, PSP INT 20h, and exits cleanly on RET', () => {
    const source = `
      ORG 100h
      MOV AX, 1234h
      RET
    `;
    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);
    expect(prog.programType).toBe('COM');

    const io = new BufferedIoDevice();
    const cpu = new Cpu8086(io);
    cpu.loadProgram(prog);

    const regs = cpu.getRegisters();
    const cs = regs.get('CS', false);
    expect(regs.get('DS', false)).toBe(cs);
    expect(regs.get('ES', false)).toBe(cs);
    expect(regs.get('SS', false)).toBe(cs);
    expect(regs.get('IP', false)).toBe(0x0100);
    expect(regs.get('SP', false)).toBe(0xfffe);
    expect(cpu.getMemory().readWord(cs, 0xfffe)).toBe(0x0000);
    expect(cpu.getMemory().readByte(cs, 0x0000)).toBe(0xcd);
    expect(cpu.getMemory().readByte(cs, 0x0001)).toBe(0x20);

    cpu.run();
    expect(cpu.isHalted()).toBe(true);
    expect(io.isExited()).toBe(true);
    expect(regs.get('AX', false)).toBe(0x1234);
  });

  it('supports $ location counter arithmetic in EQU and DW', () => {
    const source = `
      ORG 100h
      MOV CX, msg_len
      HLT
      msg DB 'ABCDE'
      msg_len EQU $ - msg
    `;
    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);

    const cpu = new Cpu8086();
    cpu.loadProgram(prog);
    cpu.run();
    expect(cpu.getRegisters().get('CX', false)).toBe(5);
  });
});

describe('MS-DOS INT 21h — Console, IVT, Clock & Virtual Filesystem', () => {
  it('handles AH=02h, 05h, 06h (out & DL=FFh poll), 07h, 0Bh, 0Ch', () => {
    const source = `
      ORG 100h
      ; Print 'P' to printer (AH=05h)
      MOV AH, 05h
      MOV DL, 'P'
      INT 21h

      ; Direct console output AH=06h DL='X'
      MOV AH, 06h
      MOV DL, 'X'
      INT 21h

      ; Direct console poll when empty -> ZF=1, AL=00h
      MOV AH, 06h
      MOV DL, 0FFh
      INT 21h
      JZ sin_tecla
      MOV BL, 99h
      JMP paso2
      sin_tecla:
      MOV BL, 11h

      paso2:
      ; Status check AH=0Bh when empty -> AL=00h
      MOV AH, 0Bh
      INT 21h
      MOV BH, AL

      ; Flush buffer AH=0Ch + invoke AL=07h (silent input)
      MOV AH, 0Ch
      MOV AL, 07h
      INT 21h
      MOV CL, AL
      HLT
    `;
    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);

    const io = new BufferedIoDevice();
    const cpu = new Cpu8086(io);
    cpu.loadProgram(prog);

    // Step through until just before AH=0Ch (poll empty first), then queue 'A' to verify flush
    for (let i = 0; i < 14; i++) {
      if (cpu.getPendingInput() || cpu.isHalted()) break;
      cpu.step();
    }
    io.queueInputChar('A'); // Will be flushed by AH=0Ch!
    cpu.run();

    expect(cpu.getPendingInput()?.kind).toBe('char');
    expect(cpu.getPendingInput()?.echo).toBe(false);
    cpu.provideInputChar('Q');
    cpu.run();

    expect(cpu.isHalted()).toBe(true);
    expect(io.getPrinterOutput()).toBe('P');
    expect(io.getOutput()).toBe('X'); // Q was silent (AH=07h)
    expect(cpu.getRegisters().get('BL', false)).toBe(0x11);
    expect(cpu.getRegisters().get('BH', false)).toBe(0x00);
    expect(cpu.getRegisters().get('CL', false)).toBe('Q'.charCodeAt(0));
  });

  it('handles AH=0Eh/19h drives, AH=25h/35h IVT + IRET, AH=2Ah date, AH=2Ch time', () => {
    const source = `
      ORG 100h
      ; Drive select A: (0) -> returns drive count in AL
      MOV AH, 0Eh
      MOV DL, 0
      INT 21h
      MOV CL, AL

      ; Get current drive AH=19h -> AL=0
      MOV AH, 19h
      INT 21h
      MOV CH, AL

      ; Set & get custom INT 60h vector (AH=25h / AH=35h)
      MOV AX, 2560h
      MOV DX, OFFSET mi_int
      INT 21h
      MOV AX, 3560h
      INT 21h
      PUSH CX
      INT 60h

      ; Date & time
      MOV AH, 2Ah
      INT 21h
      PUSH CX     ; year
      MOV AH, 2Ch
      INT 21h
      POP DX      ; year -> DX
      POP CX      ; restore CL/CH drive results
      HLT

      mi_int:
      MOV SI, 0CAFEh
      IRET
    `;
    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);

    const cpu = new Cpu8086();
    cpu.loadProgram(prog);
    cpu.run();

    expect(cpu.isHalted()).toBe(true);
    const regs = cpu.getRegisters();
    expect(regs.get('CL', false)).toBe(3); // A:, B:, C:
    expect(regs.get('CH', false)).toBe(0); // A:
    expect(regs.get('ES', false)).toBe(regs.get('CS', false));
    expect(regs.get('BX', false)).toBe(prog.symbolTable['MI_INT']);
    expect(regs.get('SI', false)).toBe(0xcafe);
    expect(regs.get('DX', false)).toBeGreaterThanOrEqual(1980);
  });

  it('handles full VFS lifecycle: mkdir (39h), chdir (3Bh), getcwd (47h), create (3Ch), write (40h), seek (42h), read (3Fh), close (3Eh), rename (56h), delete (41h), rmdir (3Ah)', () => {
    const source = `
      ORG 100h
      ; Create directory TEST
      MOV AH, 39h
      MOV DX, OFFSET dir_name
      INT 21h
      JNC step2
      JMP error
      step2:

      ; Change directory to TEST
      MOV AH, 3Bh
      MOV DX, OFFSET dir_name
      INT 21h
      JNC step3
      JMP error
      step3:

      ; Get current directory into cwd_buf (DL=0 default drive)
      MOV AH, 47h
      MOV DL, 0
      MOV SI, OFFSET cwd_buf
      INT 21h
      JC error

      ; Create file DATOS.TXT (AH=3Ch, CX=0)
      MOV AH, 3Ch
      MOV CX, 0
      MOV DX, OFFSET file1
      INT 21h
      JC error
      MOV BX, AX      ; handle

      ; Write 5 bytes "HELLO" (AH=40h)
      MOV AH, 40h
      MOV CX, 5
      MOV DX, OFFSET payload
      INT 21h
      JC error

      ; Seek back to start (AH=42h, AL=0, CX:DX=0)
      MOV AH, 42h
      MOV AL, 0
      MOV CX, 0
      MOV DX, 0
      INT 21h
      JC error

      ; Read 5 bytes into read_buf (AH=3Fh)
      MOV AH, 3Fh
      MOV CX, 5
      MOV DX, OFFSET read_buf
      INT 21h
      JC error
      MOV SI, AX      ; bytes read = 5

      ; Close handle (AH=3Eh)
      MOV AH, 3Eh
      INT 21h
      JC error

      ; Rename DATOS.TXT -> NUEVO.TXT (AH=56h, DS:DX -> ES:DI)
      MOV AH, 56h
      MOV DX, OFFSET file1
      MOV DI, OFFSET file2
      INT 21h
      JC error

      ; Open NUEVO.TXT read-only (AH=3Dh, AL=0) and close
      MOV AH, 3Dh
      MOV AL, 0
      MOV DX, OFFSET file2
      INT 21h
      JC error
      MOV BX, AX
      MOV AH, 3Eh
      INT 21h

      ; Delete NUEVO.TXT (AH=41h)
      MOV AH, 41h
      MOV DX, OFFSET file2
      INT 21h
      JC error

      ; Return to root "\\" and rmdir TEST (AH=3Ah)
      MOV AH, 3Bh
      MOV DX, OFFSET root_dir
      INT 21h
      MOV AH, 3Ah
      MOV DX, OFFSET dir_name
      INT 21h
      JC error

      MOV AX, 1111h
      HLT
      error:
      MOV AX, 0EEEEh
      HLT

      dir_name DB 'TEST', 0
      root_dir DB '\\', 0
      file1    DB 'DATOS.TXT', 0
      file2    DB 'NUEVO.TXT', 0
      payload  DB 'HELLO'
      cwd_buf  DB 64 DUP(0)
      read_buf DB 16 DUP(0)
    `;
    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);

    const cpu = new Cpu8086();
    cpu.loadProgram(prog);
    cpu.run();

    expect(cpu.isHalted()).toBe(true);
    expect(cpu.getRegisters().get('AX', false)).toBe(0x1111);
    expect(cpu.getRegisters().get('SI', false)).toBe(5);

    const cs = cpu.getRegisters().get('CS', false);
    const readOff = prog.symbolTable['READ_BUF'];
    const readStr = String.fromCharCode(
      cpu.getMemory().readByte(cs, readOff),
      cpu.getMemory().readByte(cs, readOff + 1),
      cpu.getMemory().readByte(cs, readOff + 2),
      cpu.getMemory().readByte(cs, readOff + 3),
      cpu.getMemory().readByte(cs, readOff + 4),
    );
    expect(readStr).toBe('HELLO');

    const cwdOff = prog.symbolTable['CWD_BUF'];
    const cwdStr = String.fromCharCode(
      cpu.getMemory().readByte(cs, cwdOff),
      cpu.getMemory().readByte(cs, cwdOff + 1),
      cpu.getMemory().readByte(cs, cwdOff + 2),
      cpu.getMemory().readByte(cs, cwdOff + 3),
    );
    expect(cwdStr).toBe('TEST');
  });
});

describe('BIOS Interrupts (INT 10h-20h) & Mouse (INT 33h)', () => {
  it('supports INT 10h text/graphics modes, pixels (0Ch/0Dh), cursor, char/string out, and scroll', () => {
    const source = `
      ORG 100h
      ; Set mode 13h (320x200 256-color)
      MOV AX, 0013h
      INT 10h

      ; Draw pixel at (10, 20) color 0Eh and read back
      MOV AH, 0Ch
      MOV AL, 0Eh
      MOV BH, 0
      MOV CX, 10
      MOV DX, 20
      INT 10h

      MOV AH, 0Dh
      MOV BH, 0
      MOV CX, 10
      MOV DX, 20
      INT 10h
      MOV DL, AL      ; save pixel color in DL

      ; Switch back to text mode 03h, move cursor, write char & read char/attr
      PUSH DX
      MOV AX, 0003h
      INT 10h
      MOV AH, 02h
      MOV BH, 0
      MOV DH, 2
      MOV DL, 5
      INT 10h

      MOV AH, 09h
      MOV AL, 'Z'
      MOV BH, 0
      MOV BL, 1Fh
      MOV CX, 3
      INT 10h

      MOV AH, 08h
      MOV BH, 0
      INT 10h      ; AL='Z', AH=1Fh

      ; Check video state AH=0Fh -> AL=03h, AH=80
      PUSH AX
      MOV AH, 0Fh
      INT 10h
      MOV CX, AX   ; CL=03h, CH=80
      POP AX
      POP DX       ; restore DL=0Eh pixel color
      HLT
    `;
    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);

    const cpu = new Cpu8086();
    cpu.loadProgram(prog);
    cpu.run();

    expect(cpu.isHalted()).toBe(true);
    expect(cpu.getRegisters().get('DL', false)).toBe(0x0e);
    expect(cpu.getRegisters().get('AL', false)).toBe('Z'.charCodeAt(0));
    expect(cpu.getRegisters().get('AH', false)).toBe(0x1f);
    expect(cpu.getRegisters().get('CL', false)).toBe(0x03);
    expect(cpu.getRegisters().get('CH', false)).toBe(80);
  });

  it('supports INT 11h, INT 12h, INT 13h (write & read sector), INT 15h/86h, INT 16h, INT 1Ah, INT 19h, INT 20h', () => {
    const source = `
      ORG 100h
      INT 11h
      MOV DI, AX      ; equipment word
      INT 12h
      MOV SI, AX      ; 640 KB

      ; Write 1 sector from write_sec to floppy drive 0, C=0, H=0, S=2
      MOV AH, 03h
      MOV AL, 1
      MOV CH, 0
      MOV CL, 2
      MOV DH, 0
      MOV DL, 0
      MOV BX, OFFSET write_sec
      INT 13h

      ; Read back into read_sec
      MOV AH, 02h
      MOV AL, 1
      MOV CH, 0
      MOV CL, 2
      MOV DH, 0
      MOV DL, 0
      MOV BX, OFFSET read_sec
      INT 13h

      ; INT 15h AH=86h wait 50,000 us (50ms)
      MOV AH, 86h
      MOV CX, 0
      MOV DX, 50000
      INT 15h

      ; INT 1Ah AH=00h system clock ticks
      MOV AH, 00h
      INT 1Ah

      ; INT 16h AH=01h peek then AH=00h read
      MOV AH, 01h
      INT 16h
      JZ no_key
      MOV AH, 00h
      INT 16h
      MOV BL, AL
      JMP done
      no_key:
      MOV BL, 0
      done:
      INT 20h

      write_sec DB 'SECTOR2', 505 DUP(0)
      read_sec  DB 512 DUP(0)
    `;
    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);

    const io = new BufferedIoDevice();
    io.queueInputChar('M');
    const cpu = new Cpu8086(io);
    cpu.loadProgram(prog);
    cpu.run();

    expect(cpu.isHalted()).toBe(true);
    expect(io.isExited()).toBe(true);
    expect(cpu.getRegisters().get('SI', false)).toBe(640);
    expect(cpu.getRegisters().get('DI', false)).toBe(0x4021);
    expect(cpu.getRegisters().get('BL', false)).toBe('M'.charCodeAt(0));
    expect(cpu.consumePendingDelayMs()).toBe(50);

    const cs = cpu.getRegisters().get('CS', false);
    const readOff = prog.symbolTable['READ_SEC'];
    const secStr = String.fromCharCode(
      cpu.getMemory().readByte(cs, readOff),
      cpu.getMemory().readByte(cs, readOff + 1),
      cpu.getMemory().readByte(cs, readOff + 2),
      cpu.getMemory().readByte(cs, readOff + 3),
      cpu.getMemory().readByte(cs, readOff + 4),
      cpu.getMemory().readByte(cs, readOff + 5),
      cpu.getMemory().readByte(cs, readOff + 6),
    );
    expect(secStr).toBe('SECTOR2');
  });

  it('supports INT 33h mouse initialization, show/hide, and Mode 13h X-coordinate doubling', () => {
    const source = `
      ORG 100h
      MOV AX, 0013h
      INT 10h
      MOV AX, 0000h
      INT 33h
      MOV SI, AX      ; FFFFh
      MOV DI, BX      ; 2 buttons
      MOV AX, 0001h
      INT 33h
      MOV AX, 0003h
      INT 33h
      HLT
    `;
    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);

    const cpu = new Cpu8086();
    cpu.loadProgram(prog);

    // Step until after INT 33h AX=0001h (8 instructions), then inject mouse state
    for (let i = 0; i < 8; i++) cpu.step();
    cpu.getMouse().setPosition(150, 80);
    cpu.getMouse().setButtons(1);
    // Execute MOV AX, 0003h then INT 33h (stop right after INT 33h before HLT resets snapshot)
    cpu.step();
    cpu.step();

    expect(cpu.getRegisters().get('SI', false)).toBe(0xffff);
    expect(cpu.getRegisters().get('DI', false)).toBe(2);
    expect(cpu.getMouse().visible).toBe(true);
    expect(cpu.getRegisters().get('CX', false)).toBe(300); // 150 * 2 in Mode 13h
    expect(cpu.getRegisters().get('DX', false)).toBe(80);
    expect(cpu.getRegisters().get('BX', false)).toBe(1);
    expect(cpu.getRegisters().getChangedRegisters().has('CX')).toBe(true);

    cpu.run();
    expect(cpu.isHalted()).toBe(true);
  });
});

describe('Assembler8086 — Compilation vs Logic Error Differentiation', () => {
  it('flags INT 21 and ORG 100 without h suffix as LOGIC warnings that still compile and run', () => {
    const prog = new Assembler8086().assemble([
      'ORG 100',
      'MOV AH, 09h',
      'INT 21',
      'RET',
    ].join('\n'));

    expect(prog.success).toBe(true);
    expect(prog.orgOffset).toBe(100);
    expect(
      prog.diagnostics.some(
        (d) => d.severity === 'WARNING' && d.category === 'LOGIC' && d.message.includes('ORG 100'),
      ),
    ).toBe(true);
    expect(
      prog.diagnostics.some(
        (d) => d.severity === 'WARNING' && d.category === 'LOGIC' && d.message.includes('INT 21'),
      ),
    ).toBe(true);
    // Encodes CD 15 (INT 15h = decimal 21) so user can observe the bug at runtime
    expect(Array.from(prog.machineCode)).toContain(0xcd);
    expect(Array.from(prog.machineCode)).toContain(21);

    const explicitDec = new Assembler8086().assemble([
      'ORG 100h',
      'INT 21d',
      'HLT',
    ].join('\n'));
    expect(explicitDec.success).toBe(true);
    expect(explicitDec.diagnostics.some((d) => d.message.includes('21d'))).toBe(false);
  });

  it('rejects true syntax/encoding errors with COMPILATION errors and success=false', () => {
    const mismatch = new Assembler8086().assemble([
      'ORG 100h',
      'MOV AX, BL',
      'RET',
    ].join('\n'));
    expect(mismatch.success).toBe(false);
    expect(
      mismatch.diagnostics.some(
        (d) => d.severity === 'ERROR' && d.category === 'COMPILATION',
      ),
    ).toBe(true);

    const memToMem = new Assembler8086().assemble([
      'ORG 100h',
      'MOV [SI], [DI]',
      'RET',
    ].join('\n'));
    expect(memToMem.success).toBe(false);
    expect(
      memToMem.diagnostics.some(
        (d) => d.severity === 'ERROR' && d.category === 'COMPILATION',
      ),
    ).toBe(true);
  });

  it('flags DIV by zero and AH=09h missing $ as LOGIC warnings while still allowing execution', () => {
    const divZero = new Assembler8086().assemble([
      'ORG 100h',
      'MOV AX, 10',
      'MOV BL, 0',
      'DIV BL',
      'HLT',
    ].join('\n'));
    expect(divZero.success).toBe(true);
    expect(
      divZero.diagnostics.some(
        (d) => d.severity === 'WARNING' && d.category === 'LOGIC' && d.message.includes('división por cero'),
      ),
    ).toBe(true);

    const missingDollar = new Assembler8086().assemble([
      'ORG 100h',
      'MOV DX, OFFSET saludo',
      'MOV AH, 09h',
      'INT 21h',
      'RET',
      "saludo DB 'Hola sin dolar'",
    ].join('\n'));
    expect(missingDollar.success).toBe(true);
    expect(
      missingDollar.diagnostics.some(
        (d) => d.severity === 'WARNING' && d.category === 'LOGIC' && d.message.includes("no termina en '$'"),
      ),
    ).toBe(true);
  });

  it('detects static infinite loops (JMP $ and unconditional backward JMP) as LOGIC warnings', () => {
    const selfJump = new Assembler8086().assemble([
      'ORG 100h',
      'JMP $',
    ].join('\n'));
    expect(selfJump.success).toBe(true);
    expect(
      selfJump.diagnostics.some(
        (d) => d.severity === 'WARNING' && d.category === 'LOGIC' && d.message.includes('JMP $'),
      ),
    ).toBe(true);

    const backJump = new Assembler8086().assemble([
      'ORG 100h',
      'bucle:',
      'MOV DX, OFFSET msg',
      'MOV AH, 09h',
      'INT 21h',
      'JMP bucle',
      "msg DB 'Hola$'",
    ].join('\n'));
    expect(backJump.success).toBe(true);
    expect(
      backJump.diagnostics.some(
        (d) => d.severity === 'WARNING' && d.category === 'LOGIC' && d.message.includes('JMP bucle'),
      ),
    ).toBe(true);

    const boundedLoop = new Assembler8086().assemble([
      'ORG 100h',
      'MOV CX, 3',
      'ciclo:',
      'INC AX',
      'LOOP ciclo',
      'RET',
    ].join('\n'));
    expect(boundedLoop.success).toBe(true);
    expect(
      boundedLoop.diagnostics.some((d) => d.message.includes('bucle infinito')),
    ).toBe(false);
  });

  it('warns on code fallthrough into DB data, uninitialized AH on INT 21h, and EXE @DATA without DS', () => {
    const fallthrough = new Assembler8086().assemble([
      'ORG 100h',
      'INT 21h',
      "msg DB 'Hola$'",
    ].join('\n'));
    expect(fallthrough.success).toBe(true);
    expect(fallthrough.diagnostics.some((d) => d.severity === 'WARNING' && d.category === 'LOGIC' && d.message.includes('sin asignar'))).toBe(true);
    expect(fallthrough.diagnostics.some((d) => d.severity === 'WARNING' && d.category === 'LOGIC' && d.message.includes('continúa directo hacia los datos'))).toBe(true);

    const missingDs = new Assembler8086().assemble([
      '.MODEL SMALL',
      '.DATA',
      "msg DB 'OK$'",
      '.CODE',
      'main PROC',
      'MOV AX, @DATA',
      'MOV DX, OFFSET msg',
      'MOV AH, 09h',
      'INT 21h',
      'MOV AH, 4Ch',
      'INT 21h',
      'main ENDP',
      'END main',
    ].join('\n'));
    expect(missingDs.success).toBe(true);
    expect(missingDs.diagnostics.some((d) => d.severity === 'WARNING' && d.category === 'LOGIC' && d.message.includes('segmento de datos DS'))).toBe(true);
  });
});

describe('Memory — Last Write Segment:Offset Tracking', () => {
  it('tracks exact segment, offset, physical address, and length across writes and clearLastWrite', () => {
    const mem = new Memory();
    expect(mem.getLastWriteSegment()).toBe(-1);
    expect(mem.getLastWriteOffset()).toBe(-1);

    mem.writeByte(0x0700, 0x0250, 0x41);
    expect(mem.getLastWriteSegment()).toBe(0x0700);
    expect(mem.getLastWriteOffset()).toBe(0x0250);
    expect(mem.getLastWriteAddress()).toBe(0x07250);
    expect(mem.getLastWriteLength()).toBe(1);

    mem.writeWord(0x0b800, 0x0010, 0x1f41);
    expect(mem.getLastWriteSegment()).toBe(0xb800);
    expect(mem.getLastWriteOffset()).toBe(0x0010);
    expect(mem.getLastWriteAddress()).toBe(0xb8010);
    expect(mem.getLastWriteLength()).toBe(2);

    mem.clearLastWrite();
    expect(mem.getLastWriteSegment()).toBe(-1);
    expect(mem.getLastWriteOffset()).toBe(-1);
    expect(mem.getLastWriteAddress()).toBe(-1);
    expect(mem.getLastWriteLength()).toBe(0);
  });

  it('records segment:offset for CPU memory writes and stack pushes', () => {
    const source = `
      ORG 100h
      MOV BX, OFFSET buf
      MOV BYTE PTR [BX], 'Z'
      MOV AX, 1234h
      PUSH AX
      HLT
      buf DB 0
    `;
    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);

    const cpu = new Cpu8086();
    cpu.loadProgram(prog);
    const cs = cpu.getRegisters().get('CS', false);
    const bufOff = prog.symbolTable['BUF'];

    // MOV BX, OFFSET buf
    cpu.step();
    expect(cpu.getMemory().getLastWriteAddress()).toBe(-1);

    // MOV BYTE PTR [BX], 'Z'
    cpu.step();
    expect(cpu.getMemory().getLastWriteSegment()).toBe(cs);
    expect(cpu.getMemory().getLastWriteOffset()).toBe(bufOff);
    expect(cpu.getMemory().getLastWriteLength()).toBe(1);

    // MOV AX, 1234h
    cpu.step();
    // PUSH AX
    cpu.step();
    const sp = cpu.getRegisters().get('SP', false);
    const ss = cpu.getRegisters().get('SS', false);
    expect(cpu.getMemory().getLastWriteSegment()).toBe(ss);
    expect(cpu.getMemory().getLastWriteOffset()).toBe(sp);
    expect(cpu.getMemory().getLastWriteLength()).toBe(2);
  });

  it('tracks persistent program RAM writes (prev -> curr) even after RET finishes', () => {
    const source = `
      ORG 100h
      MOV DX, 21h
      MOV [0120h], DX
      MOV CX, 22h
      ADD DX, CX
      MOV [0120h], DX
      RET
    `;
    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);

    const cpu = new Cpu8086();
    cpu.loadProgram(prog);
    cpu.run();

    expect(cpu.isHalted()).toBe(true);
    expect(cpu.getRegisters().get('DX', false)).toBe(0x0043);
    expect(cpu.getMemory().readWord(0x0700, 0x0120)).toBe(0x0043);

    const lowRec = cpu.getMemory().getProgramWriteAt(Memory.physicalAddress(0x0700, 0x0120));
    expect(lowRec).toBeDefined();
    expect(lowRec?.prev).toBe(0x21);
    expect(lowRec?.curr).toBe(0x43);
    expect(lowRec?.writeCount).toBe(2);
  });
});

describe('I/O Ports (IN/OUT) & Virtual Hardware Devices', () => {
  it('assembles and executes IN/OUT with imm8 and DX for 8-bit and 16-bit registers', () => {
    const source = `
      ORG 100h
      PORT_MIN EQU 0A3h
      MOV AL, 2
      OUT PORT_MIN, AL
      MOV DX, 00A3h
      IN AL, DX
      MOV BL, AL
      MOV AX, 020Fh
      OUT 0A2h, AX
      MOV DX, 00A2h
      IN AX, DX
      RET
    `;
    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);
    expect(prog.usesIoPorts).toBe(true);
    expect(prog.usedPorts).toContain(IO_PORTS.MW_ACTUATORS);
    expect(prog.usedPorts).toContain(IO_PORTS.MW_DISP_MIN);

    const cpu = new Cpu8086();
    cpu.loadProgram(prog);
    cpu.run();

    expect(cpu.isHalted()).toBe(true);
    expect(cpu.getRegisters().get('BL', false)).toBe(2);
    expect(cpu.getRegisters().get('AX', false)).toBe(0x020f);
    expect(cpu.getDevices().microwave.displayMinutes).toBe(2);
    expect(cpu.getDevices().microwave.actuatorMask & 0x0f).toBe(0x0f);
  });

  it('compiles all base project templates and hardware examples cleanly without errors', () => {
    const asm = new Assembler8086();
    for (const tpl of [...PROJECT_TEMPLATES, ...EXAMPLE_TEMPLATES]) {
      for (const file of tpl.files) {
        const res = asm.assemble(file.content);
        expect(
          res.success,
          `Template ${tpl.id}/${file.name} failed: ${JSON.stringify(res.diagnostics)}`,
        ).toBe(true);
        expect(res.diagnostics.filter((d) => d.severity === 'ERROR').length).toBe(0);
      }
    }
  });

  it('runs the Microwave example interactively (keypad, spinning plate, timer countdown, and stop)', () => {
    const mwTpl = EXAMPLE_TEMPLATES.find((t) => t.id === 'microondas-realista');
    expect(mwTpl).toBeDefined();
    const prog = new Assembler8086().assemble(mwTpl!.files[0].content);
    expect(prog.success).toBe(true);
    expect(detectDeviceFromPorts(prog.usedPorts ?? [])).toBe('microwave');

    const cpu = new Cpu8086();
    cpu.loadProgram(prog);
    const devices = cpu.getDevices();

    // Enter 00:02 and press START ('2', 'S')
    devices.pressMicrowaveKey('2');
    devices.pressMicrowaveKey('S');

    for (let i = 0; i < 300; i++) cpu.step();
    expect(devices.microwave.displayMinutes).toBe(0);
    expect(devices.microwave.displaySeconds).toBe(2);
    expect((devices.microwave.actuatorMask & 0x01) !== 0).toBe(true); // Magnetron ON
    expect((devices.microwave.actuatorMask & 0x02) !== 0).toBe(true); // Turntable ON

    const angleStart = devices.microwave.turntableAngle;
    // Advance 1s -> dish rotates & counts down to 00:01
    for (let i = 0; i < 5; i++) devices.tick(200);
    expect(devices.microwave.turntableAngle).not.toBe(angleStart);
    for (let i = 0; i < 200; i++) cpu.step();
    expect(devices.microwave.displaySeconds).toBe(1);

    // Advance 1 more second -> reaches 00:00, rotation stops, statusMode=5 (TERMINADO)
    for (let i = 0; i < 5; i++) devices.tick(200);
    for (let i = 0; i < 200; i++) cpu.step();
    expect(devices.microwave.displaySeconds).toBe(0);
    expect((devices.microwave.actuatorMask & 0x02) === 0).toBe(true); // Rotation stopped
    expect(devices.microwave.statusMode).toBe(5);

    const stoppedAngle = devices.microwave.turntableAngle;
    devices.tick(200);
    expect(devices.microwave.turntableAngle).toBe(stoppedAngle);
  });

  it('runs the Toaster example interactively (lever latch, coil glow, bread browning, and pop-up ejection)', () => {
    const toastTpl = EXAMPLE_TEMPLATES.find((t) => t.id === 'tostadora-electrica');
    expect(toastTpl).toBeDefined();
    const prog = new Assembler8086().assemble(toastTpl!.files[0].content);
    expect(prog.success).toBe(true);
    expect(detectDeviceFromPorts(prog.usedPorts ?? [])).toBe('toaster');

    const cpu = new Cpu8086();
    cpu.loadProgram(prog);
    const devices = cpu.getDevices();

    // Set dial level 1 -> (1 * 2) + 1 = 3 seconds, lower lever
    devices.setToasterDial(1);
    devices.pressToasterLever();

    for (let i = 0; i < 250; i++) cpu.step();
    expect(devices.toaster.remainingSeconds).toBe(3);
    expect((devices.toaster.actuatorMask & 0x01) !== 0).toBe(true); // Electromagnet latched
    expect((devices.toaster.actuatorMask & 0x02) !== 0).toBe(true); // Heating coils ON

    // Advance 3 seconds -> coils glow, bread browns, timer reaches 0 and bread pops up
    for (let sec = 0; sec < 3; sec++) {
      for (let i = 0; i < 5; i++) devices.tick(200);
      for (let i = 0; i < 200; i++) cpu.step();
    }
    expect(devices.toaster.toastBrowning).toBeGreaterThan(10);
    expect(devices.toaster.remainingSeconds).toBe(0);
    expect((devices.toaster.actuatorMask & 0x01) === 0).toBe(true); // Electromagnet released
    expect((devices.toaster.actuatorMask & 0x02) === 0).toBe(true); // Coils OFF

    // Lever pops back up to 0
    for (let i = 0; i < 5; i++) devices.tick(100);
    expect(devices.toaster.leverProgress).toBe(0);
  });
});

describe('Far Conditional Jumps (.COM), Configurable Peripherals & ATM', () => {
  it('automatically relaxes forward & backward conditional jumps and LOOP beyond 128 bytes in .COM', () => {
    const nopBlock = Array.from({ length: 150 }, () => 'NOP').join('\n');
    const source = `
      ORG 100h
      MOV AX, 5
      CMP AX, 5
      JE salto_lejano_adelante
      MOV BX, 9999h
      JMP fin
      ${nopBlock}
      salto_lejano_adelante:
      MOV BX, 1111h
      MOV CX, 3
      bucle_lejano:
      INC DX
      ${nopBlock}
      LOOP bucle_lejano
      fin:
      RET
    `;

    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);
    expect(prog.diagnostics.filter((d) => d.severity === 'ERROR').length).toBe(0);

    const cpu = new Cpu8086();
    cpu.loadProgram(prog);
    cpu.run();

    expect(cpu.isHalted()).toBe(true);
    expect(cpu.getRegisters().get('BX', false)).toBe(0x1111);
    expect(cpu.getRegisters().get('DX', false)).toBe(3);
  });

  it('parses @PERIFERICO directives and supports runtime F0h-F2h plug-and-play peripherals', () => {
    const source = `
      ; @PERIFERICO 7SEG 20h DEC "Saldo", LEDS 10h "Estado", KEYPAD 30h "Teclado"
      ORG 100h
      ; Leer tecla desde puerto 30h
      IN AL, 30h
      MOV BL, AL
      ; Activar botones en puerto 35h mediante controlador F0h..F2h
      MOV AL, 4
      OUT 0F0h, AL
      MOV AL, 35h
      OUT 0F1h, AL
      MOV AL, 1
      OUT 0F2h, AL
      ; Escribir a LEDs y Display 7-Seg
      MOV AL, 0AAh
      OUT 10h, AL
      MOV AX, 1250
      OUT 20h, AX
      IN AL, 35h
      MOV BH, AL
      RET
    `;
    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);
    expect(detectDeviceFromPorts(prog.usedPorts ?? [])).toBeNull();
    expect(prog.declaredPeripherals?.length).toBe(3);

    const cpu = new Cpu8086();
    cpu.loadProgram(prog);
    const devices = cpu.getDevices();
    devices.pushPeripheralKey(0x30, '7'.charCodeAt(0));
    devices.pushPeripheralKey(0x35, '2'.charCodeAt(0));

    cpu.run();
    expect(cpu.isHalted()).toBe(true);
    expect(cpu.getRegisters().get('BL', false)).toBe('7'.charCodeAt(0));
    expect(cpu.getRegisters().get('BH', false)).toBe('2'.charCodeAt(0));
    expect(devices.getPortByte(0x10)).toBe(0xaa);
    expect(devices.getPortWriteInfo(0x20)?.value).toBe(1250);
    expect(devices.getActivePeripherals().some((p) => p.kind === 'buttons' && p.port === 0x35)).toBe(
      true,
    );
  });

  it('runs the Cajero Automático (ATM) example with 7-seg, LEDs, buttons, and console without forcing Microwave UI', () => {
    const atmTpl = EXAMPLE_TEMPLATES.find((t) => t.id === 'cajero-automatico');
    expect(atmTpl).toBeDefined();

    const prog = new Assembler8086().assemble(atmTpl!.files[0].content);
    expect(prog.success).toBe(true);
    expect(detectDeviceFromPorts(prog.usedPorts ?? [])).toBeNull();

    const io = new BufferedIoDevice();
    const cpu = new Cpu8086(io);
    cpu.loadProgram(prog);
    const devices = cpu.getDevices();

    // Run menu init
    for (let i = 0; i < 40; i++) cpu.step();
    expect(devices.getPortWriteInfo(0x20)?.value).toBe(1000);
    expect(devices.getPortByte(0x10)).toBe(0x01);

    // Press button '2' (Withdraw $100 -> 900)
    devices.pushPeripheralKey(0x31, '2'.charCodeAt(0));
    for (let i = 0; i < 200; i++) cpu.step();
    expect(devices.getPortWriteInfo(0x20)?.value).toBe(900);
    expect(devices.getPortByte(0x10)).toBe(0x02);

    // Send keyboard key '3' (Deposit $100 -> 1000), then '4' (Exit)
    io.queueInputChar('3');
    for (let i = 0; i < 250; i++) cpu.step();
    expect(devices.getPortWriteInfo(0x20)?.value).toBe(1000);
    expect(devices.getPortByte(0x10)).toBe(0x04);

    devices.pushPeripheralKey(0x31, '4'.charCodeAt(0));
    cpu.run();
    expect(cpu.isHalted()).toBe(true);
    expect(io.getOutput()).toContain('CAJERO AUTOMATICO 8086');
    expect(io.getOutput()).toContain('900');
    expect(io.getOutput()).toContain('1000');
  });

  it('queues UI screen cell and button clicks across ports F0h-F5h and configurable custom mirror port', () => {
    const source = `
      ORG 100h
      IN AL, 0F0h       ; 1st click code
      MOV BL, AL
      IN AX, 0F1h       ; AL=row, AH=col
      MOV DX, AX
      IN AL, 0F4h       ; charCode
      MOV CL, AL
      IN AL, 0F5h       ; source
      MOV CH, AL
      IN AL, 60h        ; configurable custom mirror port
      MOV BH, AL
      IN AL, 0F0h       ; queue now empty -> 0
      RET
    `;
    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);
    expect(detectDeviceFromPorts(prog.usedPorts ?? [])).toBeNull();

    const cpu = new Cpu8086();
    cpu.loadProgram(prog);
    const devices = cpu.getDevices();
    devices.setCustomClickPort(0x60);

    devices.pushUiClick({
      row: 12,
      col: 34,
      charCode: 'K'.charCodeAt(0),
      source: 1,
      label: 'Pantalla BIOS F12 C34',
    });

    expect(devices.getUiClickQueueLength()).toBe(1);
    expect(devices.getLatestUiClick()?.code).toBe('K'.charCodeAt(0));

    cpu.run();
    expect(cpu.isHalted()).toBe(true);

    const regs = cpu.getRegisters();
    expect(regs.get('BL', false)).toBe('K'.charCodeAt(0));
    expect(regs.get('DL', false)).toBe(12);
    expect(regs.get('DH', false)).toBe(34);
    expect(regs.get('CL', false)).toBe('K'.charCodeAt(0));
    expect(regs.get('CH', false)).toBe(1);
    expect(regs.get('BH', false)).toBe('K'.charCodeAt(0));
    expect(regs.get('AL', false)).toBe(0);
    expect(devices.getUiClickQueueLength()).toBe(0);
  });

  it('captures OUT 80h/81h responses for User Interface without triggering external appliance layouts', () => {
    const source = `
      ORG 100h
      MOV AL, 05h
      OUT 80h, AL
      MOV AL, 'A'
      OUT 81h, AL
      RET
    `;
    const prog = new Assembler8086().assemble(source);
    expect(prog.success).toBe(true);
    expect(detectDeviceFromPorts(prog.usedPorts ?? [])).toBeNull();

    const cpu = new Cpu8086();
    cpu.loadProgram(prog);
    cpu.run();
    expect(cpu.isHalted()).toBe(true);

    const devices = cpu.getDevices();
    const outPorts = devices.getUiOutputPorts();
    expect(outPorts.find((p) => p.port === 0x80)?.value).toBe(0x05);
    expect(outPorts.find((p) => p.port === 0x81)?.value).toBe('A'.charCodeAt(0));
    expect(devices.getPortLogs().some((l) => l.dir === 'OUT' && l.port === 0x80 && l.value === 0x05)).toBe(
      true,
    );
    expect(
      devices
        .getPortLogs()
        .some((l) => l.dir === 'OUT' && l.port === 0x81 && l.value === 'A'.charCodeAt(0)),
    ).toBe(true);
  });

  it('runs pantalla-clics-io template responding to BIOS screen cell click, UI button click, and keyboard exit', () => {
    const tpl = EXAMPLE_TEMPLATES.find((t) => t.id === 'pantalla-clics-io');
    expect(tpl).toBeDefined();

    const prog = new Assembler8086().assemble(tpl!.files[0].content);
    expect(prog.success).toBe(true);
    expect(prog.declaredPeripherals?.length ?? 0).toBe(0);
    expect(detectDeviceFromPorts(prog.usedPorts ?? [])).toBeNull();

    const io = new BufferedIoDevice();
    const cpu = new Cpu8086(io);
    cpu.loadProgram(prog);
    const devices = cpu.getDevices();

    // Run init header & initial OUT 80h = 01h
    for (let i = 0; i < 30; i++) cpu.step();
    expect(devices.getUiOutputPorts().find((p) => p.port === 0x80)?.value).toBe(0x01);

    // 1. Click a BIOS screen cell containing '2' at row 3, col 4
    devices.pushUiClick({
      row: 3,
      col: 4,
      charCode: '2'.charCodeAt(0),
      source: 1,
    });
    for (let i = 0; i < 60; i++) cpu.step();
    expect(devices.getUiOutputPorts().find((p) => p.port === 0x80)?.value).toBe(0x02);
    expect(devices.getUiOutputPorts().find((p) => p.port === 0x81)?.value).toBe('2'.charCodeAt(0));

    // 2. Click interactive UI button [3]
    devices.pushUiClick({
      code: '3'.charCodeAt(0),
      row: 0xff,
      col: 0x03,
      charCode: '3'.charCodeAt(0),
      source: 3,
    });
    for (let i = 0; i < 60; i++) cpu.step();
    expect(devices.getUiOutputPorts().find((p) => p.port === 0x80)?.value).toBe(0x03);
    expect(devices.getUiOutputPorts().find((p) => p.port === 0x81)?.value).toBe('3'.charCodeAt(0));

    // 3. Press keyboard '4' via INT 16h to exit cleanly
    io.queueInputChar('4');
    cpu.run();
    expect(cpu.isHalted()).toBe(true);
    expect(devices.getUiOutputPorts().find((p) => p.port === 0x80)?.value).toBe(0x00);
    expect(io.getOutput()).toContain('INTERFAZ DE USUARIO INTERACTIVA');
    expect(io.getOutput()).toContain('Programa finalizado limpiamente');
  });
});

describe('FAR Control Flow, INT3 / INTO / DIV Exception, PortBusManager & PixelScreenDevice', () => {
  it('assembles and executes JMP FAR ptr16:16, CALL FAR ptr16:16, RETF, and indirect DWORD PTR jumps/calls', () => {
    const source = `
      ORG 100h
      ; Direct CALL FAR to same CS using seg:off (0700h:OFFSET rutina_far)
      CALL FAR 0700h:rutina_far
      MOV SI, 1111h

      ; Indirect CALL DWORD PTR [BX]
      MOV BX, OFFSET ptr_call
      CALL DWORD PTR [BX]

      ; Direct JMP FAR to fin_far
      JMP FAR 0700h:fin_far
      MOV SI, 9999h

      ptr_call DW OFFSET rutina_ind, 0700h

      rutina_far:
      MOV AX, 2222h
      RETF

      rutina_ind:
      MOV CX, 3333h
      RETF

      fin_far:
      ; Indirect JMP DWORD PTR [BX]
      MOV BX, OFFSET ptr_jmp
      JMP DWORD PTR [BX]
      MOV DX, 9999h

      ptr_jmp DW OFFSET destino_ind, 0700h
      destino_ind:
      MOV DX, 4444h
      RET
    `;
    const prog = new Assembler8086().assemble(source);
    expect(prog.success, JSON.stringify(prog.diagnostics)).toBe(true);

    const cpu = new Cpu8086();
    cpu.loadProgram(prog);
    cpu.run();

    expect(cpu.isHalted()).toBe(true);
    const regs = cpu.getRegisters();
    expect(regs.get('AX', false)).toBe(0x2222);
    expect(regs.get('CX', false)).toBe(0x3333);
    expect(regs.get('SI', false)).toBe(0x1111);
    expect(regs.get('DX', false)).toBe(0x4444);
  });

  it('dispatches INT3, INTO (only when OF=1), and custom INT 00h on DIV by zero with IRET return', () => {
    const source = `
      ORG 100h
      ; Install custom INT 00h (divide error) handler
      MOV AX, 2500h
      MOV DX, OFFSET isr_div0
      INT 21h
      ; Install custom INT 03h (INT3 breakpoint) handler
      MOV AX, 2503h
      MOV DX, OFFSET isr_int3
      INT 21h
      ; Install custom INT 04h (INTO overflow) handler
      MOV AX, 2504h
      MOV DX, OFFSET isr_into
      INT 21h

      XOR BX, BX
      ; Test INTO when OF=0 -> should NOT trigger isr_into
      CLC
      ADD AL, 0
      INTO

      ; Test INTO when OF=1 -> triggers isr_into (sets bit 0 of BL)
      MOV AL, 7Fh
      ADD AL, 1
      INTO

      ; Test INT3 -> triggers isr_int3 (sets bit 1 of BL)
      INT3

      ; Test DIV by zero -> triggers isr_div0 (sets bit 2 of BL) and resumes cleanly
      MOV AX, 100
      XOR CL, CL
      DIV CL
      MOV DX, 7777h
      RET

      isr_div0:
      OR BL, 04h
      IRET

      isr_int3:
      OR BL, 02h
      IRET

      isr_into:
      OR BL, 01h
      IRET
    `;
    const prog = new Assembler8086().assemble(source);
    expect(prog.success, JSON.stringify(prog.diagnostics)).toBe(true);

    const cpu = new Cpu8086();
    cpu.loadProgram(prog);
    cpu.run();

    expect(cpu.isHalted()).toBe(true);
    expect(cpu.getHaltReason()).not.toContain('División entre cero');
    expect(cpu.getRegisters().get('BL', false)).toBe(0x07);
    expect(cpu.getRegisters().get('DX', false)).toBe(0x7777);
  });

  it('enforces PortBusManager collision detection, 16-bit LE wraparound, unhandled policies, and CS:IP/origin attribution', () => {
    const bus = new PortBusManager();
    const regStore = new Uint8Array(4);
    bus.registerDevice({
      id: 'dev-a',
      name: 'Dispositivo A',
      ranges: [{ start: 0x50, end: 0x51 }],
      onPortRead: (port, isWord) => {
        const idx = port - 0x50;
        if (isWord) {
          return regStore[idx] | (regStore[idx + 1] << 8);
        }
        return regStore[idx];
      },
      onPortWrite: (port, value, isWord) => {
        const idx = port - 0x50;
        if (isWord) {
          regStore[idx] = value & 0xff;
          regStore[idx + 1] = (value >> 8) & 0xff;
        } else {
          regStore[idx] = value & 0xff;
        }
      },
    });

    expect(() =>
      bus.registerDevice({
        id: 'dev-overlap',
        name: 'Dispositivo Solapado',
        ranges: [{ start: 0x51, end: 0x54 }],
        onPortRead: () => 0,
        onPortWrite: () => {},
      }),
    ).toThrow(PortCollisionError);

    // 16-bit Little-Endian write/read & CS:IP/origin log attribution
    bus.write16(0x50, 0xabcd, { cs: 0x0700, ip: 0x0104, origin: 'CPU' });
    expect(regStore[0]).toBe(0xcd);
    expect(regStore[1]).toBe(0xab);
    expect(bus.read16(0x50, { cs: 0x0700, ip: 0x0108, origin: 'UI' })).toBe(0xabcd);

    const lastLog = bus.getLogs()[0];
    expect(lastLog?.cs).toBe(0x0700);
    expect(lastLog?.ip).toBe(0x0108);
    expect(lastLog?.origin).toBe('UI');
    expect(lastLog?.device).toBe('Dispositivo A');

    // Unhandled port policies
    bus.setUnhandledPolicy('zero');
    expect(bus.read8(0x99)).toBe(0x00);
    bus.setUnhandledPolicy('ff');
    expect(bus.read8(0x99)).toBe(0xff);
    bus.setUnhandledPolicy('backing');
    bus.write8(0x99, 0x42);
    expect(bus.read8(0x99)).toBe(0x42);

    // 0xFFFF -> 0x0000 wraparound note
    bus.write8(0xffff, 0x34);
    bus.write8(0x0000, 0x12);
    expect(bus.read16(0xffff)).toBe(0x1234);
    expect(bus.getLogs()[0]?.note).toContain('0000h');
  });

  it('controls 24-bit RGB pixels, cursor movement, sampling, palette plot, and resize in PixelScreenDevice', () => {
    const cpu = new Cpu8086();
    const devices = cpu.getDevices();
    const screen = devices.pixelScreen;

    // Resize to 16x16 via ports 48h/49h
    devices.writePort8(PIXEL_PORTS.WIDTH, 16, { origin: 'CPU' });
    devices.writePort8(PIXEL_PORTS.HEIGHT, 16, { origin: 'CPU' });
    expect(screen.getWidth()).toBe(16);
    expect(screen.getHeight()).toBe(16);

    // Plot RGB (200, 100, 50) at (3, 5) with auto-advance
    devices.writePort8(PIXEL_PORTS.X, 3);
    devices.writePort8(PIXEL_PORTS.Y, 5);
    devices.writePort8(PIXEL_PORTS.R, 200);
    devices.writePort8(PIXEL_PORTS.G, 100);
    devices.writePort8(PIXEL_PORTS.B, 50);
    devices.writePort8(PIXEL_PORTS.CMD, 0x02); // PLOT_ADVANCE

    expect(screen.getPixelRgb(3, 5)).toEqual({ r: 200, g: 100, b: 50 });
    expect(screen.getCursor().x).toBe(4);
    expect(screen.getCursor().y).toBe(5);

    // Move cursor down then sample back pixel (3, 5)
    devices.writePort8(PIXEL_PORTS.CURSOR_MOVE, 0x01); // DOWN -> (4, 6)
    expect(screen.getCursor().y).toBe(6);
    devices.writePort8(PIXEL_PORTS.X, 3);
    devices.writePort8(PIXEL_PORTS.Y, 5);
    devices.writePort8(PIXEL_PORTS.CMD, 0x07); // SAMPLE_PIXEL
    expect(devices.readPort8(PIXEL_PORTS.R)).toBe(200);
    expect(devices.readPort8(PIXEL_PORTS.G)).toBe(100);
    expect(devices.readPort8(PIXEL_PORTS.B)).toBe(50);

    // Toggle cursor visibility and test VGA palette plot
    devices.writePort8(PIXEL_PORTS.CMD, 0x05); // HIDE_CURSOR
    expect(screen.getCursor().visible).toBe(false);
    devices.writePort8(PIXEL_PORTS.X, 1);
    devices.writePort8(PIXEL_PORTS.Y, 2);
    devices.writePort8(PIXEL_PORTS.PALETTE_PLOT, 15); // White in VGA palette
    expect(screen.getPixelRgb(1, 2)).toEqual({ r: 255, g: 255, b: 255 });
  });

  it('assembles and runs the pantalla-pixeles-io example end-to-end', () => {
    const tpl = EXAMPLE_TEMPLATES.find((t) => t.id === 'pantalla-pixeles-io');
    expect(tpl).toBeDefined();

    const prog = new Assembler8086().assemble(tpl!.files[0].content);
    expect(prog.success, JSON.stringify(prog.diagnostics)).toBe(true);

    const cpu = new Cpu8086();
    cpu.loadProgram(prog);
    cpu.run();

    expect(cpu.isHalted()).toBe(true);
    const screen = cpu.getDevices().pixelScreen;
    expect(screen.hasActivity()).toBe(true);
    expect(screen.getCursor().visible).toBe(true);
    // Gradient bar at (8, 4) -> BL=0 -> R=0, G=240, B=180
    expect(screen.getPixelRgb(8, 4)).toEqual({ r: 0, g: 240, b: 180 });
    // White bar at (12, 10)
    expect(screen.getPixelRgb(12, 10)).toEqual({ r: 255, g: 255, b: 255 });
    // Sampled B channel (180) mirrored to UI port 81h
    expect(cpu.getDevices().getUiOutputPorts().find((p) => p.port === 0x81)?.value).toBe(180);
  });

  it('tracks contextual UI capability flags (usesIoPorts, usesConsoleOutput, usesKeyboardInput) accurately', () => {
    const asm = new Assembler8086();

    const hello = asm.assemble(EXAMPLE_TEMPLATES.find((t) => t.id === 'hola-mundo-int21')!.files[0].content);
    expect(hello.usesIoPorts).toBe(false);
    expect(hello.usesConsoleOutput).toBe(true);
    expect(hello.usesKeyboardInput).toBe(false);
    expect(hello.usedPorts).toEqual([]);

    const atm = asm.assemble(EXAMPLE_TEMPLATES.find((t) => t.id === 'cajero-automatico')!.files[0].content);
    expect(atm.usesIoPorts).toBe(true);
    expect(atm.usesConsoleOutput).toBe(true);
    expect(atm.usesKeyboardInput).toBe(true);
    expect(atm.declaredPeripherals?.length).toBeGreaterThan(0);
    expect(atm.usedPorts?.some((p) => p >= 0x40 && p <= 0x49)).toBe(false);
    expect(atm.usedPorts?.some((p) => p >= 0xf0 && p <= 0xf5)).toBe(false);

    const pix = asm.assemble(EXAMPLE_TEMPLATES.find((t) => t.id === 'pantalla-pixeles-io')!.files[0].content);
    expect(pix.usesIoPorts).toBe(true);
    expect(pix.usesConsoleOutput).toBe(false);
    expect(pix.usesKeyboardInput).toBe(false);
    expect(pix.usedPorts).toContain(PIXEL_PORTS.CMD);
  });
});

function readVideoScreenText(cpu: Cpu8086): string {
  const grid = cpu.getVideo().getPageGrid();
  return grid
    .slice(0, 16)
    .map((row) => row.map((cell) => String.fromCharCode(cell.char || 0x20)).join(''))
    .join('\n');
}

function stepUntil(cpu: Cpu8086, predicate: () => boolean, maxSteps = 12_000): boolean {
  for (let i = 0; i < maxSteps; i++) {
    if (predicate()) return true;
    if (cpu.isHalted()) return predicate();
    cpu.step();
  }
  return predicate();
}

describe('Cajero Automático ATM (Puertos 110–118)', () => {
  it('implements full I/O port protocol across ports 110–118 with 16-bit LE amount and profile selection', () => {
    const cpu = new Cpu8086();
    const devices = cpu.getDevices();
    const atm = devices.getAtm();

    expect(hasAtmPorts([ATM_PORTS.KEYPAD])).toBe(true);
    expect(hasAtmPorts([0x10, 0x20])).toBe(false);

    // Port 110: Keypad queue peek + pop + flush
    atm.pushKeypadChar('4');
    atm.pushKeypadCode(ATM_KEY_CODES.ENTER);
    expect(devices.readPort8(ATM_PORTS.KEYPAD)).toBe('4'.charCodeAt(0));
    expect(devices.readPort8(ATM_PORTS.KEYPAD)).toBe('4'.charCodeAt(0)); // peek without pop
    devices.writePort8(ATM_PORTS.KEYPAD, 0x01); // consume front
    expect(devices.readPort8(ATM_PORTS.KEYPAD)).toBe(ATM_KEY_CODES.ENTER);
    devices.writePort8(ATM_PORTS.KEYPAD, 0xff); // flush
    expect(devices.readPort8(ATM_PORTS.KEYPAD)).toBe(0);

    // Port 111: Side button bitmask L1..L4 & R1..R4
    atm.pressSideButton('L1');
    atm.pressSideButton('R1');
    expect(devices.readPort8(ATM_PORTS.SIDE_BUTTONS)).toBe(ATM_SIDE_BITS.L1 | ATM_SIDE_BITS.R1);
    devices.writePort8(ATM_PORTS.SIDE_BUTTONS, ATM_SIDE_BITS.L1);
    expect(devices.readPort8(ATM_PORTS.SIDE_BUTTONS)).toBe(ATM_SIDE_BITS.R1);
    devices.writePort8(ATM_PORTS.SIDE_BUTTONS, 0);
    expect(devices.readPort8(ATM_PORTS.SIDE_BUTTONS)).toBe(0);

    // Ports 112 & 113: Card insert, LED, profile data (PIN, balances), eject & remove
    atm.insertCard();
    devices.writePort8(ATM_PORTS.CARD_CTRL, ATM_CARD_CMD.LED_ON);
    const cardStatus = devices.readPort8(ATM_PORTS.CARD_CTRL);
    expect((cardStatus & ATM_CARD_STATUS.PRESENT) !== 0).toBe(true);
    expect((cardStatus & ATM_CARD_STATUS.LED_ON) !== 0).toBe(true);

    let pin = '';
    for (let idx = 1; idx <= 4; idx++) {
      devices.writePort8(ATM_PORTS.CARD_DATA, idx);
      pin += String.fromCharCode(devices.readPort8(ATM_PORTS.CARD_DATA));
    }
    expect(pin).toBe('1234');

    devices.writePort8(ATM_PORTS.CARD_DATA, 5);
    const corrLo = devices.readPort8(ATM_PORTS.CARD_DATA);
    devices.writePort8(ATM_PORTS.CARD_DATA, 6);
    const corrHi = devices.readPort8(ATM_PORTS.CARD_DATA);
    expect((corrHi << 8) | corrLo).toBe(1500);

    devices.writePort8(ATM_PORTS.CARD_CTRL, ATM_CARD_CMD.EJECT);
    expect((devices.readPort8(ATM_PORTS.CARD_CTRL) & ATM_CARD_STATUS.EJECTED_WAIT) !== 0).toBe(true);
    atm.removeCardByUser();
    expect((devices.readPort8(ATM_PORTS.CARD_CTRL) & ATM_CARD_STATUS.REMOVED_ACK) !== 0).toBe(true);

    // Ports 114 & 115-116: 16-bit LE Amount + Cash deposit & dispense + Real Bill Tray
    devices.writePort16(ATM_PORTS.AMOUNT_LOW, 1250);
    expect(devices.readPort16(ATM_PORTS.AMOUNT_LOW)).toBe(1250);
    expect(devices.readPort8(ATM_PORTS.AMOUNT_LOW)).toBe(1250 & 0xff);
    expect(devices.readPort8(ATM_PORTS.AMOUNT_HIGH)).toBe((1250 >> 8) & 0xff);

    devices.writePort8(ATM_PORTS.CASH_CTRL, ATM_CASH_CMD.OPEN_FOR_DEPOSIT);
    expect(atm.insertBill(20)).toBe(true);
    expect(atm.insertBill(10)).toBe(true);
    expect(atm.insertBill(5)).toBe(true);
    expect(atm.insertBill(1)).toBe(true);
    expect(devices.readPort16(ATM_PORTS.AMOUNT_LOW)).toBe(36);
    expect(atm.removeBill(5)).toBe(true);
    expect(devices.readPort16(ATM_PORTS.AMOUNT_LOW)).toBe(31);
    expect((devices.readPort8(ATM_PORTS.CASH_CTRL) & ATM_CASH_STATUS.CASH_IN_SLOT) !== 0).toBe(true);

    // Max 20 bills per batch enforcement & NEXT_BILL_BATCH (05h) reset
    for (let i = 0; i < 17; i++) expect(atm.insertBill(1)).toBe(true);
    expect(atm.getSnapshot().totalBillsInserted).toBe(20);
    expect(atm.insertBill(1)).toBe(false);
    devices.writePort8(ATM_PORTS.CASH_CTRL, ATM_CASH_CMD.NEXT_BILL_BATCH);
    expect(atm.getSnapshot().cashSlotOpen).toBe(true);
    expect(atm.getSnapshot().cashMode).toBe('deposit');
    expect(atm.getSnapshot().totalBillsInserted).toBe(0);
    expect(devices.readPort16(ATM_PORTS.AMOUNT_LOW)).toBe(0);

    atm.insertBill(20);
    atm.insertCashByUser();
    expect((devices.readPort8(ATM_PORTS.CASH_CTRL) & ATM_CASH_STATUS.DEPOSIT_CONFIRMED) !== 0).toBe(
      true,
    );
    devices.writePort8(ATM_PORTS.CASH_CTRL, ATM_CASH_CMD.DISPENSE_CASH);
    atm.takeCashByUser();
    expect((devices.readPort8(ATM_PORTS.CASH_CTRL) & ATM_CASH_STATUS.WITHDRAW_TAKEN) !== 0).toBe(
      true,
    );

    // Cardless account registration via Port 113
    devices.writePort8(ATM_PORTS.CARD_CTRL, ATM_CARD_CMD.CARDLESS_ON);
    devices.writePort8(ATM_PORTS.CARD_DATA, 0x20); // RESET_CARDLESS_ACC
    expect(devices.readPort8(ATM_PORTS.CARD_DATA)).toBe(0);
    for (const ch of '987654') {
      devices.writePort8(ATM_PORTS.CARD_DATA, ch.charCodeAt(0));
    }
    expect(devices.readPort8(ATM_PORTS.CARD_DATA)).toBe(1);
    expect(atm.getSnapshot().cardlessAccountNumber).toBe('987654');

    // Port 117 & 118: Receipt and Auxiliary button/sensor
    devices.writePort8(ATM_PORTS.RECEIPT_CTRL, ATM_RECEIPT_CMD.PRINT_ISSUE);
    expect((devices.readPort8(ATM_PORTS.RECEIPT_CTRL) & ATM_RECEIPT_STATUS.PENDING) !== 0).toBe(true);
    atm.takeReceiptByUser();
    expect((devices.readPort8(ATM_PORTS.RECEIPT_CTRL) & ATM_RECEIPT_STATUS.TAKEN_ACK) !== 0).toBe(
      true,
    );
    devices.writePort8(ATM_PORTS.RECEIPT_CTRL, ATM_RECEIPT_CMD.ACK_TAKEN);

    atm.triggerAuxButton();
    atm.triggerAuxSensor();
    expect(devices.readPort8(ATM_PORTS.AUX_CTRL)).toBe(0x03);
  });

  it('places Cajero Automático ATM (Proyecto Principal) first in templates and assembles cleanly', () => {
    expect(EXAMPLE_TEMPLATES[0]?.id).toBe('cajero-atm-principal');
    expect(PROJECT_TEMPLATES[0]?.id).toBe('cajero-atm-principal');

    const prog = new Assembler8086().assemble(EXAMPLE_TEMPLATES[0].files[0].content);
    expect(prog.success, JSON.stringify(prog.diagnostics)).toBe(true);
    expect(prog.programType).toBe('COM');
    expect(hasAtmPorts(prog.usedPorts ?? [])).toBe(true);
  });

  it('executes Card -> PIN -> Cuenta Corriente -> Terms (Deposit only) -> Real Bills ($20+$1) -> Ticket -> Eject', () => {
    const tpl = EXAMPLE_TEMPLATES.find((t) => t.id === 'cajero-atm-principal')!;
    const prog = new Assembler8086().assemble(tpl.files[0].content);
    expect(prog.success, JSON.stringify(prog.diagnostics)).toBe(true);

    const io = new BufferedIoDevice();
    const cpu = new Cpu8086(io);
    cpu.loadProgram(prog);
    const atm = cpu.getDevices().getAtm();

    // 1. Wait for welcome screen
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('INSERTA TU TARJETA'))).toBe(true);

    // 2. Insert card -> PIN prompt
    atm.insertCard();
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('VERIFICACION PIN'))).toBe(true);
    expect(atm.getSnapshot().cardLedOn).toBe(true);

    // 3. Test CLEAR + wrong PIN once, then valid PIN 1234 + ENTER
    atm.pushKeypadChar('9');
    atm.pushKeypadCode(ATM_KEY_CODES.CLEAR);
    atm.pushKeypadChar('9');
    atm.pushKeypadChar('9');
    atm.pushKeypadChar('9');
    atm.pushKeypadChar('9');
    atm.pushKeypadCode(ATM_KEY_CODES.ENTER);
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('PIN INCORRECTO'))).toBe(true);

    for (const ch of '1234') atm.pushKeypadChar(ch);
    atm.pushKeypadCode(ATM_KEY_CODES.ENTER);
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('SELECCIONE TIPO DE CUENTA'))).toBe(
      true,
    );

    // 4. Select Cuenta Corriente (L1) -> Operations menu
    atm.pressSideButton('L1');
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('< DEPOSITAR'))).toBe(true);
    expect(readVideoScreenText(cpu)).toContain('CUENTA: CORRIENTE');
    expect(readVideoScreenText(cpu)).toContain('$1500');

    // 5. Select Depositar (L1) -> Deposit Terms & Conditions must appear
    atm.pressSideButton('L1');
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('DECLARACION DE ORIGEN'))).toBe(
      true,
    );
    atm.pressSideButton('L1'); // < ACEPTO

    // 6. Wait for CASH slot open for real bills -> click $20 + $1 = $21 -> Aceptar
    expect(
      stepUntil(
        cpu,
        () => atm.getSnapshot().cashSlotOpen && atm.getSnapshot().cashMode === 'deposit',
      ),
    ).toBe(true);
    expect(atm.insertBill(20)).toBe(true);
    expect(atm.insertBill(1)).toBe(true);
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('LOTE ACTUAL: $21'))).toBe(true);
    atm.insertCashByUser();

    // 7. Wait for RECEIPT pending and verify printed ticket content ($1500 + $21 = $1521)
    expect(stepUntil(cpu, () => atm.getSnapshot().receiptPending)).toBe(true);
    const ticket = io.getPrinterOutput();
    expect(ticket).toContain('DEPOSITO EN EFECTIVO');
    expect(ticket).toContain('CUENTA: CORRIENTE');
    expect(ticket).toContain('$21 USD');
    expect(ticket).toContain('$1521 USD');

    // 8. Pick up receipt -> TRANSACCION EXITOSA + wait card eject -> remove card -> welcome screen
    atm.takeReceiptByUser();
    expect(stepUntil(cpu, () => atm.getSnapshot().cardEjectedWait)).toBe(true);
    expect(readVideoScreenText(cpu)).toContain('TRANSACCION EXITOSA');
    atm.removeCardByUser();
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('INSERTA TU TARJETA'))).toBe(true);
  });

  it('executes Cardless Deposit with Account (Port 113), Reject/Accept Terms, Real Bills + Mas billetes, and L4 Finalizar', () => {
    const tpl = EXAMPLE_TEMPLATES.find((t) => t.id === 'cajero-atm-principal')!;
    const prog = new Assembler8086().assemble(tpl.files[0].content);
    expect(prog.success, JSON.stringify(prog.diagnostics)).toBe(true);

    const io = new BufferedIoDevice();
    const cpu = new Cpu8086(io);
    cpu.loadProgram(prog);
    const atm = cpu.getDevices().getAtm();

    expect(
      stepUntil(cpu, () => readVideoScreenText(cpu).includes('DEPOSITOS O TRANSACC. SIN TARJETA')),
    ).toBe(true);
    const welcomeText = readVideoScreenText(cpu);
    expect(welcomeText).toContain('NO LA RETIRES');
    expect(welcomeText).not.toContain('SENSOR / ASISTENCIA');

    // 1. R4 -> Cardless Menu -> Verify non-overlapping rows -> L1 (Deposito en cuenta)
    atm.pressSideButton('R4');
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('CANCELAR >'))).toBe(true);
    const cardlessLines = readVideoScreenText(cpu).split('\n');
    expect(cardlessLines[6]).toContain('< DEPOSITO EN CUENTA');
    expect(cardlessLines[6]).not.toContain('CHEQUES');
    expect(cardlessLines[8]).toContain('CHEQUES SIN TARJETA >');
    expect(cardlessLines[10]).toContain('< PAGO EN EFECTIVO');
    expect(cardlessLines[12]).toContain('CANCELAR >');
    expect(atm.getSnapshot().cardlessMode).toBe(true);
    atm.pressSideButton('L1');

    // 2. Account entry via Keypad + Port 113 -> L2 Corregir -> Re-enter 2204810 -> L1 Continuar
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('DIGITE CUENTA'))).toBe(true);
    for (const ch of '9999') atm.pushKeypadChar(ch);
    expect(stepUntil(cpu, () => atm.getSnapshot().cardlessAccountNumber === '9999')).toBe(true);
    atm.pressSideButton('L2'); // < CORREGIR
    expect(stepUntil(cpu, () => atm.getSnapshot().cardlessAccountNumber === '')).toBe(true);
    for (const ch of '2204810') atm.pushKeypadChar(ch);
    expect(stepUntil(cpu, () => atm.getSnapshot().cardlessAccountNumber === '2204810')).toBe(true);
    atm.pressSideButton('L1'); // < CONTINUAR

    // 3. Choose Efectivo (L1) -> Terms appear -> Reject (L4 NO ACEPTO) aborts safely
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('< EFECTIVO (BILLETES)'))).toBe(
      true,
    );
    atm.pressSideButton('L1');
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('< NO ACEPTO'))).toBe(true);
    atm.pressSideButton('L4'); // Reject Terms -> back to start without opening CASH
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('INSERTA TU TARJETA'))).toBe(true);
    expect(atm.getSnapshot().cashSlotOpen).toBe(false);

    // 4. Repeat & Accept Terms (L1 ACEPTO) -> Real Bills tray opens
    atm.pressSideButton('R4');
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('< DEPOSITO EN CUENTA'))).toBe(
      true,
    );
    atm.pressSideButton('L1');
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('DIGITE CUENTA'))).toBe(true);
    for (const ch of '2204810') atm.pushKeypadChar(ch);
    expect(stepUntil(cpu, () => atm.getSnapshot().cardlessAccountNumber === '2204810')).toBe(true);
    atm.pressSideButton('L1');
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('< EFECTIVO (BILLETES)'))).toBe(
      true,
    );
    atm.pressSideButton('L1');
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('< ACEPTO'))).toBe(true);
    atm.pressSideButton('L1');

    // 5. Insert $20 + $20 + $5 ($45), press L2 (< MAS BILLETES), then $10 ($55 total), then L1 (< ACEPTAR)
    expect(
      stepUntil(
        cpu,
        () => atm.getSnapshot().cashSlotOpen && atm.getSnapshot().cashMode === 'deposit',
      ),
    ).toBe(true);
    atm.insertBill(20);
    atm.insertBill(20);
    atm.insertBill(5);
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('LOTE ACTUAL: $45'))).toBe(true);

    atm.pressSideButton('L2'); // < MAS BILLETES
    expect(stepUntil(cpu, () => atm.getSnapshot().totalBillsInserted === 0)).toBe(true);

    atm.insertBill(10);
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('TOTAL ACUM.: $55'))).toBe(true);
    atm.pressSideButton('L1'); // < ACEPTAR

    // 6. Receipt pending -> Take ticket -> TRANSACCION EXITOSA -> L4 Finalizar
    expect(stepUntil(cpu, () => atm.getSnapshot().receiptPending)).toBe(true);
    const ticket = io.getPrinterOutput();
    expect(ticket).toContain('DEPOSITO EN CUENTA (SIN TARJETA)');
    expect(ticket).toContain('2204810');
    expect(ticket).toContain('$55 USD');
    expect(ticket).toContain('TRANSACCION EXITOSA');

    atm.takeReceiptByUser();
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('TRANSACCION EXITOSA'))).toBe(
      true,
    );
    atm.pressSideButton('L4'); // < FINALIZAR (Row 12 left button)
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('INSERTA TU TARJETA'))).toBe(true);
  });

  it('executes Cardless Check flow (R4 -> R2 Cheques -> Check # -> Amount -> Confirm -> Ticket -> L4 Finalizar)', () => {
    const tpl = EXAMPLE_TEMPLATES.find((t) => t.id === 'cajero-atm-principal')!;
    const prog = new Assembler8086().assemble(tpl.files[0].content);
    expect(prog.success, JSON.stringify(prog.diagnostics)).toBe(true);

    const io = new BufferedIoDevice();
    const cpu = new Cpu8086(io);
    cpu.loadProgram(prog);
    const atm = cpu.getDevices().getAtm();

    expect(
      stepUntil(cpu, () => readVideoScreenText(cpu).includes('DEPOSITOS O TRANSACC. SIN TARJETA')),
    ).toBe(true);

    // 1. Press R4 -> Cardless Menu -> Press R2 -> Cardless Check mode
    atm.pressSideButton('R4');
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('CHEQUES SIN TARJETA'))).toBe(
      true,
    );
    atm.pressSideButton('R2');
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('INGRESE NUM. CHEQUE'))).toBe(
      true,
    );
    expect(atm.getSnapshot().cardlessMode).toBe(true);

    // 2. Enter Check number 10452 + ENTER
    for (const ch of '10452') atm.pushKeypadChar(ch);
    atm.pushKeypadCode(ATM_KEY_CODES.ENTER);
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('INGRESE MONTO'))).toBe(true);

    // 3. Enter Check amount 600 + ENTER -> Confirmation screen
    for (const ch of '600') atm.pushKeypadChar(ch);
    atm.pushKeypadCode(ATM_KEY_CODES.ENTER);
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('CONFIRMAR CHEQUE'))).toBe(true);
    expect(atm.getSnapshot().amount16).toBe(600);

    // 4. Confirm via L1 -> Receipt pending
    atm.pressSideButton('L1');
    expect(stepUntil(cpu, () => atm.getSnapshot().receiptPending)).toBe(true);
    const ticket = io.getPrinterOutput();
    expect(ticket).toContain('CHEQUE SIN TARJETA');
    expect(ticket).toContain('10452');
    expect(ticket).toContain('600');
    expect(ticket).toContain('TRANSACCION EXITOSA');

    // 5. Pick up receipt -> TRANSACCION EXITOSA -> L4 Finalizar -> welcome screen
    atm.takeReceiptByUser();
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('TRANSACCION EXITOSA'))).toBe(
      true,
    );
    atm.pressSideButton('L4');
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('INSERTA TU TARJETA'))).toBe(true);
  });

  it('executes Cardless Cash Payment (R4 -> L3 Pago en Efectivo) and handles L4 Continuar on insufficient funds', () => {
    const tpl = EXAMPLE_TEMPLATES.find((t) => t.id === 'cajero-atm-principal')!;
    const prog = new Assembler8086().assemble(tpl.files[0].content);
    expect(prog.success, JSON.stringify(prog.diagnostics)).toBe(true);

    const io = new BufferedIoDevice();
    const cpu = new Cpu8086(io);
    cpu.loadProgram(prog);
    const atm = cpu.getDevices().getAtm();

    expect(
      stepUntil(cpu, () => readVideoScreenText(cpu).includes('DEPOSITOS O TRANSACC. SIN TARJETA')),
    ).toBe(true);

    // 1. Cardless cash payment via R4 -> L3
    atm.pressSideButton('R4');
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('< PAGO EN EFECTIVO'))).toBe(true);
    atm.pressSideButton('L3');
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('DIGITE CUENTA'))).toBe(true);
    for (const ch of '551199') atm.pushKeypadChar(ch);
    expect(stepUntil(cpu, () => atm.getSnapshot().cardlessAccountNumber === '551199')).toBe(true);
    atm.pressSideButton('L1');
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('< ACEPTO'))).toBe(true);
    atm.pressSideButton('L1');
    expect(stepUntil(cpu, () => atm.getSnapshot().cashSlotOpen)).toBe(true);
    atm.insertBill(20);
    atm.pressSideButton('L1');
    expect(stepUntil(cpu, () => atm.getSnapshot().receiptPending)).toBe(true);
    expect(io.getPrinterOutput()).toContain('PAGO EN EFECTIVO (SIN TARJETA)');
    atm.takeReceiptByUser();
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('TRANSACCION EXITOSA'))).toBe(
      true,
    );
    atm.pressSideButton('L4');
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('INSERTA TU TARJETA'))).toBe(true);

    // 2. Insufficient funds -> L4 Continuar returns cleanly to menu_operaciones
    atm.insertCard();
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('VERIFICACION PIN'))).toBe(true);
    for (const ch of '1234') atm.pushKeypadChar(ch);
    atm.pushKeypadCode(ATM_KEY_CODES.ENTER);
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('< CUENTA CORRIENTE'))).toBe(true);
    atm.pressSideButton('L1');
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('< RETIRAR'))).toBe(true);
    atm.pressSideButton('L2');
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('RETIRO DE EFECTIVO'))).toBe(true);
    for (const ch of '9999') atm.pushKeypadChar(ch);
    atm.pushKeypadCode(ATM_KEY_CODES.ENTER);
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('FONDOS INSUFICIENTES'))).toBe(
      true,
    );
    atm.pressSideButton('L4');
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('< DEPOSITAR'))).toBe(true);
  });

  it('handles 3 failed PIN attempts (card retained) and Savings withdrawal WITHOUT Terms prompt', () => {
    const tpl = EXAMPLE_TEMPLATES.find((t) => t.id === 'cajero-atm-principal')!;
    const prog = new Assembler8086().assemble(tpl.files[0].content);
    expect(prog.success).toBe(true);

    const io = new BufferedIoDevice();
    const cpu = new Cpu8086(io);
    cpu.loadProgram(prog);
    const atm = cpu.getDevices().getAtm();

    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('INSERTA TU TARJETA'))).toBe(true);
    atm.insertCard();
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('VERIFICACION PIN'))).toBe(true);

    // 3 wrong PINs -> retain card
    for (let attempt = 0; attempt < 3; attempt++) {
      for (const ch of '0000') atm.pushKeypadChar(ch);
      atm.pushKeypadCode(ATM_KEY_CODES.ENTER);
      if (attempt < 2) {
        expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('PIN INCORRECTO'))).toBe(true);
        stepUntil(cpu, () => atm.getSnapshot().keypadQueueLength === 0, 500);
      }
    }
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('TARJETA RETENIDA'))).toBe(
      true,
    );
    expect(atm.getSnapshot().cardRetained).toBe(true);

    // Acknowledge retention via L1 -> back to welcome
    atm.pressSideButton('L1');
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('INSERTA TU TARJETA'))).toBe(true);

    // Insert card again -> PIN 1234 -> Savings (L2) -> Withdraw $200 (NO Terms screen)
    atm.insertCard();
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('VERIFICACION PIN'))).toBe(true);
    for (const ch of '1234') atm.pushKeypadChar(ch);
    atm.pushKeypadCode(ATM_KEY_CODES.ENTER);
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('CUENTA DE AHORROS'))).toBe(true);

    atm.pressSideButton('L2'); // Cuenta de Ahorros ($3200)
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('< DEPOSITAR'))).toBe(true);
    expect(readVideoScreenText(cpu)).toContain('CUENTA: AHORROS');
    expect(readVideoScreenText(cpu)).toContain('$3200');

    atm.pressSideButton('L2'); // Retirar
    expect(stepUntil(cpu, () => readVideoScreenText(cpu).includes('RETIRO DE EFECTIVO'))).toBe(true);
    expect(readVideoScreenText(cpu)).not.toContain('TERMINOS Y CONDICIONES');
    for (const ch of '200') atm.pushKeypadChar(ch);
    atm.pushKeypadCode(ATM_KEY_CODES.ENTER);

    expect(
      stepUntil(
        cpu,
        () => atm.getSnapshot().cashSlotOpen && atm.getSnapshot().cashMode === 'dispense',
      ),
    ).toBe(true);
    atm.takeCashByUser();

    expect(stepUntil(cpu, () => atm.getSnapshot().receiptPending)).toBe(true);
    const ticket = io.getPrinterOutput();
    expect(ticket).toContain('RETIRO DE EFECTIVO');
    expect(ticket).toContain('CUENTA: AHORROS');
    expect(ticket).toContain('3000');
  });

  it('supports step-backward (createSnapshot/restoreSnapshot) across registers, RAM, stdout, video, and halt', () => {
    const src = `
      ORG 100h
      MOV AX, 1234h
      MOV [val], AX
      MOV DX, OFFSET msg
      MOV AH, 09h
      INT 21h
      RET
      val DW 0
      msg DB 'OK$'
    `;
    const prog = new Assembler8086().assemble(src);
    expect(prog.success, JSON.stringify(prog.diagnostics)).toBe(true);

    const io = new BufferedIoDevice();
    const cpu = new Cpu8086(io);
    cpu.loadProgram(prog);

    const snapshots = [];
    while (!cpu.isHalted()) {
      snapshots.push(cpu.createSnapshot());
      cpu.step();
    }

    expect(cpu.isHalted()).toBe(true);
    expect(io.getOutput()).toBe('OK');
    expect(cpu.getMemory().readWord(prog.codeSegment, prog.symbolTable['VAL'])).toBe(0x1234);

    // Step backward from halted state (INT 20h -> RET -> INT 21h) one instruction at a time
    const beforeInt20 = snapshots.pop()!;
    cpu.restoreSnapshot(beforeInt20);
    expect(cpu.isHalted()).toBe(false);
    expect(io.getOutput()).toBe('OK');

    const beforeRet = snapshots.pop()!;
    cpu.restoreSnapshot(beforeRet);
    expect(cpu.isHalted()).toBe(false);
    expect(io.getOutput()).toBe('OK');

    // Step backward before INT 21h -> stdout returns to empty
    const beforeInt21 = snapshots.pop()!;
    cpu.restoreSnapshot(beforeInt21);
    expect(io.getOutput()).toBe('');
    expect(cpu.getRegisters().get('AH', false)).toBe(0x09);

    // Step backward all the way to initial snapshot -> AX=0, [val]=0
    cpu.restoreSnapshot(snapshots[0]);
    expect(cpu.getRegisters().get('AX', false)).toBe(0);
    expect(cpu.getRegisters().get('IP', false)).toBe(0x0100);
    expect(cpu.getMemory().readWord(prog.codeSegment, prog.symbolTable['VAL'])).toBe(0);
    expect(cpu.getExecutedInstructions()).toBe(0);
  });
});




