import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Database,
  Layers,
  Monitor,
  Search,
} from 'lucide-react';
import {
  AssembledProgram,
  AsmDiagnostic,
  bin16,
  cp437GridChar,
  formatByteAsciiLabel,
  hex8,
  hex16,
  hex20,
  Memory,
  parseHex16,
  toSigned16,
  UnhandledPortPolicy,
  VirtualDevicesController,
} from '../core';
import { BottomTabId, DisplayFormatPrefs, SimulatorState } from '../ide/types';

interface BottomDockPaneProps {
  height: number;
  activeTab: BottomTabId;
  onSelectTab: (tab: BottomTabId) => void;
  simState: SimulatorState;
  displayPrefs: DisplayFormatPrefs;
  onToggleDisplayPref: (key: 'hex' | 'dec' | 'bin' | 'ascii') => void;
  userInterfaceOpen: boolean;
  onToggleUserInterface: () => void;
  hasPendingInput: boolean;
  devices: VirtualDevicesController;
  deviceVersion: number;
  onDeviceMutated?: () => void;
  memory: Memory;
  memoryVersion: number;
  assembledProgram: AssembledProgram | null;
  cs: number;
  ip: number;
  ds: number;
  dx: number;
  si: number;
  es: number;
  di: number;
  ss: number;
  sp: number;
  bp: number;
  diagnostics: readonly AsmDiagnostic[];
  onJumpToLine: (lineNumber: number) => void;
}

const MEM_PAGE_BYTES = 48;

