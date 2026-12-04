import { AsmDiagnostic } from './diagnostics';
import { indexOfReg } from './modrm';
import { parseNumberLiteral } from './numberParser';
import { isValidIdentifier, Operand, parseOperand, SizeHint, sizeHintBits } from './operand';
import { is16BitRegister, is8BitRegister, isSegmentRegister } from './register';

export type ProgramType = 'COM' | 'EXE';

export interface AssembledProgram {
  readonly success: boolean;
  readonly programType: ProgramType;
  readonly codeSegment: number;
  readonly dataSegment: number;
  readonly stackSegment: number;
  readonly orgOffset: number;
  readonly initialIp: number;
  readonly initialSp: number;
  readonly usesAtData: boolean;
  readonly machineCode: Uint8Array;
  readonly dataCode: Uint8Array;
  readonly symbolTable: Readonly<Record<string, number>>;
  readonly addressToLine: Readonly<Record<number, number>>;
  readonly lineToAddress: Readonly<Record<number, number>>;
  readonly lineToSource: Readonly<Record<number, string>>;
  readonly diagnostics: readonly AsmDiagnostic[];
}

const DEFAULT_COM_ORG = 0x0100;
const DEFAULT_CODE_SEG = 0x0700;
const DEFAULT_DATA_SEG = 0x0800;
const DEFAULT_STACK_SEG = 0x0900;

const ALU_OPS: Record<string, number> = {
  ADD: 0,
  OR: 1,
  ADC: 2,
  SBB: 3,
  AND: 4,
  SUB: 5,
  XOR: 6,
  CMP: 7,
};

const SHIFT_OPS: Record<string, number> = {
  ROL: 0,
  ROR: 1,
  RCL: 2,
  RCR: 3,
  SHL: 4,
  SAL: 4,
  SHR: 5,
  SAR: 7,
};

const JCC_OPCODES: Record<string, number> = {
  JO: 0x70,
  JNO: 0x71,
  JB: 0x72,
  JC: 0x72,
  JNAE: 0x72,
  JAE: 0x73,
  JNC: 0x73,
  JNB: 0x73,
  JE: 0x74,
  JZ: 0x74,
  JNE: 0x75,
  JNZ: 0x75,
  JBE: 0x76,
  JNA: 0x76,
  JA: 0x77,
  JNBE: 0x77,
  JS: 0x78,
  JNS: 0x79,
  JP: 0x7a,
  JPE: 0x7a,
  JNP: 0x7b,
  JPO: 0x7b,
  JL: 0x7c,
  JNGE: 0x7c,
  JGE: 0x7d,
  JNL: 0x7d,
  JLE: 0x7e,
  JNG: 0x7e,
  JG: 0x7f,
  JNLE: 0x7f,
};

const STRING_OPS: Record<string, number> = {
  MOVSB: 0xa4,
  MOVSW: 0xa5,
  CMPSB: 0xa6,
  CMPSW: 0xa7,
  STOSB: 0xaa,
  STOSW: 0xab,
  LODSB: 0xac,
  LODSW: 0xad,
  SCASB: 0xae,
  SCASW: 0xaf,
};

const REP_PREFIXES: Record<string, number> = {
  REP: 0xf3,
  REPE: 0xf3,
  REPZ: 0xf3,
  REPNE: 0xf2,
  REPNZ: 0xf2,
};

type SectionKind = 'CODE' | 'DATA' | 'STACK';

interface ParsedLine {
  lineNumber: number;
  rawLine: string;
  label: string | null;
  varName: string | null;
  mnemonic: string | null;
  operands: string[];
  prefixBytes: number[];
  section: SectionKind;
  address: number;
  dataBytes: number[] | null;
}

