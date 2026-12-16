import { ALL_REGISTERS, REGISTER_META, RegisterName } from './register';

/**
 * Banco de registros del Intel 8086.
 * Mantiene coherencia exacta entre los registros de 16 bits (AX..DX) y sus mitades (AH/AL..DH/DL),
 * además de rastrear qué registros fueron leídos o modificados durante el último paso.
 */
export class Registers {
  private values: Record<RegisterName, number> = {} as Record<RegisterName, number>;
  private previousValues: Record<RegisterName, number> = {} as Record<RegisterName, number>;
  private readInStep = new Set<RegisterName>();
  private trackingReads = false;

  constructor() {
    this.reset();
  }

  reset(options?: {
    cs?: number;
    ds?: number;
    ss?: number;
    es?: number;
    ip?: number;
    sp?: number;
  }): void {
    for (const reg of ALL_REGISTERS) {
      if (REGISTER_META[reg].bitWidth === 16) {
        this.values[reg] = 0;
      }
    }
    this.values.CS = (options?.cs ?? 0x0700) & 0xffff;
    this.values.DS = (options?.ds ?? 0x0700) & 0xffff;
    this.values.SS = (options?.ss ?? 0x0700) & 0xffff;
    this.values.ES = (options?.es ?? 0x0700) & 0xffff;
    this.values.IP = (options?.ip ?? 0x0100) & 0xffff;
    this.values.SP = (options?.sp ?? 0xfffe) & 0xffff;
    this.snapshotBeforeStep();
  }

  snapshotBeforeStep(): void {
    for (const reg of ALL_REGISTERS) {
      if (REGISTER_META[reg].bitWidth === 16) {
        this.previousValues[reg] = this.values[reg];
      }
    }
    this.readInStep.clear();
  }

  setReadTracking(enabled: boolean): void {
    this.trackingReads = enabled;
  }

  markRead(reg: RegisterName): void {
    const meta = REGISTER_META[reg];
    this.readInStep.add(reg);
    this.readInStep.add(meta.parent16);
  }

  get(reg: RegisterName, trackRead = true): number {
    if (trackRead && this.trackingReads) {
      this.markRead(reg);
    }
    const meta = REGISTER_META[reg];
    if (meta.bitWidth === 8) {
      const full = this.values[meta.parent16] & 0xffff;
      return meta.highByte ? (full >> 8) & 0xff : full & 0xff;
    }
    return this.values[reg] & 0xffff;
  }

  set(reg: RegisterName, val: number): void {
    const meta = REGISTER_META[reg];
    if (meta.bitWidth === 8) {
      const current = this.values[meta.parent16] & 0xffff;
      const byteVal = val & 0xff;
      const updated = meta.highByte
        ? (current & 0x00ff) | (byteVal << 8)
        : (current & 0xff00) | byteVal;
      this.values[meta.parent16] = updated & 0xffff;
    } else {
      this.values[reg] = val & 0xffff;
    }
  }

  add(reg: RegisterName, delta: number): void {
    this.set(reg, this.get(reg, false) + delta);
  }

  getChangedRegisters(): Set<RegisterName> {
    const changed = new Set<RegisterName>();
    for (const reg of ALL_REGISTERS) {
      const meta = REGISTER_META[reg];
      if (meta.bitWidth === 16) {
        if ((this.values[reg] ?? 0) !== (this.previousValues[reg] ?? 0)) {
          changed.add(reg);
        }
      } else {
        const nowParent = this.values[meta.parent16] ?? 0;
        const prevParent = this.previousValues[meta.parent16] ?? 0;
        const nowByte = meta.highByte ? (nowParent >> 8) & 0xff : nowParent & 0xff;
        const prevByte = meta.highByte ? (prevParent >> 8) & 0xff : prevParent & 0xff;
        if (nowByte !== prevByte) {
          changed.add(reg);
        }
      }
    }
    return changed;
  }

  getReadRegisters(): Set<RegisterName> {
    return new Set(this.readInStep);
  }

  snapshot16(): Record<'AX' | 'BX' | 'CX' | 'DX' | 'SI' | 'DI' | 'BP' | 'SP' | 'CS' | 'DS' | 'SS' | 'ES' | 'IP', number> {
    return {
      AX: this.values.AX & 0xffff,
      BX: this.values.BX & 0xffff,
      CX: this.values.CX & 0xffff,
      DX: this.values.DX & 0xffff,
      SI: this.values.SI & 0xffff,
      DI: this.values.DI & 0xffff,
      BP: this.values.BP & 0xffff,
      SP: this.values.SP & 0xffff,
      CS: this.values.CS & 0xffff,
      DS: this.values.DS & 0xffff,
      SS: this.values.SS & 0xffff,
      ES: this.values.ES & 0xffff,
      IP: this.values.IP & 0xffff,
    };
  }

  createSnapshot(): RegistersSnapshot {
    return {
      values: { ...this.values },
      previousValues: { ...this.previousValues },
      readInStep: Array.from(this.readInStep),
      trackingReads: this.trackingReads,
    };
  }

  restoreSnapshot(snap: RegistersSnapshot): void {
    this.values = { ...snap.values };
    this.previousValues = { ...snap.previousValues };
    this.readInStep = new Set(snap.readInStep);
    this.trackingReads = snap.trackingReads;
  }
}

export interface RegistersSnapshot {
  readonly values: Record<RegisterName, number>;
  readonly previousValues: Record<RegisterName, number>;
  readonly readInStep: RegisterName[];
  readonly trackingReads: boolean;
}
