import { hex16, hex8 } from './formatters';
import { Memory } from './memory';

export interface IoPortRange {
  readonly start: number;
  readonly end: number;
}

export interface IoPortAccessContext {
  readonly cs?: number;
  readonly ip?: number;
  readonly origin?: 'CPU' | 'UI' | 'DEVICE';
}

export interface IoPortDevice {
  readonly id: string;
  readonly name: string;
  readonly ranges: readonly IoPortRange[];
  onPortRead(port: number, isWord: boolean, context?: IoPortAccessContext): number;
  onPortWrite(port: number, value: number, isWord: boolean, context?: IoPortAccessContext): void;
}

export type UnhandledPortPolicy = 'zero' | 'ff' | 'backing';

export interface PortLogEntry {
  readonly seq: number;
  readonly dir: 'IN' | 'OUT';
  readonly port: number;
  readonly value: number;
  readonly width: 8 | 16;
  readonly cs: number;
  readonly ip: number;
  readonly physAddr: number;
  readonly origin: 'CPU' | 'UI' | 'DEVICE';
  readonly handled: boolean;
  readonly device: string;
  readonly note?: string;
}

export class PortCollisionError extends Error {
  readonly portRange: IoPortRange;
  readonly existingDeviceId: string;
  readonly incomingDeviceId: string;

  constructor(
    message: string,
    portRange: IoPortRange,
    existingDeviceId: string,
    incomingDeviceId: string,
  ) {
    super(message);
    this.name = 'PortCollisionError';
    this.portRange = portRange;
    this.existingDeviceId = existingDeviceId;
    this.incomingDeviceId = incomingDeviceId;
  }
}

export class PortBusManager {
  readonly backingMemory = new Uint8Array(65536);
  private readonly devices: IoPortDevice[] = [];
  private readonly logs: PortLogEntry[] = [];
  private logSeq = 0;
  private activity = false;
  private unhandledPolicy: UnhandledPortPolicy = 'backing';

  reset(): void {
    this.backingMemory.fill(0);
    this.logs.length = 0;
    this.logSeq = 0;
    this.activity = false;
  }

  setUnhandledPolicy(policy: UnhandledPortPolicy): void {
    this.unhandledPolicy = policy;
  }

  getUnhandledPolicy(): UnhandledPortPolicy {
    return this.unhandledPolicy;
  }

  hasActivity(): boolean {
    return this.activity;
  }

  getLogs(): readonly PortLogEntry[] {
    return this.logs;
  }

  getRegisteredDevices(): readonly IoPortDevice[] {
    return this.devices;
  }

  registerDevice(device: IoPortDevice, options?: { replaceIfSameId?: boolean }): void {
    for (const range of device.ranges) {
      if (range.start < 0 || range.end > 0xffff || range.start > range.end) {
        throw new Error(
          `Rango de puertos inválido [${hex16(range.start)}h..${hex16(range.end)}h] para '${device.id}'.`,
        );
      }
    }

    if (options?.replaceIfSameId) {
      this.unregisterDevice(device.id);
    }

    for (const incoming of device.ranges) {
      for (const existing of this.devices) {
        for (const occupied of existing.ranges) {
          const overlaps = incoming.start <= occupied.end && incoming.end >= occupied.start;
          if (overlaps) {
            const overlapStart = Math.max(incoming.start, occupied.start);
            const overlapEnd = Math.min(incoming.end, occupied.end);
            throw new PortCollisionError(
              `Conflicto de puertos E/S [${hex16(overlapStart)}h..${hex16(overlapEnd)}h]: '${device.name}' (${device.id}) colisiona con '${existing.name}' (${existing.id}).`,
              { start: overlapStart, end: overlapEnd },
              existing.id,
              device.id,
            );
          }
        }
      }
    }

    this.devices.push(device);
  }

  unregisterDevice(id: string): boolean {
    const idx = this.devices.findIndex((d) => d.id === id);
    if (idx < 0) return false;
    this.devices.splice(idx, 1);
    return true;
  }

  clearDevices(): void {
    this.devices.length = 0;
  }

  findDevice(port: number): IoPortDevice | null {
    const p = port & 0xffff;
    for (let i = this.devices.length - 1; i >= 0; i--) {
      const dev = this.devices[i];
      for (const r of dev.ranges) {
        if (p >= r.start && p <= r.end) {
          return dev;
        }
      }
    }
    return null;
  }

  read8(port: number, context?: IoPortAccessContext): number {
    const p = port & 0xffff;
    const dev = this.findDevice(p);
    let val: number;
    let handled = false;
    let note: string | undefined;

    if (dev) {
      val = dev.onPortRead(p, false, context) & 0xff;
      handled = true;
    } else {
      val = this.readUnhandledByte(p);
      note =
        this.unhandledPolicy === 'zero'
          ? 'Puerto sin dispositivo (retorna 00h)'
          : this.unhandledPolicy === 'ff'
            ? 'Puerto sin dispositivo (retorna FFh)'
            : undefined;
    }

    this.recordLog('IN', p, val, 8, handled, dev?.name ?? 'Puerto E/S', context, note);
    return val;
  }

