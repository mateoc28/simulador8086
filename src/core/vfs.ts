export const DOS_ERR = {
  INVALID_FUNCTION: 0x01,
  FILE_NOT_FOUND: 0x02,
  PATH_NOT_FOUND: 0x03,
  TOO_MANY_OPEN_FILES: 0x04,
  ACCESS_DENIED: 0x05,
  INVALID_HANDLE: 0x06,
  INVALID_DRIVE: 0x0f,
  REMOVE_CURRENT_DIR: 0x10,
  NOT_SAME_DEVICE: 0x11,
} as const;

export const FILE_ATTR = {
  NORMAL: 0x00,
  READ_ONLY: 0x01,
  HIDDEN: 0x02,
  SYSTEM: 0x04,
  DIRECTORY: 0x10,
  ARCHIVE: 0x20,
} as const;

export interface VfsDirNode {
  kind: 'dir';
  name: string;
  path: string; // Uppercase normalized path relative to drive root, e.g. "" or "DOCS\\SUB"
  createdAt: number;
}

export interface VfsFileNode {
  kind: 'file';
  name: string;
  path: string;
  attr: number;
  data: Uint8Array;
  createdAt: number;
  updatedAt: number;
}

export type VfsNode = VfsDirNode | VfsFileNode;

export interface VfsOpenHandle {
  handle: number;
  drive: number;
  path: string;
  mode: 0 | 1 | 2;
  position: number;
}

export type VfsResult<T = void> =
  | { ok: true; value: T }
  | { ok: false; errorCode: number };

export interface SerializedVfsNode {
  kind: 'dir' | 'file';
  name: string;
  path: string;
  attr?: number;
  dataBase64?: string;
  createdAt: number;
  updatedAt?: number;
}

export interface SerializedVfs {
  currentDrive: number;
  cwds: string[];
  drives: SerializedVfsNode[][];
}

export interface VfsEntryInfo {
  driveLetter: string;
  driveIndex: number;
  kind: 'dir' | 'file';
  name: string;
  path: string;
  attr: number;
  size: number;
  data?: Uint8Array;
}

export class VirtualFileSystem {
  static readonly DRIVE_COUNT = 3; // A:, B:, C:
  static readonly MAX_OPEN_FILES = 20;
  static readonly FIRST_HANDLE = 5;

  private currentDrive = 2; // C: por defecto (0=A, 1=B, 2=C)
  private cwds: string[] = ['', '', ''];
  private drives: Array<Map<string, VfsNode>> = [];
  private handles = new Map<number, VfsOpenHandle>();
  private nextHandle = VirtualFileSystem.FIRST_HANDLE;

  constructor() {
    this.reset();
  }

  reset(): void {
    this.currentDrive = 2; // C:
    this.cwds = ['', '', ''];
    this.drives = [];
    const now = Date.now();
    for (let d = 0; d < VirtualFileSystem.DRIVE_COUNT; d++) {
      const map = new Map<string, VfsNode>();
      map.set('', { kind: 'dir', name: '', path: '', createdAt: now });
      this.drives.push(map);
    }
    this.handles.clear();
    this.nextHandle = VirtualFileSystem.FIRST_HANDLE;
  }

  closeAllHandles(): void {
    this.handles.clear();
    this.nextHandle = VirtualFileSystem.FIRST_HANDLE;
  }

  getDriveCount(): number {
    return VirtualFileSystem.DRIVE_COUNT;
  }

  getCurrentDrive(): number {
    return this.currentDrive;
  }

  setCurrentDrive(driveIndex: number): number {
    if (driveIndex >= 0 && driveIndex < VirtualFileSystem.DRIVE_COUNT) {
      this.currentDrive = driveIndex;
    }
    return VirtualFileSystem.DRIVE_COUNT;
  }

  getCurrentDirectory(driveCode: number): VfsResult<string> {
    const driveIdx = driveCode === 0 ? this.currentDrive : driveCode - 1;
    if (driveIdx < 0 || driveIdx >= VirtualFileSystem.DRIVE_COUNT) {
      return { ok: false, errorCode: DOS_ERR.INVALID_DRIVE };
    }
    return { ok: true, value: this.cwds[driveIdx] };
  }