export class Assembler8086 {
  assemble(sourceCode: string): AssembledProgram {
    const lines = splitLines(sourceCode);
    const diagnostics: AsmDiagnostic[] = [];
    const symbols = new Map<string, number>();
    const variableSizes = new Map<string, SizeHint>();
    const lineToAddress: Record<number, number> = {};
    const addressToLine: Record<number, number> = {};
    const lineToSource: Record<number, string> = {};

    // Detectar si el archivo usa estructura segmentada (.MODEL / .DATA / .CODE / .STACK / SEGMENT)
    let isSegmented = false;
    let usesAtData = false;
    for (const raw of lines) {
      const clean = stripComment(raw).trim();
      if (!clean) continue;
      const upper = clean.toUpperCase();
      if (upper.includes('@DATA')) {
        usesAtData = true;
      }
      const [head, tail] = splitFirstToken(upper);
      if (
        head === '.MODEL' ||
        head === '.DATA' ||
        head === '.CODE' ||
        head === '.STACK' ||
        tail.split(/\s+/)[0] === 'SEGMENT'
      ) {
        isSegmented = true;
      }
    }

    const programType: ProgramType = isSegmented ? 'EXE' : 'COM';
    const codeSegment = DEFAULT_CODE_SEG;
    const dataSegment = isSegmented ? DEFAULT_DATA_SEG : DEFAULT_CODE_SEG;
    const stackSegment = isSegmented ? DEFAULT_STACK_SEG : DEFAULT_CODE_SEG;

    if (isSegmented) {
      symbols.set('@DATA', dataSegment);
      symbols.set('@CODE', codeSegment);
    }

    let codeOrgOffset = isSegmented ? 0x0000 : DEFAULT_COM_ORG;
    let codeOrgSeen = false;
    let codePc = codeOrgOffset;
    let dataPc = 0x0000;
    let stackSize = isSegmented ? 0x0100 : 0xfffe;
    let currentSection: SectionKind = 'CODE';
    let entryLabel: string | null = null;

    // Pre-escaneo rápido para conocer variables DB/DW y su tamaño antes de Pasada 1
    for (const raw of lines) {
      const clean = stripComment(raw).trim();
      if (!clean) continue;
      const colonIdx = findLabelColon(clean);
      const work = colonIdx >= 0 ? clean.slice(colonIdx + 1).trim() : clean;
      if (!work) continue;
      const [head, tail] = splitFirstToken(work);
      if (tail) {
        const [second] = splitFirstToken(tail);
        const secondUpper = second.toUpperCase();
        if (secondUpper === 'DB') {
          if (!variableSizes.has(head.toUpperCase())) {
            variableSizes.set(head.toUpperCase(), 'BYTE');
          }
        } else if (secondUpper === 'DW') {
          if (!variableSizes.has(head.toUpperCase())) {
            variableSizes.set(head.toUpperCase(), 'WORD');
          }
        }
      }
    }

    const parsedLines: ParsedLine[] = [];

    // PASADA 1: recolectar etiquetas, directivas y calcular desplazamientos
    for (let i = 0; i < lines.length; i++) {
      const lineNum = i + 1;
      const raw = lines[i];
      const clean = stripComment(raw).trim();
      if (!clean) continue;

      const pl = this.tokenizeLine(lineNum, raw, clean, currentSection, diagnostics);
      if (!pl) continue;

      const activePc = (): number => (currentSection === 'DATA' ? dataPc : codePc);
      const setActivePc = (val: number): void => {
        if (currentSection === 'DATA') {
          dataPc = val & 0xffff;
        } else {
          codePc = val & 0xffff;
        }
      };

      if (pl.label) {
        const lblKey = pl.label.toUpperCase();
        if (symbols.has(lblKey)) {
          diagnostics.push({
            lineNumber: lineNum,
            severity: 'ERROR',
            message: `Etiqueta duplicada: '${pl.label}'.`,
            suggestion: 'Cambia el nombre de una de las dos etiquetas.',
            sourceLine: raw,
          });
          continue;
        }
        symbols.set(lblKey, activePc());
      }

      if (!pl.mnemonic) {
        continue;
      }

      const mnem = pl.mnemonic.toUpperCase();

      // Directivas de modelo / sección / estructura emu8086
      if (mnem === '.MODEL' || mnem === 'TITLE' || mnem === 'PAGE' || mnem === 'NAME' || mnem === '.8086' || mnem === '.186' || mnem === '.286' || mnem === 'ASSUME') {
        continue;
      }

      if (mnem === '.STACK') {
        if (pl.operands.length > 0) {
          const val = parseNumberLiteral(pl.operands[0]);
          if (!val.valid || val.value <= 0) {
            diagnostics.push({
              lineNumber: lineNum,
              severity: 'ERROR',
              message: val.errorMessage ?? 'Tamaño de pila inválido en .STACK.',
              suggestion: val.suggestion ?? 'Ejemplo: .STACK 100h',
              sourceLine: raw,
            });
            continue;
          }
          stackSize = val.value & 0xffff;
        }
        continue;
      }

      if (mnem === '.DATA') {
        currentSection = 'DATA';
        continue;
      }

      if (mnem === '.CODE') {
        currentSection = 'CODE';
        continue;
      }

      if (mnem === 'SEGMENT') {
        const segName = (pl.varName ?? '').toUpperCase();
        if (segName.includes('DATA') || segName.includes('DATO')) {
          currentSection = 'DATA';
        } else if (segName.includes('STACK') || segName.includes('PILA')) {
          currentSection = 'STACK';
        } else {
          currentSection = 'CODE';
        }
        continue;
      }

      if (mnem === 'ENDS' || mnem === 'ENDP') {
        continue;
      }

      if (mnem === 'PROC') {
        if (pl.varName) {
          const procKey = pl.varName.toUpperCase();
          if (symbols.has(procKey)) {
            diagnostics.push({
              lineNumber: lineNum,
              severity: 'ERROR',
              message: `Procedimiento o etiqueta duplicada: '${pl.varName}'.`,
              suggestion: 'Usa un nombre único para el procedimiento.',
              sourceLine: raw,
            });
            continue;
          }
          symbols.set(procKey, codePc);
        }
        continue;
      }

      if (mnem === 'END') {
        if (pl.operands.length === 1 && isValidIdentifier(pl.operands[0])) {
          entryLabel = pl.operands[0].toUpperCase();
        }
        break;
      }

      if (mnem === '.EXIT') {
        // Macro .EXIT [code] -> MOV AH, 4Ch; INT 21h
        pl.section = 'CODE';
        pl.address = codePc;
        lineToAddress[lineNum] = codePc;
        addressToLine[codePc] = lineNum;
        lineToSource[lineNum] = clean;
        codePc = (codePc + (pl.operands.length > 0 ? 6 : 4)) & 0xffff;
        parsedLines.push(pl);
        continue;
      }

      if (mnem === 'ORG') {
        if (pl.operands.length !== 1) {
          diagnostics.push({
            lineNumber: lineNum,
            severity: 'ERROR',
            message: 'La directiva ORG requiere exactamente un valor (ej. ORG 100h).',
            suggestion: 'Escribe ORG 100h al inicio del programa.',
            sourceLine: raw,
          });
          continue;
        }
        const val = parseNumberLiteral(pl.operands[0]);
        if (!val.valid) {
          diagnostics.push({
            lineNumber: lineNum,
            severity: 'ERROR',
            message: val.errorMessage!,
            suggestion: val.suggestion!,
            sourceLine: raw,
          });
          continue;
        }
        if (currentSection === 'CODE' && !codeOrgSeen) {
          codeOrgOffset = val.value & 0xffff;
          codeOrgSeen = true;
        }
        setActivePc(val.value & 0xffff);
        continue;
      }

      if (mnem === 'EQU' || mnem === '=') {
        if (!pl.varName || pl.operands.length !== 1) {
          diagnostics.push({
            lineNumber: lineNum,
            severity: 'ERROR',
            message: `Sintaxis inválida para ${mnem}.`,
            suggestion: 'Usa el formato: CONSTANTE EQU 10h',
            sourceLine: raw,
          });
          continue;
        }
        const val = parseNumberLiteral(pl.operands[0]);
        if (!val.valid) {
          diagnostics.push({
            lineNumber: lineNum,
            severity: 'ERROR',
            message: val.errorMessage!,
            suggestion: val.suggestion!,
            sourceLine: raw,
          });
          continue;
        }
        symbols.set(pl.varName.toUpperCase(), val.value);
        continue;
      }

      if (mnem === 'DB' || mnem === 'DW') {
        const isWord = mnem === 'DW';
        pl.section = currentSection;
        const pcNow = activePc();
        if (pl.varName) {
          const varKey = pl.varName.toUpperCase();
          if (symbols.has(varKey)) {
            diagnostics.push({
              lineNumber: lineNum,
              severity: 'ERROR',
              message: `Identificador duplicado: '${pl.varName}'.`,
              suggestion: 'Usa un nombre distinto para esta variable.',
              sourceLine: raw,
            });
            continue;
          }
          symbols.set(varKey, pcNow);
          variableSizes.set(varKey, isWord ? 'WORD' : 'BYTE');
        }
        const data = this.encodeDataDirective(pl, isWord, lineNum, diagnostics);
        pl.address = pcNow;
        pl.dataBytes = data;
        parsedLines.push(pl);
        setActivePc((pcNow + data.length) & 0xffff);
        continue;
      }

      // Instrucción normal en sección CODE
      if (currentSection === 'STACK') {
        continue;
      }
      pl.section = 'CODE';
      pl.address = codePc;
      lineToAddress[lineNum] = codePc;
      addressToLine[codePc] = lineNum;
      lineToSource[lineNum] = clean;

      const tentative = this.encodeInstruction(pl, symbols, variableSizes, true, lineNum, diagnostics);
      if (tentative !== null) {
        codePc = (codePc + tentative.length) & 0xffff;
      }
      parsedLines.push(pl);
    }

    let initialIp = codeOrgOffset;
    if (entryLabel) {
      const entryAddr = symbols.get(entryLabel);
      if (entryAddr === undefined) {
        diagnostics.push({
          lineNumber: lines.length,
          severity: 'ERROR',
          message: `Etiqueta de entrada indefinida en END: '${entryLabel}'.`,
          suggestion: `Declara '${entryLabel}:' o '${entryLabel} PROC' en tu segmento .CODE.`,
          sourceLine: `END ${entryLabel}`,
        });
      } else {
        initialIp = entryAddr & 0xffff;
      }
    }

    if (hasErrors(diagnostics)) {
      return {
        success: false,
        programType,
        codeSegment,
        dataSegment,
        stackSegment,
        orgOffset: codeOrgOffset,
        initialIp,
        initialSp: stackSize,
        usesAtData,
        machineCode: new Uint8Array(0),
        dataCode: new Uint8Array(0),
        symbolTable: Object.fromEntries(symbols),
        addressToLine,
        lineToAddress,
        lineToSource,
        diagnostics,
      };
    }

    // PASADA 2: codificar definitivamente con todos los símbolos resueltos
    const codeOut: number[] = [];
    const dataOut: number[] = [];
    let codeCursor = codeOrgOffset;
    let dataCursor = 0;

    for (const pl of parsedLines) {
      const targetBuf = pl.section === 'DATA' ? dataOut : codeOut;
      let cursor = pl.section === 'DATA' ? dataCursor : codeCursor;

      while (cursor < pl.address) {
        targetBuf.push(0);
        cursor++;
      }

      if (pl.dataBytes !== null) {
        for (const b of pl.dataBytes) {
          targetBuf.push(b & 0xff);
        }
        cursor += pl.dataBytes.length;
      } else {
        const bytes = this.encodeInstruction(pl, symbols, variableSizes, false, pl.lineNumber, diagnostics);
        if (bytes !== null) {
          for (const b of bytes) {
            targetBuf.push(b & 0xff);
          }
          cursor += bytes.length;
        }
      }

      if (pl.section === 'DATA') {
        dataCursor = cursor;
      } else {
        codeCursor = cursor;
      }
    }

    const ok = !hasErrors(diagnostics);
    return {
      success: ok,
      programType,
      codeSegment,
      dataSegment,
      stackSegment,
      orgOffset: codeOrgOffset,
      initialIp,
      initialSp: stackSize,
      usesAtData,
      machineCode: ok ? new Uint8Array(codeOut) : new Uint8Array(0),
      dataCode: ok ? new Uint8Array(dataOut) : new Uint8Array(0),
      symbolTable: Object.fromEntries(symbols),
      addressToLine,
      lineToAddress,
      lineToSource,
      diagnostics,
    };
  }