  read16(port: number, context?: IoPortAccessContext): number {
    const p0 = port & 0xffff;
    const p1 = (p0 + 1) & 0xffff;
    const wrapsBoundary = p0 === 0xffff;
    const dev0 = this.findDevice(p0);
    const dev1 = this.findDevice(p1);

    let val: number;
    let handled = false;
    const notes: string[] = [];

    if (!wrapsBoundary && dev0 && dev0 === dev1) {
      val = dev0.onPortRead(p0, true, context) & 0xffff;
      handled = true;
    } else {
      const lo = dev0 ? dev0.onPortRead(p0, false, context) & 0xff : this.readUnhandledByte(p0);
      const hi = dev1 ? dev1.onPortRead(p1, false, context) & 0xff : this.readUnhandledByte(p1);
      val = ((hi << 8) | lo) & 0xffff;
      handled = Boolean(dev0 || dev1);
      if (wrapsBoundary) {
        notes.push('Envoltura 16-bit FFFFh→0000h (Little-Endian)');
      }
      if (!handled && this.unhandledPolicy !== 'backing') {
        notes.push(`Puerto sin dispositivo (retorna ${hex8(this.readUnhandledByte(p0))}h)`);
      }
    }

    const deviceName =
      dev0 && dev1 && dev0 !== dev1
        ? `${dev0.name} / ${dev1.name}`
        : dev0?.name ?? dev1?.name ?? 'Puerto E/S';

    this.recordLog(
      'IN',
      p0,
      val,
      16,
      handled,
      deviceName,
      context,
      notes.length > 0 ? notes.join(' · ') : undefined,
    );
    return val;
  }

  write8(port: number, value: number, context?: IoPortAccessContext): void {
    const p = port & 0xffff;
    const v = value & 0xff;
    this.backingMemory[p] = v;

    const dev = this.findDevice(p);
    let handled = false;
    if (dev) {
      dev.onPortWrite(p, v, false, context);
      handled = true;
    }

    this.recordLog(
      'OUT',
      p,
      v,
      8,
      handled,
      dev?.name ?? 'Puerto E/S',
      context,
      !handled && this.unhandledPolicy !== 'backing' ? 'Escritura en puerto sin dispositivo' : undefined,
    );
  }

  write16(port: number, value: number, context?: IoPortAccessContext): void {
    const p0 = port & 0xffff;
    const p1 = (p0 + 1) & 0xffff;
    const v = value & 0xffff;
    const lo = v & 0xff;
    const hi = (v >> 8) & 0xff;
    const wrapsBoundary = p0 === 0xffff;

    this.backingMemory[p0] = lo;
    this.backingMemory[p1] = hi;

    const dev0 = this.findDevice(p0);
    const dev1 = this.findDevice(p1);
    let handled = false;
    const notes: string[] = [];

    if (!wrapsBoundary && dev0 && dev0 === dev1) {
      dev0.onPortWrite(p0, v, true, context);
      handled = true;
    } else {
      if (dev0) {
        dev0.onPortWrite(p0, lo, false, context);
        handled = true;
      }
      if (dev1) {
        dev1.onPortWrite(p1, hi, false, context);
        handled = true;
      }
      if (wrapsBoundary) {
        notes.push('Envoltura 16-bit FFFFh→0000h (Little-Endian)');
      }
    }

    const deviceName =
      dev0 && dev1 && dev0 !== dev1
        ? `${dev0.name} / ${dev1.name}`
        : dev0?.name ?? dev1?.name ?? 'Puerto E/S';

    this.recordLog(
      'OUT',
      p0,
      v,
      16,
      handled,
      deviceName,
      context,
      notes.length > 0 ? notes.join(' · ') : undefined,
    );
  }

  private readUnhandledByte(port: number): number {
    if (this.unhandledPolicy === 'zero') return 0x00;
    if (this.unhandledPolicy === 'ff') return 0xff;
    return this.backingMemory[port & 0xffff] & 0xff;
  }

  private recordLog(
    dir: 'IN' | 'OUT',
    port: number,
    value: number,
    width: 8 | 16,
    handled: boolean,
    device: string,
    context?: IoPortAccessContext,
    note?: string,
  ): void {
    this.activity = true;
    this.logSeq++;
    const cs = (context?.cs ?? 0) & 0xffff;
    const ip = (context?.ip ?? 0) & 0xffff;
    this.logs.unshift({
      seq: this.logSeq,
      dir,
      port: port & 0xffff,
      value: width === 16 ? value & 0xffff : value & 0xff,
      width,
      cs,
      ip,
      physAddr: Memory.physicalAddress(cs, ip),
      origin: context?.origin ?? 'CPU',
      handled,
      device,
      note,
    });
    if (this.logs.length > 96) {
      this.logs.length = 96;
    }
  }

  createSnapshot(): PortBusSnapshot {
    return {
      backingMemory: new Uint8Array(this.backingMemory),
      logs: this.logs.map((l) => ({ ...l })),
      logSeq: this.logSeq,
      activity: this.activity,
      unhandledPolicy: this.unhandledPolicy,
    };
  }

  restoreSnapshot(snap: PortBusSnapshot): void {
    this.backingMemory.set(snap.backingMemory);
    this.logs.length = 0;
    for (const entry of snap.logs) {
      this.logs.push({ ...entry });
    }
    this.logSeq = snap.logSeq;
    this.activity = snap.activity;
    this.unhandledPolicy = snap.unhandledPolicy;
  }
}

export interface PortBusSnapshot {
  readonly backingMemory: Uint8Array;
  readonly logs: PortLogEntry[];
  readonly logSeq: number;
  readonly activity: boolean;
  readonly unhandledPolicy: UnhandledPortPolicy;
}
