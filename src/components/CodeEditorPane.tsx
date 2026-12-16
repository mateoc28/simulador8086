import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import CodeMirror, { ReactCodeMirrorRef } from '@uiw/react-codemirror';
import { EditorView } from '@codemirror/view';
import { Cpu, FileCode2, FolderPlus, FolderUp, Landmark, X } from 'lucide-react';
import {
  asm8086Language,
  asmEditorBaseTheme,
  asmLightHighlight,
  createBreakpointExtension,
  debugHighlightField,
  setBreakpointsEffect,
  setDebugHighlightEffect,
} from '../ide/asmLanguage';
import { AsmFile, SimulatorState } from '../ide/types';

export interface CodeEditorHandle {
  jumpToLine: (lineNumber: number) => void;
}

interface CodeEditorPaneProps {
  files: AsmFile[];
  openFileIds: string[];
  activeFile: AsmFile | null;
  simState: SimulatorState;
  isDebugFocus: boolean;
  activeLine: number | null;
  errorLines: number[];
  onSelectTab: (fileId: string) => void;
  onCloseTab: (fileId: string) => void;
  onChangeContent: (content: string) => void;
  onToggleBreakpoint: (lineNumber: number) => void;
  onNewProject: () => void;
  onCreateComHelloWorld: () => void;
  onOpenMainAtmProject?: () => void;
  onImportAsm: () => void;
}