  private tokenizeLine(
    lineNum: number,
    raw: string,
    clean: string,
    section: SectionKind,
    diagnostics: AsmDiagnostic[],
  ): ParsedLine | null {
    let work = clean;
    let label: string | null = null;

    const colonIdx = findLabelColon(work);
    if (colonIdx >= 0) {
      label = work.slice(0, colonIdx).trim();
      if (!isValidIdentifier(label)) {
        diagnostics.push({
          lineNumber: lineNum,
          severity: 'ERROR',
          message: `Nombre de etiqueta inválido: '${label}'.`,
          suggestion: "Las etiquetas deben iniciar con letra o '_' y no llevar espacios.",
          sourceLine: raw,
        });
        return null;
      }
      work = work.slice(colonIdx + 1).trim();
      if (!work) {
        return {
          lineNumber: lineNum,
          rawLine: raw,
          label,
          varName: null,
          mnemonic: null,
          operands: [],
          prefixBytes: [],
          section,
          address: 0,
          dataBytes: null,
        };
      }
    }

    const [first, rest] = splitFirstToken(work);
    const firstUpper = first.toUpperCase();

    // Manejo de prefijos REP/REPE/REPZ/REPNE/REPNZ en la misma línea: e.g. `REP MOVSB`
    if (firstUpper in REP_PREFIXES && rest) {
      const [nextMnem, nextRest] = splitFirstToken(rest);
      const ops = nextRest ? splitOperands(nextRest) : [];
      return {
        lineNumber: lineNum,
        rawLine: raw,
        label,
        varName: null,
        mnemonic: nextMnem,
        operands: ops,
        prefixBytes: [REP_PREFIXES[firstUpper]],
        section,
        address: 0,
        dataBytes: null,
      };
    }

    // Declaraciones: `<nombre> DB/DW/EQU/=/PROC/SEGMENT/ENDS/ENDP <args>`
    if (rest) {
      const [second, secondRest] = splitFirstToken(rest);
      const secondUpper = second.toUpperCase();
      if (
        secondUpper === 'DB' ||
        secondUpper === 'DW' ||
        secondUpper === 'EQU' ||
        secondUpper === '=' ||
        secondUpper === 'PROC' ||
        secondUpper === 'ENDP' ||
        secondUpper === 'SEGMENT' ||
        secondUpper === 'ENDS'
      ) {
        const ops = secondRest ? splitOperands(secondRest) : [];
        return {
          lineNumber: lineNum,
          rawLine: raw,
          label,
          varName: first,
          mnemonic: secondUpper,
          operands: ops,
          prefixBytes: [],
          section,
          address: 0,
          dataBytes: null,
        };
      }
    }

    const ops = rest ? splitOperands(rest) : [];
    return {
      lineNumber: lineNum,
      rawLine: raw,
      label,
      varName: null,
      mnemonic: first,
      operands: ops,
      prefixBytes: [],
      section,
      address: 0,
      dataBytes: null,
    };
  }

  private encodeDataDirective(
    pl: ParsedLine,
    isWord: boolean,
    lineNum: number,
    diagnostics: AsmDiagnostic[],
  ): number[] {
    const bytes: number[] = [];
    if (pl.operands.length === 0) {
      diagnostics.push({
        lineNumber: lineNum,
        severity: 'ERROR',
        message: `La directiva ${pl.mnemonic} requiere al menos un valor.`,
        suggestion: "Ejemplo: msg DB 'Hola$' o valor DW 1234h",
        sourceLine: pl.rawLine,
      });
      return bytes;
    }

    for (const item of pl.operands) {
      if (item === '?') {
        bytes.push(0);
        if (isWord) bytes.push(0);
        continue;
      }

      // Soporte N DUP(val)
      const dupMatch = item.match(/^(.+?)\s+DUP\s*\((.+)\)$/i);
      if (dupMatch) {
        const countExpr = dupMatch[1].trim();
        const innerExpr = dupMatch[2].trim();
        const cntRes = parseNumberLiteral(countExpr);
        if (!cntRes.valid || cntRes.value <= 0) {
          diagnostics.push({
            lineNumber: lineNum,
            severity: 'ERROR',
            message: `Cantidad inválida en DUP: '${countExpr}'.`,
            suggestion: 'Usa un entero positivo seguido de DUP(valor), ej. 10 DUP(0).',
            sourceLine: pl.rawLine,
          });
          continue;
        }
        let fillVal = 0;
        if (innerExpr !== '?') {
          const valRes = parseNumberLiteral(innerExpr);
          if (!valRes.valid) {
            diagnostics.push({
              lineNumber: lineNum,
              severity: 'ERROR',
              message: valRes.errorMessage!,
              suggestion: valRes.suggestion!,
              sourceLine: pl.rawLine,
            });
            continue;
          }
          fillVal = valRes.value;
        }
        for (let k = 0; k < cntRes.value; k++) {
          if (isWord) {
            writeWord(bytes, fillVal);
          } else {
            bytes.push(fillVal & 0xff);
          }
        }
        continue;
      }

      // Cadena entre comillas simples o dobles en DB
      if (
        !isWord &&
        ((item.startsWith("'") && item.endsWith("'")) || (item.startsWith('"') && item.endsWith('"'))) &&
        item.length >= 2
      ) {
        const str = item.slice(1, -1);
        for (let c = 0; c < str.length; c++) {
          bytes.push(str.charCodeAt(c) & 0xff);
        }
        continue;
      }

      const res = parseNumberLiteral(item);
      if (!res.valid) {
        diagnostics.push({
          lineNumber: lineNum,
          severity: 'ERROR',
          message: res.errorMessage!,
          suggestion: res.suggestion!,
          sourceLine: pl.rawLine,
        });
        continue;
      }
      if (isWord) {
        writeWord(bytes, res.value);
      } else {
        bytes.push(res.value & 0xff);
      }
    }

    return bytes;
  }

