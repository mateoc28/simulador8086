export interface MemoryWriteRecord {
  phys: number;
  seg: number;
  off: number;
  initial: number;
  prev: number;
  curr: number;
  writeCount: number;
  seq: number;
}

/**
 * Memoria física de 1 MiB (1,048,576 bytes) del Intel 8086.
 * Implementa direccionamiento segmento:offset ((segmento * 16 + offset) & 0xFFFFF)
 * y almacenamiento Little-Endian para palabras de 16 bits.
 */
export class Memory {
  static readonly SIZE_BYTES = 1024 * 1024;
  static readonly ADDRESS_MASK = 0xfffff;

  private readonly ram = new Uint8Array(Memory.SIZE_BYTES);
  private readonly programWrites = new Map<number, MemoryWriteRecord>();
  private recordProgramWrites = false;
  private writeSeq = 0;
  private lastWriteAddress = -1;
  private lastWriteLength = 0;
  private lastWriteSegment = -1;
  private lastWriteOffset = -1;

  static physicalAddress(segment: number, offset: number): number {
    return ((((segment & 0xffff) << 4) + (offset & 0xffff)) & Memory.ADDRESS_MASK) >>> 0;
  }

  reset(): void {
    this.ram.fill(0);
    this.clearLastWrite();
    this.clearProgramWrites();
    this.recordProgramWrites = false;
  }

  setRecordProgramWrites(enabled: boolean): void {
    this.recordProgramWrites = enabled;
  }

  clearProgramWrites(): void {
    this.programWrites.clear();
    this.writeSeq = 0;
  }

  private recordProgramByteWrite(seg: number, off: number, phys: number, prevVal: number, nextVal: number): void {
    if (!this.recordProgramWrites) return;
    const addr = phys & Memory.ADDRESS_MASK;
    const cleanNext = nextVal & 0xff;
    const existing = this.programWrites.get(addr);
    this.writeSeq++;
    if (existing) {
      existing.prev = existing.curr;
      existing.curr = cleanNext;
      existing.seg = seg & 0xffff;
      existing.off = off & 0xffff;
      existing.writeCount += 1;
      existing.seq = this.writeSeq;
    } else {
      this.programWrites.set(addr, {
        phys: addr,
        seg: seg & 0xffff,
        off: off & 0xffff,
        initial: prevVal & 0xff,
        prev: prevVal & 0xff,
        curr: cleanNext,
        writeCount: 1,
        seq: this.writeSeq,
      });
    }
  }

  clearLastWrite(): void {
    this.lastWriteAddress = -1;
    this.lastWriteLength = 0;
    this.lastWriteSegment = -1;
    this.lastWriteOffset = -1;
  }

  readBytePhys(physicalAddress: number): number {
    return this.ram[physicalAddress & Memory.ADDRESS_MASK] & 0xff;
  }

  readByte(segment: number, offset: number): number {
    return this.readBytePhys(Memory.physicalAddress(segment, offset));
  }

  writeBytePhys(physicalAddress: number, value: number, trackAsProgramData = false): void {
    const addr = (physicalAddress & Memory.ADDRESS_MASK) >>> 0;
    const prevVal = this.ram[addr] & 0xff;
    const nextVal = value & 0xff;
    this.ram[addr] = nextVal;
    this.lastWriteAddress = addr;
    this.lastWriteLength = 1;
    this.lastWriteSegment = (addr >>> 4) & 0xffff;
    this.lastWriteOffset = addr & 0x0f;
    if (trackAsProgramData) {
      this.recordProgramByteWrite(this.lastWriteSegment, this.lastWriteOffset, addr, prevVal, nextVal);
    }
  }

  writeByte(segment: number, offset: number, value: number, trackAsProgramData = false): void {
    const seg = segment & 0xffff;
    const off = offset & 0xffff;
    const addr = Memory.physicalAddress(seg, off);
    const prevVal = this.ram[addr] & 0xff;
    const nextVal = value & 0xff;
    this.ram[addr] = nextVal;
    this.lastWriteAddress = addr;
    this.lastWriteLength = 1;
    this.lastWriteSegment = seg;
    this.lastWriteOffset = off;
    if (trackAsProgramData) {
      this.recordProgramByteWrite(seg, off, addr, prevVal, nextVal);
    }
  }

  readWordPhys(physicalAddress: number): number {
    const low = this.readBytePhys(physicalAddress);
    const high = this.readBytePhys(physicalAddress + 1);
    return ((high << 8) | low) & 0xffff;
  }

  readWord(segment: number, offset: number): number {
    const low = this.readByte(segment, offset);
    const high = this.readByte(segment, (offset + 1) & 0xffff);
    return ((high << 8) | low) & 0xffff;
  }

