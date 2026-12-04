import React from 'react';
import {
  Archive,
  ArrowLeft,
  CheckCircle2,
  Download,
  Edit3,
  FolderPlus,
  FolderUp,
  Gauge,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  RotateCcw,
  StepForward,
  Wrench,
  XCircle,
} from 'lucide-react';
import { SimulatorState } from '../ide/types';

interface ToolbarProps {
  simState: SimulatorState;
  isDebugFocus: boolean;
  speedMs: number;
  explorerOpen: boolean;
  canRun: boolean;
  canStep: boolean;
  canPause: boolean;
  canReset: boolean;
  activeProjectName: string;
  activeFileName: string;
  onToggleExplorer: () => void;
  onNewProject: () => void;
  onImportAsm: () => void;
  onExportAsm: () => void;
  onExportZip: () => void;
  onCompile: () => void;
  onRun: () => void;
  onStep: () => void;
  onPause: () => void;
  onReset: () => void;
  onExitDebugFocus: () => void;
  onChangeSpeed: (ms: number) => void;
}

const STATE_BADGE: Record<
  SimulatorState,
  { label: string; classes: string; icon: React.ReactNode }
> = {
  EDITANDO: {
    label: 'Editando (Sin compilar)',
    classes: 'bg-slate-100 text-black border-slate-300',
    icon: <Edit3 className="w-3.5 h-3.5 text-slate-800" />,
  },
  COMPILADO_OK: {
    label: 'Compilado OK',
    classes: 'bg-emerald-50 text-emerald-950 border-emerald-300',
    icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />,
  },
  ERROR_COMPILACION: {
    label: 'Error de compilación',
    classes: 'bg-red-50 text-red-950 border-red-300',
    icon: <XCircle className="w-3.5 h-3.5 text-red-700" />,
  },
  EJECUTANDO: {
    label: 'Ejecutando',
    classes: 'bg-sky-50 text-sky-950 border-sky-300',
    icon: <Play className="w-3.5 h-3.5 text-sky-700" />,
  },
  PAUSADO: {
    label: 'Depurando (Paso a Paso)',
    classes: 'bg-amber-50 text-amber-950 border-amber-300',
    icon: <Pause className="w-3.5 h-3.5 text-amber-700" />,
  },
  TERMINADO: {
    label: 'Programa Terminado',
    classes: 'bg-indigo-50 text-indigo-950 border-indigo-300',
    icon: <CheckCircle2 className="w-3.5 h-3.5 text-indigo-700" />,
  },
};