  changeDirectory(rawPath: string): VfsResult {
    const resolved = this.resolvePath(rawPath);
    if (!resolved.ok) return resolved;
    const { drive, path } = resolved.value;
    const node = this.drives[drive].get(path);
    if (!node || node.kind !== 'dir') {
      return { ok: false, errorCode: DOS_ERR.PATH_NOT_FOUND };
    }
    this.cwds[drive] = path;
    return { ok: true, value: undefined };
  }

  createDirectory(rawPath: string): VfsResult {
    const resolved = this.resolvePath(rawPath);
    if (!resolved.ok) return resolved;
    const { drive, path, parentPath, name } = resolved.value;
    if (!path || !name) {
      return { ok: false, errorCode: DOS_ERR.ACCESS_DENIED };
    }
    const map = this.drives[drive];
    const parent = map.get(parentPath);
    if (!parent || parent.kind !== 'dir') {
      return { ok: false, errorCode: DOS_ERR.PATH_NOT_FOUND };
    }
    if (map.has(path)) {
      return { ok: false, errorCode: DOS_ERR.ACCESS_DENIED };
    }
    map.set(path, {
      kind: 'dir',
      name,
      path,
      createdAt: Date.now(),
    });
    return { ok: true, value: undefined };
  }

  removeDirectory(rawPath: string): VfsResult {
    const resolved = this.resolvePath(rawPath);
    if (!resolved.ok) return resolved;
    const { drive, path } = resolved.value;
    if (!path) {
      return { ok: false, errorCode: DOS_ERR.ACCESS_DENIED };
    }
    const map = this.drives[drive];
    const node = map.get(path);
    if (!node) {
      return { ok: false, errorCode: DOS_ERR.PATH_NOT_FOUND };
    }
    if (node.kind !== 'dir') {
      return { ok: false, errorCode: DOS_ERR.PATH_NOT_FOUND };
    }
    if (this.cwds[drive] === path) {
      return { ok: false, errorCode: DOS_ERR.REMOVE_CURRENT_DIR };
    }
    const prefix = `${path}\\`;
    for (const key of map.keys()) {
      if (key.startsWith(prefix)) {
        return { ok: false, errorCode: DOS_ERR.ACCESS_DENIED };
      }
    }
    map.delete(path);
    return { ok: true, value: undefined };
  }

  createOrTruncateFile(rawPath: string, attr: number): VfsResult<number> {
    const resolved = this.resolvePath(rawPath);
    if (!resolved.ok) return resolved;
    const { drive, path, parentPath, name } = resolved.value;
    if (!path || !name) {
      return { ok: false, errorCode: DOS_ERR.PATH_NOT_FOUND };
    }
    const map = this.drives[drive];
    const parent = map.get(parentPath);
    if (!parent || parent.kind !== 'dir') {
      return { ok: false, errorCode: DOS_ERR.PATH_NOT_FOUND };
    }
    const existing = map.get(path);
    if (existing) {
      if (existing.kind === 'dir' || (existing.attr & FILE_ATTR.READ_ONLY) !== 0) {
        return { ok: false, errorCode: DOS_ERR.ACCESS_DENIED };
      }
    }

    if (this.handles.size >= VirtualFileSystem.MAX_OPEN_FILES) {
      return { ok: false, errorCode: DOS_ERR.TOO_MANY_OPEN_FILES };
    }

    const now = Date.now();
    map.set(path, {
      kind: 'file',
      name,
      path,
      attr: attr & 0x37,
      data: new Uint8Array(0),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });

    const handle = this.allocateHandle();
    this.handles.set(handle, {
      handle,
      drive,
      path,
      mode: 2,
      position: 0,
    });
    return { ok: true, value: handle };
  }

