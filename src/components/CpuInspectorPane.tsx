import React from 'react';
import { Activity, Cpu } from 'lucide-react';
import { FLAG_META, FlagName, Memory, RegisterName } from '../core';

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
}

function hex16(val: number): string {
  return (val & 0xffff).toString(16).toUpperCase().padStart(4, '0');
}

function hex8(val: number): string {
  return (val & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

function hex20(val: number): string {
  return (val & 0xfffff).toString(16).toUpperCase().padStart(5, '0');
}

function signed16(val: number): number {
  const u = val & 0xffff;
  return u >= 0x8000 ? u - 0x10000 : u;
}

function bin16(val: number): string {
  const s = (val & 0xffff).toString(2).padStart(16, '0');
  return `${s.slice(0, 4)} ${s.slice(4, 8)} ${s.slice(8, 12)} ${s.slice(12, 16)}`;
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

export const CpuInspectorPane: React.FC<CpuInspectorPaneProps> = ({ snapshot }) => {
  const getBoxHighlight = (reg: RegisterName) => {
    if (snapshot.changedRegisters.has(reg)) {
      return 'border-amber-500 bg-amber-100/80 ring-1 ring-amber-400 animate-reg-glow';
    }
    if (snapshot.readRegisters.has(reg)) {
      return 'border-sky-500 bg-sky-100/80 ring-1 ring-sky-400';
    }
    return 'border-slate-300 bg-white';
  };

  const physCsIp = Memory.physicalAddress(snapshot.registers.CS, snapshot.registers.IP);
  const physSsSp = Memory.physicalAddress(snapshot.registers.SS, snapshot.registers.SP);

  return (
    <aside className="w-[410px] xl:w-[440px] shrink-0 flex flex-col bg-slate-50 border-l border-slate-300 overflow-y-auto text-black">
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-slate-300 bg-white">
        <div className="flex items-center gap-1.5">
          <Cpu className="w-4 h-4 text-sky-700" />
          <span className="text-xs font-bold text-black">Inspector CPU 8086</span>
        </div>
        <div className="flex items-center gap-3 text-[11px] font-mono text-black font-medium">
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-xs bg-sky-200 border border-sky-500" />
            Leído
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-xs bg-amber-200 border border-amber-500" />
            Modificado
          </span>
          <span className="font-bold">Ciclos: {snapshot.executedInstructions}</span>
        </div>
      </div>

      {/* Last Instruction */}
      <div className="px-3 py-1.5 border-b border-slate-300 bg-white">
        <div className="flex items-center justify-between text-[11px] text-black font-medium mb-0.5">
          <span className="inline-flex items-center gap-1 font-bold">
            <Activity className="w-3 h-3 text-sky-700" />
            Última instrucción
          </span>
          <span className="font-mono font-bold">
            CS:IP = {hex16(snapshot.registers.CS)}:{hex16(snapshot.registers.IP)}
          </span>
        </div>
        <div className="px-2 py-1 rounded bg-slate-100 border border-slate-300 font-mono text-xs font-semibold text-black truncate">
          {snapshot.lastInstructionText || 'Listo para ejecutar'}
        </div>
      </div>

      {/* Main Compact View: Registers + Segments + Pointers + Flags ALL AT ONCE */}
      <div className="p-2.5 space-y-2.5">
        {/* 1. General Purpose Registers (2x2) */}
        <div>
          <div className="text-[11px] font-bold text-black text-center mb-1">
            Registros de Propósito General (16 / 8 bits)
          </div>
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
                  title={`${name}: ${hex16(val)}h | Sin signo: ${val} | Con signo: ${signed16(val)} | Bin: ${bin16(val)}`}
                  className={`px-2 py-1.5 rounded-md border transition-all duration-200 ${getBoxHighlight(name)}`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs font-bold text-black">{name}</span>
                    <span className="font-mono text-xs font-bold text-sky-800">{hex16(val)}h</span>
                  </div>
                  <div className="flex items-center justify-between mt-0.5 font-mono text-[10.5px] text-black">
                    <span className="inline-flex items-center gap-1">
                      <span
                        className={`px-1 rounded ${
                          hiChanged
                            ? 'bg-amber-300 font-bold'
                            : hiRead
                              ? 'bg-sky-200 font-semibold'
                              : ''
                        }`}
                      >
                        H:{hex8(hiVal)}
                      </span>
                      <span
                        className={`px-1 rounded ${
                          loChanged
                            ? 'bg-amber-300 font-bold'
                            : loRead
                              ? 'bg-sky-200 font-semibold'
                              : ''
                        }`}
                      >
                        L:{hex8(loVal)}
                      </span>
                    </span>
                    <span className="font-medium">
                      ({val} / {signed16(val)})
                    </span>
                  </div>
                  <div className="mt-0.5 font-mono text-[9.5px] text-black tracking-tight truncate">
                    {bin16(val)}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* 2. Segment Registers (4 columns) */}
        <div>
          <div className="text-[11px] font-bold text-black text-center mb-1">
            Segmentos (16 bits)
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {SEGMENT_REGS.map((reg) => {
              const val = snapshot.registers[reg];
              return (
                <div
                  key={`${reg}-${snapshot.cycleTick}`}
                  title={`${reg}: ${hex16(val)}h | Dec: ${val} | Bin: ${bin16(val)}`}
                  className={`px-1.5 py-1 rounded-md border text-center transition-all duration-200 ${getBoxHighlight(reg)}`}
                >
                  <div className="font-mono text-[11px] font-bold text-black">{reg}</div>
                  <div className="font-mono text-xs font-bold text-sky-800">{hex16(val)}</div>
                </div>
              );
            })}
          </div>
        </div>

        {/* 3. Pointers & Indices (5 columns) */}
        <div>
          <div className="text-[11px] font-bold text-black text-center mb-1">
            Punteros e Índices
          </div>
          <div className="grid grid-cols-5 gap-1">
            {POINTER_REGS.map((reg) => {
              const val = snapshot.registers[reg];
              return (
                <div
                  key={`${reg}-${snapshot.cycleTick}`}
                  title={`${reg}: ${hex16(val)}h | U: ${val} | S: ${signed16(val)} | Bin: ${bin16(val)}`}
                  className={`px-1 py-1 rounded-md border text-center transition-all duration-200 ${getBoxHighlight(reg)}`}
                >
                  <div className="font-mono text-[11px] font-bold text-black">{reg}</div>
                  <div className="font-mono text-[11.5px] font-bold text-sky-800">{hex16(val)}</div>
                  <div className="font-mono text-[9.5px] text-black truncate">{val}</div>
                </div>
              );
            })}
          </div>

          {/* Physical Address Summary */}
          <div className="mt-1.5 px-2 py-1 rounded bg-white border border-slate-300 font-mono text-[10.5px] text-black leading-snug">
            <div>
              Física CS:IP = {hex16(snapshot.registers.CS)}*16 + {hex16(snapshot.registers.IP)} ={' '}
              <strong>{hex20(physCsIp)}h</strong>
            </div>
            <div>
              Física SS:SP = {hex16(snapshot.registers.SS)}*16 + {hex16(snapshot.registers.SP)} ={' '}
              <strong>{hex20(physSsSp)}h</strong>
            </div>
          </div>
        </div>

        {/* 4. Flags (4x2 Grid) */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <span className="text-[11px] font-bold text-black">Banderas (FLAGS)</span>
            <span className="font-mono text-[11px] font-bold text-black">
              FLAGS = {hex16(snapshot.flagsValue)}h
            </span>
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
                  title={`${meta.description} (bit ${meta.bitIndex})`}
                  className={`py-1 px-1.5 rounded-md border text-center font-mono transition-all duration-200 ${
                    changed
                      ? 'border-amber-500 bg-amber-100 ring-1 ring-amber-400 animate-reg-glow'
                      : touched
                        ? 'border-sky-500 bg-sky-100 ring-1 ring-sky-400'
                        : active
                          ? 'border-sky-400 bg-sky-50'
                          : 'border-slate-300 bg-white'
                  }`}
                >
                  <div className="text-[11px] font-bold text-black">{flag}</div>
                  <div
                    className={`text-xs font-bold ${
                      active ? 'text-sky-800' : 'text-black'
                    }`}
                  >
                    {active ? '1' : '0'}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </aside>
  );
};
