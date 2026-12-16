import { AsmDiagnostic } from './diagnostics';
import { toSigned16 } from './formatters';
import { indexOfReg } from './modrm';
import { parseNumberLiteral } from './numberParser';
import {
  isValidIdentifier,
  Operand,
  parseOperand,
  SizeHint,
  sizeHintBits,
  tryEvalSymbolExpr,
} from './operand';
import { is16BitRegister, is8BitRegister, isSegmentRegister, parseRegister } from './register';

export type ProgramType = 'COM' | 'EXE';

export interface DeclaredPeripheral {
  readonly kind: 'seven_seg' | 'leds' | 'keypad' | 'buttons' | 'console';
  readonly port: number;
  readonly label?: string;
  readonly sevenSegMode?: 'dec' | 'hex' | 'ascii' | 'raw';
}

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
  readonly usesIoPorts?: boolean;
  readonly usesConsoleOutput?: boolean;
  readonly usesKeyboardInput?: boolean;
  readonly usedPorts?: readonly number[];
  readonly declaredPeripherals?: readonly DeclaredPeripheral[];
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

    // Pre-escaneo de directivas de periféricos (#PERIFERICO / ; @PERIFERICO)
    const declaredPeripherals = parsePeripheralDirectives(lines);

    const parsedLines: ParsedLine[] = [];
    const labelOnlyLineNumbers = new Set<number>();
    const openProcs: Array<{ name: string; line: number; raw: string }> = [];
    const expandedRel8Lines = new Set<number>();

    // PASADA 1 con relajación iterativa automática de saltos condicionales (> -128..+127 bytes)
    for (let relaxIter = 0; relaxIter < 32; relaxIter++) {
      diagnostics.length = 0;
      symbols.clear();
      if (isSegmented) {
        symbols.set('@DATA', dataSegment);
        symbols.set('@CODE', codeSegment);
      }
      for (const k of Object.keys(lineToAddress)) delete lineToAddress[Number(k)];
      for (const k of Object.keys(addressToLine)) delete addressToLine[Number(k)];
      for (const k of Object.keys(lineToSource)) delete lineToSource[Number(k)];

      codeOrgOffset = isSegmented ? 0x0000 : DEFAULT_COM_ORG;
      codeOrgSeen = false;
      codePc = codeOrgOffset;
      dataPc = 0x0000;
      stackSize = isSegmented ? 0x0100 : 0xfffe;
      currentSection = 'CODE';
      entryLabel = null;
      parsedLines.length = 0;
      labelOnlyLineNumbers.clear();
      openProcs.length = 0;

      for (let i = 0; i < lines.length; i++) {
        const lineNum = i + 1;
        const raw = lines[i];
        const clean = stripComment(raw).trim();
        if (!clean || clean.startsWith('#')) continue;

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
        if (pl.label) {
          labelOnlyLineNumbers.add(lineNum);
        }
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

      if (mnem === 'ENDS') {
        continue;
      }

      if (mnem === 'ENDP') {
        const endName = (pl.varName ?? pl.operands[0] ?? '').toUpperCase();
        if (openProcs.length > 0) {
          const top = openProcs[openProcs.length - 1];
          if (!endName || top.name === endName) {
            openProcs.pop();
          } else {
            diagnostics.push({
              lineNumber: lineNum,
              severity: 'WARNING',
              message: `ENDP '${endName}' no coincide con el procedimiento abierto '${top.name}' (línea ${top.line}).`,
              suggestion: `Usa '${top.name} ENDP' para cerrar el procedimiento.`,
              sourceLine: raw,
            });
          }
        }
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
          openProcs.push({ name: procKey, line: lineNum, raw });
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
        const rawOrg = pl.operands[0].trim();
        if (/^0*100$/.test(rawOrg)) {
          diagnostics.push({
            lineNumber: lineNum,
            severity: 'WARNING',
            category: 'LOGIC',
            message: `'ORG ${rawOrg}' sin sufijo 'h' se interpreta como ${Number.parseInt(rawOrg, 10)} decimal (0064h), no como 0100h de un programa .COM.`,
            suggestion: `El programa compilará en 0064h; si buscas el inicio estándar .COM escribe 'ORG 100h'.`,
            sourceLine: raw,
          });
        }
        const val = parseNumberLiteral(rawOrg);
        if (!val.valid) {
          diagnostics.push({
            lineNumber: lineNum,
            severity: 'ERROR',
            category: 'COMPILATION',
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
        symbols.set('$', activePc());
        const exprRes = tryEvalSymbolExpr(pl.operands[0], symbols, false);
        if (exprRes.ok) {
          symbols.set(pl.varName.toUpperCase(), exprRes.value & 0xffff);
          continue;
        }
        const val = parseNumberLiteral(pl.operands[0]);
        diagnostics.push({
          lineNumber: lineNum,
          severity: 'ERROR',
          message: val.errorMessage ?? `Expresión inválida en ${mnem}: '${pl.operands[0]}'.`,
          suggestion: val.suggestion ?? 'Usa un valor numérico o expresión con símbolos definidos (ej. LEN EQU $ - msg).',
          sourceLine: raw,
        });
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
        symbols.set('$', pcNow);
        const data = this.encodeDataDirective(pl, isWord, symbols, true, lineNum, diagnostics);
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

      symbols.set('$', codePc);
      const tentative = this.encodeInstruction(
        pl,
        symbols,
        variableSizes,
        true,
        lineNum,
        diagnostics,
        expandedRel8Lines,
      );
      if (tentative !== null) {
        if (expandedRel8Lines.has(lineNum)) {
          if (tentative.length === 5) {
            addressToLine[(codePc + 2) & 0xffff] = lineNum;
          } else if (tentative.length === 7) {
            addressToLine[(codePc + 2) & 0xffff] = lineNum;
            addressToLine[(codePc + 4) & 0xffff] = lineNum;
          }
        }
        codePc = (codePc + tentative.length) & 0xffff;
      }
      parsedLines.push(pl);
    }
    symbols.delete('$');

      // Comprobar si algún salto condicional Jcc o LOOP/JCXZ excede -128..+127 y expandirlo automáticamente
      let expandedAdded = false;
      if (!hasErrors(diagnostics)) {
        for (const pl of parsedLines) {
          if (pl.section !== 'CODE' || pl.dataBytes !== null) continue;
          const mnemUpper = (pl.mnemonic ?? '').toUpperCase();
          const isRel8 =
            mnemUpper in JCC_OPCODES ||
            mnemUpper === 'LOOP' ||
            mnemUpper === 'LOOPE' ||
            mnemUpper === 'LOOPZ' ||
            mnemUpper === 'LOOPNE' ||
            mnemUpper === 'LOOPNZ' ||
            mnemUpper === 'JCXZ';
          if (!isRel8 || expandedRel8Lines.has(pl.lineNumber) || pl.operands.length !== 1) {
            continue;
          }
          const rawOp = pl.operands[0].trim();
          if (/^SHORT\s+/i.test(rawOp)) continue;
          const targetAddr = symbols.get(rawOp.toUpperCase());
          if (targetAddr === undefined) continue;
          const rel = toSigned16(targetAddr - ((pl.address + 2) & 0xffff));
          if (rel < -128 || rel > 127) {
            expandedRel8Lines.add(pl.lineNumber);
            expandedAdded = true;
          }
        }
      }
      if (!expandedAdded) {
        break;
      }
    }

    for (const unclosed of openProcs) {
      diagnostics.push({
        lineNumber: unclosed.line,
        severity: 'WARNING',
        category: 'LOGIC',
        message: `El procedimiento '${unclosed.name}' no se cerró con ENDP.`,
        suggestion: `Agrega '${unclosed.name} ENDP' al finalizar el procedimiento.`,
        sourceLine: unclosed.raw,
      });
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
        usesIoPorts: false,
        usesConsoleOutput: false,
        usesKeyboardInput: false,
        usedPorts: [],
        declaredPeripherals,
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
    const usedPortsSet = new Set<number>();
    let usesIoPorts = false;
    let usesConsoleOutput = false;
    let usesKeyboardInput = false;
    let lastAhLiteral: number | null = null;
    let codeCursor = codeOrgOffset;
    let dataCursor = 0;

    for (const pl of parsedLines) {
      const targetBuf = pl.section === 'DATA' ? dataOut : codeOut;
      let cursor = pl.section === 'DATA' ? dataCursor : codeCursor;

      while (cursor < pl.address) {
        targetBuf.push(0);
        cursor++;
      }

      symbols.set('$', pl.address);
      if (pl.dataBytes !== null) {
        const isWord = (pl.mnemonic ?? '').toUpperCase() === 'DW';
        const finalData = isWord
          ? this.encodeDataDirective(pl, true, symbols, false, pl.lineNumber, diagnostics)
          : pl.dataBytes;
        for (const b of finalData) {
          targetBuf.push(b & 0xff);
        }
        cursor += finalData.length;
      } else {
        const mnemUpper = (pl.mnemonic ?? '').toUpperCase();
        if (mnemUpper === 'MOV' && pl.operands.length === 2) {
          const dst = pl.operands[0].trim().toUpperCase();
          const srcLit = parseNumberLiteral(pl.operands[1]);
          if (dst === 'AH' && srcLit.valid) {
            lastAhLiteral = srcLit.value & 0xff;
          } else if (dst === 'AX' && srcLit.valid) {
            lastAhLiteral = (srcLit.value >> 8) & 0xff;
          }
        } else if (mnemUpper === 'INT' && pl.operands[0]) {
          const intLit = parseNumberLiteral(pl.operands[0]);
          const intNum = intLit.valid ? intLit.value & 0xff : -1;
          if (intNum === 0x10) {
            usesConsoleOutput = true;
          } else if (intNum === 0x16) {
            usesKeyboardInput = true;
          } else if (intNum === 0x21) {
            usesConsoleOutput = true;
            if (
              lastAhLiteral === 0x01 ||
              lastAhLiteral === 0x06 ||
              lastAhLiteral === 0x07 ||
              lastAhLiteral === 0x08 ||
              lastAhLiteral === 0x0a ||
              lastAhLiteral === 0x0c
            ) {
              usesKeyboardInput = true;
            }
          }
        }
        if (mnemUpper === 'IN' || mnemUpper === 'OUT') {
          usesIoPorts = true;
          const portTok = mnemUpper === 'IN' ? pl.operands[1] : pl.operands[0];
          const portParsed = portTok ? parseNumberLiteral(portTok) : null;
          if (portParsed?.valid) {
            usedPortsSet.add(portParsed.value & 0xffff);
          } else if (portTok && symbols.has(portTok.trim().toUpperCase())) {
            usedPortsSet.add(symbols.get(portTok.trim().toUpperCase())! & 0xffff);
          }
        }
        const bytes = this.encodeInstruction(
          pl,
          symbols,
          variableSizes,
          false,
          pl.lineNumber,
          diagnostics,
          expandedRel8Lines,
        );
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
    symbols.delete('$');

    if (!hasErrors(diagnostics)) {
      this.runLogicalChecks(
        parsedLines,
        labelOnlyLineNumbers,
        symbols,
        programType,
        usesAtData,
        diagnostics,
      );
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
      usesIoPorts,
      usesConsoleOutput,
      usesKeyboardInput,
      usedPorts: Array.from(usedPortsSet),
      declaredPeripherals,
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
    symbols: ReadonlyMap<string, number>,
    pass1: boolean,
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

      if (isWord) {
        const cleanItem = item.replace(/^OFFSET\s+/i, '').trim();
        const exprRes = tryEvalSymbolExpr(cleanItem, symbols, pass1);
        if (exprRes.ok) {
          writeWord(bytes, exprRes.unresolved ? 0 : exprRes.value);
          continue;
        }
      }

      const res = parseNumberLiteral(item);
      if (!res.valid) {
        addError(diagnostics, pass1, lineNum, res.errorMessage!, res.suggestion!, pl.rawLine);
        if (isWord) writeWord(bytes, 0);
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
    expandedRel8Lines: ReadonlySet<number>,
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
      case 'IRET':
        return singleByte(0xcf, pl, lineNum, diagnostics, pass1, out);
      case 'RETF':
        return singleByte(0xcb, pl, lineNum, diagnostics, pass1, out);
      case 'INT3':
        return singleByte(0xcc, pl, lineNum, diagnostics, pass1, out);
      case 'INTO':
        return singleByte(0xce, pl, lineNum, diagnostics, pass1, out);
      case 'DAA':
        return singleByte(0x27, pl, lineNum, diagnostics, pass1, out);
      case 'DAS':
        return singleByte(0x2f, pl, lineNum, diagnostics, pass1, out);
      case 'AAA':
        return singleByte(0x37, pl, lineNum, diagnostics, pass1, out);
      case 'AAS':
        return singleByte(0x3f, pl, lineNum, diagnostics, pass1, out);
      case 'SAHF':
        return singleByte(0x9e, pl, lineNum, diagnostics, pass1, out);
      case 'LAHF':
        return singleByte(0x9f, pl, lineNum, diagnostics, pass1, out);
      case 'XLAT':
      case 'XLATB':
        return singleByte(0xd7, pl, lineNum, diagnostics, pass1, out);
      case 'AAM':
        if (pl.operands.length > 0) {
          addError(diagnostics, pass1, lineNum, 'AAM no lleva operandos.', 'Elimina los argumentos después de AAM.', pl.rawLine);
          return null;
        }
        return [...out, 0xd4, 0x0a];
      case 'AAD':
        if (pl.operands.length > 0) {
          addError(diagnostics, pass1, lineNum, 'AAD no lleva operandos.', 'Elimina los argumentos después de AAD.', pl.rawLine);
          return null;
        }
        return [...out, 0xd5, 0x0a];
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
      return this.encodeRelative8Jump(
        JCC_OPCODES[mnem],
        pl,
        symbols,
        pass1,
        lineNum,
        diagnostics,
        expandedRel8Lines,
      );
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
      return this.encodeRelative8Jump(opc, pl, symbols, pass1, lineNum, diagnostics, expandedRel8Lines);
    }

    if (mnem === 'JMP' || mnem === 'CALL') {
      return this.encodeJmpOrCall(mnem === 'CALL', pl, symbols, variableSizes, pass1, lineNum, diagnostics);
    }

    if (mnem === 'INT') {
      if (!checkOperandCount(pl, 1, pass1, lineNum, diagnostics)) return null;
      const rawInt = pl.operands[0].trim();
      if (!pass1 && /^[0-9]{2,}$/.test(rawInt)) {
        const decVal = Number.parseInt(rawInt, 10);
        const hexEquiv = (decVal & 0xff).toString(16).toUpperCase().padStart(2, '0');
        diagnostics.push({
          lineNumber: lineNum,
          severity: 'WARNING',
          category: 'LOGIC',
          message: `'INT ${rawInt}' no tiene sufijo 'h': se ejecutará como ${decVal} decimal (INT ${hexEquiv}h) en lugar de INT ${rawInt}h.`,
          suggestion: `El programa compilará y ejecutará INT ${hexEquiv}h; si querías la interrupción DOS/BIOS escribe 'INT ${rawInt}h'.`,
          sourceLine: pl.rawLine,
        });
      }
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

    if (mnem === 'IN') {
      return this.encodeInOut(true, pl, symbols, variableSizes, pass1, lineNum, diagnostics);
    }

    if (mnem === 'OUT') {
      return this.encodeInOut(false, pl, symbols, variableSizes, pass1, lineNum, diagnostics);
    }

    addError(
      diagnostics,
      pass1,
      lineNum,
      `Instrucción o directiva desconocida: '${pl.mnemonic}'.`,
      'Revisa la ortografía del mnemónico 8086 (ej. MOV, ADD, SUB, CMP, JMP, INT, IN, OUT).',
      pl.rawLine,
    );
    return null;
  }

  private encodeInOut(
    isIn: boolean,
    pl: ParsedLine,
    symbols: ReadonlyMap<string, number>,
    varSizes: ReadonlyMap<string, SizeHint>,
    pass1: boolean,
    lineNum: number,
    diagnostics: AsmDiagnostic[],
  ): number[] | null {
    if (!checkOperandCount(pl, 2, pass1, lineNum, diagnostics)) return null;
    const op0 = this.parseOp(pl.operands[0], symbols, varSizes, pass1, lineNum, pl.rawLine, diagnostics);
    const op1 = this.parseOp(pl.operands[1], symbols, varSizes, pass1, lineNum, pl.rawLine, diagnostics);
    if (!op0 || !op1) return null;

    const accOp = isIn ? op0 : op1;
    const portOp = isIn ? op1 : op0;

    if (accOp.kind !== 'REGISTER' || (accOp.register !== 'AL' && accOp.register !== 'AX')) {
      addError(
        diagnostics,
        pass1,
        lineNum,
        `${isIn ? 'IN' : 'OUT'} solo puede usar AL (8 bits) o AX (16 bits) como acumulador.`,
        isIn ? 'Ejemplo: IN AL, 7Dh o IN AX, 4' : 'Ejemplo: OUT 4, AX o OUT 7Fh, AL',
        pl.rawLine,
      );
      return null;
    }
    const is16 = accOp.register === 'AX';

    if (portOp.kind === 'REGISTER' && portOp.register === 'DX') {
      return [isIn ? (is16 ? 0xed : 0xec) : is16 ? 0xef : 0xee];
    }

    if (portOp.kind === 'IMMEDIATE') {
      if (pass1 && portOp.unresolvedSymbol !== null) {
        return [isIn ? (is16 ? 0xe5 : 0xe4) : is16 ? 0xe7 : 0xe6, 0];
      }
      const pVal = portOp.immediateValue;
      if (pVal < 0 || pVal > 255) {
        addError(
          diagnostics,
          pass1,
          lineNum,
          `El puerto inmediato ${pVal} debe estar entre 0 y 255 (0FFh).`,
          'Para puertos mayores a 255, carga el número en DX y usa IN/OUT con DX.',
          pl.rawLine,
        );
        return null;
      }
      return [isIn ? (is16 ? 0xe5 : 0xe4) : is16 ? 0xe7 : 0xe6, pVal & 0xff];
    }

    addError(
      diagnostics,
      pass1,
      lineNum,
      `Puerto inválido en ${isIn ? 'IN' : 'OUT'}: debe ser una constante (0..255) o el registro DX.`,
      isIn ? 'Ejemplo: IN AL, 0A0h o IN AL, DX' : 'Ejemplo: OUT 0A2h, AL o OUT DX, AL',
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
    expandedRel8Lines: ReadonlySet<number>,
  ): number[] | null {
    if (!checkOperandCount(pl, 1, pass1, lineNum, diagnostics)) return null;
    const rawOp = pl.operands[0].trim();
    const explicitShort = /^SHORT\s+/i.test(rawOp);
    const targetStr = explicitShort ? rawOp.replace(/^SHORT\s+/i, '').trim() : rawOp;
    const target = targetStr.toUpperCase();
    const isJcc = opcode >= 0x70 && opcode <= 0x7f;
    const isExpanded = !explicitShort && expandedRel8Lines.has(lineNum);

    if (pass1) {
      if (isExpanded) {
        return isJcc
          ? [opcode ^ 0x01, 0x03, 0xe9, 0, 0]
          : [opcode, 0x02, 0xeb, 0x03, 0xe9, 0, 0];
      }
      return [opcode, 0];
    }

    const targetAddr = symbols.get(target);
    if (targetAddr === undefined) {
      addError(
        diagnostics,
        false,
        lineNum,
        `Etiqueta de salto no definida: '${targetStr}'.`,
        `Verifica que la etiqueta exista con ':' al final (ej. ${targetStr}:).`,
        pl.rawLine,
      );
      return null;
    }

    if (isExpanded) {
      if (isJcc) {
        // Salto invertido corto (+3) sobre JMP near (E9 rel16) para alcanzar cualquier dirección en .COM/.EXE
        const nextIpAfterJmp = (pl.address + 5) & 0xffff;
        const rel16 = (targetAddr - nextIpAfterJmp) & 0xffff;
        const out = [opcode ^ 0x01, 0x03, 0xe9];
        writeWord(out, rel16);
        return out;
      }
      // LOOP/JCXZ extendido: [opc +2] [JMP SHORT +3] [JMP near target]
      const nextIpAfterJmp = (pl.address + 7) & 0xffff;
      const rel16 = (targetAddr - nextIpAfterJmp) & 0xffff;
      const out = [opcode, 0x02, 0xeb, 0x03, 0xe9];
      writeWord(out, rel16);
      return out;
    }

    const nextIp = (pl.address + 2) & 0xffff;
    const rel = toSigned16(targetAddr - nextIp);
    if (rel < -128 || rel > 127) {
      if (explicitShort) {
        addError(
          diagnostics,
          false,
          lineNum,
          `Salto SHORT fuera de rango (${rel} bytes; límite -128..127).`,
          'Quita la palabra SHORT para permitir la expansión automática a salto cercano.',
          pl.rawLine,
        );
        return null;
      }
      // Respaldo por si llegase sin marcar en Pass 1
      if (isJcc) {
        const nextIpAfterJmp = (pl.address + 5) & 0xffff;
        const rel16 = (targetAddr - nextIpAfterJmp) & 0xffff;
        const out = [opcode ^ 0x01, 0x03, 0xe9];
        writeWord(out, rel16);
        return out;
      }
      const nextIpAfterJmp = (pl.address + 7) & 0xffff;
      const rel16 = (targetAddr - nextIpAfterJmp) & 0xffff;
      const out = [opcode, 0x02, 0xeb, 0x03, 0xe9];
      writeWord(out, rel16);
      return out;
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

    let explicitFar = false;
    let explicitNear = false;
    let shortJump = false;
    let targetStr = rawOp;

    if (!isCall && /^SHORT\s+/i.test(targetStr)) {
      shortJump = true;
      targetStr = targetStr.replace(/^SHORT\s+/i, '').trim();
    } else if (/^(?:FAR\s+PTR|FAR|DWORD\s+PTR)\s+/i.test(targetStr)) {
      explicitFar = true;
      targetStr = targetStr.replace(/^(?:FAR\s+PTR|FAR|DWORD\s+PTR)\s+/i, '').trim();
    } else if (/^(?:NEAR\s+PTR|NEAR)\s+/i.test(targetStr)) {
      explicitNear = true;
      targetStr = targetStr.replace(/^(?:NEAR\s+PTR|NEAR)\s+/i, '').trim();
    }

    // Direct far pointer literal/symbol: seg:off (e.g. 0700h:0200h or 0F000h:0FFF0h)
    const colonIdx = targetStr.indexOf(':');
    if (colonIdx > 0 && !targetStr.includes('[')) {
      const segPart = targetStr.slice(0, colonIdx).trim();
      const offPart = targetStr.slice(colonIdx + 1).trim();
      const maybeSegReg = parseRegister(segPart);
      if (!maybeSegReg || !isSegmentRegister(maybeSegReg)) {
        if (shortJump || explicitNear) {
          addError(
            diagnostics,
            pass1,
            lineNum,
            'Un destino seg:off siempre es un salto lejano (FAR), no SHORT/NEAR.',
            'Usa JMP FAR seg:off o CALL FAR seg:off.',
            pl.rawLine,
          );
          return null;
        }
        if (pass1) {
          return [isCall ? 0x9a : 0xea, 0, 0, 0, 0];
        }
        const segVal = tryEvalSymbolExpr(segPart, symbols, false);
        const offVal = tryEvalSymbolExpr(offPart, symbols, false);
        if (!segVal.ok || !offVal.ok) {
          addError(
            diagnostics,
            false,
            lineNum,
            `Dirección FAR inválida en '${rawOp}'.`,
            'Usa segmento:desplazamiento válidos, por ejemplo JMP 0700h:0200h o CALL 0700h:subrutina.',
            pl.rawLine,
          );
          return null;
        }
        const out = [isCall ? 0x9a : 0xea];
        writeWord(out, offVal.value & 0xffff);
        writeWord(out, segVal.value & 0xffff);
        return out;
      }
    }

    const target = this.parseOp(targetStr, symbols, varSizes, pass1, lineNum, pl.rawLine, diagnostics);
    if (!target) return null;

    if (explicitFar) {
      if (target.kind !== 'MEMORY') {
        addError(
          diagnostics,
          pass1,
          lineNum,
          `${isCall ? 'CALL' : 'JMP'} FAR indirecto requiere un puntero de 32 bits en memoria (DWORD).`,
          `Ejemplo: ${isCall ? 'CALL' : 'JMP'} DWORD PTR [BX]`,
          pl.rawLine,
        );
        return null;
      }
      const out: number[] = [];
      emitModRm(out, 0xff, isCall ? 3 : 5, target, pass1);
      return out;
    }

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

  private runLogicalChecks(
    parsedLines: readonly ParsedLine[],
    labelOnlyLineNumbers: ReadonlySet<number>,
    symbols: ReadonlyMap<string, number>,
    programType: ProgramType,
    usesAtData: boolean,
    diagnostics: AsmDiagnostic[],
  ): void {
    const SUPPORTED_INT21_FUNCS = new Set<number>([
      0x01, 0x02, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c,
      0x0e, 0x19, 0x25, 0x2a, 0x2c, 0x35,
      0x39, 0x3a, 0x3b, 0x3c, 0x3d, 0x3e, 0x3f, 0x40, 0x41, 0x42, 0x47, 0x4c, 0x56,
    ]);

    // 1. Recolectar bytes de símbolos DB (incluyendo líneas DB contiguas sin nuevo nombre)
    const dbSymbolBytes = new Map<string, number[]>();
    let activeDbSym: string | null = null;
    for (const pl of parsedLines) {
      if (pl.dataBytes !== null && (pl.mnemonic ?? '').toUpperCase() === 'DB') {
        if (pl.varName) {
          activeDbSym = pl.varName.toUpperCase();
          dbSymbolBytes.set(activeDbSym, [...pl.dataBytes]);
        } else if (activeDbSym) {
          const existing = dbSymbolBytes.get(activeDbSym);
          if (existing) existing.push(...pl.dataBytes);
        }
      } else {
        activeDbSym = null;
      }
    }

    const regConst = new Map<string, number>();
    let dxSymbol: string | null = null;
    let ahEverSet = false;
    let dsWritten = false;
    let prevLineNumber = 0;
    let prevCodeInstr: ParsedLine | null = null;
    let prevCodeAhBeforeInt: number | undefined = undefined;
    let prevIntNumber: number | undefined = undefined;

    const setReg16 = (reg16: string, val: number | null) => {
      const u = val === null ? null : val & 0xffff;
      if (u === null) {
        regConst.delete(reg16);
      } else {
        regConst.set(reg16, u);
      }
      if (reg16 === 'AX') {
        if (u === null) {
          regConst.delete('AH');
          regConst.delete('AL');
        } else {
          regConst.set('AH', (u >> 8) & 0xff);
          regConst.set('AL', u & 0xff);
          ahEverSet = true;
        }
      } else if (reg16 === 'BX') {
        if (u === null) {
          regConst.delete('BH');
          regConst.delete('BL');
        } else {
          regConst.set('BH', (u >> 8) & 0xff);
          regConst.set('BL', u & 0xff);
        }
      } else if (reg16 === 'CX') {
        if (u === null) {
          regConst.delete('CH');
          regConst.delete('CL');
        } else {
          regConst.set('CH', (u >> 8) & 0xff);
          regConst.set('CL', u & 0xff);
        }
      } else if (reg16 === 'DX') {
        dxSymbol = null;
        if (u === null) {
          regConst.delete('DH');
          regConst.delete('DL');
        } else {
          regConst.set('DH', (u >> 8) & 0xff);
          regConst.set('DL', u & 0xff);
        }
      }
    };

    const setReg8 = (reg8: string, val: number | null) => {
      const u = val === null ? null : val & 0xff;
      if (u === null) {
        regConst.delete(reg8);
      } else {
        regConst.set(reg8, u);
        if (reg8 === 'AH') ahEverSet = true;
      }
      const pair =
        reg8 === 'AH' || reg8 === 'AL'
          ? 'AX'
          : reg8 === 'BH' || reg8 === 'BL'
            ? 'BX'
            : reg8 === 'CH' || reg8 === 'CL'
              ? 'CX'
              : 'DX';
      if (pair === 'DX') dxSymbol = null;
      const hi = regConst.get(`${pair[0]}H`);
      const lo = regConst.get(`${pair[0]}L`);
      if (hi !== undefined && lo !== undefined) {
        regConst.set(pair, ((hi & 0xff) << 8) | (lo & 0xff));
      } else {
        regConst.delete(pair);
      }
    };

    const invalidateReg = (r: string) => {
      const u = r.toUpperCase();
      if (u === 'AH' || u === 'AL' || u === 'BH' || u === 'BL' || u === 'CH' || u === 'CL' || u === 'DH' || u === 'DL') {
        setReg8(u, null);
      } else {
        setReg16(u, null);
      }
    };

    const isTerminator = (pl: ParsedLine, ahAtInt: number | undefined, intNum: number | undefined): boolean => {
      const m = (pl.mnemonic ?? '').toUpperCase();
      if (m === 'HLT' || m === 'RET' || m === 'RETF' || m === 'IRET' || m === 'JMP' || m === '.EXIT') {
        return true;
      }
      if (m === 'INT') {
        if (intNum === 0x20) return true;
        if (intNum === 0x21 && ahAtInt === 0x4c) return true;
      }
      return false;
    };

    for (const pl of parsedLines) {
      if (pl.section !== 'CODE') continue;

      if (pl.dataBytes !== null) {
        if (prevCodeInstr && !isTerminator(prevCodeInstr, prevCodeAhBeforeInt, prevIntNumber)) {
          diagnostics.push({
            lineNumber: prevCodeInstr.lineNumber,
            severity: 'WARNING',
            category: 'LOGIC',
            message: `La ejecución continúa directo hacia los datos '${pl.varName ?? 'DB/DW'}' sin detenerse.`,
            suggestion: "Agrega 'RET', 'INT 20h', 'MOV AX, 4C00h' + 'INT 21h' o 'HLT' antes de declarar datos.",
            sourceLine: prevCodeInstr.rawLine,
          });
        }
        prevCodeInstr = null;
        continue;
      }

      // Si hubo etiqueta en esta línea o una línea de etiqueta sola antes, limpiar constantes lineales
      let crossedLabel = pl.label !== null;
      if (!crossedLabel) {
        for (let ln = prevLineNumber + 1; ln < pl.lineNumber; ln++) {
          if (labelOnlyLineNumbers.has(ln)) {
            crossedLabel = true;
            break;
          }
        }
      }
      if (crossedLabel) {
        regConst.clear();
        dxSymbol = null;
      }
      prevLineNumber = pl.lineNumber;

      const mnem = (pl.mnemonic ?? '').toUpperCase();
      const op0 = pl.operands[0]?.trim() ?? '';
      const op1 = pl.operands[1]?.trim() ?? '';
      const op0U = op0.toUpperCase();
      const op1U = op1.toUpperCase();

      if (mnem === 'MOV' && op0U === 'DS') dsWritten = true;
      if (mnem === 'POP' && op0U === 'DS') dsWritten = true;
      if (mnem === 'LDS') dsWritten = true;

      // Comprobación lógica: DIV / IDIV por cero
      if ((mnem === 'DIV' || mnem === 'IDIV') && op0U) {
        if (regConst.get(op0U) === 0) {
          diagnostics.push({
            lineNumber: pl.lineNumber,
            severity: 'WARNING',
            category: 'LOGIC',
            message: `Posible división por cero en tiempo de ejecución: el divisor '${op0U}' vale 0 antes de '${mnem} ${op0}'.`,
            suggestion: `Asigna un valor distinto de cero a '${op0U}' antes de ejecutar ${mnem}.`,
            sourceLine: pl.rawLine,
          });
        }
        invalidateReg('AX');
        if (op0U === 'BX' || op0U === 'CX' || op0U === 'DX' || op0U === 'SI' || op0U === 'DI' || op0U === 'BP' || op0U === 'SP') {
          invalidateReg('DX');
        }
      }

      // Comprobación lógica: INT 21h
      let currentIntNum: number | undefined;
      const ahBeforeThis = regConst.get('AH');
      if (mnem === 'INT') {
        const parsedInt = parseNumberLiteral(op0);
        if (parsedInt.valid) {
          currentIntNum = parsedInt.value & 0xff;
          if (currentIntNum === 0x21) {
            if (!ahEverSet) {
              diagnostics.push({
                lineNumber: pl.lineNumber,
                severity: 'WARNING',
                category: 'LOGIC',
                message: 'Se invocó INT 21h sin asignar un número de función previo en AH o AX.',
                suggestion: 'Asigna la función en AH antes de INT 21h (ej. MOV AH, 09h o MOV AX, 4C00h).',
                sourceLine: pl.rawLine,
              });
            } else if (ahBeforeThis !== undefined) {
              if (!SUPPORTED_INT21_FUNCS.has(ahBeforeThis)) {
                const ahHex = ahBeforeThis.toString(16).toUpperCase().padStart(2, '0');
                diagnostics.push({
                  lineNumber: pl.lineNumber,
                  severity: 'WARNING',
                  category: 'LOGIC',
                  message: `Función INT 21h / AH=${ahHex}h no reconocida en MS-DOS.`,
                  suggestion: 'Usa una función DOS válida (ej. 01h, 02h, 09h, 0Ah, 4Ch).',
                  sourceLine: pl.rawLine,
                });
              }
              if (ahBeforeThis === 0x09 && dxSymbol !== null) {
                const symBytes = dbSymbolBytes.get(dxSymbol);
                if (symBytes && !symBytes.includes(0x24)) {
                  diagnostics.push({
                    lineNumber: pl.lineNumber,
                    severity: 'WARNING',
                    category: 'LOGIC',
                    message: `La cadena '${dxSymbol}' usada con INT 21h (AH=09h) no termina en '$'. Al ejecutarse imprimirá memoria adicional.`,
                    suggestion: `Agrega '$' al final de '${dxSymbol}' (ej. ${dxSymbol} DB 'Texto$').`,
                    sourceLine: pl.rawLine,
                  });
                }
              }
            }
          }
        }
        // INT puede modificar registros de retorno
        invalidateReg('AX');
        if (currentIntNum === 0x21 || currentIntNum === 0x33 || currentIntNum === 0x1a) {
          invalidateReg('BX');
          invalidateReg('CX');
          invalidateReg('DX');
        }
      } else if (mnem === 'MOV') {
        const is16 = ['AX', 'BX', 'CX', 'DX', 'SI', 'DI', 'BP', 'SP'].includes(op0U);
        const is8 = ['AH', 'AL', 'BH', 'BL', 'CH', 'CL', 'DH', 'DL'].includes(op0U);
        if (is16 || is8) {
          const lit = parseNumberLiteral(op1);
          if (lit.valid) {
            if (is16) setReg16(op0U, lit.value);
            else setReg8(op0U, lit.value);
          } else if (regConst.has(op1U)) {
            const cVal = regConst.get(op1U)!;
            if (is16) setReg16(op0U, cVal);
            else setReg8(op0U, cVal);
          } else {
            invalidateReg(op0U);
            if (op0U === 'DX') {
              const offMatch = /^OFFSET\s+([A-Za-z_.$?@][A-Za-z0-9_.$?@]*)$/i.exec(op1);
              if (offMatch) {
                dxSymbol = offMatch[1].toUpperCase();
              }
            }
          }
        }
      } else if (mnem === 'LEA' && op0U === 'DX') {
        setReg16('DX', null);
        if (/^[A-Za-z_.$?@][A-Za-z0-9_.$?@]*$/.test(op1)) {
          dxSymbol = op1.toUpperCase();
        }
      } else if ((mnem === 'XOR' || mnem === 'SUB') && op0U && op0U === op1U) {
        if (['AX', 'BX', 'CX', 'DX', 'SI', 'DI', 'BP', 'SP'].includes(op0U)) {
          setReg16(op0U, 0);
        } else if (['AH', 'AL', 'BH', 'BL', 'CH', 'CL', 'DH', 'DL'].includes(op0U)) {
          setReg8(op0U, 0);
        }
      } else if (
        mnem === 'JMP' ||
        mnem === 'CALL' ||
        mnem === 'RET' ||
        mnem === 'RETF' ||
        mnem === 'IRET' ||
        mnem.startsWith('J') ||
        mnem.startsWith('LOOP')
      ) {
        regConst.clear();
        dxSymbol = null;
      } else if (op0U && ['AX', 'AH', 'AL', 'BX', 'BH', 'BL', 'CX', 'CH', 'CL', 'DX', 'DH', 'DL', 'SI', 'DI', 'BP', 'SP'].includes(op0U)) {
        if (mnem !== 'CMP' && mnem !== 'TEST' && mnem !== 'PUSH') {
          invalidateReg(op0U);
        }
      }

      prevCodeInstr = pl;
      prevCodeAhBeforeInt = ahBeforeThis;
      prevIntNumber = currentIntNum;
    }

    // Detección estática de posibles bucles infinitos (JMP hacia atrás sin condición de salida o JMP $)
    const codeInstrs = parsedLines.filter((p) => p.section === 'CODE' && p.dataBytes === null);
    for (let idx = 0; idx < codeInstrs.length; idx++) {
      const pl = codeInstrs[idx];
      const mnem = (pl.mnemonic ?? '').toUpperCase();
      if (mnem !== 'JMP' || pl.operands.length !== 1) continue;
      const targetRaw = pl.operands[0].trim();
      const targetUpper = targetRaw.toUpperCase();

      if (targetUpper === '$') {
        diagnostics.push({
          lineNumber: pl.lineNumber,
          severity: 'WARNING',
          category: 'LOGIC',
          message: "Bucle infinito: 'JMP $' salta indefinidamente sobre la misma instrucción.",
          suggestion: 'Reemplaza por RET, HLT o una condición de salida.',
          sourceLine: pl.rawLine,
        });
        continue;
      }

      // Buscar etiqueta previa definida antes o en esta instrucción (en misma línea o en línea previa)
      const targetAddr = symbols.get(targetUpper);
      let targetIdx = codeInstrs.findIndex(
        (cand, cIdx) => cIdx <= idx && cand.label?.toUpperCase() === targetUpper,
      );
      if (targetIdx < 0 && targetAddr !== undefined && targetAddr <= pl.address) {
        targetIdx = codeInstrs.findIndex((cand, cIdx) => cIdx <= idx && cand.address >= targetAddr);
      }
      if (targetIdx >= 0) {
        let hasExitBetween = false;
        for (let k = targetIdx; k < idx; k++) {
          const midMnem = (codeInstrs[k].mnemonic ?? '').toUpperCase();
          if (
            midMnem === 'RET' ||
            midMnem === 'RETF' ||
            midMnem === 'IRET' ||
            midMnem === 'HLT' ||
            midMnem === '.EXIT' ||
            midMnem === 'IN' ||
            midMnem === 'OUT' ||
            (midMnem.startsWith('J') && midMnem !== 'JMP') ||
            midMnem.startsWith('LOOP')
          ) {
            hasExitBetween = true;
            break;
          }
          if (midMnem === 'INT') {
            const lit = parseNumberLiteral(codeInstrs[k].operands[0] ?? '');
            if (lit.valid && (lit.value & 0xff) === 0x20) {
              hasExitBetween = true;
              break;
            }
          }
        }
        if (!hasExitBetween) {
          diagnostics.push({
            lineNumber: pl.lineNumber,
            severity: 'WARNING',
            category: 'LOGIC',
            message: `Posible bucle infinito: 'JMP ${targetRaw}' repite el bloque sin ninguna condición de salida.`,
            suggestion: `Agrega un salto condicional (ej. JZ, JNZ, JC) o una condición para salir de '${targetRaw}'.`,
            sourceLine: pl.rawLine,
          });
        }
      }
    }

    if (programType === 'EXE' && usesAtData && !dsWritten) {
      const firstCode = parsedLines.find((p) => p.section === 'CODE' && p.dataBytes === null);
      diagnostics.push({
        lineNumber: firstCode?.lineNumber ?? 1,
        severity: 'WARNING',
        category: 'LOGIC',
        message: 'El programa .EXE utiliza @DATA pero nunca inicializa el segmento de datos DS.',
        suggestion: "Agrega 'MOV AX, @DATA' y 'MOV DS, AX' al inicio de tu procedimiento.",
        sourceLine: firstCode?.rawLine ?? '',
      });
    }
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
      category: 'COMPILATION',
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

function parsePeripheralDirectives(lines: readonly string[]): DeclaredPeripheral[] {
  const result: DeclaredPeripheral[] = [];
  const seenKey = new Set<string>();

  for (const raw of lines) {
    const trimmed = raw.trim();
    const match = trimmed.match(/^(?:;\s*[@#]|#)\s*PERIFERICO\b[:\s]*(.+)$/i);
    if (!match) continue;
    const body = match[1].trim();
    const segments = body.split(',').map((s) => s.trim()).filter(Boolean);

    for (const seg of segments) {
      // Soportar formatos: "LEDS 10h", "7SEG=20h", "7SEG 20h HEX \"Monto\"", "TECLADO 30h", "BOTONES 31h", "CONSOLA"
      const quoteMatch = seg.match(/"([^"]+)"/);
      const customLabel = quoteMatch ? quoteMatch[1].trim() : undefined;
      const withoutQuote = seg.replace(/"[^"]*"/g, '').trim();
      const normalized = withoutQuote.replace(/=/g, ' ');
      const tokens = normalized.split(/\s+/).filter(Boolean);
      if (tokens.length === 0) continue;

      const kindTok = tokens[0].toUpperCase();
      let kind: DeclaredPeripheral['kind'] | null = null;
      let defaultPort = 0x20;
      if (kindTok === '7SEG' || kindTok === 'DISPLAY' || kindTok === 'SIETE_SEG') {
        kind = 'seven_seg';
        defaultPort = 0x20;
      } else if (kindTok === 'LEDS' || kindTok === 'LED') {
        kind = 'leds';
        defaultPort = 0x10;
      } else if (kindTok === 'TECLADO' || kindTok === 'KEYPAD') {
        kind = 'keypad';
        defaultPort = 0x30;
      } else if (kindTok === 'BOTONES' || kindTok === 'BOTON' || kindTok === 'BUTTONS') {
        kind = 'buttons';
        defaultPort = 0x31;
      } else if (kindTok === 'CONSOLA' || kindTok === 'PANTALLA' || kindTok === 'CONSOLE') {
        kind = 'console';
        defaultPort = 0x00;
      }
      if (!kind) continue;

      let port = defaultPort;
      let sevenSegMode: DeclaredPeripheral['sevenSegMode'] | undefined;
      for (let t = 1; t < tokens.length; t++) {
        const tokUpper = tokens[t].toUpperCase();
        if (tokUpper === 'DEC' || tokUpper === 'NUM') sevenSegMode = 'dec';
        else if (tokUpper === 'HEX') sevenSegMode = 'hex';
        else if (tokUpper === 'ASCII') sevenSegMode = 'ascii';
        else if (tokUpper === 'RAW' || tokUpper === 'SEG') sevenSegMode = 'raw';
        else {
          const parsedPort = parseNumberLiteral(tokens[t]);
          if (parsedPort.valid) {
            port = parsedPort.value & 0xff;
          }
        }
      }

      const key = `${kind}:${port}`;
      if (!seenKey.has(key)) {
        seenKey.add(key);
        result.push({
          kind,
          port,
          label: customLabel,
          sevenSegMode,
        });
      }
    }
  }

  return result;
}