  openFile(rawPath: string, mode: number): VfsResult<number> {
    const accessMode = mode & 0x07;
    if (accessMode !== 0 && accessMode !== 1 && accessMode !== 2) {
      return { ok: false, errorCode: DOS_ERR.INVALID_FUNCTION };
    }
    const resolved = this.resolvePath(rawPath);
    if (!resolved.ok) return resolved;
    const { drive, path, parentPath } = resolved.value;
    const map = this.drives[drive];
    const parent = map.get(parentPath);
    if (!parent || parent.kind !== 'dir') {
      return { ok: false, errorCode: DOS_ERR.PATH_NOT_FOUND };
    }
    const node = map.get(path);
    if (!node) {
      return { ok: false, errorCode: DOS_ERR.FILE_NOT_FOUND };
    }
    if (node.kind === 'dir') {
      return { ok: false, errorCode: DOS_ERR.ACCESS_DENIED };
    }
    if ((accessMode === 1 || accessMode === 2) && (node.attr & FILE_ATTR.READ_ONLY) !== 0) {
      return { ok: false, errorCode: DOS_ERR.ACCESS_DENIED };
    }
    if (this.handles.size >= VirtualFileSystem.MAX_OPEN_FILES) {
      return { ok: false, errorCode: DOS_ERR.TOO_MANY_OPEN_FILES };
    }

    const handle = this.allocateHandle();
    this.handles.set(handle, {
      handle,
      drive,
      path,
      mode: accessMode as 0 | 1 | 2,
      position: 0,
    });
    return { ok: true, value: handle };
  }

  closeHandle(handle: number): VfsResult {
    if (!this.handles.has(handle)) {
      return { ok: false, errorCode: DOS_ERR.INVALID_HANDLE };
    }
    this.handles.delete(handle);
    return { ok: true, value: undefined };
  }

  readHandle(handle: number, count: number): VfsResult<Uint8Array> {
    const entry = this.handles.get(handle);
    if (!entry) {
      return { ok: false, errorCode: DOS_ERR.INVALID_HANDLE };
    }
    if (entry.mode === 1) {
      return { ok: false, errorCode: DOS_ERR.ACCESS_DENIED };
    }
    const node = this.drives[entry.drive].get(entry.path);
    if (!node || node.kind !== 'file') {
      return { ok: false, errorCode: DOS_ERR.INVALID_HANDLE };
    }
    const n = Math.max(0, count & 0xffff);
    const available = Math.max(0, node.data.length - entry.position);
    const toRead = Math.min(n, available);
    const slice = node.data.slice(entry.position, entry.position + toRead);
    entry.position += toRead;
    return { ok: true, value: slice };
  }

  writeHandle(handle: number, bytes: Uint8Array): VfsResult<number> {
    const entry = this.handles.get(handle);
    if (!entry) {
      return { ok: false, errorCode: DOS_ERR.INVALID_HANDLE };
    }
    if (entry.mode === 0) {
      return { ok: false, errorCode: DOS_ERR.ACCESS_DENIED };
    }
    const node = this.drives[entry.drive].get(entry.path);
    if (!node || node.kind !== 'file') {
      return { ok: false, errorCode: DOS_ERR.INVALID_HANDLE };
    }

    if (bytes.length === 0) {
      // DOS AH=40h con CX=0 trunca o extiende el archivo a la posición actual
      const resized = new Uint8Array(entry.position);
      resized.set(node.data.subarray(0, Math.min(node.data.length, entry.position)));
      node.data = resized;
      node.updatedAt = Date.now();
      return { ok: true, value: 0 };
    }

    const endPos = entry.position + bytes.length;
    if (endPos > node.data.length) {
      const expanded = new Uint8Array(endPos);
      expanded.set(node.data);
      node.data = expanded;
    }
    node.data.set(bytes, entry.position);
    entry.position = endPos;
    node.updatedAt = Date.now();
    return { ok: true, value: bytes.length };
  }

