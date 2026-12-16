import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { Extension, RangeSet, StateEffect, StateField } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, gutter, GutterMarker } from '@codemirror/view';
import { tags } from '@lezer/highlight';

const INSTRUCTIONS = new Set([
  'MOV', 'XCHG', 'PUSH', 'POP', 'LEA', 'LDS', 'LES', 'PUSHF', 'POPF',
  'ADD', 'ADC', 'SUB', 'SBB', 'INC', 'DEC', 'MUL', 'IMUL', 'DIV', 'IDIV', 'NEG', 'CMP', 'CBW', 'CWD',
  'AND', 'OR', 'XOR', 'NOT', 'TEST', 'SHL', 'SHR', 'SAL', 'SAR', 'ROL', 'ROR', 'RCL', 'RCR',
  'JMP', 'JE', 'JZ', 'JNE', 'JNZ', 'JG', 'JNLE', 'JGE', 'JNL', 'JL', 'JNGE', 'JLE', 'JNG',
  'JA', 'JNBE', 'JAE', 'JNB', 'JNC', 'JB', 'JC', 'JNAE', 'JBE', 'JNA', 'JO', 'JNO', 'JS', 'JNS', 'JP', 'JPE', 'JNP', 'JPO',
  'CALL', 'RET', 'RETF', 'IRET', 'LOOP', 'LOOPE', 'LOOPZ', 'LOOPNE', 'LOOPNZ', 'JCXZ',
  'DAA', 'DAS', 'AAA', 'AAS', 'AAM', 'AAD', 'SAHF', 'LAHF', 'XLAT', 'XLATB',
  'MOVSB', 'MOVSW', 'LODSB', 'LODSW', 'STOSB', 'STOSW', 'CMPSB', 'CMPSW', 'SCASB', 'SCASW',
  'REP', 'REPE', 'REPZ', 'REPNE', 'REPNZ',
  'INT', 'HLT', 'NOP', 'CLC', 'STC', 'CMC', 'CLI', 'STI', 'CLD', 'STD',
]);

const DIRECTIVES = new Set([
  'ORG', 'DB', 'DW', 'DD', 'DUP', 'EQU', 'OFFSET', 'BYTE', 'WORD', 'PTR', 'SHORT',
  'PROC', 'ENDP', 'SEGMENT', 'ENDS', 'ASSUME', 'END', 'TITLE', 'PAGE', 'NAME',
  '.MODEL', '.STACK', '.DATA', '.CODE', '.EXIT', '.8086', '.186', '.286',
  'SMALL', 'TINY', 'COMPACT', 'MEDIUM', 'LARGE', '@DATA', '@CODE',
]);

const REGISTERS = new Set([
  'AX', 'BX', 'CX', 'DX', 'AL', 'AH', 'BL', 'BH', 'CL', 'CH', 'DL', 'DH',
  'CS', 'DS', 'SS', 'ES', 'IP', 'SP', 'BP', 'SI', 'DI',
]);

export const asm8086Language = StreamLanguage.define({
  token(stream) {
    if (stream.eatSpace()) return null;

    if (stream.match(';')) {
      stream.skipToEnd();
      return 'comment';
    }

    if (stream.match(/'([^']*)'/) || stream.match(/"([^"]*)"/)) {
      return 'string';
    }

    if (stream.match(/^[+-]?(0x[0-9a-fA-F_]+|[0-9][0-9a-fA-F_]*[hH]|[01_]+[bB]|[0-7_]+[oOqQ]|[0-9]+[dD]?)\b/)) {
      return 'number';
    }

    if (stream.match(/^[A-Za-z_.@?][A-Za-z0-9_@?$]*:/)) {
      return 'labelName';
    }

    if (stream.match(/^[A-Za-z_.@?][A-Za-z0-9_@?$]*/)) {
      const word = stream.current().toUpperCase();
      if (INSTRUCTIONS.has(word)) return 'keyword';
      if (DIRECTIVES.has(word)) return 'meta';
      if (REGISTERS.has(word)) return 'variableName';
      return 'name';
    }

    stream.next();
    return null;
  },
});

export const asmLightHighlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.comment, color: '#334155', fontStyle: 'italic' },
    { tag: tags.keyword, color: '#0369A1', fontWeight: '700' },
    { tag: tags.meta, color: '#6D28D9', fontWeight: '700' },
    { tag: tags.variableName, color: '#0F766E', fontWeight: '700' },
    { tag: tags.number, color: '#92400E', fontWeight: '600' },
    { tag: tags.string, color: '#166534', fontWeight: '500' },
    { tag: tags.labelName, color: '#9D174D', fontWeight: '700' },
    { tag: tags.name, color: '#000000' },
  ]),
);

