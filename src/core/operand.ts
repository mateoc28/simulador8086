import { parseNumberLiteral } from './numberParser';
import { getRegisterMeta, isSegmentRegister, isValidInIndirectAddressing, parseRegister, RegisterName } from './register';

export type OperandKind = 'REGISTER' | 'IMMEDIATE' | 'MEMORY';
export type SizeHint = 'UNKNOWN' | 'BYTE' | 'WORD';

export interface Operand {
  readonly kind: OperandKind;
  readonly sizeHint: SizeHint;
  readonly register: RegisterName | null;
  readonly immediateValue: number;
  readonly unresolvedSymbol: string | null;
  readonly segmentOverride: RegisterName | null;
  readonly baseReg: RegisterName | null;
  readonly indexReg: RegisterName | null;
  readonly displacement: number;
  readonly hasDisplacement: boolean;
  readonly directMemory: boolean;
}

export interface OperandParseOutcome {
  readonly operand: Operand | null;
  readonly errorMessage: string | null;
  readonly suggestion: string | null;
}

export function sizeHintBits(hint: SizeHint): number {
  return hint === 'BYTE' ? 8 : hint === 'WORD' ? 16 : 0;
}

export function isValidIdentifier(token: string | null | undefined): boolean {
  return !!token && /^[A-Za-z_@?][A-Za-z0-9_@?$]*$/.test(token);
}

function makeRegisterOperand(reg: RegisterName): Operand {
  const meta = getRegisterMeta(reg);
  return {
    kind: 'REGISTER',
    sizeHint: meta.bitWidth === 8 ? 'BYTE' : 'WORD',
    register: reg,
    immediateValue: 0,
    unresolvedSymbol: null,
    segmentOverride: null,
    baseReg: null,
    indexReg: null,
    displacement: 0,
    hasDisplacement: false,
    directMemory: false,
  };
}

function makeImmediateOperand(value: number, sizeHint: SizeHint, unresolvedSymbol: string | null = null): Operand {
  return {
    kind: 'IMMEDIATE',
    sizeHint,
    register: null,
    immediateValue: value,
    unresolvedSymbol,
    segmentOverride: null,
    baseReg: null,
    indexReg: null,
    displacement: 0,
    hasDisplacement: false,
    directMemory: false,
  };
}

function makeMemoryOperand(params: {
  sizeHint: SizeHint;
  segmentOverride: RegisterName | null;
  baseReg: RegisterName | null;
  indexReg: RegisterName | null;
  displacement: number;
  hasDisplacement: boolean;
  directMemory: boolean;
  unresolvedSymbol: string | null;
}): Operand {
  return {
    kind: 'MEMORY',
    sizeHint: params.sizeHint,
    register: null,
    immediateValue: 0,
    unresolvedSymbol: params.unresolvedSymbol,
    segmentOverride: params.segmentOverride,
    baseReg: params.baseReg,
    indexReg: params.indexReg,
    displacement: params.displacement,
    hasDisplacement: params.hasDisplacement,
    directMemory: params.directMemory,
  };
}

function ok(operand: Operand): OperandParseOutcome {
  return { operand, errorMessage: null, suggestion: null };
}

function error(errorMessage: string, suggestion: string): OperandParseOutcome {
  return { operand: null, errorMessage, suggestion };
}

/**
 * Evalúa una expresión aritmética simple (ej: `OFFSET msg + 2`, `$ - msg`, `arr + 1` o `10 + 4`).
 */
export function tryEvalSymbolExpr(
  expr: string,
  symbols: ReadonlyMap<string, number>,
  allowUnresolvedSymbol: boolean,
): { ok: boolean; value: number; unresolved: string | null } {
  const normalized = expr.replace(/-/g, '+-');
  const parts = normalized.split('+');
  let total = 0;
  let unresolved: string | null = null;

  for (const rawPart of parts) {
    let part = rawPart.trim();
    if (!part) continue;
    let neg = false;
    if (part.startsWith('-')) {
      neg = true;
      part = part.slice(1).trim();
    }
    if (!part) return { ok: false, value: 0, unresolved: null };

    const key = part.toUpperCase();
    if (symbols.has(key)) {
      const v = symbols.get(key)!;
      total += neg ? -v : v;
      continue;
    }

    const num = parseNumberLiteral(part);
    if (num.valid) {
      total += neg ? -num.value : num.value;
      continue;
    }

    if (allowUnresolvedSymbol && isValidIdentifier(part) && !neg) {
      unresolved = key;
      continue;
    }

    return { ok: false, value: 0, unresolved: null };
  }

  return { ok: true, value: total, unresolved };
}

