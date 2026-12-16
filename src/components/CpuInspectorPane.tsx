import React from 'react';
import { Activity, Cpu } from 'lucide-react';
import {
  bin8,
  bin16,
  FLAG_META,
  FlagName,
  hex8,
  hex16,
  hex20,
  Memory,
  RegisterName,
  toSigned16,
} from '../core';
import { DisplayFormatPrefs } from '../ide/types';

export interface CpuSnapshot {
  registers: Record<
    'AX' | 'BX' | 'CX' | 'DX' | 'SI' | 'DI' | 'BP' | 'SP' | 'CS' | 'DS' | 'SS' | 'ES' | 'IP',
    number
  >;
  flags: Record<FlagName, boolean>;
  flagsValue: number;
  changedRegisters: Set<RegisterName>;
  readRegisters: Set<RegisterName>;
  changedFlags: Set<FlagName>;
  touchedFlags: Set<FlagName>;
  lastInstructionIp: number;
  lastInstructionText: string;
  executedInstructions: number;
  cycleTick: number;
}

interface CpuInspectorPaneProps {
  snapshot: CpuSnapshot;
  width: number;
  displayPrefs: DisplayFormatPrefs;
  onToggleDisplayPref: (key: 'hex' | 'dec' | 'bin') => void;
}

const GENERAL_REGS: Array<{ name: 'AX' | 'BX' | 'CX' | 'DX'; hi: RegisterName; lo: RegisterName }> = [
  { name: 'AX', hi: 'AH', lo: 'AL' },
  { name: 'BX', hi: 'BH', lo: 'BL' },
  { name: 'CX', hi: 'CH', lo: 'CL' },
  { name: 'DX', hi: 'DH', lo: 'DL' },
];

const SEGMENT_REGS: Array<'CS' | 'DS' | 'SS' | 'ES'> = ['CS', 'DS', 'SS', 'ES'];
const POINTER_REGS: Array<'IP' | 'SP' | 'BP' | 'SI' | 'DI'> = ['IP', 'SP', 'BP', 'SI', 'DI'];
const DISPLAY_FLAGS: FlagName[] = ['CF', 'ZF', 'SF', 'OF', 'PF', 'AF', 'IF', 'DF'];

