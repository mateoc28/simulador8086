export function hex8(val: number): string {
  return (val & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

export function hex16(val: number): string {
  return (val & 0xffff).toString(16).toUpperCase().padStart(4, '0');
}

export function hex20(val: number): string {
  return (val & 0xfffff).toString(16).toUpperCase().padStart(5, '0');
}

export function bin8(val: number): string {
  const s = (val & 0xff).toString(2).padStart(8, '0');
  return `${s.slice(0, 4)} ${s.slice(4, 8)}`;
}

export function bin16(val: number): string {
  const s = (val & 0xffff).toString(2).padStart(16, '0');
  return `${s.slice(0, 4)} ${s.slice(4, 8)} ${s.slice(8, 12)} ${s.slice(12, 16)}`;
}

export function formatSegOff(seg: number, off: number): string {
  return `${hex16(seg)}:${hex16(off)}`;
}

export function toSigned8(val: number): number {
  const u = val & 0xff;
  return u >= 0x80 ? u - 0x100 : u;
}

export function toSigned16(val: number): number {
  const u = val & 0xffff;
  return u >= 0x8000 ? u - 0x10000 : u;
}

export function parseHex16(str: string): number | null {
  const cleaned = str.trim().replace(/^0x/i, '').replace(/h$/i, '');
  if (!/^[0-9a-fA-F]+$/.test(cleaned)) return null;
  const parsed = Number.parseInt(cleaned, 16);
  return Number.isFinite(parsed) ? parsed & 0xffff : null;
}

export function parseHexByte(str: string): number | null {
  const parsed = parseHex16(str);
  return parsed === null ? null : parsed & 0xff;
}

export function parseSegOff(str: string): { seg: number | null; off: number } | null {
  const q = str.trim();
  if (!q) return null;
  if (q.includes(':')) {
    const parts = q.split(':');
    if (parts.length !== 2) return null;
    const seg = parseHex16(parts[0]);
    const off = parseHex16(parts[1]);
    if (seg === null || off === null) return null;
    return { seg, off };
  }
  const off = parseHex16(q);
  if (off === null) return null;
  return { seg: null, off };
}

export function clampByte(val: number): number {
  return Math.max(0, Math.min(255, Math.round(val))) & 0xff;
}

export function rgbToHex(r: number, g: number, b: number): string {
  return `#${hex8(r)}${hex8(g)}${hex8(b)}`;
}

export const CP437_HIGH: readonly string[] = [
  'Ç', 'ü', 'é', 'â', 'ä', 'à', 'å', 'ç', 'ê', 'ë', 'è', 'ï', 'î', 'ì', 'Ä', 'Å',
  'É', 'æ', 'Æ', 'ô', 'ö', 'ò', 'û', 'ù', 'ÿ', 'Ö', 'Ü', '¢', '£', '¥', '₧', 'ƒ',
  'á', 'í', 'ó', 'ú', 'ñ', 'Ñ', 'ª', 'º', '¿', '⌐', '¬', '½', '¼', '¡', '«', '»',
  '░', '▒', '▓', '│', '┤', '╡', '╢', '╖', '╕', '╣', '║', '╗', '╝', '╜', '╛', '┐',
  '└', '┴', '┬', '├', '─', '┼', '╞', '╟', '╚', '╔', '╩', '╦', '╠', '═', '╬', '╧',
  '╨', '╤', '╥', '╙', '╘', '╒', '╓', '╫', '╪', '┘', '┌', '█', '▄', '▌', '▐', '▀',
  'α', 'ß', 'Γ', 'π', 'Σ', 'σ', 'µ', 'τ', 'Φ', 'Θ', 'Ω', 'δ', '∞', 'φ', 'ε', '∩',
  '≡', '±', '≥', '≤', '⌠', '⌡', '÷', '≈', '°', '∙', '·', '√', 'ⁿ', '²', '■', ' ',
];

export const CP437_LOW_GLYPHS: Readonly<Record<number, string>> = {
  0x01: '☺', 0x02: '☻', 0x03: '♥', 0x04: '♦', 0x05: '♣', 0x06: '♠',
  0x0b: '♂', 0x0c: '♀', 0x0e: '♫', 0x0f: '☼', 0x10: '►', 0x11: '◄',
  0x12: '↕', 0x13: '‼', 0x14: '¶', 0x15: '§', 0x16: '▬', 0x17: '↨',
  0x18: '↑', 0x19: '↓', 0x1a: '→', 0x1c: '∟', 0x1d: '↔', 0x1e: '▲',
  0x1f: '▼',
};

export function cp437GridChar(val: number): string {
  const b = val & 0xff;
  if (b === 0x00) return '·';
  if (b >= 0x20 && b <= 0x7e) return String.fromCharCode(b);
  if (b === 0x7f) return '⌂';
  if (b >= 0x80) return CP437_HIGH[b - 0x80];
  return CP437_LOW_GLYPHS[b] ?? '·';
}

export interface ByteAsciiInfo {
  short: string;
  display: string;
  isControl: boolean;
  isPrintable: boolean;
  isSpace: boolean;
}

export function formatByteAsciiLabel(val: number): ByteAsciiInfo {
  const b = val & 0xff;
  if (b === 0x20) {
    return { short: 'SPA', display: "' ' (SPA)", isControl: true, isPrintable: true, isSpace: true };
  }
  if (b >= 33 && b <= 126) {
    const ch = String.fromCharCode(b);
    return { short: ch, display: `'${ch}'`, isControl: false, isPrintable: true, isSpace: false };
  }
  switch (b) {
    case 0x00:
      return { short: 'NULL', display: 'NULL (00)', isControl: true, isPrintable: false, isSpace: false };
    case 0x07:
      return { short: 'BEEP', display: 'BEEP (07)', isControl: true, isPrintable: false, isSpace: false };
    case 0x08:
      return { short: 'BS', display: 'BS (\\b)', isControl: true, isPrintable: false, isSpace: false };
    case 0x09:
      return { short: 'TAB', display: 'TAB (\\t)', isControl: true, isPrintable: false, isSpace: false };
    case 0x0a:
      return { short: 'LF', display: 'LF (\\n)', isControl: true, isPrintable: false, isSpace: false };
    case 0x0d:
      return { short: 'CR', display: 'CR (\\r)', isControl: true, isPrintable: false, isSpace: false };
    case 0x1b:
      return { short: 'ESC', display: 'ESC (1B)', isControl: true, isPrintable: false, isSpace: false };
    case 0x7f:
      return { short: '⌂', display: 'DEL (⌂)', isControl: false, isPrintable: true, isSpace: false };
    default: {
      const glyph = b >= 0x80 ? CP437_HIGH[b - 0x80] : CP437_LOW_GLYPHS[b] ?? '·';
      return { short: glyph, display: `'${glyph}' (CP437)`, isControl: false, isPrintable: true, isSpace: false };
    }
  }
}