  private encodeInstruction(
    pl: ParsedLine,
    symbols: ReadonlyMap<string, number>,
    variableSizes: ReadonlyMap<string, SizeHint>,
    pass1: boolean,
    lineNum: number,
    diagnostics: AsmDiagnostic[],
  ): number[] | null {
    const mnem = (pl.mnemonic ?? '').toUpperCase();
    const out: number[] = [...pl.prefixBytes];

    // Macro .EXIT [code]
    if (mnem === '.EXIT') {
      if (pl.operands.length > 0) {
        const res = parseNumberLiteral(pl.operands[0]);
        const code = res.valid ? res.value & 0xff : 0;
        return [0xb0, code, 0xb4, 0x4c, 0xcd, 0x21];
      }
      return [0xb4, 0x4c, 0xcd, 0x21];
    }

    // Prefijo REP solitario en su propia línea
    if (mnem in REP_PREFIXES) {
      return singleByte(REP_PREFIXES[mnem], pl, lineNum, diagnostics, pass1, out);
    }

    // Instrucciones de cadena
    if (mnem in STRING_OPS) {
      return singleByte(STRING_OPS[mnem], pl, lineNum, diagnostics, pass1, out);
    }

    // Instrucciones sin operandos
    switch (mnem) {
      case 'NOP':
        return singleByte(0x90, pl, lineNum, diagnostics, pass1, out);
      case 'HLT':
        return singleByte(0xf4, pl, lineNum, diagnostics, pass1, out);
      case 'CBW':
        return singleByte(0x98, pl, lineNum, diagnostics, pass1, out);
      case 'CWD':
        return singleByte(0x99, pl, lineNum, diagnostics, pass1, out);
      case 'PUSHF':
        return singleByte(0x9c, pl, lineNum, diagnostics, pass1, out);
      case 'POPF':
        return singleByte(0x9d, pl, lineNum, diagnostics, pass1, out);
      case 'CMC':
        return singleByte(0xf5, pl, lineNum, diagnostics, pass1, out);
      case 'CLC':
        return singleByte(0xf8, pl, lineNum, diagnostics, pass1, out);
      case 'STC':
        return singleByte(0xf9, pl, lineNum, diagnostics, pass1, out);
      case 'CLI':
        return singleByte(0xfa, pl, lineNum, diagnostics, pass1, out);
      case 'STI':
        return singleByte(0xfb, pl, lineNum, diagnostics, pass1, out);
      case 'CLD':
        return singleByte(0xfc, pl, lineNum, diagnostics, pass1, out);
      case 'STD':
        return singleByte(0xfd, pl, lineNum, diagnostics, pass1, out);
      case 'RET': {
        if (pl.operands.length === 0) {
          out.push(0xc3);
          return out;
        }
        if (pl.operands.length === 1) {
          const op = this.parseOp(pl.operands[0], symbols, variableSizes, pass1, lineNum, pl.rawLine, diagnostics);
          if (!op) return null;
          if (op.kind !== 'IMMEDIATE') {
            addError(diagnostics, pass1, lineNum, 'RET solo admite un valor inmediato opcional.', 'Ejemplo: RET o RET 4', pl.rawLine);
            return null;
          }
          out.push(0xc2);
          writeWord(out, op.immediateValue);
          return out;
        }
        addError(diagnostics, pass1, lineNum, 'Demasiados operandos para RET.', 'Usa RET o RET n.', pl.rawLine);
        return null;
      }
      default:
        break;
    }

    if (pl.prefixBytes.length > 0) {
      addError(
        diagnostics,
        pass1,
        lineNum,
        `El prefijo REP solo puede aplicarse a instrucciones de cadena (MOVSB, STOSB, LODSB, CMPSB, SCASB), no a '${mnem}'.`,
        'Ejemplo: REP MOVSB o REP STOSB',
        pl.rawLine,
      );
      return null;
    }

    // Saltos condicionales Jcc
    if (mnem in JCC_OPCODES) {
      return this.encodeRelative8Jump(JCC_OPCODES[mnem], pl, symbols, pass1, lineNum, diagnostics);
    }

    if (mnem === 'LOOP' || mnem === 'LOOPE' || mnem === 'LOOPZ' || mnem === 'LOOPNE' || mnem === 'LOOPNZ' || mnem === 'JCXZ') {
      const opc =
        mnem === 'LOOPNE' || mnem === 'LOOPNZ'
          ? 0xe0
          : mnem === 'LOOPE' || mnem === 'LOOPZ'
            ? 0xe1
            : mnem === 'LOOP'
              ? 0xe2
              : 0xe3;
      return this.encodeRelative8Jump(opc, pl, symbols, pass1, lineNum, diagnostics);
    }

    if (mnem === 'JMP' || mnem === 'CALL') {
      return this.encodeJmpOrCall(mnem === 'CALL', pl, symbols, variableSizes, pass1, lineNum, diagnostics);
    }

    if (mnem === 'INT') {
      if (!checkOperandCount(pl, 1, pass1, lineNum, diagnostics)) return null;
      const op = this.parseOp(pl.operands[0], symbols, variableSizes, pass1, lineNum, pl.rawLine, diagnostics);
      if (!op) return null;
      if (op.kind !== 'IMMEDIATE') {
        addError(diagnostics, pass1, lineNum, 'INT requiere un número de interrupción inmediato.', 'Ejemplo: INT 21h', pl.rawLine);
        return null;
      }
      out.push(0xcd, op.immediateValue & 0xff);
      return out;
    }

    if (mnem === 'MOV') {
      return this.encodeMov(pl, symbols, variableSizes, pass1, lineNum, diagnostics);
    }

    if (mnem in ALU_OPS) {
      return this.encodeAlu(ALU_OPS[mnem], pl, symbols, variableSizes, pass1, lineNum, diagnostics);
    }

    if (mnem === 'INC' || mnem === 'DEC') {
      return this.encodeIncDec(mnem === 'INC', pl, symbols, variableSizes, pass1, lineNum, diagnostics);
    }

    if (mnem === 'PUSH' || mnem === 'POP') {
      return this.encodePushPop(mnem === 'PUSH', pl, symbols, variableSizes, pass1, lineNum, diagnostics);
    }

    if (mnem === 'NOT' || mnem === 'NEG' || mnem === 'MUL' || mnem === 'IMUL' || mnem === 'DIV' || mnem === 'IDIV') {
      return this.encodeUnaryF6F7(mnem, pl, symbols, variableSizes, pass1, lineNum, diagnostics);
    }

    if (mnem in SHIFT_OPS) {
      return this.encodeShift(SHIFT_OPS[mnem], pl, symbols, variableSizes, pass1, lineNum, diagnostics);
    }

    if (mnem === 'LEA' || mnem === 'LDS' || mnem === 'LES') {
      const opcode = mnem === 'LEA' ? 0x8d : mnem === 'LDS' ? 0xc5 : 0xc4;
      return this.encodeLoadPointer(mnem, opcode, pl, symbols, variableSizes, pass1, lineNum, diagnostics);
    }

    if (mnem === 'XCHG') {
      return this.encodeXchg(pl, symbols, variableSizes, pass1, lineNum, diagnostics);
    }

    if (mnem === 'TEST') {
      return this.encodeTest(pl, symbols, variableSizes, pass1, lineNum, diagnostics);
    }

    addError(
      diagnostics,
      pass1,
      lineNum,
      `Instrucción o directiva desconocida: '${pl.mnemonic}'.`,
      'Revisa la ortografía del mnemónico 8086 (ej. MOV, ADD, SUB, CMP, JMP, INT).',
      pl.rawLine,
    );
    return null;
  }