export const CodeEditorPane = forwardRef<CodeEditorHandle, CodeEditorPaneProps>(
  (
    {
      files,
      openFileIds,
      activeFile,
      simState,
      isDebugFocus,
      activeLine,
      errorLines,
      onSelectTab,
      onCloseTab,
      onChangeContent,
      onToggleBreakpoint,
      onNewProject,
      onCreateComHelloWorld,
      onOpenMainAtmProject,
      onImportAsm,
    },
    ref,
  ) => {
    const cmRef = useRef<ReactCodeMirrorRef>(null);
    const toggleBpRef = useRef(onToggleBreakpoint);
    toggleBpRef.current = onToggleBreakpoint;

    useImperativeHandle(ref, () => ({
      jumpToLine(lineNumber: number) {
        const view = cmRef.current?.view;
        if (!view) return;
        const clamped = Math.max(1, Math.min(lineNumber, view.state.doc.lines));
        const line = view.state.doc.line(clamped);
        view.dispatch({
          selection: { anchor: line.from },
          effects: EditorView.scrollIntoView(line.from, { y: 'center' }),
        });
        view.focus();
      },
    }));

    const extensions = useMemo(
      () => [
        asm8086Language,
        asmLightHighlight,
        asmEditorBaseTheme,
        debugHighlightField,
        createBreakpointExtension((lineNum) => toggleBpRef.current(lineNum)),
      ],
      [],
    );

    const activeFileBreakpoints = activeFile?.breakpoints;
    const activeFileId = activeFile?.id;

    useEffect(() => {
      const view = cmRef.current?.view;
      if (!view || !activeFileBreakpoints) return;
      view.dispatch({
        effects: [
          setDebugHighlightEffect.of({ activeLine, errorLines }),
          setBreakpointsEffect.of(activeFileBreakpoints),
        ],
      });
    }, [activeLine, errorLines, activeFileBreakpoints, activeFileId]);

    useEffect(() => {
      const view = cmRef.current?.view;
      if (!view || !activeLine) return;
      if (activeLine >= 1 && activeLine <= view.state.doc.lines) {
        const line = view.state.doc.line(activeLine);
        view.dispatch({
          effects: EditorView.scrollIntoView(line.from, { y: 'nearest' }),
        });
      }
    }, [activeLine]);

    if (!activeFile) {
      return (
        <div className="flex-1 flex flex-col items-center justify-center bg-slate-50/70 p-6 min-w-0 min-h-0 text-black">
          <div className="max-w-lg w-full rounded-2xl border border-slate-300 bg-white p-7 shadow-sm text-center space-y-5">
            <div className="mx-auto w-12 h-12 rounded-xl bg-sky-100 border border-sky-200 flex items-center justify-center">
              <Cpu className="w-6 h-6 text-sky-700" />
            </div>
            <div className="space-y-1.5">
              <h1 className="text-lg font-bold text-black">
                Simulador Intel 8086
              </h1>
              <p className="text-sm text-slate-700 leading-relaxed">
                Entorno de arquitectura x86 para programas{' '}
                <span className="font-mono font-bold">.COM</span> (
                <span className="font-mono">ORG 100h</span>), interrupciones{' '}
                <span className="font-mono font-bold">INT 10h / 21h</span> y nuestro
                proyecto principal de{' '}
                <span className="font-semibold text-slate-900">
                  Cajero Automático ATM (Puertos 110–118)
                </span>
                .
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              {onOpenMainAtmProject && (
                <button
                  type="button"
                  onClick={onOpenMainAtmProject}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold shadow-xs transition-colors cursor-pointer"
                >
                  <Landmark className="w-4 h-4" />
                  <span>Abrir Proyecto Principal: Cajero ATM</span>
                </button>
              )}
              <button
                type="button"
                onClick={onCreateComHelloWorld}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-sm font-bold shadow-xs transition-colors cursor-pointer"
              >
                <FolderPlus className="w-4 h-4" />
                <span>Nuevo Proyecto (.COM)</span>
              </button>
              <button
                type="button"
                onClick={onNewProject}
                className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-black text-sm font-semibold transition-colors cursor-pointer"
              >
                <span>Plantillas...</span>
              </button>
              <button
                type="button"
                onClick={onImportAsm}
                className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-black text-sm font-semibold transition-colors cursor-pointer"
              >
                <FolderUp className="w-4 h-4" />
                <span>Abrir (.com / .asm)</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    const openFiles = openFileIds
      .map((id) => files.find((f) => f.id === id))
      .filter((f): f is AsmFile => Boolean(f));

    return (
      <div className="flex flex-col flex-1 min-w-0 min-h-0 bg-white">
        {/* Header Bar: Focused debug bar OR Open File Tabs */}
        {isDebugFocus ? (
          <div className="flex items-center justify-between bg-sky-50 border-b border-sky-200 px-3 py-1.5 text-xs text-black">
            <div className="flex items-center gap-2 font-semibold">
              <FileCode2 className="w-4 h-4 text-sky-700" />
              <span className="font-mono text-[13px]">{activeFile.name}</span>
              <span className="px-2 py-0.5 rounded bg-sky-600 text-white text-[11px] font-bold">
                Modo Ejecución / Depuración
              </span>
            </div>
            <div className="font-mono text-xs font-semibold text-black">
              {activeLine ? `Línea actual: ${activeLine}` : 'Ejecución finalizada'}
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between bg-slate-50 border-b border-slate-300 px-1.5 min-h-[36px] overflow-x-auto">
            <div className="flex items-center gap-0.5">
              {openFiles.map((file) => {
                const isActive = file.id === activeFile.id;
                return (
                  <div
                    key={file.id}
                    onClick={() => onSelectTab(file.id)}
                    className={`group flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer border-b-2 transition-colors ${
                      isActive
                        ? 'bg-white border-sky-600 text-black font-bold'
                        : 'border-transparent text-black hover:bg-slate-200/60'
                    }`}
                  >
                    <FileCode2 className="w-3.5 h-3.5 text-sky-700 shrink-0" />
                    <span className="font-mono text-[12.5px]">{file.name}</span>
                    {isActive && simState === 'EDITANDO' && (
                      <span
                        className="w-2 h-2 rounded-full bg-amber-600"
                        title="Modificado desde la última compilación"
                      />
                    )}
                    {openFiles.length > 1 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onCloseTab(file.id);
                        }}
                        className="p-0.5 rounded opacity-70 hover:opacity-100 hover:bg-slate-200"
                      >
                        <X className="w-3 h-3 text-black" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="hidden lg:flex items-center gap-3 px-2 text-xs font-medium text-slate-700 shrink-0">
              <span>Clic en el margen izquierdo para breakpoint</span>
              {activeFile.breakpoints.length > 0 && (
                <span className="px-2 py-0.5 rounded bg-red-100 text-red-900 font-bold">
                  {activeFile.breakpoints.length} BP
                </span>
              )}
            </div>
          </div>
        )}

        {/* CodeMirror 6 */}
        <div className="flex-1 min-h-0 overflow-hidden">
          <CodeMirror
            ref={cmRef}
            value={activeFile.content}
            height="100%"
            theme="light"
            extensions={extensions}
            onChange={onChangeContent}
            readOnly={isDebugFocus}
            basicSetup={{
              lineNumbers: true,
              highlightActiveLineGutter: true,
              highlightActiveLine: !isDebugFocus,
              foldGutter: false,
              autocompletion: false,
              indentOnInput: true,
              bracketMatching: true,
            }}
            className="h-full"
          />
        </div>
      </div>
    );
  },
);

CodeEditorPane.displayName = 'CodeEditorPane';
