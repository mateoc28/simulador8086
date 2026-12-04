import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import CodeMirror, { ReactCodeMirrorRef } from '@uiw/react-codemirror';
import { EditorView } from '@codemirror/view';
import { FileCode2, X } from 'lucide-react';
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
  activeFile: AsmFile;
  simState: SimulatorState;
  isDebugFocus: boolean;
  activeLine: number | null;
  errorLines: number[];
  onSelectTab: (fileId: string) => void;
  onCloseTab: (fileId: string) => void;
  onChangeContent: (content: string) => void;
  onToggleBreakpoint: (lineNumber: number) => void;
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

    useEffect(() => {
      const view = cmRef.current?.view;
      if (!view) return;
      view.dispatch({
        effects: [
          setDebugHighlightEffect.of({ activeLine, errorLines }),
          setBreakpointsEffect.of(activeFile.breakpoints),
        ],
      });
    }, [activeLine, errorLines, activeFile.breakpoints, activeFile.id]);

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

    const openFiles = openFileIds
      .map((id) => files.find((f) => f.id === id))
      .filter((f): f is AsmFile => Boolean(f));

    return (
      <div className="flex flex-col flex-1 min-w-0 min-h-0 bg-white">
        {/* Header Bar: Focused debug bar OR Open File Tabs */}
        {isDebugFocus ? (
          <div className="flex items-center justify-between bg-sky-50 border-b border-sky-200 px-3 py-1.5 text-xs text-black">
            <div className="flex items-center gap-2 font-semibold">
              <FileCode2 className="w-3.5 h-3.5 text-sky-700" />
              <span className="font-mono">{activeFile.name}</span>
              <span className="px-2 py-0.5 rounded bg-sky-600 text-white text-[10.5px] font-bold">
                Modo Ejecución / Depuración
              </span>
            </div>
            <div className="font-mono text-[11px] font-semibold text-black">
              {activeLine ? `Línea actual: ${activeLine}` : 'Ejecución finalizada'}
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between bg-slate-50 border-b border-slate-300 px-1.5 min-h-[34px] overflow-x-auto">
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
                    <span className="font-mono text-[11.5px]">{file.name}</span>
                    {isActive && simState === 'EDITANDO' && (
                      <span
                        className="w-1.5 h-1.5 rounded-full bg-amber-600"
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

            <div className="hidden lg:flex items-center gap-3 px-2 text-[11px] font-medium text-black shrink-0">
              <span>Clic en el margen izquierdo para breakpoint</span>
              {activeFile.breakpoints.length > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-red-100 text-red-900 font-bold">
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