  private encodeMov(
    pl: ParsedLine,
    symbols: ReadonlyMap<string, number>,
    varSizes: ReadonlyMap<string, SizeHint>,
    pass1: boolean,
    lineNum: number,
    diagnostics: AsmDiagnostic[],
  ): number[] | null {
    if (!checkOperandCount(pl, 2, pass1, lineNum, diagnostics)) return null;
    const dst = this.parseOp(pl.operands[0], symbols, varSizes, pass1, lineNum, pl.rawLine, diagnostics);
    const src = this.parseOp(pl.operands[1], symbols, varSizes, pass1, lineNum, pl.rawLine, diagnostics);
    if (!dst || !src) return null;

    if (dst.kind === 'IMMEDIATE') {
      addError(
        diagnostics,
        pass1,
        lineNum,
        'El destino de MOV no puede ser un valor inmediato.',
        'El primer operando debe ser un registro o dirección de memoria (ej. MOV AX, 5).',
        pl.rawLine,
      );
      return null;
    }

    if (dst.kind === 'MEMORY' && src.kind === 'MEMORY') {
      addError(
        diagnostics,
        pass1,
        lineNum,
        'No se permite transferencia memoria a memoria en una sola instrucción MOV.',
        `Usa un registro intermedio: MOV AX, ${pl.operands[1]} y luego MOV ${pl.operands[0]}, AX.`,
        pl.rawLine,
      );
      return null;
    }

    // Restricciones de registros de segmento
    if (dst.kind === 'REGISTER' && dst.register && isSegmentRegister(dst.register)) {
      if (dst.register === 'CS') {
        addError(
          diagnostics,
          pass1,
          lineNum,
          'No está permitido modificar CS directamente con MOV.',
          'Usa instrucciones de control de flujo (JMP, CALL, RET) para cambiar CS/IP.',
          pl.rawLine,
        );
        return null;
      }
      if (src.kind === 'IMMEDIATE') {
        addError(
          diagnostics,
          pass1,
          lineNum,
          `No se puede cargar un inmediato directamente en el registro de segmento ${dst.register}.`,
          `Cárgalo primero en AX: MOV AX, ${pl.operands[1]} y luego MOV ${dst.register}, AX.`,
          pl.rawLine,
        );
        return null;
      }
      if (src.sizeHint === 'BYTE') {
        addError(
          diagnostics,
          pass1,
          lineNum,
          'Los registros de segmento son de 16 bits; no pueden recibir un operando de 8 bits.',
          'Usa un registro o palabra de 16 bits.',
          pl.rawLine,
        );
        return null;
      }
      const out: number[] = [];
      emitModRm(out, 0x8e, indexOfReg(dst.register), src, pass1);
      return out;
    }

    if (src.kind === 'REGISTER' && src.register && isSegmentRegister(src.register)) {
      if (dst.sizeHint === 'BYTE') {
        addError(
          diagnostics,
          pass1,
          lineNum,
          'Los registros de segmento son de 16 bits; el destino debe ser de 16 bits.',
          'Usa un registro de 16 bits o WORD PTR.',
          pl.rawLine,
        );
        return null;
      }
      const out: number[] = [];
      emitModRm(out, 0x8c, indexOfReg(src.register), dst, pass1);
      return out;
    }

    const size = resolveOperationSize(dst, src, pl.rawLine, lineNum, pass1, diagnostics);
    if (!size) return null;
    const is16 = size === 'WORD';
    const out: number[] = [];

    if (src.kind === 'IMMEDIATE') {
      if (!checkImmediateFits(src, is16, pass1, lineNum, pl.rawLine, diagnostics)) return null;
      if (dst.kind === 'REGISTER' && dst.register) {
        const opc = (is16 ? 0xb8 : 0xb0) + indexOfReg(dst.register);
        out.push(opc);
        writeImm(out, src.immediateValue, is16);
        return out;
      }
      emitModRm(out, is16 ? 0xc7 : 0xc6, 0, dst, pass1);
      writeImm(out, src.immediateValue, is16);
      return out;
    }

    if (src.kind === 'REGISTER' && src.register) {
      emitModRm(out, is16 ? 0x89 : 0x88, indexOfReg(src.register), dst, pass1);
      return out;
    }

    emitModRm(out, is16 ? 0x8b : 0x8a, indexOfReg(dst.register!), src, pass1);
    return out;
  }

  private encodeAlu(
    aluOp: number,
    pl: ParsedLine,
    symbols: ReadonlyMap<string, number>,
    varSizes: ReadonlyMap<string, SizeHint>,
    pass1: boolean,
    lineNum: number,
    diagnostics: AsmDiagnostic[],
  ): number[] | null {
    if (!checkOperandCount(pl, 2, pass1, lineNum, diagnostics)) return null;
    const dst = this.parseOp(pl.operands[0], symbols, varSizes, pass1, lineNum, pl.rawLine, diagnostics);
    const src = this.parseOp(pl.operands[1], symbols, varSizes, pass1, lineNum, pl.rawLine, diagnostics);
    if (!dst || !src) return null;

    const mnemUpper = (pl.mnemonic ?? '').toUpperCase();
    if (dst.kind === 'IMMEDIATE') {
      addError(
        diagnostics,
        pass1,
        lineNum,
        `El primer operando de ${mnemUpper} no puede ser un inmediato.`,
        'Coloca primero el registro o dirección de memoria.',
        pl.rawLine,
      );
      return null;
    }
    if (dst.kind === 'MEMORY' && src.kind === 'MEMORY') {
      addError(
        diagnostics,
        pass1,
        lineNum,
        `No se permite operar memoria contra memoria en ${mnemUpper}.`,
        'Carga uno de los valores en un registro como AX o AL primero.',
        pl.rawLine,
      );
      return null;
    }

    const size = resolveOperationSize(dst, src, pl.rawLine, lineNum, pass1, diagnostics);
    if (!size) return null;
    const is16 = size === 'WORD';
    const out: number[] = [];

    if (src.kind === 'IMMEDIATE') {
      if (!checkImmediateFits(src, is16, pass1, lineNum, pl.rawLine, diagnostics)) return null;
      emitModRm(out, is16 ? 0x81 : 0x80, aluOp, dst, pass1);
      writeImm(out, src.immediateValue, is16);
      return out;
    }

    if (src.kind === 'REGISTER' && src.register) {
      emitModRm(out, (aluOp << 3) | (is16 ? 0x01 : 0x00), indexOfReg(src.register), dst, pass1);
      return out;
    }

    emitModRm(out, (aluOp << 3) | (is16 ? 0x03 : 0x02), indexOfReg(dst.register!), src, pass1);
    return out;
  }

  private encodeIncDec(
    isInc: boolean,
    pl: ParsedLine,
    symbols: ReadonlyMap<string, number>,
    varSizes: ReadonlyMap<string, SizeHint>,
    pass1: boolean,
    lineNum: number,
    diagnostics: AsmDiagnostic[],
  ): number[] | null {
    if (!checkOperandCount(pl, 1, pass1, lineNum, diagnostics)) return null;
    const target = this.parseOp(pl.operands[0], symbols, varSizes, pass1, lineNum, pl.rawLine, diagnostics);
    if (!target) return null;
    if (target.kind === 'IMMEDIATE') {
      addError(diagnostics, pass1, lineNum, 'No se puede aplicar INC/DEC a una constante.', 'Usa un registro o memoria.', pl.rawLine);
      return null;
    }
    if (target.kind === 'REGISTER' && target.register && is16BitRegister(target.register) && !isSegmentRegister(target.register)) {
      return [(isInc ? 0x40 : 0x48) + indexOfReg(target.register)];
    }
    if (target.sizeHint === 'UNKNOWN') {
      addError(
        diagnostics,
        pass1,
        lineNum,
        `Tamaño ambiguo en operando de memoria '${pl.operands[0]}'.`,
        'Indica BYTE PTR o WORD PTR antes del operando.',
        pl.rawLine,
      );
      return null;
    }
    const is16 = target.sizeHint === 'WORD';
    const out: number[] = [];
    emitModRm(out, is16 ? 0xff : 0xfe, isInc ? 0 : 1, target, pass1);
    return out;
  }