  seekHandle(handle: number, origin: number, signedOffset: number): VfsResult<number> {
    const entry = this.handles.get(handle);
    if (!entry) {
      return { ok: false, errorCode: DOS_ERR.INVALID_HANDLE };
    }
    const node = this.drives[entry.drive].get(entry.path);
    if (!node || node.kind !== 'file') {
      return { ok: false, errorCode: DOS_ERR.INVALID_HANDLE };
    }

    let base = 0;
    if (origin === 0) {
      base = 0;
    } else if (origin === 1) {
      base = entry.position;
    } else if (origin === 2) {
      base = node.data.length;
    } else {
      return { ok: false, errorCode: DOS_ERR.INVALID_FUNCTION };
    }

    const nextPos = base + signedOffset;
    if (nextPos < 0) {
      return { ok: false, errorCode: DOS_ERR.INVALID_FUNCTION };
    }
    entry.position = nextPos >>> 0;
    return { ok: true, value: entry.position };
  }

  deleteFile(rawPath: string): VfsResult {
    const resolved = this.resolvePath(rawPath);
    if (!resolved.ok) return resolved;
    const { drive, path, parentPath } = resolved.value;
    const map = this.drives[drive];
    const parent = map.get(parentPath);
    if (!parent || parent.kind !== 'dir') {
      return { ok: false, errorCode: DOS_ERR.PATH_NOT_FOUND };
    }
    const node = map.get(path);
    if (!node) {
      return { ok: false, errorCode: DOS_ERR.FILE_NOT_FOUND };
    }
    if (node.kind === 'dir' || (node.attr & FILE_ATTR.READ_ONLY) !== 0) {
      return { ok: false, errorCode: DOS_ERR.ACCESS_DENIED };
    }
    if (this.isPathOpen(drive, path)) {
      return { ok: false, errorCode: DOS_ERR.ACCESS_DENIED };
    }
    map.delete(path);
    return { ok: true, value: undefined };
  }

  renameFile(oldRawPath: string, newRawPath: string): VfsResult {
    const oldRes = this.resolvePath(oldRawPath);
    if (!oldRes.ok) return oldRes;
    const newRes = this.resolvePath(newRawPath);
    if (!newRes.ok) return newRes;

    if (oldRes.value.drive !== newRes.value.drive) {
      return { ok: false, errorCode: DOS_ERR.NOT_SAME_DEVICE };
    }

    const drive = oldRes.value.drive;
    const map = this.drives[drive];
    const oldPath = oldRes.value.path;
    const newPath = newRes.value.path;

    if (!oldPath || !newPath || !newRes.value.name) {
      return { ok: false, errorCode: DOS_ERR.ACCESS_DENIED };
    }

    const oldNode = map.get(oldPath);
    if (!oldNode) {
      return { ok: false, errorCode: DOS_ERR.FILE_NOT_FOUND };
    }
    const newParent = map.get(newRes.value.parentPath);
    if (!newParent || newParent.kind !== 'dir') {
      return { ok: false, errorCode: DOS_ERR.PATH_NOT_FOUND };
    }
    if (oldPath !== newPath && map.has(newPath)) {
      return { ok: false, errorCode: DOS_ERR.ACCESS_DENIED };
    }
    if (this.isPathOpen(drive, oldPath)) {
      return { ok: false, errorCode: DOS_ERR.ACCESS_DENIED };
    }

    if (oldNode.kind === 'file') {
      map.delete(oldPath);
      map.set(newPath, {
        ...oldNode,
        name: newRes.value.name,
        path: newPath,
        updatedAt: Date.now(),
      });
      return { ok: true, value: undefined };
    }

    // Mover directorio y subárbol
    const oldPrefix = `${oldPath}\\`;
    const entriesToMove: Array<[string, VfsNode]> = [];
    for (const [k, v] of map.entries()) {
      if (k === oldPath || k.startsWith(oldPrefix)) {
        entriesToMove.push([k, v]);
      }
    }
    for (const [k] of entriesToMove) {
      map.delete(k);
    }
    for (const [k, v] of entriesToMove) {
      const updatedPath = k === oldPath ? newPath : `${newPath}${k.slice(oldPath.length)}`;
      const updatedName = updatedPath.includes('\\')
        ? updatedPath.slice(updatedPath.lastIndexOf('\\') + 1)
        : updatedPath;
      map.set(updatedPath, {
        ...v,
        name: updatedName,
        path: updatedPath,
      });
    }
    if (this.cwds[drive] === oldPath || this.cwds[drive].startsWith(oldPrefix)) {
      this.cwds[drive] = `${newPath}${this.cwds[drive].slice(oldPath.length)}`;
    }
    return { ok: true, value: undefined };
  }