  writeWordPhys(physicalAddress: number, value: number, trackAsProgramData = false): void {
    const addr = (physicalAddress & Memory.ADDRESS_MASK) >>> 0;
    const nextAddr = (addr + 1) & Memory.ADDRESS_MASK;
    const prevLo = this.ram[addr] & 0xff;
    const prevHi = this.ram[nextAddr] & 0xff;
    const nextLo = value & 0xff;
    const nextHi = (value >> 8) & 0xff;
    this.ram[addr] = nextLo;
    this.ram[nextAddr] = nextHi;
    this.lastWriteAddress = addr;
    this.lastWriteLength = 2;
    this.lastWriteSegment = (addr >>> 4) & 0xffff;
    this.lastWriteOffset = addr & 0x0f;
    if (trackAsProgramData) {
      this.recordProgramByteWrite(this.lastWriteSegment, this.lastWriteOffset, addr, prevLo, nextLo);
      this.recordProgramByteWrite(
        (nextAddr >>> 4) & 0xffff,
        nextAddr & 0x0f,
        nextAddr,
        prevHi,
        nextHi,
      );
    }
  }

  writeWord(segment: number, offset: number, value: number, trackAsProgramData = false): void {
    const seg = segment & 0xffff;
    const off = offset & 0xffff;
    const nextOff = (off + 1) & 0xffff;
    const lowAddr = Memory.physicalAddress(seg, off);
    const highAddr = Memory.physicalAddress(seg, nextOff);
    const prevLo = this.ram[lowAddr] & 0xff;
    const prevHi = this.ram[highAddr] & 0xff;
    const nextLo = value & 0xff;
    const nextHi = (value >> 8) & 0xff;
    this.ram[lowAddr] = nextLo;
    this.ram[highAddr] = nextHi;
    this.lastWriteAddress = lowAddr;
    this.lastWriteLength = 2;
    this.lastWriteSegment = seg;
    this.lastWriteOffset = off;
    if (trackAsProgramData) {
      this.recordProgramByteWrite(seg, off, lowAddr, prevLo, nextLo);
      this.recordProgramByteWrite(seg, nextOff, highAddr, prevHi, nextHi);
    }
  }

  loadBytes(segment: number, startOffset: number, data: Uint8Array): void {
    for (let i = 0; i < data.length; i++) {
      const addr = Memory.physicalAddress(segment, (startOffset + i) & 0xffff);
      this.ram[addr] = data[i];
    }
  }

  readSlice(segment: number, startOffset: number, length: number): Uint8Array {
    const out = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
      out[i] = this.readByte(segment, (startOffset + i) & 0xffff);
    }
    return out;
  }

  getLastWriteAddress(): number {
    return this.lastWriteAddress;
  }

  getLastWriteLength(): number {
    return this.lastWriteLength;
  }

  getLastWriteSegment(): number {
    return this.lastWriteSegment;
  }

  getLastWriteOffset(): number {
    return this.lastWriteOffset;
  }

  getProgramWriteAt(physicalAddress: number): MemoryWriteRecord | undefined {
    return this.programWrites.get(physicalAddress & Memory.ADDRESS_MASK);
  }

  getProgramWrites(): MemoryWriteRecord[] {
    return Array.from(this.programWrites.values()).sort((a, b) => b.seq - a.seq);
  }

  createSnapshot(): MemorySnapshot {
    const writes: Array<[number, MemoryWriteRecord]> = [];
    for (const [k, v] of this.programWrites.entries()) {
      writes.push([k, { ...v }]);
    }
    return {
      ram: new Uint8Array(this.ram),
      programWrites: writes,
      recordProgramWrites: this.recordProgramWrites,
      writeSeq: this.writeSeq,
      lastWriteAddress: this.lastWriteAddress,
      lastWriteLength: this.lastWriteLength,
      lastWriteSegment: this.lastWriteSegment,
      lastWriteOffset: this.lastWriteOffset,
    };
  }

  restoreSnapshot(snap: MemorySnapshot): void {
    this.ram.set(snap.ram);
    this.programWrites.clear();
    for (const [k, v] of snap.programWrites) {
      this.programWrites.set(k, { ...v });
    }
    this.recordProgramWrites = snap.recordProgramWrites;
    this.writeSeq = snap.writeSeq;
    this.lastWriteAddress = snap.lastWriteAddress;
    this.lastWriteLength = snap.lastWriteLength;
    this.lastWriteSegment = snap.lastWriteSegment;
    this.lastWriteOffset = snap.lastWriteOffset;
  }
}

export interface MemorySnapshot {
  readonly ram: Uint8Array;
  readonly programWrites: Array<[number, MemoryWriteRecord]>;
  readonly recordProgramWrites: boolean;
  readonly writeSeq: number;
  readonly lastWriteAddress: number;
  readonly lastWriteLength: number;
  readonly lastWriteSegment: number;
  readonly lastWriteOffset: number;
}