  private encodePushPop(
    isPush: boolean,
    pl: ParsedLine,
    symbols: ReadonlyMap<string, number>,
    varSizes: ReadonlyMap<string, SizeHint>,
    pass1: boolean,
    lineNum: number,
    diagnostics: AsmDiagnostic[],
  ): number[] | null {
    if (!checkOperandCount(pl, 1, pass1, lineNum, diagnostics)) return null;
    const target = this.parseOp(pl.operands[0], symbols, varSizes, pass1, lineNum, pl.rawLine, diagnostics);
    if (!target) return null;
    if (target.kind === 'IMMEDIATE') {
      addError(
        diagnostics,
        pass1,
        lineNum,
        'El Intel 8086 original no admite PUSH/POP con un valor inmediato.',
        `Mueve el valor a un registro primero: MOV AX, ${pl.operands[0]} y luego PUSH AX.`,
        pl.rawLine,
      );
      return null;
    }
    if (target.sizeHint === 'BYTE') {
      addError(
        diagnostics,
        pass1,
        lineNum,
        'La pila del 8086 opera exclusivamente con palabras de 16 bits.',
        'Usa un registro de 16 bits (AX, BX, SI...) o WORD PTR.',
        pl.rawLine,
      );
      return null;
    }
    if (target.kind === 'REGISTER' && target.register) {
      const r = target.register;
      if (isSegmentRegister(r)) {
        if (!isPush && r === 'CS') {
          addError(diagnostics, pass1, lineNum, 'No se permite POP CS en 8086.', 'Usa RET.', pl.rawLine);
          return null;
        }
        const opc =
          r === 'ES'
            ? isPush ? 0x06 : 0x07
            : r === 'CS'
              ? 0x0e
              : r === 'SS'
                ? isPush ? 0x16 : 0x17
                : isPush ? 0x1e : 0x1f;
        return [opc];
      }
      return [(isPush ? 0x50 : 0x58) + indexOfReg(r)];
    }
    const out: number[] = [];
    emitModRm(out, isPush ? 0xff : 0x8f, isPush ? 6 : 0, target, pass1);
    return out;
  }

  private encodeUnaryF6F7(
    mnem: string,
    pl: ParsedLine,
    symbols: ReadonlyMap<string, number>,
    varSizes: ReadonlyMap<string, SizeHint>,
    pass1: boolean,
    lineNum: number,
    diagnostics: AsmDiagnostic[],
  ): number[] | null {
    if (!checkOperandCount(pl, 1, pass1, lineNum, diagnostics)) return null;
    const target = this.parseOp(pl.operands[0], symbols, varSizes, pass1, lineNum, pl.rawLine, diagnostics);
    if (!target) return null;
    if (target.kind === 'IMMEDIATE') {
      addError(diagnostics, pass1, lineNum, `${mnem} no puede aplicarse directamente a un inmediato.`, 'Carga el valor en un registro o memoria primero.', pl.rawLine);
      return null;
    }
    if (target.sizeHint === 'UNKNOWN') {
      addError(diagnostics, pass1, lineNum, `Tamaño ambiguo en '${pl.operands[0]}'.`, 'Usa BYTE PTR o WORD PTR.', pl.rawLine);
      return null;
    }
    const subOp =
      mnem === 'NOT' ? 2 : mnem === 'NEG' ? 3 : mnem === 'MUL' ? 4 : mnem === 'IMUL' ? 5 : mnem === 'DIV' ? 6 : 7;
    const is16 = target.sizeHint === 'WORD';
    const out: number[] = [];
    emitModRm(out, is16 ? 0xf7 : 0xf6, subOp, target, pass1);
    return out;
  }

  private encodeShift(
    shiftOp: number,
    pl: ParsedLine,
    symbols: ReadonlyMap<string, number>,
    varSizes: ReadonlyMap<string, SizeHint>,
    pass1: boolean,
    lineNum: number,
    diagnostics: AsmDiagnostic[],
  ): number[] | null {
    if (!checkOperandCount(pl, 2, pass1, lineNum, diagnostics)) return null;
    const dst = this.parseOp(pl.operands[0], symbols, varSizes, pass1, lineNum, pl.rawLine, diagnostics);
    const cnt = this.parseOp(pl.operands[1], symbols, varSizes, pass1, lineNum, pl.rawLine, diagnostics);
    if (!dst || !cnt) return null;
    if (dst.kind === 'IMMEDIATE' || dst.sizeHint === 'UNKNOWN') {
      addError(
        diagnostics,
        pass1,
        lineNum,
        'El destino de desplazamiento debe ser un registro o memoria con tamaño definido.',
        'Ejemplo: SHL AX, 1 o SHR BYTE PTR [BX], CL',
        pl.rawLine,
      );
      return null;
    }
    const is16 = dst.sizeHint === 'WORD';
    const out: number[] = [];
    if (cnt.kind === 'REGISTER' && cnt.register === 'CL') {
      emitModRm(out, is16 ? 0xd3 : 0xd2, shiftOp, dst, pass1);
      return out;
    }
    if (cnt.kind === 'IMMEDIATE') {
      const c = cnt.immediateValue;
      if (c === 1) {
        emitModRm(out, is16 ? 0xd1 : 0xd0, shiftOp, dst, pass1);
        return out;
      }
      emitModRm(out, is16 ? 0xc1 : 0xc0, shiftOp, dst, pass1);
      out.push(c & 0xff);
      return out;
    }
    addError(
      diagnostics,
      pass1,
      lineNum,
      'El contador de desplazamiento debe ser CL o un valor inmediato.',
      'Ejemplo: SHL AX, CL o SHL AX, 1',
      pl.rawLine,
    );
    return null;
  }

  private encodeLoadPointer(
    mnem: string,
    opcode: number,
    pl: ParsedLine,
    symbols: ReadonlyMap<string, number>,
    varSizes: ReadonlyMap<string, SizeHint>,
    pass1: boolean,
    lineNum: number,
    diagnostics: AsmDiagnostic[],
  ): number[] | null {
    if (!checkOperandCount(pl, 2, pass1, lineNum, diagnostics)) return null;
    const dst = this.parseOp(pl.operands[0], symbols, varSizes, pass1, lineNum, pl.rawLine, diagnostics);
    const src = this.parseOp(pl.operands[1], symbols, varSizes, pass1, lineNum, pl.rawLine, diagnostics);
    if (!dst || !src) return null;
    if (dst.kind !== 'REGISTER' || !dst.register || is8BitRegister(dst.register) || isSegmentRegister(dst.register)) {
      addError(
        diagnostics,
        pass1,
        lineNum,
        `${mnem} requiere un registro general/índice de 16 bits como destino.`,
        `Ejemplo: ${mnem} BX, [SI]`,
        pl.rawLine,
      );
      return null;
    }
    if (src.kind !== 'MEMORY') {
      addError(
        diagnostics,
        pass1,
        lineNum,
        `El segundo operando de ${mnem} debe ser una referencia a memoria.`,
        `Ejemplo: ${mnem} BX, [SI+4]`,
        pl.rawLine,
      );
      return null;
    }
    const out: number[] = [];
    emitModRm(out, opcode, indexOfReg(dst.register), src, pass1);
    return out;
  }