export function parseOperand(
  rawOperand: string | null | undefined,
  symbols: ReadonlyMap<string, number>,
  variableSizes: ReadonlyMap<string, SizeHint>,
  allowUnresolvedSymbol: boolean,
): OperandParseOutcome {
  if (!rawOperand || !rawOperand.trim()) {
    return error('Operando vacío o faltante.', 'Verifica la sintaxis de la instrucción.');
  }

  let text = rawOperand.trim();
  let explicitSize: SizeHint = 'UNKNOWN';

  // Soporte PTR: BYTE PTR ..., WORD PTR ..., DWORD PTR ...
  const ptrMatch = text.match(/^(BYTE|WORD)\s+PTR\s+(.+)$/i);
  if (ptrMatch) {
    explicitSize = ptrMatch[1].toUpperCase() === 'BYTE' ? 'BYTE' : 'WORD';
    text = ptrMatch[2].trim();
  } else {
    const offsetMatch = text.match(/^OFFSET\s+(.+)$/i);
    if (offsetMatch) {
      const symExpr = offsetMatch[1].trim();
      const evalRes = tryEvalSymbolExpr(symExpr, symbols, allowUnresolvedSymbol);
      if (evalRes.ok) {
        if (evalRes.unresolved) {
          return ok(makeImmediateOperand(0, 'WORD', evalRes.unresolved));
        }
        return ok(makeImmediateOperand(evalRes.value & 0xffff, 'WORD'));
      }
      return error(
        `Símbolo no definido en OFFSET: '${symExpr}'.`,
        `Asegúrate de declarar la etiqueta o variable '${symExpr}' en el programa.`,
      );
    }
  }

  // Prefijo de segmento opcional: ES:[BX], DS:var, etc.
  let segOverride: RegisterName | null = null;
  const colonIdx = text.indexOf(':');
  if (colonIdx > 0 && !text.startsWith("'") && !text.startsWith('"')) {
    const prefix = text.slice(0, colonIdx).trim();
    const maybeSeg = parseRegister(prefix);
    if (maybeSeg && isSegmentRegister(maybeSeg)) {
      segOverride = maybeSeg;
      text = text.slice(colonIdx + 1).trim();
    }
  }

  // Operando entre corchetes [...] -> direccionamiento directo o indirecto
  if (text.startsWith('[') && text.endsWith(']')) {
    const inner = text.slice(1, -1).trim();
    return parseMemoryExpression(inner, explicitSize, segOverride, symbols, variableSizes, allowUnresolvedSymbol);
  }

  // Soporte sintaxis MASM/emu8086 `var[BX]` o `var[SI+2]`
  const indexedVarMatch = text.match(/^([A-Za-z_@?][A-Za-z0-9_@?$]*)\s*\[(.+)\]$/);
  if (indexedVarMatch) {
    const varName = indexedVarMatch[1].trim();
    const inner = indexedVarMatch[2].trim();
    const varKey = varName.toUpperCase();
    const inferredSize =
      explicitSize !== 'UNKNOWN' ? explicitSize : variableSizes.get(varKey) ?? 'UNKNOWN';
    return parseMemoryExpression(
      `${varName}+${inner}`,
      inferredSize,
      segOverride,
      symbols,
      variableSizes,
      allowUnresolvedSymbol,
    );
  }

  if (segOverride) {
    // Puede ser DS:miVar
    const key = text.toUpperCase();
    if (variableSizes.has(key)) {
      const varSize = explicitSize !== 'UNKNOWN' ? explicitSize : variableSizes.get(key)!;
      const resolved = symbols.has(key);
      const addr = resolved ? symbols.get(key)! : 0;
      return ok(
        makeMemoryOperand({
          sizeHint: varSize,
          segmentOverride: segOverride,
          baseReg: null,
          indexReg: null,
          displacement: addr,
          hasDisplacement: true,
          directMemory: true,
          unresolvedSymbol: resolved ? null : key,
        }),
      );
    }
    return error(
      `El prefijo de segmento '${segOverride}:' requiere un operando de memoria.`,
      `Usa corchetes o una variable, por ejemplo ${segOverride}:[BX].`,
    );
  }

  // Registro
  const reg = parseRegister(text);
  if (reg) {
    if (explicitSize !== 'UNKNOWN') {
      const bits = getRegisterMeta(reg).bitWidth;
      return error(
        `No se usa BYTE/WORD PTR delante de un registro ('${text}').`,
        `Los registros ya tienen tamaño fijo (${bits} bits).`,
      );
    }
    return ok(makeRegisterOperand(reg));
  }

  // Variable declarada con DB/DW sin corchetes (ej. MOV AX, miVar)
  const key = text.toUpperCase();
  if (variableSizes.has(key)) {
    const varSize = explicitSize !== 'UNKNOWN' ? explicitSize : variableSizes.get(key)!;
    const resolved = symbols.has(key);
    const addr = resolved ? symbols.get(key)! : 0;
    return ok(
      makeMemoryOperand({
        sizeHint: varSize,
        segmentOverride: null,
        baseReg: null,
        indexReg: null,
        displacement: addr,
        hasDisplacement: true,
        directMemory: true,
        unresolvedSymbol: resolved ? null : key,
      }),
    );
  }

  // Etiqueta o constante EQU (incluye @DATA)
  if (symbols.has(key)) {
    return ok(makeImmediateOperand(symbols.get(key)!, explicitSize));
  }

  // Literal numérico o carácter
  const num = parseNumberLiteral(text);
  if (num.valid) {
    return ok(makeImmediateOperand(num.value, explicitSize));
  }
  if (num.malformedLiteral) {
    return error(num.errorMessage!, num.suggestion!);
  }

  // Expresión aritmética simple con símbolos/números (ej. miVar + 1)
  if (text.includes('+') || text.includes('-')) {
    const exprRes = tryEvalSymbolExpr(text, symbols, allowUnresolvedSymbol);
    if (exprRes.ok) {
      return ok(makeImmediateOperand(exprRes.value, explicitSize, exprRes.unresolved));
    }
  }

  // En Paso 1 permitimos símbolos aún no resueltos si tienen formato de identificador válido
  if (allowUnresolvedSymbol && isValidIdentifier(text)) {
    return ok(makeImmediateOperand(0, explicitSize, key));
  }

  return error(num.errorMessage!, num.suggestion!);
}

