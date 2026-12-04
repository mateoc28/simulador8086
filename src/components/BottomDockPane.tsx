import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Eraser,
  Keyboard,
  Layers,
  Search,
  Send,
  Terminal,
} from 'lucide-react';
import { AsmDiagnostic, Memory, PendingInputState } from '../core';
import { BottomTabId, SimulatorState } from '../ide/types';

interface BottomDockPaneProps {
  activeTab: BottomTabId;
  onSelectTab: (tab: BottomTabId) => void;
  simState: SimulatorState;
  consoleOutput: string;
  pendingInput: PendingInputState | null;
  onSubmitInputChar: (ch: string) => void;
  onSubmitInputLine: (line: string) => void;
  onClearConsole: () => void;
  memory: Memory;
  memoryVersion: number;
  cs: number;
  ip: number;
  ds: number;
  es: number;
  ss: number;
  sp: number;
  diagnostics: readonly AsmDiagnostic[];
  onJumpToLine: (lineNumber: number) => void;
}

function parseHex16(str: string): number | null {
  const cleaned = str.trim().replace(/^0x/i, '').replace(/h$/i, '');
  if (!/^[0-9a-fA-F]+$/.test(cleaned)) return null;
  return Number.parseInt(cleaned, 16) & 0xffff;
}

function hex16(val: number): string {
  return (val & 0xffff).toString(16).toUpperCase().padStart(4, '0');
}

