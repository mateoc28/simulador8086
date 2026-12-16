import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  Download,
  Edit3,
  FileCode2,
  FolderOpen,
  FolderPlus,
  FolderUp,
  Gauge,
  Grid,
  Landmark,
  Monitor,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  RotateCcw,
  StepBack,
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
  hasActiveFile: boolean;
  canRun: boolean;
  canStep: boolean;
  showStepBack: boolean;
  canStepBack: boolean;
  canPause: boolean;
  canReset: boolean;
  logicWarningCount?: number;
  activeProjectName: string | null;
  activeFileName: string | null;
  userInterfaceOpen: boolean;
  onToggleUserInterface: () => void;
  onToggleExplorer: () => void;
  onNewProject: () => void;
  onOpenExample: (templateId: string) => void;
  onImportAsm: () => void;
  onExportAsm: () => void;
  onExportZip: () => void;
  onCompile: () => void;
  onRun: () => void;
  onStep: () => void;
  onStepBack: () => void;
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
  hasActiveFile,
  canRun,
  canStep,
  showStepBack,
  canStepBack,
  canPause,
  canReset,
  logicWarningCount = 0,
  activeProjectName,
  activeFileName,
  userInterfaceOpen,
  onToggleUserInterface,
  onToggleExplorer,
  onNewProject,
  onOpenExample,
  onImportAsm,
  onExportAsm,
  onExportZip,
  onCompile,
  onRun,
  onStep,
  onStepBack,
  onPause,
  onReset,
  onExitDebugFocus,
  onChangeSpeed,
}) => {
  const [openMenu, setOpenMenu] = useState<'archivo' | 'ejemplos' | null>(null);
  const menuBarRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (menuBarRef.current && !menuBarRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const badge = !hasActiveFile
    ? {
        label: 'Espacio limpio',
        classes: 'bg-slate-100 text-slate-800 border-slate-300',
        icon: <Edit3 className="w-3.5 h-3.5 text-slate-700" />,
      }
    : simState === 'COMPILADO_OK' && logicWarningCount > 0
      ? {
          label: `Compilado (${logicWarningCount} lógico${logicWarningCount > 1 ? 's' : ''})`,
          classes: 'bg-amber-50 text-amber-950 border-amber-300',
          icon: <CheckCircle2 className="w-3.5 h-3.5 text-amber-600" />,
        }
      : STATE_BADGE[simState];

  return (
    <header className="bg-white border-b border-slate-300 select-none text-black shrink-0">
      {/* Top Menu Bar: Archivo | Ejemplos */}
      <div
        ref={menuBarRef}
        className="flex items-center justify-between px-3 py-1 bg-slate-100 border-b border-slate-300 text-xs"
      >
        <div className="flex items-center gap-1">
          <div className="flex items-center gap-2 pr-2.5 mr-1 border-r border-slate-300">
            <div className="w-5 h-5 rounded bg-sky-600 text-white flex items-center justify-center font-mono text-[10px] font-bold">
              86
            </div>
            <span className="font-bold text-black">Simulador Intel 8086</span>
          </div>

          {/* Menu: Archivo */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === 'archivo' ? null : 'archivo'))}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded font-semibold transition-colors ${
                openMenu === 'archivo'
                  ? 'bg-sky-600 text-white'
                  : 'text-black hover:bg-slate-200'
              }`}
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>Archivo</span>
              <ChevronDown className="w-3 h-3 opacity-80" />
            </button>

            {openMenu === 'archivo' && (
              <div className="absolute left-0 top-full mt-1 w-64 rounded-lg border border-slate-300 bg-white shadow-xl py-1 z-50">
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onNewProject();
                  }}
                  className="w-full px-3 py-2 text-left flex items-center gap-2.5 hover:bg-sky-50 text-black font-medium"
                >
                  <FolderPlus className="w-4 h-4 text-sky-700 shrink-0" />
                  <div>
                    <div className="text-xs font-bold">Nuevo Proyecto (.COM)</div>
                    <div className="text-[10.5px] text-slate-600">Crear programa desde plantilla</div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onImportAsm();
                  }}
                  className="w-full px-3 py-2 text-left flex items-center gap-2.5 hover:bg-sky-50 text-black font-medium"
                >
                  <FolderUp className="w-4 h-4 text-slate-700 shrink-0" />
                  <div>
                    <div className="text-xs font-bold">Abrir archivo (.com / .asm)</div>
                    <div className="text-[10.5px] text-slate-600">Importar código ensamblador</div>
                  </div>
                </button>

                <div className="my-1 border-t border-slate-200" />

                <button
                  type="button"
                  disabled={!hasActiveFile}
                  onClick={() => {
                    setOpenMenu(null);
                    onExportAsm();
                  }}
                  className="w-full px-3 py-2 text-left flex items-center gap-2.5 hover:bg-sky-50 text-black font-medium disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Download className="w-4 h-4 text-emerald-700 shrink-0" />
                  <div>
                    <div className="text-xs font-bold">Guardar / Exportar archivo</div>
                    <div className="text-[10.5px] text-slate-600">
                      Descargar {activeFileName ?? 'archivo actual'}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={!hasActiveFile}
                  onClick={() => {
                    setOpenMenu(null);
                    onExportZip();
                  }}
                  className="w-full px-3 py-2 text-left flex items-center gap-2.5 hover:bg-sky-50 text-black font-medium disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Archive className="w-4 h-4 text-slate-700 shrink-0" />
                  <div>
                    <div className="text-xs font-bold">Guardar proyecto completo (.ZIP)</div>
                    <div className="text-[10.5px] text-slate-600">Empaquetar archivos del proyecto</div>
                  </div>
                </button>
              </div>
            )}
          </div>

          {/* Menu: Ejemplos (con subsecciones) */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === 'ejemplos' ? null : 'ejemplos'))}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded font-semibold transition-colors ${
                openMenu === 'ejemplos'
                  ? 'bg-sky-600 text-white'
                  : 'text-black hover:bg-slate-200'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5 text-sky-700" />
              <span>Ejemplos</span>
              <ChevronDown className="w-3 h-3 opacity-80" />
            </button>

            {openMenu === 'ejemplos' && (
              <div className="absolute left-0 top-full mt-1 w-88 rounded-lg border border-slate-300 bg-white shadow-xl py-1.5 z-50">
                <div className="px-3 py-1 text-[10.5px] font-bold uppercase tracking-wider text-emerald-700">
                  Proyecto Principal (Hardware IN/OUT)
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onOpenExample('cajero-atm-principal');
                  }}
                  className="w-full px-3 py-2 text-left flex items-start gap-2.5 bg-emerald-50/70 hover:bg-emerald-100/70 text-black border-b border-slate-200"
                >
                  <Landmark className="w-4 h-4 text-emerald-700 mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold">Cajero Automático ATM</span>
                      <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-white font-mono text-[10px] font-bold">
                        110–118
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-700 leading-snug mt-0.5">
                      Cajero completo con CARD, CASH, RECEIPT, teclado, botones laterales y cheques sin tarjeta.
                    </p>
                  </div>
                </button>

                <div className="px-3 pt-2 pb-1 text-[10.5px] font-bold uppercase tracking-wider text-slate-500">
                  Otros Programas .COM y Periféricos E/S
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onOpenExample('pantalla-pixeles-io');
                  }}
                  className="w-full px-3 py-2 text-left flex items-start gap-2.5 hover:bg-sky-50 text-black"
                >
                  <Grid className="w-4 h-4 text-sky-700 mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold">Pantalla Gráfica RGB + Cursor</span>
                      <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-900 font-mono text-[10px] font-bold">
                        40h–49h
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 leading-snug mt-0.5">
                      Controla píxeles RGB de 24 bits, cursor gráfico y muestreo mediante puertos IN/OUT.
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onOpenExample('pantalla-clics-io');
                  }}
                  className="w-full px-3 py-2 text-left flex items-start gap-2.5 hover:bg-sky-50 text-black"
                >
                  <Monitor className="w-4 h-4 text-sky-700 mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold">Pantalla Interactiva (Clics E/S)</span>
                      <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-900 font-mono text-[10px] font-bold">
                        F0h / 80h
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 leading-snug mt-0.5">
                      Captura clics de pantalla/botones vía IN F0h–F2h y responde con OUT 80h/81h.
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onOpenExample('hola-mundo-int21');
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2.5 hover:bg-slate-50 text-black"
                >
                  <FileCode2 className="w-4 h-4 text-emerald-700 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold">Hola Mundo (.COM)</span>
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 font-mono text-[10px] font-bold">
                        INT 21h
                      </span>
                    </div>
                  </div>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Active File & State Badge */}
        <div className="flex items-center gap-2.5">
          <span className="hidden sm:inline text-[11px] font-medium text-slate-700 truncate max-w-[240px]">
            {activeProjectName && activeFileName
              ? `${activeProjectName} / ${activeFileName}`
              : 'Sin proyecto activo'}
          </span>
          <div
            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-bold ${badge.classes}`}
          >
            {badge.icon}
            <span>{badge.label}</span>
          </div>
        </div>
      </div>

      {/* Action Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-white">
        <div className="flex items-center gap-1.5">
          {!isDebugFocus ? (
            <button
              type="button"
              onClick={onToggleExplorer}
              title={explorerOpen ? 'Ocultar explorador de proyectos' : 'Mostrar explorador de proyectos'}
              className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-semibold rounded-md text-black hover:bg-slate-100 transition-colors"
            >
              {explorerOpen ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeftOpen className="w-4 h-4" />}
              <span className="hidden sm:inline">Explorador</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onExitDebugFocus}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-md border border-slate-300 bg-slate-50 hover:bg-slate-100 text-black transition-colors"
              title="Salir del modo ejecución y volver al editor"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-sky-700" />
              <span>Volver a Edición</span>
            </button>
          )}
        </div>

        {/* Center: Compile & Execution Controls */}
        <div className="flex items-center gap-1.5 bg-slate-100 px-2 py-1 rounded-lg border border-slate-300">
          {!isDebugFocus && (
            <>
              <button
                type="button"
                onClick={onCompile}
                disabled={!hasActiveFile}
                title="Compilar / Ensamblar programa (F5)"
                className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-bold rounded-md bg-sky-600 hover:bg-sky-700 disabled:opacity-40 disabled:cursor-not-allowed text-white shadow-xs transition-colors"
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
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-md bg-white border border-slate-300 text-black hover:bg-sky-50 hover:border-sky-400 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            <Play className="w-3.5 h-3.5 text-emerald-700" />
            <span>Ejecutar</span>
          </button>

          <button
            type="button"
            onClick={onStep}
            disabled={!canStep}
            title={canStep ? 'Paso a paso / Step Into (F6)' : 'Compila sin errores antes de depurar'}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-md bg-white border border-slate-300 text-black hover:bg-sky-50 hover:border-sky-400 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            <StepForward className="w-3.5 h-3.5 text-sky-700" />
            <span>Paso a Paso</span>
          </button>

          {showStepBack && (
            <button
              type="button"
              onClick={onStepBack}
              disabled={!canStepBack}
              title={
                canStepBack
                  ? 'Retroceder un paso (Shift+F6)'
                  : 'Avanza al menos un paso para poder retroceder'
              }
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-md bg-white border border-slate-300 text-black hover:bg-amber-50 hover:border-amber-400 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <StepBack className="w-3.5 h-3.5 text-amber-700" />
              <span>Retroceder</span>
            </button>
          )}

          <button
            type="button"
            onClick={onPause}
            disabled={!canPause}
            title="Pausar ejecución"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-md bg-white border border-slate-300 text-black hover:bg-amber-50 hover:border-amber-400 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            <Pause className="w-3.5 h-3.5 text-amber-700" />
            <span className="hidden sm:inline">Pausar</span>
          </button>

          <button
            type="button"
            onClick={onReset}
            disabled={!canReset}
            title="Reiniciar CPU, memoria y registros"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-md bg-white border border-slate-300 text-black hover:bg-slate-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5 text-black" />
            <span className="hidden sm:inline">Reiniciar</span>
          </button>
        </div>

        {/* Right: User Interface Toggle & Speed Slider */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onToggleUserInterface}
            title="Mostrar u ocultar la Interfaz de Usuario (Pantalla y Periféricos)"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-md border whitespace-nowrap transition-colors ${
              userInterfaceOpen
                ? 'bg-emerald-600 hover:bg-emerald-700 border-emerald-700 text-white'
                : 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-black'
            }`}
          >
            <Monitor className="w-3.5 h-3.5" />
            <span>Interfaz de Usuario</span>
          </button>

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
            <span className="text-[11px] font-mono font-semibold text-black w-12 text-right tabular-nums">
              {speedMs === 0 ? 'Máx' : `${speedMs}ms`}
            </span>
          </div>
        </div>
      </div>
    </header>
  );
};