function parseMemoryExpression(
  expr: string,
  explicitSize: SizeHint,
  segOverride: RegisterName | null,
  symbols: ReadonlyMap<string, number>,
  variableSizes: ReadonlyMap<string, SizeHint>,
  allowUnresolvedSymbol: boolean,
): OperandParseOutcome {
  if (!expr) {
    return error(
      "Expresión de memoria vacía '[]'.",
      'Indica una dirección o registro válido, por ejemplo [BX], [SI+4] o [0100h].',
    );
  }

  let baseReg: RegisterName | null = null;
  let indexReg: RegisterName | null = null;
  let disp = 0;
  let hasDisp = false;
  let unresolvedSym: string | null = null;
  let inferredSize: SizeHint = explicitSize;

  const normalized = expr.replace(/-/g, '+-');
  const parts = normalized.split('+');

  for (const rawPart of parts) {
    let part = rawPart.trim();
    if (!part) continue;
    let neg = false;
    if (part.startsWith('-')) {
      neg = true;
      part = part.slice(1).trim();
    }

    const r = parseRegister(part);
    if (r) {
      if (neg) {
        return error(
          `No se pueden restar registros en direccionamiento indirecto ('-${r}').`,
          'En 8086 los registros base/índice solo se suman (ej. [BX+SI-2]).',
        );
      }
      if (!isValidInIndirectAddressing(r)) {
        return error(
          `El registro [${r}] no está permitido para direccionamiento indirecto en el 8086.`,
          'Usa únicamente registros base (BX, BP) o índice (SI, DI), por ejemplo [BX] o [SI].',
        );
      }
      const meta = getRegisterMeta(r);
      if (meta.validBaseInIndirect) {
        if (baseReg) {
          return error(
            `Combinación ilegal de dos registros base ([${baseReg}+${r}]).`,
            'El 8086 solo permite un registro base (BX o BP) sumado a un índice (SI o DI).',
          );
        }
        baseReg = r;
      } else if (meta.validIndexInIndirect) {
        if (indexReg) {
          return error(
            `Combinación ilegal de dos registros índice ([${indexReg}+${r}]).`,
            'El 8086 solo permite un registro índice (SI o DI) sumado a una base (BX o BP).',
          );
        }
        indexReg = r;
      }
      continue;
    }

    const key = part.toUpperCase();
    if (inferredSize === 'UNKNOWN' && variableSizes.has(key)) {
      inferredSize = variableSizes.get(key)!;
    }
    if (symbols.has(key)) {
      const symVal = symbols.get(key)!;
      disp += neg ? -symVal : symVal;
      hasDisp = true;
      continue;
    }

    const num = parseNumberLiteral(part);
    if (num.valid) {
      disp += neg ? -num.value : num.value;
      hasDisp = true;
      continue;
    }

    if (allowUnresolvedSymbol && isValidIdentifier(part)) {
      unresolvedSym = key;
      hasDisp = true;
      continue;
    }

    return error(
      `Término inválido en expresión de memoria [${expr}]: '${part}'.`,
      num.suggestion ?? 'Usa BX, BP, SI, DI y/o un desplazamiento numérico.',
    );
  }

  const direct = baseReg === null && indexReg === null;
  return ok(
    makeMemoryOperand({
      sizeHint: inferredSize,
      segmentOverride: segOverride,
      baseReg,
      indexReg,
      displacement: disp,
      hasDisplacement: hasDisp,
      directMemory: direct,
      unresolvedSymbol: unresolvedSym,
    }),
  );
}