export const BottomDockPane: React.FC<BottomDockPaneProps> = ({
  height,
  activeTab,
  onSelectTab,
  simState,
  displayPrefs,
  onToggleDisplayPref,
  userInterfaceOpen,
  onToggleUserInterface,
  hasPendingInput,
  devices,
  deviceVersion,
  onDeviceMutated,
  memory,
  memoryVersion,
  assembledProgram,
  cs,
  ip,
  ds,
  dx,
  si,
  es,
  di,
  ss,
  sp,
  bp,
  diagnostics,
  onJumpToLine,
}) => {
  const [memQuery, setMemQuery] = useState('0700:0100');
  const [viewSeg, setViewSeg] = useState(0x0700);
  const [viewOff, setViewOff] = useState(0x0100);
  const [selectedMemOff, setSelectedMemOff] = useState<number>(0x0100);
  const [memError, setMemError] = useState<string | null>(null);
  const [autoFollowMem, setAutoFollowMem] = useState(true);
  const [memBase, setMemBase] = useState<'hex' | 'dec'>('hex');
  const [memShowAscii, setMemShowAscii] = useState(true);
  const [ioDirFilter, setIoDirFilter] = useState<'ALL' | 'IN' | 'OUT'>('ALL');

  const [stackAnchor, setStackAnchor] = useState<'SP' | 'BP'>('SP');
  const [autoFollowStack, setAutoFollowStack] = useState(true);
  const [stackManualBase, setStackManualBase] = useState<number>(sp & 0xffff);

  const prevAssembledRef = useRef<AssembledProgram | null>(null);
  const prevMemVersionRef = useRef<number>(memoryVersion);

  // Auto-redireccionar Memoria RAM hacia cambios de datos o ejecución real (evitando saltar al stub PSP 0000h..00FFh tras RET)
  useEffect(() => {
    const progChanged = assembledProgram !== prevAssembledRef.current;
    const memChanged = memoryVersion !== prevMemVersionRef.current;
    prevAssembledRef.current = assembledProgram;
    prevMemVersionRef.current = memoryVersion;

    const programBaseOff = (assembledProgram?.orgOffset ?? 0x0100) & 0xffff;

    if (progChanged && assembledProgram && assembledProgram.success) {
      const initSeg = assembledProgram.codeSegment & 0xffff;
      const initOff = assembledProgram.initialIp & 0xffff;
      setViewSeg(initSeg);
      setViewOff(initOff);
      setSelectedMemOff(initOff);
      setMemQuery(`${hex16(initSeg)}:${hex16(initOff)}`);
      setMemError(null);
      setAutoFollowMem(true);
      setAutoFollowStack(true);
      return;
    }

    if (!memChanged || !autoFollowMem) return;

    const wAddr = memory.getLastWriteAddress();
    const wSeg = memory.getLastWriteSegment();
    const wOff = memory.getLastWriteOffset();
    const wLen = memory.getLastWriteLength();
    const physSpNow = Memory.physicalAddress(ss, sp);

    // 1. Si el programa modificó memoria RAM de datos/variables (fuera del tope de la pila)
    if (wAddr >= 0 && wAddr !== physSpNow && wSeg >= 0 && wOff >= 0) {
      const targetSeg = wSeg & 0xffff;
      const targetOff = wOff & 0xffff;
      const endOff = (targetOff + Math.max(0, wLen - 1)) & 0xffff;
      const viewEnd = viewOff + MEM_PAGE_BYTES;
      const inCurrentWindow =
        targetSeg === (viewSeg & 0xffff) &&
        targetOff >= viewOff &&
        endOff < viewEnd;

      if (!inCurrentWindow) {
        const nextOff =
          targetOff >= programBaseOff && targetOff < programBaseOff + MEM_PAGE_BYTES
            ? programBaseOff
            : targetOff & ~0xf;
        setViewSeg(targetSeg);
        setViewOff(nextOff);
        setMemQuery(`${hex16(targetSeg)}:${hex16(nextOff)}`);
      }
      setSelectedMemOff(targetOff);
      setMemError(null);
      return;
    }

    // 2. Compilado o reiniciado: anclar al inicio del programa (ej. 0700:0100)
    if (simState === 'COMPILADO_OK' && assembledProgram && wAddr < 0) {
      const initSeg = cs & 0xffff;
      const initOff = ip & 0xffff;
      setViewSeg(initSeg);
      setViewOff(initOff);
      setSelectedMemOff(initOff);
      setMemQuery(`${hex16(initSeg)}:${hex16(initOff)}`);
      return;
    }

    // 3. Durante ejecución o pausa: seguir CS:IP sólo dentro del área del programa (no saltar al PSP 0000h..0002h en RET)
    if (simState !== 'EDITANDO' && simState !== 'ERROR_COMPILACION') {
      const curCs = cs & 0xffff;
      const curIp = ip & 0xffff;

      if (curIp < programBaseOff) {
        if (simState === 'TERMINADO' && (viewSeg & 0xffff) === curCs && viewOff < programBaseOff) {
          setViewOff(programBaseOff);
          setSelectedMemOff(programBaseOff);
          setMemQuery(`${hex16(curCs)}:${hex16(programBaseOff)}`);
        }
        return;
      }

      if ((viewSeg & 0xffff) === curCs) {
        const outsideIp = curIp < viewOff || curIp >= viewOff + MEM_PAGE_BYTES;
        if (outsideIp) {
          const nextOff =
            curIp >= programBaseOff && curIp < programBaseOff + MEM_PAGE_BYTES
              ? programBaseOff
              : curIp & ~0xf;
          setViewOff(nextOff);
          setMemQuery(`${hex16(curCs)}:${hex16(nextOff)}`);
        }
        setSelectedMemOff(curIp);
      }
    }
  }, [
    assembledProgram,
    autoFollowMem,
    cs,
    ip,
    memory,
    memoryVersion,
    simState,
    sp,
    ss,
    viewOff,
    viewSeg,
  ]);

  const handleMemSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = memQuery.trim();
    if (!q) return;

    if (assembledProgram) {
      const symAddr = assembledProgram.symbolTable[q.toUpperCase()];
      if (symAddr !== undefined) {
        const targetSeg = assembledProgram.programType === 'COM' ? cs : ds;
        setAutoFollowMem(false);
        setViewSeg(targetSeg);
        setViewOff(symAddr & 0xffff);
        setSelectedMemOff(symAddr & 0xffff);
        setMemError(null);
        return;
      }
    }

    if (q.includes(':')) {
      const [sStr, oStr] = q.split(':');
      const sVal = parseHex16(sStr);
      const oVal = parseHex16(oStr);
      if (sVal === null || oVal === null) {
        setMemError('Formato inválido. Usa Seg:Off (ej. 0700:0100) o etiqueta.');
        return;
      }
      setAutoFollowMem(false);
      setViewSeg(sVal);
      setViewOff(oVal);
      setSelectedMemOff(oVal);
      setMemError(null);
    } else {
      const oVal = parseHex16(q);
      if (oVal === null) {
        setMemError('Dirección o etiqueta inválida (ej. 0100, 0700:0100 o msg).');
        return;
      }
      setAutoFollowMem(false);
      setViewOff(oVal);
      setSelectedMemOff(oVal);
      setMemError(null);
    }
  };

  const jumpMemoryTo = (seg: number, off: number, keepAutoFollow = false) => {
    const s = seg & 0xffff;
    const o = off & 0xffff;
    setAutoFollowMem(keepAutoFollow);
    setViewSeg(s);
    setViewOff(o);
    setSelectedMemOff(o);
    setMemQuery(`${hex16(s)}:${hex16(o)}`);
    setMemError(null);
  };

  const stepSelectedMemoryCell = (delta: number) => {
    const nextSel = (selectedMemOff + delta) & 0xffff;
    setAutoFollowMem(false);
    setSelectedMemOff(nextSel);
    const viewEnd = (viewOff + MEM_PAGE_BYTES) & 0xffff;
    const insideWindow =
      viewOff < viewEnd
        ? nextSel >= viewOff && nextSel < viewEnd
        : nextSel >= viewOff || nextSel < viewEnd;
    if (!insideWindow) {
      const stepRow = delta >= 0 ? (viewOff + (Math.abs(delta) >= MEM_PAGE_BYTES ? MEM_PAGE_BYTES : 16)) & 0xffff : (viewOff - (Math.abs(delta) >= MEM_PAGE_BYTES ? MEM_PAGE_BYTES : 16)) & 0xffff;
      setViewOff(stepRow);
      setMemQuery(`${hex16(viewSeg)}:${hex16(stepRow)}`);
    }
  };

  const handleMemoryGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      stepSelectedMemoryCell(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      stepSelectedMemoryCell(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      stepSelectedMemoryCell(-16);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      stepSelectedMemoryCell(16);
    } else if (e.key === 'PageUp') {
      e.preventDefault();
      stepSelectedMemoryCell(-MEM_PAGE_BYTES);
    } else if (e.key === 'PageDown') {
      e.preventDefault();
      stepSelectedMemoryCell(MEM_PAGE_BYTES);
    }
  };


  const compilationErrors = diagnostics.filter(
    (d) => (d.category ?? (d.severity === 'ERROR' ? 'COMPILATION' : 'LOGIC')) === 'COMPILATION',
  );
  const logicErrors = diagnostics.filter(
    (d) => (d.category ?? (d.severity === 'ERROR' ? 'COMPILATION' : 'LOGIC')) === 'LOGIC',
  );
  const lastWriteAddr = memory.getLastWriteAddress();
  const lastWriteLen = memory.getLastWriteLength();

  // Mapa de etiquetas por dirección física para la vista de memoria
  const labelsByPhys = useMemo(() => {
    const map = new Map<number, string[]>();
    if (!assembledProgram) return map;
    for (const [name, offset] of Object.entries(assembledProgram.symbolTable)) {
      if (name === '@DATA' || name === '@CODE' || name === '$') continue;
      const seg =
        assembledProgram.programType === 'EXE' && offset < 0x1000 && assembledProgram.dataCode.length > 0
          ? assembledProgram.dataSegment
          : assembledProgram.codeSegment;
      const phys = Memory.physicalAddress(seg, offset);
      const list = map.get(phys) ?? [];
      list.push(name);
      map.set(phys, list);
      if (assembledProgram.programType === 'EXE') {
        const physData = Memory.physicalAddress(assembledProgram.dataSegment, offset);
        if (physData !== phys) {
          const dList = map.get(physData) ?? [];
          dList.push(name);
          map.set(physData, dList);
        }
      }
    }
    return map;
  }, [assembledProgram]);

  const physCsIp = Memory.physicalAddress(cs, ip);
  const physDsDx = Memory.physicalAddress(ds, dx);
  const physDsSi = Memory.physicalAddress(ds, si);
  const physEsDi = Memory.physicalAddress(es, di);
  const physSsSp = Memory.physicalAddress(ss, sp);

  // Vista compacta de memoria de 48 bytes en 3 filas de 16 bytes
  const memoryByteRows = useMemo(() => {
    const rows: Array<{
      off: number;
      phys: number;
      val: number;
      isWritten: boolean;
      wasModified: boolean;
      prevVal: number | null;
      labels: string[];
      pointers: string[];
    }> = [];

    for (let i = 0; i < MEM_PAGE_BYTES; i++) {
      const curOff = (viewOff + i) & 0xffff;
      const phys = Memory.physicalAddress(viewSeg, curOff);
      const val = memory.readByte(viewSeg, curOff);
      const isWritten =
        lastWriteAddr >= 0 && phys >= lastWriteAddr && phys < lastWriteAddr + lastWriteLen;
      const modRecord = memory.getProgramWriteAt(phys);
      const labels = labelsByPhys.get(phys) ?? [];
      const pointers: string[] = [];
      if (phys === physCsIp) pointers.push('CS:IP');
      if (phys === physDsDx) pointers.push('DS:DX');
      if (phys === physDsSi) pointers.push('DS:SI');
      if (phys === physEsDi) pointers.push('ES:DI');
      if (phys === physSsSp) pointers.push('SS:SP');

      rows.push({
        off: curOff,
        phys,
        val,
        isWritten,
        wasModified: Boolean(modRecord),
        prevVal: modRecord ? modRecord.prev : null,
        labels,
        pointers,
      });
    }
    return rows;
  }, [
    memory,
    memoryVersion,
    viewSeg,
    viewOff,
    lastWriteAddr,
    lastWriteLen,
    labelsByPhys,
    physCsIp,
    physDsDx,
    physDsSi,
    physEsDi,
    physSsSp,
  ]);

  const programSymbols = useMemo(() => {
    if (!assembledProgram) return [] as Array<{ name: string; seg: number; off: number }>;
    const list: Array<{ name: string; seg: number; off: number }> = [];
    for (const [name, offset] of Object.entries(assembledProgram.symbolTable)) {
      if (name === '@DATA' || name === '@CODE' || name === '$') continue;
      const seg =
        assembledProgram.programType === 'EXE' && offset < 0x1000 && assembledProgram.dataCode.length > 0
          ? assembledProgram.dataSegment
          : assembledProgram.codeSegment;
      list.push({ name, seg, off: offset & 0xffff });
    }
    return list;
  }, [assembledProgram]);

  const memoryBlockRows = useMemo(() => {
    const chunks: Array<{
      baseOff: number;
      cells: typeof memoryByteRows;
    }> = [];
    for (let i = 0; i < memoryByteRows.length; i += 16) {
      const slice = memoryByteRows.slice(i, i + 16);
      if (slice.length > 0) {
        chunks.push({ baseOff: slice[0].off, cells: slice });
      }
    }
    return chunks;
  }, [memoryByteRows]);

  const stackCenter = autoFollowStack ? (stackAnchor === 'BP' ? bp : sp) : stackManualBase;
  const stackRows = useMemo(() => {
    const rows: Array<{
      offset: number;
      word: number;
      isSp: boolean;
      isBp: boolean;
      isWritten: boolean;
      signed: number;
    }> = [];
    for (let delta = -8; delta <= 28; delta += 2) {
      const off = (stackCenter + delta) & 0xffff;
      const word = memory.readWord(ss, off);
      const phys = Memory.physicalAddress(ss, off);
      const isWritten =
        lastWriteAddr >= 0 && phys >= lastWriteAddr && phys < lastWriteAddr + lastWriteLen;
      rows.push({
        offset: off,
        word,
        isSp: off === (sp & 0xffff),
        isBp: off === (bp & 0xffff),
        isWritten,
        signed: toSigned16(word),
      });
    }
    return rows;
  }, [memory, memoryVersion, ss, sp, bp, stackCenter, lastWriteAddr, lastWriteLen]);

  const tabBtn = (id: BottomTabId, label: string, icon: React.ReactNode, badge?: React.ReactNode) => {
    const active = activeTab === id;
    return (
      <button
        type="button"
        onClick={() => onSelectTab(id)}
        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-semibold border-b-2 transition-colors ${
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
    <section
      style={{ height: `${height}px` }}
      className="shrink-0 flex flex-col border-t border-slate-300 bg-white text-black overflow-hidden"
    >
      {/* Tab Header */}
      <div className="flex items-center justify-between px-2 bg-slate-50 border-b border-slate-300 shrink-0 overflow-x-auto">
        <div className="flex items-center gap-1">
          {tabBtn('memory', 'Memoria RAM', <Database className="w-4 h-4 text-black" />)}
          {tabBtn('stack', 'Pila (SS:SP)', <Layers className="w-4 h-4 text-black" />)}
          {tabBtn(
            'diagnostics',
            'Diagnóstico',
            compilationErrors.length > 0 ? (
              <AlertTriangle className="w-4 h-4 text-red-700" />
            ) : logicErrors.length > 0 ? (
              <AlertTriangle className="w-4 h-4 text-amber-600" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-700" />
            ),
            compilationErrors.length > 0 || logicErrors.length > 0 ? (
              <span className="inline-flex items-center gap-1">
                {compilationErrors.length > 0 && (
                  <span className="px-1.5 py-0.5 text-[11px] rounded-full bg-red-100 text-red-900 font-bold">
                    {compilationErrors.length}
                  </span>
                )}
                {logicErrors.length > 0 && (
                  <span className="px-1.5 py-0.5 text-[11px] rounded-full bg-amber-100 text-amber-900 font-bold">
                    {logicErrors.length}
                  </span>
                )}
              </span>
            ) : null,
          )}
          {tabBtn(
            'io',
            'Registro IN / OUT',
            <Activity className="w-4 h-4 text-sky-700" />,
            devices.getPortLogs().length > 0 ? (
              <span className="px-1.5 py-0.5 text-[11px] rounded bg-sky-100 text-sky-900 font-bold tabular-nums">
                {devices.getPortLogs().length}
              </span>
            ) : null,
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleUserInterface}
            title="Abrir u ocultar la Interfaz de Usuario (Pantalla y Periféricos del programa)"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-bold rounded border transition-colors whitespace-nowrap shrink-0 ${
              userInterfaceOpen
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-black border-slate-300 hover:bg-slate-100'
            }`}
          >
            <Monitor className="w-3.5 h-3.5 text-sky-500" />
            <span>Interfaz de Usuario</span>
            {hasPendingInput && (
              <span className="px-1.5 py-0.5 text-[10px] rounded bg-amber-300 text-black font-bold">
                Entrada
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Tab Content */}
      <div className="flex-1 min-h-0 overflow-hidden">

        {activeTab === 'memory' && (
          <div className="h-full flex flex-col overflow-hidden">
            {/* Streamlined Memory Controls Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-slate-50 border-b border-slate-300 shrink-0">
              <form onSubmit={handleMemSearch} className="flex items-center gap-1.5">
                <div className="relative flex items-center">
                  <Search className="w-3.5 h-3.5 text-black absolute left-2" />
                  <input
                    type="text"
                    value={memQuery}
                    onChange={(e) => setMemQuery(e.target.value)}
                    placeholder="0700:0100 o etiqueta"
                    className="pl-7 pr-2 py-1 w-40 text-xs font-mono font-semibold rounded border border-slate-400 bg-white text-black focus:outline-none focus:ring-1 focus:ring-sky-500"
                  />
                </div>
                <button
                  type="submit"
                  className="px-2.5 py-1 text-xs font-semibold rounded bg-sky-600 hover:bg-sky-700 text-white"
                >
                  Ir
                </button>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => jumpMemoryTo(viewSeg, (viewOff - MEM_PAGE_BYTES) & 0xffff)}
                    title={`Retroceder bloque (${MEM_PAGE_BYTES} bytes)`}
                    className="px-1.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-mono font-bold"
                  >
                    −48B
                  </button>
                  <button
                    type="button"
                    onClick={() => jumpMemoryTo(viewSeg, (viewOff - 16) & 0xffff)}
                    title="Retroceder una fila (16 bytes)"
                    className="p-1 rounded border border-slate-300 bg-white hover:bg-slate-100"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => jumpMemoryTo(viewSeg, (viewOff + 16) & 0xffff)}
                    title="Avanzar una fila (16 bytes)"
                    className="p-1 rounded border border-slate-300 bg-white hover:bg-slate-100"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => jumpMemoryTo(viewSeg, (viewOff + MEM_PAGE_BYTES) & 0xffff)}
                    title={`Avanzar bloque (${MEM_PAGE_BYTES} bytes)`}
                    className="px-1.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-mono font-bold"
                  >
                    +48B
                  </button>
                </div>
                {memError && <span className="text-xs font-semibold text-red-700">{memError}</span>}
              </form>

              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-300 bg-white">
                  <span className="text-[11px] font-semibold text-slate-600 mr-0.5">Ver:</span>
                  {(
                    [
                      ['hex', 'Hex'],
                      ['dec', 'Dec'],
                    ] as const
                  ).map(([baseKey, label]) => (
                    <button
                      key={baseKey}
                      type="button"
                      onClick={() => setMemBase(baseKey)}
                      className={`px-2 py-0.5 rounded text-[11px] font-mono font-bold transition-colors ${
                        memBase === baseKey
                          ? 'bg-sky-600 text-white'
                          : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                  <span className="w-px h-3.5 bg-slate-300 mx-0.5" />
                  <button
                    type="button"
                    onClick={() => setMemShowAscii((prev) => !prev)}
                    title="Mostrar u ocultar la columna de texto ASCII (CP437)"
                    className={`px-1.5 py-0.5 rounded text-[11px] font-mono font-bold transition-colors ${
                      memShowAscii
                        ? 'bg-sky-600 text-white'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    ASCII
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    const next = !autoFollowMem;
                    setAutoFollowMem(next);
                    if (next) {
                      const baseOff = (assembledProgram?.orgOffset ?? 0x0100) & 0xffff;
                      const wAddr = memory.getLastWriteAddress();
                      const wSeg = memory.getLastWriteSegment();
                      const wOff = memory.getLastWriteOffset();
                      if (
                        wAddr >= 0 &&
                        wAddr !== Memory.physicalAddress(ss, sp) &&
                        wSeg >= 0 &&
                        wOff >= 0
                      ) {
                        const targetOff =
                          wOff >= baseOff && wOff < baseOff + MEM_PAGE_BYTES
                            ? baseOff
                            : wOff & ~0xf;
                        setViewSeg(wSeg);
                        setViewOff(targetOff);
                        setSelectedMemOff(wOff);
                        setMemQuery(`${hex16(wSeg)}:${hex16(targetOff)}`);
                      } else {
                        const targetOff =
                          ip >= baseOff && ip < baseOff + MEM_PAGE_BYTES
                            ? baseOff
                            : ip >= baseOff
                              ? ip & ~0xf
                              : baseOff;
                        setViewSeg(cs & 0xffff);
                        setViewOff(targetOff);
                        setSelectedMemOff(ip >= baseOff ? ip : baseOff);
                        setMemQuery(`${hex16(cs)}:${hex16(targetOff)}`);
                      }
                    }
                  }}
                  title={
                    autoFollowMem
                      ? 'Auto-seguir activo: enfoca los cambios de memoria y ejecución del programa'
                      : 'Auto-seguir pausado: explorando memoria manualmente'
                  }
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-bold transition-colors ${
                    autoFollowMem
                      ? 'bg-emerald-600 text-white border-emerald-700 hover:bg-emerald-700'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  <Crosshair className="w-3 h-3" />
                  <span>{autoFollowMem ? 'Auto-seguir: ON' : 'Auto-seguir: OFF'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const baseOff = (assembledProgram?.orgOffset ?? 0x0100) & 0xffff;
                    jumpMemoryTo(cs, baseOff, true);
                  }}
                  title="Volver al inicio del programa en memoria (0100h)"
                  className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-sky-50 text-[11px] font-mono font-bold text-black"
                >
                  Programa ({hex16((assembledProgram?.orgOffset ?? 0x0100) & 0xffff)}h)
                </button>
              </div>
            </div>

            {/* Clean Full-Width 16B Hex + CP437 Table & Selected Cell Inspector */}
            <div className="flex-1 min-h-0 flex overflow-hidden">
              <div
                tabIndex={0}
                onKeyDown={handleMemoryGridKeyDown}
                title="Haz clic en una celda y usa las flechas o RePág/AvPág para navegar libremente por la RAM"
                className="flex-1 min-w-0 overflow-auto p-2.5 font-mono text-[13px] text-black bg-white focus:outline-none"
              >
                <table className="w-full border-collapse">
                  <thead className="sticky top-0 bg-slate-100 z-10 border-b border-slate-300">
                    <tr className="text-[12px] text-slate-700">
                      <th className="py-2 px-2.5 text-left font-bold whitespace-nowrap">
                        Seg:Off
                      </th>
                      {Array.from({ length: 16 }).map((_, colIdx) => (
                        <th key={colIdx} className="py-2 px-1 text-center font-bold">
                          +{colIdx.toString(16).toUpperCase()}
                        </th>
                      ))}
                      {memShowAscii && (
                        <th className="py-2 px-3 text-left font-bold border-l border-slate-300">
                          Texto (CP437)
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {memoryBlockRows.map((row) => (
                      <tr
                        key={row.baseOff}
                        className="border-b border-slate-200/80 hover:bg-slate-50/70"
                      >
                        <td className="py-2 px-2.5 text-[13px] text-sky-800 font-bold whitespace-nowrap">
                          {hex16(viewSeg)}:{hex16(row.baseOff)}
                        </td>
                        {row.cells.map((cell) => {
                          const isSelected = (selectedMemOff & 0xffff) === (cell.off & 0xffff);
                          const isCsIp = cell.pointers.includes('CS:IP');
                          const hasPtr = cell.pointers.length > 0;
                          const hasLbl = cell.labels.length > 0;
                          const isNonZero = cell.val !== 0;
                          const displayCell =
                            memBase === 'dec' ? String(cell.val & 0xff) : hex8(cell.val);
                          return (
                            <td key={cell.off} className="p-0.5 text-center align-middle">
                              <button
                                type="button"
                                onClick={() => setSelectedMemOff(cell.off)}
                                title={`${hex16(viewSeg)}:${hex16(cell.off)} | Hex: ${hex8(cell.val)}h | Dec: ${cell.val}${cell.wasModified && cell.prevVal !== null ? ` | Anterior: ${hex8(cell.prevVal)}h → Actual: ${hex8(cell.val)}h` : ''} | ASCII: ${formatByteAsciiLabel(cell.val).display}${cell.pointers.length ? ` | ${cell.pointers.join(', ')}` : ''}${cell.labels.length ? ` | ${cell.labels.join(', ')}` : ''}`}
                                className={`w-full px-1.5 py-2 rounded font-bold transition-colors leading-none whitespace-nowrap text-[13.5px] ${
                                  cell.isWritten
                                    ? 'bg-amber-200 text-black ring-1 ring-amber-500'
                                    : cell.wasModified
                                      ? 'bg-emerald-100 text-emerald-950 ring-1 ring-emerald-500'
                                      : isCsIp
                                        ? 'bg-blue-600 text-white'
                                        : isSelected
                                          ? 'bg-sky-100 text-sky-950 ring-2 ring-sky-500'
                                          : hasPtr
                                            ? 'bg-sky-50 text-sky-900 ring-1 ring-sky-400'
                                            : hasLbl
                                              ? 'bg-purple-50 text-purple-900 ring-1 ring-purple-300'
                                              : isNonZero
                                                ? 'text-emerald-800 hover:bg-slate-100'
                                                : 'text-slate-400 font-normal hover:bg-slate-100'
                                }`}
                              >
                                {displayCell}
                              </button>
                            </td>
                          );
                        })}
                        {memShowAscii && (
                          <td className="py-2 px-3 border-l border-slate-300 whitespace-nowrap font-mono text-[14px] tracking-wider bg-slate-50/70">
                            {row.cells.map((cell) => {
                              const ch = cp437GridChar(cell.val);
                              const isCsIp = cell.pointers.includes('CS:IP');
                              return (
                                <span
                                  key={cell.off}
                                  onClick={() => setSelectedMemOff(cell.off)}
                                  className={`cursor-pointer ${
                                    cell.val === 0x24
                                      ? 'text-emerald-700 font-bold'
                                      : isCsIp
                                        ? 'bg-blue-600 text-white font-bold px-0.5 rounded-xs'
                                        : cell.isWritten
                                          ? 'bg-amber-200 font-bold'
                                          : cell.wasModified
                                            ? 'bg-emerald-100 font-bold'
                                            : cell.val >= 32
                                              ? 'text-black font-semibold'
                                              : 'text-slate-400'
                                  }`}
                                >
                                  {ch}
                                </span>
                              );
                            })}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Right Side Panel: Selected Byte + Symbols */}
              {(() => {
                const selOff = selectedMemOff & 0xffff;
                const selVal = memory.readByte(viewSeg, selOff);
                const selWord = memory.readWord(viewSeg, selOff);
                const selPhys = Memory.physicalAddress(viewSeg, selOff);
                const selAscii = formatByteAsciiLabel(selVal);
                const selLabels = labelsByPhys.get(selPhys) ?? [];
                const selMod = memory.getProgramWriteAt(selPhys);

                const formatByteInBase = (b: number): string => {
                  const v = b & 0xff;
                  return memBase === 'dec' ? String(v) : `${hex8(v)}h`;
                };

                return (
                  <aside className="w-64 shrink-0 border-l border-slate-300 bg-slate-50 p-2.5 overflow-y-auto space-y-2 text-xs">
                    <div className="rounded-lg border border-slate-300 bg-white p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-black">Celda seleccionada</span>
                        <span className="font-mono font-bold text-sky-800">
                          {hex16(viewSeg)}:{hex16(selOff)}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5 font-mono text-[11.5px]">
                        <div className="px-2 py-1 rounded bg-slate-50 border border-slate-200">
                          <span className="text-slate-600">Física:</span>{' '}
                          <strong>{hex20(selPhys)}h</strong>
                        </div>
                        <div className="px-2 py-1 rounded bg-slate-50 border border-slate-200">
                          <span className="text-slate-600">Word LE:</span>{' '}
                          <strong>{hex16(selWord)}h</strong>
                        </div>
                        <div className="px-2 py-1 rounded bg-slate-50 border border-slate-200">
                          <span className="text-slate-600">Hex / Dec:</span>{' '}
                          <strong>
                            {hex8(selVal)}h / {selVal}
                          </strong>
                        </div>
                        <div className="px-2 py-1 rounded bg-slate-50 border border-slate-200">
                          <span className="text-slate-600">ASCII:</span>{' '}
                          <strong>{selAscii.display}</strong>
                        </div>
                      </div>
                      {selMod && (
                        <div className="px-2 py-1 rounded bg-emerald-50 border border-emerald-300 font-mono text-[11.5px] text-emerald-950">
                          Reemplazo: <strong>{formatByteInBase(selMod.prev)}</strong> →{' '}
                          <strong>{formatByteInBase(selMod.curr)}</strong>
                        </div>
                      )}
                      {selLabels.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {selLabels.map((lbl) => (
                            <span
                              key={lbl}
                              className="px-1.5 py-0.5 rounded bg-purple-100 text-purple-900 border border-purple-300 font-mono text-[11px] font-bold"
                            >
                              {lbl}:
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="rounded-lg border border-slate-300 bg-white p-2.5 space-y-1.5">
                      <div className="font-bold text-black">Etiquetas y Variables</div>
                      {programSymbols.length === 0 ? (
                        <div className="text-[11.5px] text-slate-600">
                          Compila un programa para ver sus etiquetas y variables aquí.
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {programSymbols.map((sym) => (
                            <button
                              key={`${sym.name}-${sym.off}`}
                              type="button"
                              onClick={() => jumpMemoryTo(sym.seg, sym.off)}
                              className="px-2 py-0.5 rounded border border-purple-300 bg-purple-50 hover:bg-purple-100 text-purple-950 font-mono text-[11px] font-bold"
                            >
                              {sym.name} ({hex16(sym.off)}h)
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </aside>
                );
              })()}
            </div>
          </div>
        )}

        {activeTab === 'stack' && (
          <div className="h-full flex overflow-hidden text-black">
            <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-slate-50 border-b border-slate-300 shrink-0">
                <div className="text-xs font-medium">
                  Pila actual:{' '}
                  <strong className="font-mono text-sky-800">
                    SS:SP = {hex16(ss)}:{hex16(sp)}
                  </strong>
                  <span className="mx-2 text-slate-400">|</span>
                  <strong className="font-mono text-slate-800">
                    SS:BP = {hex16(ss)}:{hex16(bp)}
                  </strong>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const next = !autoFollowStack;
                      setAutoFollowStack(next);
                      if (next) {
                        setStackManualBase((stackAnchor === 'BP' ? bp : sp) & 0xffff);
                      } else {
                        setStackManualBase(stackCenter & 0xffff);
                      }
                    }}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-bold ${
                      autoFollowStack
                        ? 'bg-emerald-600 text-white border-emerald-700 hover:bg-emerald-700'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    <Crosshair className="w-3 h-3" />
                    <span>{autoFollowStack ? 'Auto-seguir: ON' : 'Auto-seguir: OFF'}</span>
                  </button>

                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setAutoFollowStack(false);
                        setStackManualBase((stackCenter - 16) & 0xffff);
                      }}
                      title="Explorar direcciones menores de la pila (-16 B)"
                      className="p-1 rounded border border-slate-300 bg-white hover:bg-slate-100"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAutoFollowStack(false);
                        setStackManualBase((stackCenter + 16) & 0xffff);
                      }}
                      title="Explorar direcciones mayores de la pila (+16 B)"
                      className="p-1 rounded border border-slate-300 bg-white hover:bg-slate-100"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-300 bg-white">
                    <span className="text-[11px] font-semibold text-slate-600 mr-0.5">Mostrar:</span>
                    {(
                      [
                        ['hex', 'Hex'],
                        ['dec', 'Dec'],
                        ['bin', 'Bin'],
                        ['ascii', 'ASCII'],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => onToggleDisplayPref(k)}
                        className={`px-1.5 py-0.5 rounded text-[11px] font-mono font-bold ${
                          displayPrefs[k]
                            ? 'bg-sky-600 text-white'
                            : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>

                  <div className="inline-flex rounded border border-slate-300 bg-white overflow-hidden text-[11px] font-semibold">
                    <button
                      type="button"
                      onClick={() => {
                        setStackAnchor('SP');
                        setAutoFollowStack(true);
                      }}
                      className={`px-2 py-0.5 ${
                        autoFollowStack && stackAnchor === 'SP'
                          ? 'bg-sky-600 text-white'
                          : 'text-black hover:bg-slate-100'
                      }`}
                    >
                      Seguir SP
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setStackAnchor('BP');
                        setAutoFollowStack(true);
                      }}
                      className={`px-2 py-0.5 ${
                        autoFollowStack && stackAnchor === 'BP'
                          ? 'bg-sky-600 text-white'
                          : 'text-black hover:bg-slate-100'
                      }`}
                    >
                      Seguir BP
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex-1 overflow-auto p-2.5">
                <div className="border border-slate-300 rounded-lg overflow-hidden">
                  <table className="w-full text-left font-mono text-[13px] border-collapse">
                    <thead className="bg-slate-100 text-xs text-black border-b border-slate-300 sticky top-0">
                      <tr>
                        <th className="px-3 py-1.5 font-bold">SS:Offset</th>
                        {displayPrefs.hex && <th className="px-3 py-1.5 font-bold">Hex (16b)</th>}
                        {displayPrefs.dec && <th className="px-3 py-1.5 font-bold">Decimal (U / S)</th>}
                        {displayPrefs.bin && <th className="px-3 py-1.5 font-bold">Binario (16b)</th>}
                        {displayPrefs.ascii && <th className="px-3 py-1.5 font-bold">CP437 (2B)</th>}
                        <th className="px-3 py-1.5 font-bold">Punteros</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stackRows.map((row) => {
                        const loB = row.word & 0xff;
                        const hiB = (row.word >> 8) & 0xff;
                        const loCh = cp437GridChar(loB);
                        const hiCh = cp437GridChar(hiB);
                        return (
                          <tr
                            key={row.offset}
                            className={`border-t border-slate-200 ${
                              row.isWritten
                                ? 'bg-amber-100 text-black font-bold'
                                : row.isSp
                                  ? 'bg-sky-100 text-black font-bold'
                                  : row.isBp
                                    ? 'bg-purple-50 text-black font-semibold'
                                    : 'text-black hover:bg-slate-50'
                            }`}
                          >
                            <td className="px-3 py-1">
                              {hex16(ss)}:{hex16(row.offset)}
                            </td>
                            {displayPrefs.hex && <td className="px-3 py-1">{hex16(row.word)}h</td>}
                            {displayPrefs.dec && (
                              <td className="px-3 py-1">
                                {row.word} / {row.signed}
                              </td>
                            )}
                            {displayPrefs.bin && (
                              <td className="px-3 py-1 text-xs">
                                {bin16(row.word)}
                              </td>
                            )}
                            {displayPrefs.ascii && (
                              <td className="px-3 py-1 text-slate-700">
                                {loCh}
                                {hiCh}
                              </td>
                            )}
                            <td className="px-3 py-1">
                              <div className="flex items-center gap-1">
                                {row.isSp && (
                                  <span className="px-2 py-0.5 rounded bg-sky-600 text-white text-[11px]">
                                    ← SP (Tope)
                                  </span>
                                )}
                                {row.isBp && (
                                  <span className="px-2 py-0.5 rounded bg-purple-600 text-white text-[11px]">
                                    ← BP
                                  </span>
                                )}
                                {row.isWritten && (
                                  <span className="px-2 py-0.5 rounded bg-amber-500 text-white text-[11px]">
                                    Modificado
                                  </span>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <aside className="w-72 shrink-0 border-l border-slate-300 bg-slate-50 p-2.5 overflow-y-auto space-y-2.5 text-xs">
              <div className="rounded-lg border border-slate-300 bg-white p-2.5 space-y-1.5">
                <div className="font-bold text-black">Estado de la Pila (SS:SP)</div>
                <div className="font-mono text-[11.5px] space-y-1">
                  <div>
                    Tope [SS:SP]:{' '}
                    <strong className="text-sky-800">{hex16(memory.readWord(ss, sp))}h</strong>
                  </div>
                  <div>
                    Física SP:{' '}
                    <strong>
                      {Memory.physicalAddress(ss, sp).toString(16).toUpperCase().padStart(5, '0')}h
                    </strong>
                  </div>
                  <div>
                    Física BP:{' '}
                    <strong>
                      {Memory.physicalAddress(ss, bp).toString(16).toUpperCase().padStart(5, '0')}h
                    </strong>
                  </div>
                </div>
              </div>
              <div className="rounded-lg border border-slate-300 bg-white p-2.5 space-y-1 text-[11.5px] text-slate-700 leading-relaxed">
                <div className="font-bold text-black">Convención 8086 / .COM</div>
                <p>
                  La pila crece hacia direcciones menores (<code>PUSH</code> resta 2 a <code>SP</code>,{' '}
                  <code>POP</code> suma 2).
                </p>
                <p>
                  En programas <code>.COM</code>, <code>SS:FFFEh</code> guarda <code>0000h</code>{' '}
                  para que un <code>RET</code> final salte al PSP (<code>INT 20h</code>).
                </p>
              </div>
            </aside>
          </div>
        )}

        {activeTab === 'diagnostics' && (
          <div className="h-full overflow-auto p-3 text-black space-y-3">
            {diagnostics.length === 0 ? (
              <div className="flex items-center gap-2 p-3.5 rounded-lg bg-slate-50 border border-slate-300 text-[13px] font-medium text-black">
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
                      Compilación exitosa sin errores ni advertencias lógicas. Listo para ejecutar.
                    </span>
                  </>
                )}
              </div>
            ) : (
              <>
                {compilationErrors.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-xs font-bold text-red-900 uppercase tracking-wide flex items-center justify-between">
                      <span>Errores de Compilación ({compilationErrors.length})</span>
                      <span className="font-normal normal-case text-red-800">
                        Impiden ensamblar y ejecutar el programa
                      </span>
                    </div>
                    {compilationErrors.map((d, idx) => (
                      <button
                        key={`comp-${d.lineNumber}-${idx}`}
                        type="button"
                        onClick={() => onJumpToLine(d.lineNumber)}
                        className="w-full text-left p-3 rounded-lg border border-red-300 bg-red-50 hover:bg-red-100 transition-colors"
                      >
                        <div className="flex items-start gap-2.5">
                          <span className="px-2 py-0.5 rounded bg-red-600 text-white font-mono text-xs font-bold shrink-0">
                            Compilación • L{d.lineNumber}
                          </span>
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="text-[13px] font-bold text-black">{d.message}</div>
                            {d.suggestion && (
                              <div className="text-xs font-medium text-red-900">
                                Sugerencia: {d.suggestion}
                              </div>
                            )}
                          </div>
                          <span className="text-xs font-bold text-red-900 shrink-0">
                            Ir a línea →
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                {logicErrors.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-xs font-bold text-amber-900 uppercase tracking-wide flex items-center justify-between">
                      <span>Errores Lógicos ({logicErrors.length})</span>
                      <span className="font-normal normal-case text-amber-800">
                        El código compila y puede ejecutarse, pero revisa su comportamiento
                      </span>
                    </div>
                    {logicErrors.map((d, idx) => (
                      <button
                        key={`logic-${d.lineNumber}-${idx}`}
                        type="button"
                        onClick={() => onJumpToLine(d.lineNumber)}
                        className="w-full text-left p-3 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 transition-colors"
                      >
                        <div className="flex items-start gap-2.5">
                          <span className="px-2 py-0.5 rounded bg-amber-600 text-white font-mono text-xs font-bold shrink-0">
                            Error Lógico • L{d.lineNumber}
                          </span>
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="text-[13px] font-bold text-black">{d.message}</div>
                            {d.suggestion && (
                              <div className="text-xs font-medium text-amber-950">
                                Sugerencia: {d.suggestion}
                              </div>
                            )}
                          </div>
                          <span className="text-xs font-bold text-amber-900 shrink-0">
                            Ir a línea →
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {activeTab === 'io' && (
          <div className="h-full flex flex-col overflow-hidden text-black" data-dev-ver={deviceVersion}>
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-slate-50 border-b border-slate-300 shrink-0">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-bold text-black">Bus de Puertos E/S (IN / OUT)</span>
                <span className="text-slate-400">·</span>
                <span className="text-slate-700 tabular-nums">
                  {devices.getRegisteredDevices().length} dispositivo(s) registrados
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 p-0.5 rounded border border-slate-300 bg-white">
                  <span className="text-[10.5px] font-semibold text-slate-600 px-1">
                    Sin dispositivo:
                  </span>
                  {(
                    [
                      ['backing', 'Memoria'],
                      ['zero', '00h'],
                      ['ff', 'FFh'],
                    ] as Array<[UnhandledPortPolicy, string]>
                  ).map(([policyKey, policyLabel]) => (
                    <button
                      key={policyKey}
                      type="button"
                      onClick={() => {
                        devices.setUnhandledPortPolicy(policyKey);
                        onDeviceMutated?.();
                      }}
                      className={`px-1.5 py-0.5 rounded text-[11px] font-mono font-bold transition-colors ${
                        devices.getUnhandledPortPolicy() === policyKey
                          ? 'bg-sky-600 text-white'
                          : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {policyLabel}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1 p-0.5 rounded border border-slate-300 bg-white">
                  {(['ALL', 'IN', 'OUT'] as const).map((dir) => (
                    <button
                      key={dir}
                      type="button"
                      onClick={() => setIoDirFilter(dir)}
                      className={`px-2 py-0.5 rounded text-[11px] font-mono font-bold transition-colors ${
                        ioDirFilter === dir
                          ? 'bg-sky-600 text-white'
                          : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {dir === 'ALL' ? 'Todos' : dir}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex-1 min-h-0 flex overflow-hidden">
              <div className="flex-1 min-w-0 overflow-auto p-2.5 bg-white">
                {(() => {
                  const logs = devices
                    .getPortLogs()
                    .filter((e) => ioDirFilter === 'ALL' || e.dir === ioDirFilter);
                  if (logs.length === 0) {
                    return (
                      <div className="p-4 rounded-lg border border-slate-300 bg-slate-50 text-xs text-slate-700">
                        Sin operaciones <code>IN</code> / <code>OUT</code> registradas todavía. Ejecuta o depura paso a paso un programa con puertos para inspeccionar el tráfico aquí.
                      </div>
                    );
                  }
                  return (
                    <table className="w-full text-left font-mono text-xs border-collapse tabular-nums">
                      <thead className="bg-slate-100 text-slate-800 border-b border-slate-300 sticky top-0">
                        <tr>
                          <th className="px-2 py-1.5 font-bold">#</th>
                          <th className="px-2 py-1.5 font-bold">Operación</th>
                          <th className="px-2 py-1.5 font-bold">CS:IP</th>
                          <th className="px-2 py-1.5 font-bold">Origen</th>
                          <th className="px-2 py-1.5 font-bold">Puerto</th>
                          <th className="px-2 py-1.5 font-bold">Hex</th>
                          <th className="px-2 py-1.5 font-bold">Dec</th>
                          <th className="px-2 py-1.5 font-bold">Dispositivo / Detalle</th>
                        </tr>
                      </thead>
                      <tbody>
                        {logs.map((entry) => {
                          const pHex = entry.port > 0xff ? hex16(entry.port) : hex8(entry.port);
                          const vHex =
                            entry.width === 16 ? hex16(entry.value) : hex8(entry.value);
                          return (
                            <tr
                              key={entry.seq}
                              className="border-b border-slate-200 hover:bg-slate-50"
                            >
                              <td className="px-2 py-1 text-slate-500">{entry.seq}</td>
                              <td className="px-2 py-1 font-bold">
                                <span
                                  className={
                                    entry.dir === 'OUT' ? 'text-amber-700' : 'text-sky-700'
                                  }
                                >
                                  {entry.dir} ({entry.width}b)
                                </span>
                              </td>
                              <td className="px-2 py-1 text-slate-700">
                                {entry.origin === 'CPU' ? `${hex16(entry.cs)}:${hex16(entry.ip)}` : '—'}
                              </td>
                              <td className="px-2 py-1 text-[11px] font-sans font-semibold text-slate-700">
                                {entry.origin}
                              </td>
                              <td className="px-2 py-1 font-bold text-black">{pHex}h</td>
                              <td className="px-2 py-1 font-bold text-emerald-800">{vHex}h</td>
                              <td className="px-2 py-1 text-slate-800">{entry.value}</td>
                              <td className="px-2 py-1 font-sans text-slate-800">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span>{entry.device}</span>
                                  {!entry.handled && (
                                    <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-300 text-[10px] font-semibold text-slate-700">
                                      No asignado
                                    </span>
                                  )}
                                  {entry.note && (
                                    <span className="text-[11px] text-amber-800">
                                      {entry.note}
                                    </span>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  );
                })()}
              </div>

              <aside className="w-72 shrink-0 border-l border-slate-300 bg-slate-50 p-2.5 overflow-y-auto space-y-2 text-xs">
                <div className="rounded-lg border border-slate-300 bg-white p-2.5 space-y-1.5">
                  <div className="font-bold text-black">Dispositivos del Bus</div>
                  <div className="space-y-1 font-mono text-[11px]">
                    {devices.getRegisteredDevices().map((dev) => {
                      const rangeTxt = dev.ranges
                        .map((r) =>
                          r.start === r.end
                            ? `${hex8(r.start)}h`
                            : `${hex8(r.start)}h–${hex8(r.end)}h`,
                        )
                        .join(', ');
                      return (
                        <div
                          key={dev.id}
                          className="flex items-center justify-between px-2 py-1 rounded border border-slate-200 bg-slate-50 gap-2"
                        >
                          <span className="font-sans font-semibold text-black truncate">
                            {dev.name}
                          </span>
                          <span className="font-bold text-sky-800 shrink-0">
                            {rangeTxt}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-300 bg-white p-2.5 space-y-1.5">
                  <div className="font-bold text-black">Periféricos Enlazados</div>
                  {devices.getActivePeripherals().length === 0 ? (
                    <div className="text-[11.5px] text-slate-600">
                      Ningún periférico modular enlazado. Puedes activarlos desde código (<code>; @PERIFERICO</code> o puertos <code>F0h–F2h</code>).
                    </div>
                  ) : (
                    <div className="space-y-1 font-mono text-[11px]">
                      {devices.getActivePeripherals().map((p) => (
                        <div
                          key={p.id}
                          className="flex items-center justify-between px-2 py-1 rounded border border-slate-200 bg-slate-50"
                        >
                          <span className="font-sans font-semibold text-black truncate">
                            {p.label}
                          </span>
                          <span className="font-bold text-sky-800 shrink-0 ml-2">
                            {hex8(p.port)}h
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </aside>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