  private encodeXchg(
    pl: ParsedLine,
    symbols: ReadonlyMap<string, number>,
    varSizes: ReadonlyMap<string, SizeHint>,
    pass1: boolean,
    lineNum: number,
    diagnostics: AsmDiagnostic[],
  ): number[] | null {
    if (!checkOperandCount(pl, 2, pass1, lineNum, diagnostics)) return null;
    const op1 = this.parseOp(pl.operands[0], symbols, varSizes, pass1, lineNum, pl.rawLine, diagnostics);
    const op2 = this.parseOp(pl.operands[1], symbols, varSizes, pass1, lineNum, pl.rawLine, diagnostics);
    if (!op1 || !op2) return null;
    if (op1.kind === 'IMMEDIATE' || op2.kind === 'IMMEDIATE') {
      addError(diagnostics, pass1, lineNum, 'XCHG no acepta valores inmediatos.', 'Intercambia registros o registro con memoria.', pl.rawLine);
      return null;
    }
    if (op1.kind === 'MEMORY' && op2.kind === 'MEMORY') {
      addError(diagnostics, pass1, lineNum, 'XCHG no puede intercambiar dos posiciones de memoria directamente.', 'Usa un registro intermedio.', pl.rawLine);
      return null;
    }
    const size = resolveOperationSize(op1, op2, pl.rawLine, lineNum, pass1, diagnostics);
    if (!size) return null;
    const is16 = size === 'WORD';
    const out: number[] = [];
    if (op1.kind === 'REGISTER' && op1.register) {
      emitModRm(out, is16 ? 0x87 : 0x86, indexOfReg(op1.register), op2, pass1);
    } else {
      emitModRm(out, is16 ? 0x87 : 0x86, indexOfReg(op2.register!), op1, pass1);
    }
    return out;
  }

  private encodeTest(
    pl: ParsedLine,
    symbols: ReadonlyMap<string, number>,
    varSizes: ReadonlyMap<string, SizeHint>,
    pass1: boolean,
    lineNum: number,
    diagnostics: AsmDiagnostic[],
  ): number[] | null {
    if (!checkOperandCount(pl, 2, pass1, lineNum, diagnostics)) return null;
    const dst = this.parseOp(pl.operands[0], symbols, varSizes, pass1, lineNum, pl.rawLine, diagnostics);
    const src = this.parseOp(pl.operands[1], symbols, varSizes, pass1, lineNum, pl.rawLine, diagnostics);
    if (!dst || !src) return null;
    if (dst.kind === 'IMMEDIATE') {
      addError(diagnostics, pass1, lineNum, 'El primer operando de TEST no puede ser inmediato.', 'Coloca primero un registro o memoria.', pl.rawLine);
      return null;
    }
    const size = resolveOperationSize(dst, src, pl.rawLine, lineNum, pass1, diagnostics);
    if (!size) return null;
    const is16 = size === 'WORD';
    const out: number[] = [];
    if (src.kind === 'IMMEDIATE') {
      if (!checkImmediateFits(src, is16, pass1, lineNum, pl.rawLine, diagnostics)) return null;
      emitModRm(out, is16 ? 0xf7 : 0xf6, 0, dst, pass1);
      writeImm(out, src.immediateValue, is16);
      return out;
    }
    const regOp = src.kind === 'REGISTER' ? src : dst;
    const rmOp = src.kind === 'REGISTER' ? dst : src;
    emitModRm(out, is16 ? 0x85 : 0x84, indexOfReg(regOp.register!), rmOp, pass1);
    return out;
  }

  private encodeRelative8Jump(
    opcode: number,
    pl: ParsedLine,
    symbols: ReadonlyMap<string, number>,
    pass1: boolean,
    lineNum: number,
    diagnostics: AsmDiagnostic[],
  ): number[] | null {
    if (!checkOperandCount(pl, 1, pass1, lineNum, diagnostics)) return null;
    const target = pl.operands[0].trim().toUpperCase();
    if (pass1) {
      return [opcode, 0];
    }
    const targetAddr = symbols.get(target);
    if (targetAddr === undefined) {
      addError(
        diagnostics,
        false,
        lineNum,
        `Etiqueta de salto no definida: '${pl.operands[0]}'.`,
        `Verifica que la etiqueta exista con ':' al final (ej. ${pl.operands[0]}:).`,
        pl.rawLine,
      );
      return null;
    }
    const nextIp = (pl.address + 2) & 0xffff;
    const rel = toSigned16(targetAddr - nextIp);
    if (rel < -128 || rel > 127) {
      addError(
        diagnostics,
        false,
        lineNum,
        `Salto condicional fuera de rango (${rel} bytes; límite -128..127).`,
        'Invierte la condición hacia una etiqueta cercana y usa JMP para saltos largos.',
        pl.rawLine,
      );
      return null;
    }
    return [opcode, rel & 0xff];
  }

  private encodeJmpOrCall(
    isCall: boolean,
    pl: ParsedLine,
    symbols: ReadonlyMap<string, number>,
    varSizes: ReadonlyMap<string, SizeHint>,
    pass1: boolean,
    lineNum: number,
    diagnostics: AsmDiagnostic[],
  ): number[] | null {
    if (!checkOperandCount(pl, 1, pass1, lineNum, diagnostics)) return null;
    const rawOp = pl.operands[0].trim();
    const shortJump = !isCall && /^SHORT\s+/i.test(rawOp);
    const targetStr = shortJump ? rawOp.replace(/^SHORT\s+/i, '').trim() : rawOp;

    const target = this.parseOp(targetStr, symbols, varSizes, pass1, lineNum, pl.rawLine, diagnostics);
    if (!target) return null;

    if (target.kind === 'REGISTER' || target.kind === 'MEMORY') {
      if (target.sizeHint === 'BYTE') {
        addError(diagnostics, pass1, lineNum, 'JMP/CALL indirecto requiere un operando de 16 bits.', 'Usa un registro de 16 bits o WORD PTR.', pl.rawLine);
        return null;
      }
      const out: number[] = [];
      emitModRm(out, 0xff, isCall ? 2 : 4, target, pass1);
      return out;
    }

    if (pass1) {
      return shortJump ? [0, 0] : [0, 0, 0];
    }

    const destAddr = target.immediateValue;
    if (shortJump) {
      const rel = toSigned16(destAddr - ((pl.address + 2) & 0xffff));
      if (rel < -128 || rel > 127) {
        addError(diagnostics, false, lineNum, 'JMP SHORT fuera de rango (-128..127).', 'Quita SHORT para usar salto cercano de 16 bits.', pl.rawLine);
        return null;
      }
      return [0xeb, rel & 0xff];
    }

    const rel16 = (destAddr - ((pl.address + 3) & 0xffff)) & 0xffff;
    const out: number[] = [isCall ? 0xe8 : 0xe9];
    writeWord(out, rel16);
    return out;
  }

  private parseOp(
    text: string,
    symbols: ReadonlyMap<string, number>,
    varSizes: ReadonlyMap<string, SizeHint>,
    pass1: boolean,
    lineNum: number,
    rawLine: string,
    diagnostics: AsmDiagnostic[],
  ): Operand | null {
    const outcome = parseOperand(text, symbols, varSizes, pass1);
    if (!outcome.operand) {
      addError(diagnostics, pass1, lineNum, outcome.errorMessage!, outcome.suggestion!, rawLine);
      return null;
    }
    return outcome.operand;
  }
}

function hasErrors(diagnostics: readonly AsmDiagnostic[]): boolean {
  return diagnostics.some((d) => d.severity === 'ERROR');
}

function splitLines(sourceCode: string): string[] {
  if (!sourceCode) return [];
  return sourceCode.split(/\r?\n/);
}

function stripComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (c === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (c === ';' && !inSingle && !inDouble) {
      return line.slice(0, i);
    }
  }
  return line;
}

function findLabelColon(text: string): number {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (c === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (c === ':' && !inSingle && !inDouble) {
      const before = text.slice(0, i).trim();
      const upper = before.toUpperCase();
      if (upper === 'ES' || upper === 'CS' || upper === 'SS' || upper === 'DS') {
        return -1;
      }
      if (/\s/.test(before)) {
        return -1;
      }
      return i;
    }
  }
  return -1;
}