function hex8(val: number): string {
  return (val & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

export const BottomDockPane: React.FC<BottomDockPaneProps> = ({
  activeTab,
  onSelectTab,
  simState,
  consoleOutput,
  pendingInput,
  onSubmitInputChar,
  onSubmitInputLine,
  onClearConsole,
  memory,
  memoryVersion,
  cs,
  ip,
  ds,
  es,
  ss,
  sp,
  diagnostics,
  onJumpToLine,
}) => {
  const [lineInput, setLineInput] = useState('');
  const [memQuery, setMemQuery] = useState('0700:0100');
  const [viewSeg, setViewSeg] = useState(0x0700);
  const [viewOff, setViewOff] = useState(0x0100);
  const [memError, setMemError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (pendingInput && activeTab === 'console') {
      inputRef.current?.focus();
    }
  }, [pendingInput, activeTab]);

  const handleMemSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = memQuery.trim();
    if (q.includes(':')) {
      const [sStr, oStr] = q.split(':');
      const sVal = parseHex16(sStr);
      const oVal = parseHex16(oStr);
      if (sVal === null || oVal === null) {
        setMemError('Formato inválido. Usa Segmento:Offset en hex (ej. 0700:0100).');
        return;
      }
      setViewSeg(sVal);
      setViewOff(oVal & 0xfff0);
      setMemError(null);
    } else {
      const oVal = parseHex16(q);
      if (oVal === null) {
        setMemError('Offset inválido en hexadecimal (ej. 0100 o 0700:0100).');
        return;
      }
      setViewOff(oVal & 0xfff0);
      setMemError(null);
    }
  };

  const jumpMemoryTo = (seg: number, off: number) => {
    const aligned = off & 0xfff0;
    setViewSeg(seg & 0xffff);
    setViewOff(aligned);
    setMemQuery(`${hex16(seg)}:${hex16(aligned)}`);
    setMemError(null);
  };

  const handleConsoleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingInput) return;
    if (pendingInput.kind === 'char') {
      if (lineInput.length > 0) {
        onSubmitInputChar(lineInput[0]);
        setLineInput('');
      }
    } else {
      onSubmitInputLine(lineInput);
      setLineInput('');
    }
  };

  const errorCount = diagnostics.filter((d) => d.severity === 'ERROR').length;
  const lastWriteAddr = memory.getLastWriteAddress();
  const lastWriteLen = memory.getLastWriteLength();

  const memoryRows = React.useMemo(() => {
    const rows: Array<{
      off: number;
      phys: number;
      bytes: Array<{ val: number; isWritten: boolean }>;
      ascii: string;
    }> = [];

    for (let r = 0; r < 16; r++) {
      const rowOff = (viewOff + r * 16) & 0xffff;
      const phys = Memory.physicalAddress(viewSeg, rowOff);
      const bytes: Array<{ val: number; isWritten: boolean }> = [];
      let ascii = '';
      for (let c = 0; c < 16; c++) {
        const curOff = (rowOff + c) & 0xffff;
        const curPhys = Memory.physicalAddress(viewSeg, curOff);
        const val = memory.readByte(viewSeg, curOff);
        const isWritten =
          lastWriteAddr >= 0 && curPhys >= lastWriteAddr && curPhys < lastWriteAddr + lastWriteLen;
        bytes.push({ val, isWritten });
        ascii += val >= 32 && val <= 126 ? String.fromCharCode(val) : '.';
      }
      rows.push({ off: rowOff, phys, bytes, ascii });
    }
    return rows;
  }, [memory, memoryVersion, viewSeg, viewOff, lastWriteAddr, lastWriteLen]);

  const stackRows = React.useMemo(() => {
    const rows: Array<{ offset: number; word: number; isSp: boolean; signed: number }> = [];
    for (let delta = -4; delta <= 24; delta += 2) {
      const off = (sp + delta) & 0xffff;
      const word = memory.readWord(ss, off);
      rows.push({
        offset: off,
        word,
        isSp: delta === 0,
        signed: word >= 0x8000 ? word - 0x10000 : word,
      });
    }
    return rows;
  }, [memory, memoryVersion, ss, sp]);

  const tabBtn = (id: BottomTabId, label: string, icon: React.ReactNode, badge?: React.ReactNode) => {
    const active = activeTab === id;
    return (
      <button
        type="button"
        onClick={() => onSelectTab(id)}
        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border-b-2 transition-colors ${
          active
            ? 'border-sky-600 text-black bg-white'
            : 'border-transparent text-slate-800 hover:text-black'
        }`}
      >
        {icon}
        <span>{label}</span>
        {badge}
      </button>
    );
  };

  return (
    <section className="h-52 shrink-0 flex flex-col border-t border-slate-300 bg-white text-black">
      {/* Tab Header */}
      <div className="flex items-center justify-between px-2 bg-slate-50 border-b border-slate-300">
        <div className="flex items-center gap-1">
          {tabBtn(
            'console',
            'Consola INT 21h',
            <Terminal className="w-3.5 h-3.5 text-black" />,
            pendingInput ? (
              <span className="px-1.5 py-0.2 text-[10px] rounded-full bg-amber-200 text-black font-bold animate-pulse">
                Entrada
              </span>
            ) : null,
          )}
          {tabBtn('memory', 'Memoria RAM', <Database className="w-3.5 h-3.5 text-black" />)}
          {tabBtn('stack', 'Pila (SS:SP)', <Layers className="w-3.5 h-3.5 text-black" />)}
          {tabBtn(
            'diagnostics',
            'Diagnóstico',
            errorCount > 0 ? (
              <AlertTriangle className="w-3.5 h-3.5 text-red-700" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
            ),
            errorCount > 0 ? (
              <span className="px-1.5 py-0.2 text-[10px] rounded-full bg-red-100 text-red-900 font-bold">
                {errorCount}
              </span>
            ) : null,
          )}
        </div>

        {activeTab === 'console' && (
          <button
            type="button"
            onClick={onClearConsole}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-black rounded hover:bg-slate-200"
          >
            <Eraser className="w-3 h-3" />
            <span>Limpiar</span>
          </button>
        )}
      </div>

      {/* Tab Content */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {activeTab === 'console' && (
          <div className="h-full flex flex-col">
            <pre className="flex-1 p-3 overflow-y-auto font-mono text-xs font-medium text-black whitespace-pre-wrap leading-relaxed bg-white">
              {consoleOutput || (
                <span className="text-slate-700 italic">
                  La salida estándar de INT 21h (02h/09h) e INT 10h (0Eh) aparecerá aquí...
                </span>
              )}
            </pre>

            <form
              onSubmit={handleConsoleSubmit}
              className={`flex items-center gap-2 px-3 py-1.5 border-t ${
                pendingInput ? 'bg-sky-50 border-sky-400' : 'bg-slate-50 border-slate-300'
              }`}
            >
              <Keyboard className={`w-4 h-4 shrink-0 ${pendingInput ? 'text-sky-700' : 'text-black'}`} />
              <input
                ref={inputRef}
                type="text"
                disabled={!pendingInput}
                maxLength={pendingInput?.kind === 'char' ? 1 : pendingInput?.maxLength}
                value={lineInput}
                onChange={(e) => {
                  const v = e.target.value;
                  if (pendingInput?.kind === 'char' && v.length > 0) {
                    onSubmitInputChar(v[0]);
                    setLineInput('');
                  } else {
                    setLineInput(v);
                  }
                }}
                placeholder={
                  pendingInput
                    ? pendingInput.kind === 'char'
                      ? 'CPU esperando 1 carácter (INT 21h AH=01h): presiona una tecla...'
                      : `CPU esperando línea (INT 21h AH=0Ah, máx ${pendingInput.maxLength} chars) + Enter...`
                    : 'Entrada por teclado disponible cuando el programa invoque INT 21h AH=01h o AH=0Ah'
                }
                className="flex-1 bg-transparent text-xs font-mono font-medium text-black placeholder:text-slate-600 focus:outline-none disabled:opacity-65"
              />
              {pendingInput?.kind === 'line' && (
                <button
                  type="submit"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-semibold"
                >
                  <Send className="w-3 h-3" />
                  <span>Enviar</span>
                </button>
              )}
            </form>
          </div>
        )}

        {activeTab === 'memory' && (
          <div className="h-full flex flex-col">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-slate-50 border-b border-slate-300">
              <form onSubmit={handleMemSearch} className="flex items-center gap-1.5">
                <div className="relative flex items-center">
                  <Search className="w-3.5 h-3.5 text-black absolute left-2" />
                  <input
                    type="text"
                    value={memQuery}
                    onChange={(e) => setMemQuery(e.target.value)}
                    placeholder="0700:0100"
                    className="pl-7 pr-2 py-1 w-32 text-xs font-mono font-semibold rounded border border-slate-400 bg-white text-black focus:outline-none focus:ring-1 focus:ring-sky-500"
                  />
                </div>
                <button
                  type="submit"
                  className="px-2.5 py-1 text-xs font-semibold rounded bg-sky-600 hover:bg-sky-700 text-white"
                >
                  Ir
                </button>
                {memError && <span className="text-[11px] font-semibold text-red-700">{memError}</span>}
              </form>

              <div className="flex items-center gap-1 text-[11px] font-mono font-semibold">
                <button
                  type="button"
                  onClick={() => jumpMemoryTo(cs, ip)}
                  className="px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-sky-50 text-black"
                >
                  CS:IP
                </button>
                <button
                  type="button"
                  onClick={() => jumpMemoryTo(ds, 0)}
                  className="px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-sky-50 text-black"
                >
                  DS:0000
                </button>
                <button
                  type="button"
                  onClick={() => jumpMemoryTo(es, 0)}
                  className="px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-sky-50 text-black"
                >
                  ES:0000
                </button>
                <button
                  type="button"
                  onClick={() => jumpMemoryTo(ss, sp)}
                  className="px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-sky-50 text-black"
                >
                  SS:SP
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto px-3 py-1.5 font-mono text-[11.5px] text-black">
              <table className="w-full border-collapse">
                <thead>
                  <tr className="text-left text-[10.5px] text-black border-b border-slate-300">
                    <th className="py-1 pr-3 font-bold">Seg:Off</th>
                    <th className="py-1 pr-3 font-bold">Física</th>
                    <th className="py-1 font-bold">00 01 02 03 04 05 06 07 08 09 0A 0B 0C 0D 0E 0F</th>
                    <th className="py-1 pl-3 font-bold">ASCII</th>
                  </tr>
                </thead>
                <tbody>
                  {memoryRows.map((row) => (
                    <tr key={row.off} className="hover:bg-slate-100 border-b border-slate-200">
                      <td className="py-0.5 pr-3 text-sky-800 font-bold whitespace-nowrap">
                        {hex16(viewSeg)}:{hex16(row.off)}
                      </td>
                      <td className="py-0.5 pr-3 text-slate-800 whitespace-nowrap">
                        {row.phys.toString(16).toUpperCase().padStart(5, '0')}
                      </td>
                      <td className="py-0.5 whitespace-nowrap">
                        <div className="inline-flex gap-1">
                          {row.bytes.map((b, idx) => (
                            <span
                              key={idx}
                              className={`px-0.5 rounded-xs ${
                                b.isWritten
                                  ? 'bg-amber-300 text-black font-bold'
                                  : b.val !== 0
                                    ? 'text-black font-semibold'
                                    : 'text-slate-600'
                              }`}
                            >
                              {hex8(b.val)}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="py-0.5 pl-3 text-black whitespace-pre">{row.ascii}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === 'stack' && (
          <div className="h-full overflow-auto p-3 text-black">
            <div className="flex items-center justify-between mb-2 text-xs font-medium">
              <span>
                Puntero de pila actual:{' '}
                <strong className="font-mono text-sky-800">
                  SS:SP = {hex16(ss)}:{hex16(sp)}
                </strong>
              </span>
              <span className="text-[11px] font-semibold">Palabras de 16 bits (Little-Endian)</span>
            </div>

            <div className="border border-slate-300 rounded-lg overflow-hidden">
              <table className="w-full text-left font-mono text-xs border-collapse">
                <thead className="bg-slate-100 text-[11px] text-black border-b border-slate-300">
                  <tr>
                    <th className="px-3 py-1.5 font-bold">Dirección (SS:Offset)</th>
                    <th className="px-3 py-1.5 font-bold">Hex (16-bit)</th>
                    <th className="px-3 py-1.5 font-bold">Decimal (U / S)</th>
                    <th className="px-3 py-1.5 font-bold">Puntero</th>
                  </tr>
                </thead>
                <tbody>
                  {stackRows.map((row) => (
                    <tr
                      key={row.offset}
                      className={`border-t border-slate-200 ${
                        row.isSp ? 'bg-sky-100 text-black font-bold' : 'text-black'
                      }`}
                    >
                      <td className="px-3 py-1">
                        {hex16(ss)}:{hex16(row.offset)}
                      </td>
                      <td className="px-3 py-1">{hex16(row.word)}h</td>
                      <td className="px-3 py-1">
                        {row.word} / {row.signed}
                      </td>
                      <td className="px-3 py-1">
                        {row.isSp && (
                          <span className="px-1.5 py-0.5 rounded bg-sky-600 text-white text-[10px]">
                            ← SP (Tope)
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === 'diagnostics' && (
          <div className="h-full overflow-auto p-3 text-black">
            {diagnostics.length === 0 ? (
              <div className="flex items-center gap-2 p-3 rounded-lg bg-slate-50 border border-slate-300 text-xs font-medium text-black">
                {simState === 'EDITANDO' ? (
                  <>
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>
                      Código modificado. Haz clic en <strong>Compilar</strong> para ensamblar y verificar errores antes de ejecutar.
                    </span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span>
                      Compilación exitosa sin errores ni advertencias. Listo para ejecutar o depurar paso a paso.
                    </span>
                  </>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                {diagnostics.map((d, idx) => (
                  <button
                    key={`${d.lineNumber}-${idx}`}
                    type="button"
                    onClick={() => onJumpToLine(d.lineNumber)}
                    className="w-full text-left p-2.5 rounded-lg border border-red-300 bg-red-50 hover:bg-red-100 transition-colors"
                  >
                    <div className="flex items-start gap-2.5">
                      <span className="px-2 py-0.5 rounded bg-red-600 text-white font-mono text-[11px] font-bold shrink-0">
                        Línea {d.lineNumber}
                      </span>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="text-xs font-bold text-black">{d.message}</div>
                        {d.suggestion && (
                          <div className="text-[11px] font-medium text-red-900">
                            Sugerencia: {d.suggestion}
                          </div>
                        )}
                      </div>
                      <span className="text-[10.5px] text-red-900 font-bold shrink-0">
                        Ir a línea →
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
};