export const Toolbar: React.FC<ToolbarProps> = ({
  simState,
  isDebugFocus,
  speedMs,
  explorerOpen,
  canRun,
  canStep,
  canPause,
  canReset,
  activeProjectName,
  activeFileName,
  onToggleExplorer,
  onNewProject,
  onImportAsm,
  onExportAsm,
  onExportZip,
  onCompile,
  onRun,
  onStep,
  onPause,
  onReset,
  onExitDebugFocus,
  onChangeSpeed,
}) => {
  const badge = STATE_BADGE[simState];

  return (
    <header className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-white border-b border-slate-300 select-none text-black">
      {/* Left: Brand & Project Actions (hidden during debug focus) */}
      <div className="flex items-center gap-2">
        {!isDebugFocus && (
          <button
            type="button"
            onClick={onToggleExplorer}
            title={explorerOpen ? 'Ocultar explorador de proyectos' : 'Mostrar explorador de proyectos'}
            className="p-1.5 rounded-md text-black hover:bg-slate-100 transition-colors"
          >
            {explorerOpen ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeftOpen className="w-4 h-4" />}
          </button>
        )}

        <div className="flex items-center gap-2 pr-2 border-r border-slate-300">
          <div className="w-7 h-7 rounded-lg bg-sky-600 text-white flex items-center justify-center font-mono text-xs font-bold shadow-xs">
            86
          </div>
          <div className="leading-tight">
            <div className="text-xs font-bold text-black">Simulador Intel 8086</div>
            <div className="text-[11px] text-black font-medium truncate max-w-[180px]">
              {activeProjectName} / {activeFileName}
            </div>
          </div>
        </div>

        {isDebugFocus ? (
          <button
            type="button"
            onClick={onExitDebugFocus}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md border border-slate-300 bg-slate-50 hover:bg-slate-100 text-black transition-colors"
            title="Salir del modo ejecución y volver al editor"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-sky-700" />
            <span>Volver a Edición</span>
          </button>
        ) : (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onNewProject}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md text-black hover:bg-slate-100 transition-colors"
              title="Nuevo Proyecto desde plantilla"
            >
              <FolderPlus className="w-3.5 h-3.5 text-sky-700" />
              <span className="hidden sm:inline">Nuevo Proyecto</span>
            </button>

            <button
              type="button"
              onClick={onImportAsm}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md text-black hover:bg-slate-100 transition-colors"
              title="Importar archivo .asm (compatible emu8086)"
            >
              <FolderUp className="w-3.5 h-3.5 text-black" />
              <span className="hidden md:inline">Abrir .asm</span>
            </button>

            <button
              type="button"
              onClick={onExportAsm}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md text-black hover:bg-slate-100 transition-colors"
              title="Exportar archivo .asm actual"
            >
              <Download className="w-3.5 h-3.5 text-black" />
              <span className="hidden lg:inline">Exportar .asm</span>
            </button>

            <button
              type="button"
              onClick={onExportZip}
              className="inline-flex items-center gap-1.5 px-2 py-1.5 text-xs font-semibold rounded-md text-black hover:bg-slate-100 transition-colors"
              title="Exportar proyecto completo (.zip)"
            >
              <Archive className="w-3.5 h-3.5 text-black" />
              <span className="hidden xl:inline">.ZIP</span>
            </button>
          </div>
        )}
      </div>

      {/* Center: Compile & Execution Controls */}
      <div className="flex items-center gap-1.5 bg-slate-100 px-2 py-1 rounded-lg border border-slate-300">
        {!isDebugFocus && (
          <>
            <button
              type="button"
              onClick={onCompile}
              title="Compilar / Ensamblar programa (F5)"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-md bg-sky-600 hover:bg-sky-700 text-white shadow-xs transition-colors"
            >
              <Wrench className="w-3.5 h-3.5" />
              <span>Compilar</span>
            </button>
            <div className="w-px h-5 bg-slate-300 mx-0.5" />
          </>
        )}

        <button
          type="button"
          onClick={onRun}
          disabled={!canRun}
          title={canRun ? 'Ejecutar programa (F9)' : 'Compila sin errores antes de ejecutar'}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md bg-white border border-slate-300 text-black hover:bg-sky-50 hover:border-sky-400 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          <Play className="w-3.5 h-3.5 text-emerald-700" />
          <span>Ejecutar</span>
        </button>

        <button
          type="button"
          onClick={onStep}
          disabled={!canStep}
          title={canStep ? 'Paso a paso / Step Into (F6)' : 'Compila sin errores antes de depurar'}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md bg-white border border-slate-300 text-black hover:bg-sky-50 hover:border-sky-400 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          <StepForward className="w-3.5 h-3.5 text-sky-700" />
          <span>Paso a Paso</span>
        </button>

        <button
          type="button"
          onClick={onPause}
          disabled={!canPause}
          title="Pausar ejecución"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md bg-white border border-slate-300 text-black hover:bg-amber-50 hover:border-amber-400 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          <Pause className="w-3.5 h-3.5 text-amber-700" />
          <span className="hidden sm:inline">Pausar</span>
        </button>

        <button
          type="button"
          onClick={onReset}
          disabled={!canReset}
          title="Reiniciar CPU, memoria y registros"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md bg-white border border-slate-300 text-black hover:bg-slate-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          <RotateCcw className="w-3.5 h-3.5 text-black" />
          <span className="hidden sm:inline">Reiniciar</span>
        </button>
      </div>

      {/* Right: Speed & State Badge */}
      <div className="flex items-center gap-2.5">
        <div
          className="hidden md:flex items-center gap-1.5 px-2 py-1 rounded-md bg-slate-100 border border-slate-300"
          title="Velocidad de ejecución continua (ms entre instrucciones)"
        >
          <Gauge className="w-3.5 h-3.5 text-black" />
          <input
            type="range"
            min={0}
            max={1000}
            step={25}
            value={speedMs}
            onChange={(e) => onChangeSpeed(Number(e.target.value))}
            className="w-20 accent-sky-600 cursor-pointer"
          />
          <span className="text-[11px] font-mono font-semibold text-black w-12 text-right">
            {speedMs === 0 ? 'Máx' : `${speedMs}ms`}
          </span>
        </div>

        <div
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-bold ${badge.classes}`}
        >
          {badge.icon}
          <span>{badge.label}</span>
        </div>
      </div>
    </header>
  );
};
