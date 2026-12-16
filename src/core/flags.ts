export type FlagName = 'CF' | 'PF' | 'AF' | 'ZF' | 'SF' | 'TF' | 'IF' | 'DF' | 'OF';

export interface FlagMeta {
  readonly name: FlagName;
  readonly bitIndex: number;
  readonly mask: number;
  readonly description: string;
}

export const FLAG_META: Record<FlagName, FlagMeta> = {
  CF: { name: 'CF', bitIndex: 0, mask: 1 << 0, description: 'Carry Flag (Acarreo)' },
  PF: { name: 'PF', bitIndex: 2, mask: 1 << 2, description: 'Parity Flag (Paridad)' },
  AF: { name: 'AF', bitIndex: 4, mask: 1 << 4, description: 'Auxiliary Carry Flag (Acarreo auxiliar)' },
  ZF: { name: 'ZF', bitIndex: 6, mask: 1 << 6, description: 'Zero Flag (Cero)' },
  SF: { name: 'SF', bitIndex: 7, mask: 1 << 7, description: 'Sign Flag (Signo)' },
  TF: { name: 'TF', bitIndex: 8, mask: 1 << 8, description: 'Trap Flag (Paso a paso)' },
  IF: { name: 'IF', bitIndex: 9, mask: 1 << 9, description: 'Interrupt Enable Flag (Interrupciones)' },
  DF: { name: 'DF', bitIndex: 10, mask: 1 << 10, description: 'Direction Flag (Dirección)' },
  OF: { name: 'OF', bitIndex: 11, mask: 1 << 11, description: 'Overflow Flag (Desbordamiento)' },
};

export const ALL_FLAGS: readonly FlagName[] = ['CF', 'ZF', 'SF', 'OF', 'PF', 'AF', 'DF', 'IF', 'TF'];

/** Bits reservados que en el 8086 real siempre valen 1 (bits 12-15 y bit 1). */
const FIXED_BITS_MASK = 0xf002;
const WRITABLE_MASK =
  FLAG_META.CF.mask |
  FLAG_META.PF.mask |
  FLAG_META.AF.mask |
  FLAG_META.ZF.mask |
  FLAG_META.SF.mask |
  FLAG_META.TF.mask |
  FLAG_META.IF.mask |
  FLAG_META.DF.mask |
  FLAG_META.OF.mask;

export function hasEvenParity(lowByte: number): boolean {
  let b = lowByte & 0xff;
  let ones = 0;
  while (b !== 0) {
    ones += b & 1;
    b >>>= 1;
  }
  return (ones & 1) === 0;
}

/**
 * Registro FLAGS de 16 bits del Intel 8086 con seguimiento de banderas modificadas.
 */
export class Flags {
  private value = FIXED_BITS_MASK | FLAG_META.IF.mask;
  private previousValue = this.value;
  private touchedInStep = new Set<FlagName>();

  constructor() {
    this.reset();
  }

  reset(): void {
    this.value = FIXED_BITS_MASK | FLAG_META.IF.mask;
    this.previousValue = this.value;
    this.touchedInStep.clear();
  }

  snapshotBeforeStep(): void {
    this.previousValue = this.value;
    this.touchedInStep.clear();
  }

  getValue(): number {
    return this.value & 0xffff;
  }

  setValue(rawValue: number): void {
    this.value = (rawValue & WRITABLE_MASK) | FIXED_BITS_MASK;
    for (const f of ALL_FLAGS) {
      this.touchedInStep.add(f);
    }
  }

  get(flag: FlagName): boolean {
    return (this.value & FLAG_META[flag].mask) !== 0;
  }

  set(flag: FlagName, state: boolean, trackTouched = true): void {
    const mask = FLAG_META[flag].mask;
    if (state) {
      this.value |= mask;
    } else {
      this.value &= ~mask;
    }
    this.value |= FIXED_BITS_MASK;
    if (trackTouched) {
      this.touchedInStep.add(flag);
    } else {
      this.touchedInStep.delete(flag);
    }
  }

  getChangedFlags(): Set<FlagName> {
    const changed = new Set<FlagName>();
    const diff = this.value ^ this.previousValue;
    for (const f of ALL_FLAGS) {
      if ((diff & FLAG_META[f].mask) !== 0) {
        changed.add(f);
      }
    }
    return changed;
  }

  getTouchedFlags(): Set<FlagName> {
    return new Set(this.touchedInStep);
  }

  updateSzp(result: number, is16Bit: boolean): void {
    const masked = is16Bit ? result & 0xffff : result & 0xff;
    const signBit = is16Bit ? 0x8000 : 0x80;

    this.set('ZF', masked === 0);
    this.set('SF', (masked & signBit) !== 0);
    this.set('PF', hasEvenParity(masked & 0xff));
  }

  updateAdd(op1: number, op2: number, carryIn: number, is16Bit: boolean): void {
    const mask = is16Bit ? 0xffff : 0xff;
    const signBit = is16Bit ? 0x8000 : 0x80;

    const a = op1 & mask;
    const b = op2 & mask;
    const sum = a + b + carryIn;
    const res = sum & mask;

    this.set('CF', sum > mask);
    this.set('AF', (a & 0x0f) + (b & 0x0f) + carryIn > 0x0f);
    const overflow = (~(a ^ b) & (a ^ res) & signBit) !== 0;
    this.set('OF', overflow);
    this.updateSzp(res, is16Bit);
  }

  updateSub(op1: number, op2: number, borrowIn: number, is16Bit: boolean): void {
    const mask = is16Bit ? 0xffff : 0xff;
    const signBit = is16Bit ? 0x8000 : 0x80;

    const a = op1 & mask;
    const b = op2 & mask;
    const diff = a - b - borrowIn;
    const res = diff & mask;

    this.set('CF', diff < 0);
    this.set('AF', (a & 0x0f) - (b & 0x0f) - borrowIn < 0);
    const overflow = ((a ^ b) & (a ^ res) & signBit) !== 0;
    this.set('OF', overflow);
    this.updateSzp(res, is16Bit);
  }

  updateLogic(result: number, is16Bit: boolean): void {
    this.set('CF', false);
    this.set('OF', false);
    this.set('AF', false);
    this.updateSzp(result, is16Bit);
  }

  snapshot(): Record<FlagName, boolean> {
    return {
      CF: this.get('CF'),
      PF: this.get('PF'),
      AF: this.get('AF'),
      ZF: this.get('ZF'),
      SF: this.get('SF'),
      TF: this.get('TF'),
      IF: this.get('IF'),
      DF: this.get('DF'),
      OF: this.get('OF'),
    };
  }

  createSnapshot(): FlagsSnapshot {
    return {
      value: this.value,
      previousValue: this.previousValue,
      touchedInStep: Array.from(this.touchedInStep),
    };
  }

  restoreSnapshot(snap: FlagsSnapshot): void {
    this.value = snap.value;
    this.previousValue = snap.previousValue;
    this.touchedInStep = new Set(snap.touchedInStep);
  }
}

export interface FlagsSnapshot {
  readonly value: number;
  readonly previousValue: number;
  readonly touchedInStep: FlagName[];
}
