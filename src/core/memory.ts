/**
 * Memoria física de 1 MiB (1,048,576 bytes) del Intel 8086.
 * Implementa direccionamiento segmento:offset ((segmento * 16 + offset) & 0xFFFFF)
 * y almacenamiento Little-Endian para palabras de 16 bits.
 */
export class Memory {
  static readonly SIZE_BYTES = 1024 * 1024;
  static readonly ADDRESS_MASK = 0xfffff;

  private readonly ram = new Uint8Array(Memory.SIZE_BYTES);
  private lastWriteAddress = -1;
  private lastWriteLength = 0;

  static physicalAddress(segment: number, offset: number): number {
    return ((((segment & 0xffff) << 4) + (offset & 0xffff)) & Memory.ADDRESS_MASK) >>> 0;
  }

  reset(): void {
    this.ram.fill(0);
    this.clearLastWrite();
  }

  clearLastWrite(): void {
    this.lastWriteAddress = -1;
    this.lastWriteLength = 0;
  }

  readBytePhys(physicalAddress: number): number {
    return this.ram[physicalAddress & Memory.ADDRESS_MASK] & 0xff;
  }

  readByte(segment: number, offset: number): number {
    return this.readBytePhys(Memory.physicalAddress(segment, offset));
  }

  writeBytePhys(physicalAddress: number, value: number): void {
    const addr = (physicalAddress & Memory.ADDRESS_MASK) >>> 0;
    this.ram[addr] = value & 0xff;
    this.lastWriteAddress = addr;
    this.lastWriteLength = 1;
  }

  writeByte(segment: number, offset: number, value: number): void {
    this.writeBytePhys(Memory.physicalAddress(segment, offset), value);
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

  writeWordPhys(physicalAddress: number, value: number): void {
    const addr = (physicalAddress & Memory.ADDRESS_MASK) >>> 0;
    this.ram[addr] = value & 0xff;
    this.ram[(addr + 1) & Memory.ADDRESS_MASK] = (value >> 8) & 0xff;
    this.lastWriteAddress = addr;
    this.lastWriteLength = 2;
  }

  writeWord(segment: number, offset: number, value: number): void {
    const lowAddr = Memory.physicalAddress(segment, offset);
    const highAddr = Memory.physicalAddress(segment, (offset + 1) & 0xffff);
    this.ram[lowAddr] = value & 0xff;
    this.ram[highAddr] = (value >> 8) & 0xff;
    this.lastWriteAddress = lowAddr;
    this.lastWriteLength = 2;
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
}
