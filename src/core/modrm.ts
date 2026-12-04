import { is8BitRegister, isSegmentRegister, RegisterName } from './register';

export const REG8: readonly RegisterName[] = ['AL', 'CL', 'DL', 'BL', 'AH', 'CH', 'DH', 'BH'];
export const REG16: readonly RegisterName[] = ['AX', 'CX', 'DX', 'BX', 'SP', 'BP', 'SI', 'DI'];
export const SEG_REGS: readonly RegisterName[] = ['ES', 'CS', 'SS', 'DS'];

export function indexOfReg(reg: RegisterName): number {
  const table = is8BitRegister(reg) ? REG8 : isSegmentRegister(reg) ? SEG_REGS : REG16;
  const idx = table.indexOf(reg);
  if (idx === -1) {
    throw new Error(`Registro no codificable en ModR/M: ${reg}`);
  }
  return idx;
}

export function regFromCode(code: number, is16Bit: boolean): RegisterName {
  return (is16Bit ? REG16 : REG8)[code & 0x07];
}

export function segFromCode(code: number): RegisterName {
  return SEG_REGS[code & 0x03];
}