  /** Helper para UI/Tests: escribir o leer archivo directamente sin handles DOS */
  writeHostFile(rawPath: string, data: Uint8Array, attr = 0): VfsResult {
    const resolved = this.resolvePath(rawPath);
    if (!resolved.ok) return resolved;
    const { drive, path, parentPath, name } = resolved.value;
    if (!path || !name) return { ok: false, errorCode: DOS_ERR.PATH_NOT_FOUND };
    const map = this.drives[drive];
    const parent = map.get(parentPath);
    if (!parent || parent.kind !== 'dir') {
      return { ok: false, errorCode: DOS_ERR.PATH_NOT_FOUND };
    }
    const now = Date.now();
    map.set(path, {
      kind: 'file',
      name,
      path,
      attr,
      data: new Uint8Array(data),
      createdAt: now,
      updatedAt: now,
    });
    return { ok: true, value: undefined };
  }

  readHostFile(rawPath: string): Uint8Array | null {
    const resolved = this.resolvePath(rawPath);
    if (!resolved.ok) return null;
    const node = this.drives[resolved.value.drive].get(resolved.value.path);
    if (!node || node.kind !== 'file') return null;
    return new Uint8Array(node.data);
  }

  listEntries(driveIndex?: number): VfsEntryInfo[] {
    const result: VfsEntryInfo[] = [];
    const start = driveIndex ?? 0;
    const end = driveIndex !== undefined ? driveIndex + 1 : VirtualFileSystem.DRIVE_COUNT;
    for (let d = start; d < end; d++) {
      if (d < 0 || d >= VirtualFileSystem.DRIVE_COUNT) continue;
      const letter = String.fromCharCode(65 + d);
      const map = this.drives[d];
      const keys = Array.from(map.keys()).sort();
      for (const k of keys) {
        if (!k) continue; // skip root node itself
        const node = map.get(k)!;
        result.push({
          driveLetter: letter,
          driveIndex: d,
          kind: node.kind,
          name: node.name,
          path: node.path,
          attr: node.kind === 'dir' ? FILE_ATTR.DIRECTORY : node.attr,
          size: node.kind === 'file' ? node.data.length : 0,
          data: node.kind === 'file' ? node.data : undefined,
        });
      }
    }
    return result;
  }

  getOpenHandles(): VfsOpenHandle[] {
    return Array.from(this.handles.values()).map((h) => ({ ...h }));
  }

  toJSON(): SerializedVfs {
    return {
      currentDrive: this.currentDrive,
      cwds: [...this.cwds],
      drives: this.drives.map((map) =>
        Array.from(map.values()).map((node) =>
          node.kind === 'dir'
            ? {
                kind: 'dir',
                name: node.name,
                path: node.path,
                createdAt: node.createdAt,
              }
            : {
                kind: 'file',
                name: node.name,
                path: node.path,
                attr: node.attr,
                dataBase64: bytesToBase64(node.data),
                createdAt: node.createdAt,
                updatedAt: node.updatedAt,
              },
        ),
      ),
    };
  }

