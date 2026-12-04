export interface NumberParseResult {
  readonly valid: boolean;
  readonly value: number;
  readonly errorMessage: string | null;
  readonly suggestion: string | null;
  readonly malformedLiteral: boolean;
}

function ok(value: number): NumberParseResult {
  return { valid: true, value, errorMessage: null, suggestion: null, malformedLiteral: false };
}

function err(message: string, suggestion: string, malformedLiteral = false): NumberParseResult {
  return { valid: false, value: 0, errorMessage: message, suggestion, malformedLiteral };
}

/**
 * Analiza literales numéricos y de carácter compatibles con emu8086:
 * - Hexadecimal: 0ABCDh, 0198Ch, 100h, 0FFh o 0xFF
 * - Binario: 11001111b
 * - Octal: 77o / 77q
 * - Decimal: 123, -5, +42, 123d
 * - Carácter: 'A' o "A"
 */
export function parseNumberLiteral(rawToken: string | null | undefined): NumberParseResult {
  if (!rawToken || !rawToken.trim()) {
    return err(
      'Literal numérico vacío.',
      "Escribe un número válido (ej. 10, 0FFh, 1010b, 'A').",
    );
  }

  const token = rawToken.trim();

  // Carácter entre comillas simples o dobles: 'A' o "A"
  if (
    ((token.startsWith("'") && token.endsWith("'")) ||
      (token.startsWith('"') && token.endsWith('"'))) &&
    token.length >= 3
  ) {
    const inner = token.slice(1, -1);
    if (inner.length === 1) {
      return ok(inner.charCodeAt(0) & 0xff);
    }
    if (inner.length === 2) {
      return ok(((inner.charCodeAt(0) & 0xff) << 8) | (inner.charCodeAt(1) & 0xff));
    }
    return err(
      `Literal de carácter demasiado largo: ${token}`,
      "Para cadenas de varios caracteres usa comillas dentro de DB (ej. msg DB 'Hola$').",
    );
  }

  let negative = false;
  let body = token;
  if (body.startsWith('-')) {
    negative = true;
    body = body.slice(1).trim();
  } else if (body.startsWith('+')) {
    body = body.slice(1).trim();
  }

  if (!body) {
    return err(`Literal inválido: ${rawToken}`, 'Ingresa dígitos después del signo.');
  }

  const lower = body.toLowerCase();

  // Prefijo C-style 0x...
  if (lower.startsWith('0x')) {
    const hex = lower.slice(2).replace(/_/g, '');
    if (!hex || !/^[0-9a-f]+$/.test(hex)) {
      return err(
        `Literal hexadecimal inválido: '${rawToken}'.`,
        'Usa dígitos 0-9 y A-F, por ejemplo 0x1A o 01Ah.',
      );
    }
    const val = Number.parseInt(hex, 16);
    return ok(negative ? -val : val);
  }

  // Sufijo hexadecimal 'h'
  if (lower.endsWith('h')) {
    const hex = lower.slice(0, -1).replace(/_/g, '');
    if (!hex || !/^[0-9a-f]+$/.test(hex)) {
      return err(
        `Literal hexadecimal inválido: '${rawToken}'.`,
        "Verifica que solo contenga dígitos 0-9 y letras A-F seguidos de 'h' (ej. 0ABCDh).",
      );
    }
    if (!/^[0-9]$/.test(hex[0])) {
      return err(
        `El literal hexadecimal '${rawToken}' comienza con letra sin prefijo '0'.`,
        `En ensamblador 8086/emu8086 los hexadecimales que inician con A-F deben llevar un '0' delante: '0${body}'.`,
        true,
      );
    }
    const val = Number.parseInt(hex, 16);
    return ok(negative ? -val : val);
  }

  // Sufijo binario 'b'
  if (lower.endsWith('b')) {
    const bin = lower.slice(0, -1).replace(/_/g, '');
    if (!bin || !/^[01]+$/.test(bin)) {
      return err(
        `Literal binario inválido: '${rawToken}'.`,
        "Un número binario solo puede contener '0' y '1' terminados en 'b' (ej. 11001111b).",
      );
    }
    const val = Number.parseInt(bin, 2);
    return ok(negative ? -val : val);
  }

  // Sufijo octal 'o' o 'q'
  if (lower.endsWith('o') || lower.endsWith('q')) {
    const oct = lower.slice(0, -1).replace(/_/g, '');
    if (!oct || !/^[0-7]+$/.test(oct)) {
      return err(
        `Literal octal inválido: '${rawToken}'.`,
        'Un número octal solo admite dígitos 0-7.',
      );
    }
    const val = Number.parseInt(oct, 8);
    return ok(negative ? -val : val);
  }

  // Sufijo decimal explícito 'd' o decimal puro
  const dec = lower.endsWith('d') ? lower.slice(0, -1) : lower;
  if (/^[0-9]+$/.test(dec)) {
    const val = Number.parseInt(dec, 10);
    return ok(negative ? -val : val);
  }

  // Detección didáctica de hex olvidando la 'h'
  if (/^[0-9][0-9a-f]*$/.test(lower) && /[a-f]/.test(lower)) {
    return err(
      `Literal inválido o hexadecimal sin sufijo 'h': '${rawToken}'.`,
      `Si intentabas escribir un valor hexadecimal, agrega 'h' al final (ej. 0${body}h).`,
    );
  }

  return err(
    `No se reconoce el literal numérico '${rawToken}'.`,
    "Usa decimal (42), hexadecimal con '0...h' (0FFh), binario con 'b' (1010b) o carácter ('A').",
  );
}