export const CpuInspectorPane: React.FC<CpuInspectorPaneProps> = ({
  snapshot,
  width,
  displayPrefs,
  onToggleDisplayPref,
}) => {
  const getCardStyle = (reg: RegisterName) => {
    if (snapshot.changedRegisters.has(reg)) {
      return 'bg-amber-50 border-amber-400 ring-1 ring-amber-400/50 animate-reg-glow';
    }
    if (snapshot.readRegisters.has(reg)) {
      return 'bg-sky-50 border-sky-400 ring-1 ring-sky-300/60';
    }
    return 'bg-white border-slate-300';
  };

  const getValueColor = (reg: RegisterName) => {
    if (snapshot.changedRegisters.has(reg)) return 'text-amber-900';
    if (snapshot.readRegisters.has(reg)) return 'text-sky-800';
    return 'text-sky-700';
  };

  const physCsIp = Memory.physicalAddress(snapshot.registers.CS, snapshot.registers.IP);
  const physSsSp = Memory.physicalAddress(snapshot.registers.SS, snapshot.registers.SP);

  return (
    <aside
      style={{ width: `${width}px` }}
      className="shrink-0 flex flex-col bg-slate-50 border-l border-slate-300 overflow-hidden text-black"
    >
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-slate-300 bg-white shrink-0">
        <div className="flex items-center gap-1.5">
          <Cpu className="w-4 h-4 text-sky-700" />
          <span className="text-[14px] font-bold text-black">Inspector CPU 8086</span>
        </div>
        <div className="flex items-center gap-2.5 text-xs font-mono text-black font-medium">
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-xs bg-sky-100 border border-sky-500" />
            Leído
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-xs bg-amber-100 border border-amber-500" />
            Modificado
          </span>
          <span className="font-bold">Ciclos: {snapshot.executedInstructions}</span>
        </div>
      </div>

      {/* Compact Number Base Bar + CS:IP */}
      <div className="px-3 py-1.5 border-b border-slate-300 bg-white shrink-0 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-semibold text-slate-700">Datos:</span>
          <div className="inline-flex items-center gap-1">
            {(
              [
                ['hex', 'Hex'],
                ['dec', 'Dec'],
                ['bin', 'Bin'],
              ] as const
            ).map(([key, label]) => {
              const active = displayPrefs[key];
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onToggleDisplayPref(key)}
                  className={`px-2 py-0.5 rounded text-xs font-mono font-bold border transition-colors ${
                    active
                      ? 'bg-sky-600 text-white border-sky-700'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
        <span className="inline-flex items-center gap-1 font-mono font-bold text-xs text-black">
          <Activity className="w-3.5 h-3.5 text-sky-700" />
          {hex16(snapshot.registers.CS)}:{hex16(snapshot.registers.IP)}
        </span>
      </div>

      {/* Unified Compact Grid Body (fits all sections without scrolling) */}
      <div className="flex-1 min-h-0 overflow-y-auto px-2.5 py-1.5 space-y-2">
        {/* 1. General Purpose Registers 2x2 Grid */}
        <section>
          <h3 className="text-center text-xs font-bold text-black mb-1">
            Registros de Propósito General (16 / 8 bits)
          </h3>
          <div className="grid grid-cols-2 gap-1.5">
            {GENERAL_REGS.map(({ name, hi, lo }) => {
              const val = snapshot.registers[name];
              const hiVal = (val >> 8) & 0xff;
              const loVal = val & 0xff;
              const hiChanged = snapshot.changedRegisters.has(hi);
              const loChanged = snapshot.changedRegisters.has(lo);
              const hiRead = snapshot.readRegisters.has(hi);
              const loRead = snapshot.readRegisters.has(lo);

              return (
                <div
                  key={`${name}-${snapshot.cycleTick}`}
                  title={`${name}: ${hex16(val)}h | Dec: ${val} (${toSigned16(val)}) | Bin: ${bin16(val)}`}
                  className={`rounded-lg border px-2.5 py-1 transition-colors ${getCardStyle(name)}`}
                >
                  <div className="flex items-baseline justify-between gap-1">
                    <span className="font-mono text-[15px] font-bold text-black">{name}</span>
                    {displayPrefs.hex ? (
                      <span className={`font-mono text-[15.5px] font-bold ${getValueColor(name)}`}>
                        {hex16(val)}h
                      </span>
                    ) : displayPrefs.dec ? (
                      <span className={`font-mono text-[15px] font-bold ${getValueColor(name)}`}>
                        {val}
                      </span>
                    ) : null}
                  </div>

                  <div className="mt-0.5 flex flex-wrap items-center justify-between gap-1 font-mono text-[14px]">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`px-1 rounded font-semibold ${
                          hiChanged
                            ? 'bg-amber-300 font-bold text-black'
                            : hiRead
                              ? 'bg-sky-100 font-bold text-black'
                              : 'text-slate-900'
                        }`}
                      >
                        H:{displayPrefs.hex ? hex8(hiVal) : displayPrefs.dec ? hiVal : bin8(hiVal)}
                      </span>
                      <span
                        className={`px-1 rounded font-semibold ${
                          loChanged
                            ? 'bg-amber-300 font-bold text-black'
                            : loRead
                              ? 'bg-sky-100 font-bold text-black'
                              : 'text-slate-900'
                        }`}
                      >
                        L:{displayPrefs.hex ? hex8(loVal) : displayPrefs.dec ? loVal : bin8(loVal)}
                      </span>
                    </div>

                    {displayPrefs.dec && (
                      <span className="text-xs text-slate-700 font-medium">
                        ({val} / {toSigned16(val)})
                      </span>
                    )}
                  </div>

                  {displayPrefs.bin && (
                    <div className="mt-0.5 font-mono text-[11.5px] text-slate-700 tracking-tight">
                      {bin16(val)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* 2. Segments 4-column Grid */}
        <section>
          <h3 className="text-center text-xs font-bold text-black mb-1">Segmentos (16 bits)</h3>
          <div className="grid grid-cols-4 gap-1.5">
            {SEGMENT_REGS.map((seg) => {
              const val = snapshot.registers[seg];
              return (
                <div
                  key={`${seg}-${snapshot.cycleTick}`}
                  title={`${seg}: ${hex16(val)}h | Dec: ${val} | Bin: ${bin16(val)}`}
                  className={`rounded-lg border px-2 py-1 text-center transition-colors ${getCardStyle(seg)}`}
                >
                  <div className="font-mono text-[13px] font-bold text-black">{seg}</div>
                  {displayPrefs.hex && (
                    <div className={`font-mono text-[14.5px] font-bold ${getValueColor(seg)}`}>
                      {hex16(val)}
                    </div>
                  )}
                  {displayPrefs.dec && (
                    <div className="font-mono text-[12px] text-slate-700">{val}</div>
                  )}
                  {displayPrefs.bin && (
                    <div className="font-mono text-[10px] text-slate-600 leading-tight mt-0.5 break-all">
                      {bin16(val)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* 3. Pointers & Indices 5-column Grid + Physical Addresses */}
        <section>
          <h3 className="text-center text-xs font-bold text-black mb-1">Punteros e Índices</h3>
          <div className="grid grid-cols-5 gap-1.5">
            {POINTER_REGS.map((reg) => {
              const val = snapshot.registers[reg];
              return (
                <div
                  key={`${reg}-${snapshot.cycleTick}`}
                  title={`${reg}: ${hex16(val)}h | Dec: ${val} | Bin: ${bin16(val)}`}
                  className={`rounded-lg border px-1.5 py-1 text-center transition-colors ${getCardStyle(reg)}`}
                >
                  <div className="font-mono text-[13px] font-bold text-black">{reg}</div>
                  {displayPrefs.hex && (
                    <div className={`font-mono text-[14.5px] font-bold ${getValueColor(reg)}`}>
                      {hex16(val)}
                    </div>
                  )}
                  {displayPrefs.dec && (
                    <div className="font-mono text-[12px] text-slate-700">{val}</div>
                  )}
                  {displayPrefs.bin && (
                    <div className="font-mono text-[10px] text-slate-600 leading-tight mt-0.5 break-all">
                      {bin16(val)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="mt-1.5 px-2.5 py-1 rounded-lg bg-white border border-slate-300 font-mono text-xs text-black flex items-center justify-between gap-2 flex-wrap">
            <span>
              CS:IP = <strong>{hex20(physCsIp)}h</strong>
            </span>
            <span>
              SS:SP = <strong>{hex20(physSsSp)}h</strong>
            </span>
          </div>
        </section>

        {/* 4. Flags 4x2 Grid */}
        <section>
          <div className="flex items-center justify-between mb-1">
            <h3 className="text-xs font-bold text-black">Banderas (FLAGS)</h3>
            <div className="flex items-center gap-2 font-mono text-xs font-bold text-black">
              <span
                title={FLAG_META.TF.description}
                className={`px-1.5 py-0.5 rounded border text-[11px] ${
                  snapshot.flags.TF
                    ? 'bg-sky-100 border-sky-400 text-sky-900'
                    : 'bg-white border-slate-300 text-slate-600'
                }`}
              >
                TF:{snapshot.flags.TF ? '1' : '0'}
              </span>
              <span>
                FLAGS ={' '}
                {displayPrefs.hex
                  ? `${hex16(snapshot.flagsValue)}h`
                  : displayPrefs.dec
                    ? snapshot.flagsValue
                    : bin16(snapshot.flagsValue)}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-4 gap-1.5">
            {DISPLAY_FLAGS.map((flag) => {
              const active = snapshot.flags[flag];
              const changed = snapshot.changedFlags.has(flag);
              const touched = snapshot.touchedFlags.has(flag);
              const meta = FLAG_META[flag];

              return (
                <div
                  key={`${flag}-${snapshot.cycleTick}`}
                  title={`${flag} (bit ${meta.bitIndex}): ${meta.description}`}
                  className={`rounded-lg border px-2 py-1 text-center transition-colors ${
                    changed
                      ? 'bg-amber-50 border-amber-400 ring-1 ring-amber-400/60 animate-reg-glow'
                      : touched || active
                        ? 'bg-sky-50/70 border-sky-400'
                        : 'bg-white border-slate-300'
                  }`}
                >
                  <div className="font-mono text-[13px] font-bold text-black">{flag}</div>
                  <div
                    className={`font-mono text-[14.5px] font-bold ${
                      changed ? 'text-amber-900' : active ? 'text-sky-700' : 'text-slate-800'
                    }`}
                  >
                    {active ? '1' : '0'}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </aside>
  );
};