  loadJSON(raw: SerializedVfs | null | undefined): void {
    this.reset();
    if (!raw || !Array.isArray(raw.drives)) return;
    if (
      typeof raw.currentDrive === 'number' &&
      raw.currentDrive >= 0 &&
      raw.currentDrive < VirtualFileSystem.DRIVE_COUNT
    ) {
      this.currentDrive = raw.currentDrive;
    }
    for (let d = 0; d < VirtualFileSystem.DRIVE_COUNT; d++) {
      if (Array.isArray(raw.cwds) && typeof raw.cwds[d] === 'string') {
        this.cwds[d] = raw.cwds[d];
      }
      const list = raw.drives[d];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (!item || typeof item.path !== 'string') continue;
        if (item.kind === 'dir') {
          this.drives[d].set(item.path, {
            kind: 'dir',
            name: item.name ?? '',
            path: item.path,
            createdAt: item.createdAt ?? Date.now(),
          });
        } else if (item.kind === 'file') {
          this.drives[d].set(item.path, {
            kind: 'file',
            name: item.name ?? '',
            path: item.path,
            attr: item.attr ?? 0,
            data: item.dataBase64 ? base64ToBytes(item.dataBase64) : new Uint8Array(0),
            createdAt: item.createdAt ?? Date.now(),
            updatedAt: item.updatedAt ?? Date.now(),
          });
        }
      }
    }
  }

  private allocateHandle(): number {
    while (this.handles.has(this.nextHandle)) {
      this.nextHandle++;
    }
    return this.nextHandle++;
  }

  private isPathOpen(drive: number, path: string): boolean {
    for (const h of this.handles.values()) {
      if (h.drive === drive && h.path === path) return true;
    }
    return false;
  }

  private resolvePath(
    rawInput: string,
  ): VfsResult<{ drive: number; path: string; parentPath: string; name: string }> {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      return { ok: false, errorCode: DOS_ERR.PATH_NOT_FOUND };
    }

    let drive = this.currentDrive;
    let rest = trimmed;

    const driveMatch = rest.match(/^([A-Za-z]):(.*)$/);
    if (driveMatch) {
      const code = driveMatch[1].toUpperCase().charCodeAt(0) - 65;
      if (code < 0 || code >= VirtualFileSystem.DRIVE_COUNT) {
        return { ok: false, errorCode: DOS_ERR.INVALID_DRIVE };
      }
      drive = code;
      rest = driveMatch[2];
    }

    const normalizedSlashes = rest.replace(/\//g, '\\');
    const isAbsolute = normalizedSlashes.startsWith('\\');
    const baseParts = isAbsolute
      ? []
      : this.cwds[drive]
        ? this.cwds[drive].split('\\').filter(Boolean)
        : [];

    const segments = normalizedSlashes.split('\\');
    for (const seg of segments) {
      const cleanSeg = seg.trim();
      if (!cleanSeg || cleanSeg === '.') continue;
      if (cleanSeg === '..') {
        if (baseParts.length > 0) baseParts.pop();
        continue;
      }
      baseParts.push(cleanSeg.toUpperCase());
    }

    const path = baseParts.join('\\');
    const parentPath = baseParts.slice(0, -1).join('\\');
    const name = baseParts.length > 0 ? baseParts[baseParts.length - 1] : '';

    return {
      ok: true,
      value: { drive, path, parentPath, name },
    };
  }
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += B64_CHARS[(triplet >> 18) & 0x3f];
    out += B64_CHARS[(triplet >> 12) & 0x3f];
    out += has1 ? B64_CHARS[(triplet >> 6) & 0x3f] : '=';
    out += has2 ? B64_CHARS[triplet & 0x3f] : '=';
  }
  return out;
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i) & 0xff;
    }
    return out;
  }
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = B64_CHARS.indexOf(clean[i]);
    const c1 = B64_CHARS.indexOf(clean[i + 1]);
    const c2 = clean[i + 2] === '=' ? -1 : B64_CHARS.indexOf(clean[i + 2]);
    const c3 = clean[i + 3] === '=' ? -1 : B64_CHARS.indexOf(clean[i + 3]);
    if (c0 < 0 || c1 < 0) break;
    bytes.push((c0 << 2) | (c1 >> 4));
    if (c2 >= 0) {
      bytes.push(((c1 & 0x0f) << 4) | (c2 >> 2));
    }
    if (c3 >= 0) {
      bytes.push(((c2 & 0x03) << 6) | c3);
    }
  }
  return new Uint8Array(bytes);
}