function splitFirstToken(text: string): [string, string] {
  const trimmed = text.trim();
  for (let i = 0; i < trimmed.length; i++) {
    if (/\s/.test(trimmed[i])) {
      return [trimmed.slice(0, i), trimmed.slice(i + 1).trim()];
    }
  }
  return [trimmed, ''];
}

function splitOperands(text: string): string[] {
  const ops: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let parenDepth = 0;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (c === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (!inSingle && !inDouble) {
      if (c === '(') {
        parenDepth++;
      } else if (c === ')') {
        parenDepth = Math.max(0, parenDepth - 1);
      } else if (c === ',' && parenDepth === 0) {
        ops.push(current.trim());
        current = '';
        continue;
      }
    }
    current += c;
  }
  if (current.length > 0) {
    ops.push(current.trim());
  }
  return ops;
}

function resolveOperationSize(
  dst: Operand,
  src: Operand,
  rawLine: string,
  lineNum: number,
  pass1: boolean,
  diagnostics: AsmDiagnostic[],
): SizeHint | null {
  const ds = dst.sizeHint;
  const ss = src.sizeHint;

  if (ds !== 'UNKNOWN' && ss !== 'UNKNOWN' && ds !== ss) {
    addError(
      diagnostics,
      pass1,
      lineNum,
      `Incompatibilidad de tamaño entre operandos (${sizeHintBits(ds)} bits vs ${sizeHintBits(ss)} bits).`,
      'Asegura que ambos operandos sean de 8 bits (AL, BL, BYTE PTR) o ambos de 16 bits (AX, BX, WORD PTR).',
      rawLine,
    );
    return null;
  }

  if (ds !== 'UNKNOWN') return ds;
  if (ss !== 'UNKNOWN') return ss;

  addError(
    diagnostics,
    pass1,
    lineNum,
    'Tamaño ambiguo: ni el destino ni el origen especifican si la operación es de 8 o 16 bits.',
    'Agrega BYTE PTR o WORD PTR delante del operando de memoria (ej. MOV BYTE PTR [BX], 5).',
    rawLine,
  );
  return null;
}

function checkImmediateFits(
  imm: Operand,
  is16: boolean,
  pass1: boolean,
  lineNum: number,
  rawLine: string,
  diagnostics: AsmDiagnostic[],
): boolean {
  if (pass1 && imm.unresolvedSymbol !== null) {
    return true;
  }
  const val = imm.immediateValue;
  if (!is16 && (val < -128 || val > 255)) {
    addError(
      diagnostics,
      pass1,
      lineNum,
      `El valor inmediato ${val} excede el rango de 8 bits (-128..255).`,
      'Usa un registro de 16 bits (ej. AX) o un valor entre 0 y 0FFh.',
      rawLine,
    );
    return false;
  }
  if (is16 && (val < -32768 || val > 65535)) {
    addError(
      diagnostics,
      pass1,
      lineNum,
      `El valor inmediato ${val} excede el rango de 16 bits (-32768..65535).`,
      'Reduce el valor al rango de 16 bits (0..0FFFFh).',
      rawLine,
    );
    return false;
  }
  return true;
}

function emitModRm(out: number[], opcode: number, regField: number, rmOp: Operand, pass1: boolean): void {
  if (rmOp.kind === 'MEMORY' && rmOp.segmentOverride) {
    const prefix =
      rmOp.segmentOverride === 'ES'
        ? 0x26
        : rmOp.segmentOverride === 'CS'
          ? 0x2e
          : rmOp.segmentOverride === 'SS'
            ? 0x36
            : 0x3e;
    out.push(prefix);
  }

  out.push(opcode & 0xff);

  if (rmOp.kind === 'REGISTER' && rmOp.register) {
    const rm = indexOfReg(rmOp.register);
    out.push((0b11 << 6) | ((regField & 0x07) << 3) | (rm & 0x07));
    return;
  }

  if (rmOp.directMemory) {
    out.push((0b00 << 6) | ((regField & 0x07) << 3) | 0b110);
    writeWord(out, pass1 && rmOp.unresolvedSymbol !== null ? 0 : rmOp.displacement);
    return;
  }

  const base = rmOp.baseReg;
  const idx = rmOp.indexReg;
  let rm = 7;
  if (base === 'BX' && idx === 'SI') rm = 0;
  else if (base === 'BX' && idx === 'DI') rm = 1;
  else if (base === 'BP' && idx === 'SI') rm = 2;
  else if (base === 'BP' && idx === 'DI') rm = 3;
  else if (base === null && idx === 'SI') rm = 4;
  else if (base === null && idx === 'DI') rm = 5;
  else if (base === 'BP' && idx === null) rm = 6;
  else rm = 7; // BX

  const disp = rmOp.displacement;
  const hasDisp = rmOp.hasDisplacement && (disp !== 0 || rmOp.unresolvedSymbol !== null);

  if (!hasDisp && rm !== 6) {
    out.push((0b00 << 6) | ((regField & 0x07) << 3) | rm);
  } else if (!hasDisp) {
    out.push((0b01 << 6) | ((regField & 0x07) << 3) | 6);
    out.push(0);
  } else if (rmOp.unresolvedSymbol === null && disp >= -128 && disp <= 127) {
    out.push((0b01 << 6) | ((regField & 0x07) << 3) | rm);
    out.push(disp & 0xff);
  } else {
    out.push((0b10 << 6) | ((regField & 0x07) << 3) | rm);
    writeWord(out, pass1 && rmOp.unresolvedSymbol !== null ? 0 : disp);
  }
}

function singleByte(
  opc: number,
  pl: ParsedLine,
  lineNum: number,
  diagnostics: AsmDiagnostic[],
  pass1: boolean,
  prefixOut: number[] = [],
): number[] | null {
  if (pl.operands.length > 0) {
    addError(
      diagnostics,
      pass1,
      lineNum,
      `${pl.mnemonic} no lleva operandos.`,
      `Elimina los argumentos después de ${pl.mnemonic}.`,
      pl.rawLine,
    );
    return null;
  }
  return [...prefixOut, opc & 0xff];
}

function checkOperandCount(
  pl: ParsedLine,
  expected: number,
  pass1: boolean,
  lineNum: number,
  diagnostics: AsmDiagnostic[],
): boolean {
  if (pl.operands.length !== expected) {
    addError(
      diagnostics,
      pass1,
      lineNum,
      `${(pl.mnemonic ?? '').toUpperCase()} espera ${expected} operando(s), pero se encontraron ${pl.operands.length}.`,
      'Revisa las comas y argumentos de la instrucción.',
      pl.rawLine,
    );
    return false;
  }
  return true;
}

function addError(
  diagnostics: AsmDiagnostic[],
  pass1: boolean,
  lineNum: number,
  message: string,
  suggestion: string,
  sourceLine: string,
): void {
  if (pass1 || !diagnostics.some((d) => d.lineNumber === lineNum && d.message === message)) {
    diagnostics.push({
      lineNumber: lineNum,
      severity: 'ERROR',
      message,
      suggestion,
      sourceLine,
    });
  }
}

function writeImm(out: number[], value: number, is16: boolean): void {
  if (is16) {
    writeWord(out, value);
  } else {
    out.push(value & 0xff);
  }
}

function writeWord(out: number[], value: number): void {
  out.push(value & 0xff);
  out.push((value >> 8) & 0xff);
}

function toSigned16(v: number): number {
  const u = v & 0xffff;
  return u >= 0x8000 ? u - 0x10000 : u;
}