// ── Line Decorations: Active Execution Line (CS:IP) & Error Lines ────────────
export const setDebugHighlightEffect = StateEffect.define<{
  activeLine: number | null;
  errorLines: number[];
}>();

const activeLineDeco = Decoration.line({ class: 'cm-active-ip-line' });
const errorLineDeco = Decoration.line({ class: 'cm-error-asm-line' });

export const debugHighlightField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setDebugHighlightEffect)) {
        const builder: Array<ReturnType<Decoration['range']>> = [];
        const doc = tr.state.doc;
        const seen = new Set<number>();

        if (effect.value.activeLine && effect.value.activeLine >= 1 && effect.value.activeLine <= doc.lines) {
          const line = doc.line(effect.value.activeLine);
          builder.push(activeLineDeco.range(line.from));
          seen.add(effect.value.activeLine);
        }

        for (const errLine of effect.value.errorLines) {
          if (errLine >= 1 && errLine <= doc.lines && !seen.has(errLine)) {
            const line = doc.line(errLine);
            builder.push(errorLineDeco.range(line.from));
            seen.add(errLine);
          }
        }

        builder.sort((a, b) => a.from - b.from);
        return Decoration.set(builder);
      }
    }
    return decos.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

// ── Breakpoints Gutter ───────────────────────────────────────────────────────
export const setBreakpointsEffect = StateEffect.define<number[]>();

class BreakpointMarker extends GutterMarker {
  toDOM(): Node {
    const span = document.createElement('span');
    span.className = 'cm-bp-dot';
    span.title = 'Breakpoint (clic para quitar)';
    return span;
  }
}

const bpMarker = new BreakpointMarker();

const breakpointStateField = StateField.define<RangeSet<GutterMarker>>({
  create() {
    return RangeSet.empty;
  },
  update(set, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setBreakpointsEffect)) {
        const ranges: Array<ReturnType<GutterMarker['range']>> = [];
        for (const lineNum of effect.value) {
          if (lineNum >= 1 && lineNum <= tr.state.doc.lines) {
            const line = tr.state.doc.line(lineNum);
            ranges.push(bpMarker.range(line.from));
          }
        }
        ranges.sort((a, b) => a.from - b.from);
        return RangeSet.of(ranges);
      }
    }
    return set.map(tr.changes);
  },
});

export function createBreakpointExtension(onToggleLine: (lineNumber: number) => void): Extension {
  return [
    breakpointStateField,
    gutter({
      class: 'cm-bp-gutter',
      markers: (v) => v.state.field(breakpointStateField),
      initialSpacer: () => bpMarker,
      domEventHandlers: {
        mousedown(view, line) {
          const lineNumber = view.state.doc.lineAt(line.from).number;
          onToggleLine(lineNumber);
          return true;
        },
      },
    }),
  ];
}

export const asmEditorBaseTheme = EditorView.baseTheme({
  '&': {
    fontSize: '15px',
    fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
    height: '100%',
    backgroundColor: '#FFFFFF',
    color: '#000000',
  },
  '.cm-content': {
    color: '#000000',
    caretColor: '#0284C7',
  },
  '.cm-scroller': {
    fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
    lineHeight: '1.65',
  },
  '.cm-gutters': {
    borderRight: '1px solid #CBD5E1',
    backgroundColor: '#F8FAFC',
    color: '#0F172A',
  },
  '.cm-bp-gutter': {
    width: '18px',
    cursor: 'pointer',
  },
  '.cm-bp-dot': {
    display: 'inline-block',
    width: '9px',
    height: '9px',
    borderRadius: '9999px',
    backgroundColor: '#DC2626',
    boxShadow: '0 0 0 2px rgba(220, 38, 38, 0.2)',
    marginLeft: '4px',
  },
  '.cm-active-ip-line': {
    backgroundColor: 'rgba(56, 189, 248, 0.25) !important',
    borderLeft: '4px solid #0284C7',
  },
  '.cm-error-asm-line': {
    backgroundColor: 'rgba(239, 68, 68, 0.12) !important',
    textDecoration: 'underline wavy #DC2626',
    textUnderlineOffset: '3px',
  },
});
