export type RegisterName =
  | 'AX' | 'BX' | 'CX' | 'DX'
  | 'AL' | 'AH' | 'BL' | 'BH' | 'CL' | 'CH' | 'DL' | 'DH'
  | 'CS' | 'DS' | 'SS' | 'ES'
  | 'IP' | 'SP' | 'BP'
  | 'SI' | 'DI';

export type RegisterCategory =
  | 'GENERAL'
  | 'GENERAL_HALF'
  | 'SEGMENT'
  | 'POINTER'
  | 'INDEX';

export interface RegisterMeta {
  readonly name: RegisterName;
  readonly bitWidth: 8 | 16;
  readonly category: RegisterCategory;
  readonly parent16: RegisterName;
  readonly highByte: boolean;
  readonly validBaseInIndirect: boolean;
  readonly validIndexInIndirect: boolean;
}

const REG_LIST: readonly RegisterMeta[] = [
  { name: 'AX', bitWidth: 16, category: 'GENERAL', parent16: 'AX', highByte: false, validBaseInIndirect: false, validIndexInIndirect: false },
  { name: 'BX', bitWidth: 16, category: 'GENERAL', parent16: 'BX', highByte: false, validBaseInIndirect: true, validIndexInIndirect: false },
  { name: 'CX', bitWidth: 16, category: 'GENERAL', parent16: 'CX', highByte: false, validBaseInIndirect: false, validIndexInIndirect: false },
  { name: 'DX', bitWidth: 16, category: 'GENERAL', parent16: 'DX', highByte: false, validBaseInIndirect: false, validIndexInIndirect: false },

  { name: 'AL', bitWidth: 8, category: 'GENERAL_HALF', parent16: 'AX', highByte: false, validBaseInIndirect: false, validIndexInIndirect: false },
  { name: 'AH', bitWidth: 8, category: 'GENERAL_HALF', parent16: 'AX', highByte: true, validBaseInIndirect: false, validIndexInIndirect: false },
  { name: 'BL', bitWidth: 8, category: 'GENERAL_HALF', parent16: 'BX', highByte: false, validBaseInIndirect: false, validIndexInIndirect: false },
  { name: 'BH', bitWidth: 8, category: 'GENERAL_HALF', parent16: 'BX', highByte: true, validBaseInIndirect: false, validIndexInIndirect: false },
  { name: 'CL', bitWidth: 8, category: 'GENERAL_HALF', parent16: 'CX', highByte: false, validBaseInIndirect: false, validIndexInIndirect: false },
  { name: 'CH', bitWidth: 8, category: 'GENERAL_HALF', parent16: 'CX', highByte: true, validBaseInIndirect: false, validIndexInIndirect: false },
  { name: 'DL', bitWidth: 8, category: 'GENERAL_HALF', parent16: 'DX', highByte: false, validBaseInIndirect: false, validIndexInIndirect: false },
  { name: 'DH', bitWidth: 8, category: 'GENERAL_HALF', parent16: 'DX', highByte: true, validBaseInIndirect: false, validIndexInIndirect: false },

  { name: 'CS', bitWidth: 16, category: 'SEGMENT', parent16: 'CS', highByte: false, validBaseInIndirect: false, validIndexInIndirect: false },
  { name: 'DS', bitWidth: 16, category: 'SEGMENT', parent16: 'DS', highByte: false, validBaseInIndirect: false, validIndexInIndirect: false },
  { name: 'SS', bitWidth: 16, category: 'SEGMENT', parent16: 'SS', highByte: false, validBaseInIndirect: false, validIndexInIndirect: false },
  { name: 'ES', bitWidth: 16, category: 'SEGMENT', parent16: 'ES', highByte: false, validBaseInIndirect: false, validIndexInIndirect: false },

  { name: 'IP', bitWidth: 16, category: 'POINTER', parent16: 'IP', highByte: false, validBaseInIndirect: false, validIndexInIndirect: false },
  { name: 'SP', bitWidth: 16, category: 'POINTER', parent16: 'SP', highByte: false, validBaseInIndirect: false, validIndexInIndirect: false },
  { name: 'BP', bitWidth: 16, category: 'POINTER', parent16: 'BP', highByte: false, validBaseInIndirect: true, validIndexInIndirect: false },

  { name: 'SI', bitWidth: 16, category: 'INDEX', parent16: 'SI', highByte: false, validBaseInIndirect: false, validIndexInIndirect: true },
  { name: 'DI', bitWidth: 16, category: 'INDEX', parent16: 'DI', highByte: false, validBaseInIndirect: false, validIndexInIndirect: true },
];

export const ALL_REGISTERS: readonly RegisterName[] = REG_LIST.map((r) => r.name);

export const REGISTER_META: Record<RegisterName, RegisterMeta> = REG_LIST.reduce(
  (acc, item) => {
    acc[item.name] = item;
    return acc;
  },
  {} as Record<RegisterName, RegisterMeta>,
);

export function getRegisterMeta(reg: RegisterName): RegisterMeta {
  return REGISTER_META[reg];
}

export function is8BitRegister(reg: RegisterName): boolean {
  return REGISTER_META[reg].bitWidth === 8;
}

export function is16BitRegister(reg: RegisterName): boolean {
  return REGISTER_META[reg].bitWidth === 16;
}

export function isSegmentRegister(reg: RegisterName): boolean {
  return REGISTER_META[reg].category === 'SEGMENT';
}

export function isValidInIndirectAddressing(reg: RegisterName): boolean {
  const m = REGISTER_META[reg];
  return m.validBaseInIndirect || m.validIndexInIndirect;
}

export function parseRegister(token: string | null | undefined): RegisterName | null {
  if (!token) return null;
  const upper = token.trim().toUpperCase();
  if (upper in REGISTER_META) {
    return upper as RegisterName;
  }
  return null;
}
