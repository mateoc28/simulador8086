import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AssembledProgram,
  AsmDiagnostic,
  Assembler8086,
  BufferedIoDevice,
  Cpu8086,
  PendingInputState,
} from './core';
import { BottomDockPane } from './components/BottomDockPane';
import { CodeEditorHandle, CodeEditorPane } from './components/CodeEditorPane';
import { CpuInspectorPane, CpuSnapshot } from './components/CpuInspectorPane';
import { NewProjectModal } from './components/NewProjectModal';
import { ProjectExplorer } from './components/ProjectExplorer';
import { Toolbar } from './components/Toolbar';
import {
  createProjectFromTemplate,
  downloadAsmFile,
  downloadProjectZip,
  loadWorkspaceFromStorage,
  saveWorkspaceToStorage,
  uid,
} from './ide/storage';
import { ProjectTemplate } from './ide/templates';
import { AsmFile, BottomTabId, SimulatorState } from './ide/types';

function buildSnapshot(cpu: Cpu8086, lastText: string, tick: number): CpuSnapshot {
  return {
    registers: cpu.getRegisters().snapshot16(),
    flags: cpu.getFlags().snapshot(),
    flagsValue: cpu.getFlags().getValue(),
    changedRegisters: cpu.getRegisters().getChangedRegisters(),
    readRegisters: cpu.getRegisters().getReadRegisters(),
    changedFlags: cpu.getFlags().getChangedFlags(),
    touchedFlags: cpu.getFlags().getTouchedFlags(),
    lastInstructionIp: cpu.getLastInstructionIp(),
    lastInstructionText: lastText,
    executedInstructions: cpu.getExecutedInstructions(),
    cycleTick: tick,
  };
}

export function App() {
  const [workspace, setWorkspace] = useState(() => loadWorkspaceFromStorage());
  const [explorerOpen, setExplorerOpen] = useState(true);
  const [newProjectOpen, setNewProjectOpen] = useState(false);

  const ioRef = useRef<BufferedIoDevice>(new BufferedIoDevice());
  const cpuRef = useRef<Cpu8086>(new Cpu8086(ioRef.current));
  const assemblerRef = useRef<Assembler8086>(new Assembler8086());

  const [simState, setSimState] = useState<SimulatorState>('EDITANDO');
  const [assembledProgram, setAssembledProgram] = useState<AssembledProgram | null>(null);
  const [diagnostics, setDiagnostics] = useState<readonly AsmDiagnostic[]>([]);
  const [speedMs, setSpeedMs] = useState(200);
  const [activeBottomTab, setActiveBottomTab] = useState<BottomTabId>('console');
  const [consoleOutput, setConsoleOutput] = useState('');
  const [pendingInput, setPendingInput] = useState<PendingInputState | null>(null);
  const [memoryVersion, setMemoryVersion] = useState(0);
  const [cpuSnapshot, setCpuSnapshot] = useState<CpuSnapshot>(() =>
    buildSnapshot(cpuRef.current, 'Listo para compilar', 0),
  );

  const editorRef = useRef<CodeEditorHandle>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const runTimerRef = useRef<number | null>(null);
  const simStateRef = useRef<SimulatorState>(simState);
  simStateRef.current = simState;
  const speedRef = useRef(speedMs);
  speedRef.current = speedMs;
  const programRef = useRef<AssembledProgram | null>(assembledProgram);
  programRef.current = assembledProgram;
  const resumeAfterInputRef = useRef(false);

  const activeProject = useMemo(
    () =>
      workspace.projects.find((p) => p.id === workspace.activeProjectId) ?? workspace.projects[0],
    [workspace],
  );

  const activeFile = useMemo(
    () =>
      activeProject.files.find((f) => f.id === activeProject.activeFileId) ??
      activeProject.files[0],
    [activeProject],
  );

  // En modo Ejecución, Paso a Paso o Terminado activamos Modo Enfoque (oculta explorador y menú de archivos)
  const isDebugFocus =
    simState === 'EJECUTANDO' || simState === 'PAUSADO' || simState === 'TERMINADO';

  useEffect(() => {
    saveWorkspaceToStorage(workspace);
  }, [workspace]);

  // Asegurar modo claro limpio
  useEffect(() => {
    document.documentElement.classList.remove('dark');
  }, []);

  const stopRunTimer = useCallback(() => {
    if (runTimerRef.current !== null) {
      window.clearTimeout(runTimerRef.current);
      runTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => stopRunTimer(), [stopRunTimer]);

  const syncBreakpointsToCpu = useCallback((program: AssembledProgram | null, file: AsmFile) => {
    const cpu = cpuRef.current;
    if (!program || !program.success) {
      cpu.clearBreakpoints();
      return;
    }
    const offsets: number[] = [];
    for (const lineNum of file.breakpoints) {
      const addr = program.lineToAddress[lineNum];
      if (addr !== undefined) {
        offsets.push(addr);
      }
    }
    cpu.setBreakpoints(offsets);
  }, []);

  const refreshViewFromCpu = useCallback((lastText: string) => {
    const cpu = cpuRef.current;
    const io = ioRef.current;
    setConsoleOutput(io.getOutput());
    setPendingInput(cpu.getPendingInput());
    setMemoryVersion((v) => v + 1);
    setCpuSnapshot((prev) => buildSnapshot(cpu, lastText, prev.cycleTick + 1));
  }, []);

  const handleCompile = useCallback(() => {
    stopRunTimer();
    resumeAfterInputRef.current = false;

    const prog = assemblerRef.current.assemble(activeFile.content);
    setDiagnostics(prog.diagnostics);

    if (!prog.success) {
      setAssembledProgram(null);
      setSimState('ERROR_COMPILACION');
      setActiveBottomTab('diagnostics');
      return;
    }

    ioRef.current.reset();
    cpuRef.current.loadProgram(prog);
    syncBreakpointsToCpu(prog, activeFile);

    setAssembledProgram(prog);
    setSimState('COMPILADO_OK');
    const firstIp = prog.initialIp;
    const firstLine = prog.addressToLine[firstIp];
    const firstText = firstLine ? prog.lineToSource[firstLine] : 'Compilado OK';
    refreshViewFromCpu(firstText || 'Compilado OK');
  }, [activeFile, refreshViewFromCpu, stopRunTimer, syncBreakpointsToCpu]);

  const executeSingleStep = useCallback((): 'ok' | 'halted' | 'input' => {
    const cpu = cpuRef.current;
    const prog = programRef.current;
    if (!prog || cpu.isHalted()) return 'halted';

    const ipBefore = cpu.getRegisters().get('IP', false);
    const lineBefore = prog.addressToLine[ipBefore];
    const instrText = lineBefore
      ? prog.lineToSource[lineBefore]
      : `IP=${ipBefore.toString(16).toUpperCase()}h`;

    cpu.step();

    const pending = cpu.getPendingInput();
    if (pending) {
      refreshViewFromCpu(`${instrText} (esperando entrada)`);
      setActiveBottomTab('console');
      return 'input';
    }

    if (cpu.isHalted()) {
      const reason = cpu.getHaltReason();
      refreshViewFromCpu(reason ? `${instrText} — ${reason}` : instrText);
      return 'halted';
    }

    refreshViewFromCpu(instrText);
    return 'ok';
  }, [refreshViewFromCpu]);

  const handleStep = useCallback(() => {
    if (simState !== 'COMPILADO_OK' && simState !== 'PAUSADO') return;
    if (cpuRef.current.getPendingInput()) return;

    const outcome = executeSingleStep();
    if (outcome === 'halted') {
      setSimState('TERMINADO');
    } else {
      setSimState('PAUSADO');
    }
  }, [executeSingleStep, simState]);

  const scheduleNextRunTick = useCallback(() => {
    stopRunTimer();
    const delay = speedRef.current;

    runTimerRef.current = window.setTimeout(() => {
      if (simStateRef.current !== 'EJECUTANDO') return;
      const cpu = cpuRef.current;
      const prog = programRef.current;
      if (!prog) return;

      if (delay === 0) {
        let lastInstr = '';
        for (let i = 0; i < 200; i++) {
          if (cpu.isHalted() || cpu.getPendingInput()) break;
          if (i > 0 && cpu.getBreakpoints().has(cpu.getRegisters().get('IP', false))) {
            refreshViewFromCpu(lastInstr || 'Breakpoint alcanzado');
            setSimState('PAUSADO');
            return;
          }
          const ipBefore = cpu.getRegisters().get('IP', false);
          const lineBefore = prog.addressToLine[ipBefore];
          lastInstr = lineBefore ? prog.lineToSource[lineBefore] : lastInstr;
          cpu.step();
        }

        if (cpu.getPendingInput()) {
          resumeAfterInputRef.current = true;
          refreshViewFromCpu(`${lastInstr} (esperando entrada)`);
          setSimState('PAUSADO');
          setActiveBottomTab('console');
          return;
        }
        if (cpu.isHalted()) {
          refreshViewFromCpu(cpu.getHaltReason() || lastInstr);
          setSimState('TERMINADO');
          return;
        }
        refreshViewFromCpu(lastInstr);
        scheduleNextRunTick();
      } else {
        const ipNow = cpu.getRegisters().get('IP', false);
        if (cpu.getExecutedInstructions() > 0 && cpu.getBreakpoints().has(ipNow)) {
          const lineNow = prog.addressToLine[ipNow];
          refreshViewFromCpu(`Breakpoint en línea ${lineNow ?? '?'}`);
          setSimState('PAUSADO');
          return;
        }

        const outcome = executeSingleStep();
        if (outcome === 'halted') {
          setSimState('TERMINADO');
          return;
        }
        if (outcome === 'input') {
          resumeAfterInputRef.current = true;
          setSimState('PAUSADO');
          return;
        }
        scheduleNextRunTick();
      }
    }, Math.max(4, delay));
  }, [executeSingleStep, refreshViewFromCpu, stopRunTimer]);

  const handleRun = useCallback(() => {
    if (simState !== 'COMPILADO_OK' && simState !== 'PAUSADO') return;
    if (cpuRef.current.getPendingInput()) {
      setActiveBottomTab('console');
      return;
    }

    const cpu = cpuRef.current;
    const prog = programRef.current;
    if (prog && simState === 'PAUSADO' && cpu.getBreakpoints().has(cpu.getRegisters().get('IP', false))) {
      const outcome = executeSingleStep();
      if (outcome === 'halted') {
        setSimState('TERMINADO');
        return;
      }
      if (outcome === 'input') {
        resumeAfterInputRef.current = true;
        setSimState('PAUSADO');
        return;
      }
    }

    setSimState('EJECUTANDO');
    simStateRef.current = 'EJECUTANDO';
    scheduleNextRunTick();
  }, [executeSingleStep, scheduleNextRunTick, simState]);

  const handlePause = useCallback(() => {
    if (simState !== 'EJECUTANDO') return;
    stopRunTimer();
    resumeAfterInputRef.current = false;
    setSimState('PAUSADO');
  }, [simState, stopRunTimer]);

  const handleReset = useCallback(() => {
    stopRunTimer();
    resumeAfterInputRef.current = false;
    const prog = programRef.current;
    if (prog && prog.success) {
      ioRef.current.reset();
      cpuRef.current.loadProgram(prog);
      syncBreakpointsToCpu(prog, activeFile);
      setSimState('COMPILADO_OK');
      const firstLine = prog.addressToLine[prog.initialIp];
      refreshViewFromCpu(firstLine ? prog.lineToSource[firstLine] : 'CPU reiniciada');
    } else {
      ioRef.current.reset();
      cpuRef.current.reset();
      setSimState('EDITANDO');
      refreshViewFromCpu('CPU reiniciada');
    }
  }, [activeFile, refreshViewFromCpu, stopRunTimer, syncBreakpointsToCpu]);

  const handleExitDebugFocus = useCallback(() => {
    stopRunTimer();
    resumeAfterInputRef.current = false;
    const prog = programRef.current;
    if (prog && prog.success) {
      ioRef.current.reset();
      cpuRef.current.loadProgram(prog);
      syncBreakpointsToCpu(prog, activeFile);
      setSimState('COMPILADO_OK');
      const firstLine = prog.addressToLine[prog.initialIp];
      refreshViewFromCpu(firstLine ? prog.lineToSource[firstLine] : 'Listo para ejecutar');
    } else {
      setSimState('EDITANDO');
    }
  }, [activeFile, refreshViewFromCpu, stopRunTimer, syncBreakpointsToCpu]);

  const handleSubmitInputChar = useCallback(
    (ch: string) => {
      cpuRef.current.provideInputChar(ch);
      refreshViewFromCpu(`Entrada carácter '${ch}'`);
      if (resumeAfterInputRef.current) {
        resumeAfterInputRef.current = false;
        setSimState('EJECUTANDO');
        simStateRef.current = 'EJECUTANDO';
        scheduleNextRunTick();
      }
    },
    [refreshViewFromCpu, scheduleNextRunTick],
  );

  const handleSubmitInputLine = useCallback(
    (line: string) => {
      cpuRef.current.provideInputLine(line);
      refreshViewFromCpu(`Entrada línea "${line}"`);
      if (resumeAfterInputRef.current) {
        resumeAfterInputRef.current = false;
        setSimState('EJECUTANDO');
        simStateRef.current = 'EJECUTANDO';
        scheduleNextRunTick();
      }
    },
    [refreshViewFromCpu, scheduleNextRunTick],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F5') {
        e.preventDefault();
        if (!isDebugFocus) handleCompile();
      } else if (e.key === 'F6') {
        e.preventDefault();
        handleStep();
      } else if (e.key === 'F9') {
        e.preventDefault();
        if (simStateRef.current === 'EJECUTANDO') handlePause();
        else handleRun();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleCompile, handlePause, handleRun, handleStep, isDebugFocus]);

  const invalidateCompiledState = useCallback(() => {
    stopRunTimer();
    resumeAfterInputRef.current = false;
    setAssembledProgram(null);
    setDiagnostics([]);
    setSimState('EDITANDO');
    setPendingInput(null);
  }, [stopRunTimer]);

  const handleEditorChange = useCallback(
    (newContent: string) => {
      setWorkspace((prev) => ({
        ...prev,
        projects: prev.projects.map((p) =>
          p.id !== activeProject.id
            ? p
            : {
                ...p,
                updatedAt: Date.now(),
                files: p.files.map((f) =>
                  f.id !== activeFile.id ? f : { ...f, content: newContent },
                ),
              },
        ),
      }));

      if (simStateRef.current !== 'EDITANDO') {
        invalidateCompiledState();
      }
    },
    [activeFile.id, activeProject.id, invalidateCompiledState],
  );

  const handleToggleBreakpoint = useCallback(
    (lineNumber: number) => {
      let updatedFile: AsmFile | null = null;
      setWorkspace((prev) => ({
        ...prev,
        projects: prev.projects.map((p) => {
          if (p.id !== activeProject.id) return p;
          return {
            ...p,
            files: p.files.map((f) => {
              if (f.id !== activeFile.id) return f;
              const exists = f.breakpoints.includes(lineNumber);
              const nextBps = exists
                ? f.breakpoints.filter((b) => b !== lineNumber)
                : [...f.breakpoints, lineNumber].sort((a, b) => a - b);
              updatedFile = { ...f, breakpoints: nextBps };
              return updatedFile;
            }),
          };
        }),
      }));

      if (updatedFile && programRef.current) {
        syncBreakpointsToCpu(programRef.current, updatedFile);
      }
    },
    [activeFile.id, activeProject.id, syncBreakpointsToCpu],
  );

  const handleSelectFile = useCallback(
    (projectId: string, fileId: string) => {
      if (projectId === activeProject.id && fileId === activeFile.id) return;
      invalidateCompiledState();
      setWorkspace((prev) => ({
        ...prev,
        activeProjectId: projectId,
        projects: prev.projects.map((p) => {
          if (p.id !== projectId) return p;
          const openFileIds = p.openFileIds.includes(fileId)
            ? p.openFileIds
            : [...p.openFileIds, fileId];
          return { ...p, activeFileId: fileId, openFileIds };
        }),
      }));
    },
    [activeFile.id, activeProject.id, invalidateCompiledState],
  );

  const handleCloseTab = useCallback(
    (fileId: string) => {
      if (activeProject.openFileIds.length <= 1) return;
      const nextOpen = activeProject.openFileIds.filter((id) => id !== fileId);
      const nextActive =
        activeProject.activeFileId === fileId
          ? nextOpen[nextOpen.length - 1]
          : activeProject.activeFileId;
      if (activeProject.activeFileId === fileId) {
        invalidateCompiledState();
      }
      setWorkspace((prev) => ({
        ...prev,
        projects: prev.projects.map((p) =>
          p.id !== activeProject.id ? p : { ...p, openFileIds: nextOpen, activeFileId: nextActive },
        ),
      }));
    },
    [activeProject, invalidateCompiledState],
  );

  const handleCreateProject = useCallback(
    (template: ProjectTemplate, projectName: string) => {
      invalidateCompiledState();
      const created = createProjectFromTemplate(template, projectName);
      setWorkspace((prev) => ({
        projects: [...prev.projects, created],
        activeProjectId: created.id,
      }));
    },
    [invalidateCompiledState],
  );

  const handleCreateFile = useCallback(
    (projectId: string, fileName: string) => {
      invalidateCompiledState();
      const newFile: AsmFile = {
        id: uid('file'),
        name: fileName,
        content: `; ${fileName}\nORG 100h\n\nMOV AX, 0\nHLT\n`,
        breakpoints: [],
      };
      setWorkspace((prev) => ({
        ...prev,
        activeProjectId: projectId,
        projects: prev.projects.map((p) =>
          p.id !== projectId
            ? p
            : {
                ...p,
                activeFileId: newFile.id,
                openFileIds: [...p.openFileIds, newFile.id],
                files: [...p.files, newFile],
              },
        ),
      }));
    },
    [invalidateCompiledState],
  );

  const handleDeleteFile = useCallback(
    (projectId: string, fileId: string) => {
      const proj = workspace.projects.find((p) => p.id === projectId);
      if (!proj || proj.files.length <= 1) return;
      if (projectId === activeProject.id && fileId === activeFile.id) {
        invalidateCompiledState();
      }
      setWorkspace((prev) => ({
        ...prev,
        projects: prev.projects.map((p) => {
          if (p.id !== projectId) return p;
          const remaining = p.files.filter((f) => f.id !== fileId);
          const openIds = p.openFileIds.filter((id) => id !== fileId);
          const nextActive = p.activeFileId === fileId ? remaining[0].id : p.activeFileId;
          return {
            ...p,
            files: remaining,
            openFileIds: openIds.length > 0 ? openIds : [remaining[0].id],
            activeFileId: nextActive,
          };
        }),
      }));
    },
    [activeFile.id, activeProject.id, invalidateCompiledState, workspace.projects],
  );

  const handleDeleteProject = useCallback(
    (projectId: string) => {
      if (workspace.projects.length <= 1) return;
      if (projectId === activeProject.id) {
        invalidateCompiledState();
      }
      setWorkspace((prev) => {
        const remaining = prev.projects.filter((p) => p.id !== projectId);
        return {
          projects: remaining,
          activeProjectId:
            prev.activeProjectId === projectId ? remaining[0].id : prev.activeProjectId,
        };
      });
    },
    [activeProject.id, invalidateCompiledState, workspace.projects.length],
  );

  const handleImportAsm = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFilePicked = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      const text = await file.text();
      invalidateCompiledState();
      const imported: AsmFile = {
        id: uid('file'),
        name: file.name,
        content: text,
        breakpoints: [],
      };
      setWorkspace((prev) => ({
        ...prev,
        projects: prev.projects.map((p) =>
          p.id !== activeProject.id
            ? p
            : {
                ...p,
                activeFileId: imported.id,
                openFileIds: [...p.openFileIds, imported.id],
                files: [...p.files, imported],
              },
        ),
      }));
    },
    [activeProject.id, invalidateCompiledState],
  );

  const activeExecutionLine = useMemo(() => {
    if (
      !assembledProgram ||
      !assembledProgram.success ||
      (simState !== 'COMPILADO_OK' && simState !== 'EJECUTANDO' && simState !== 'PAUSADO')
    ) {
      return null;
    }
    const ip = cpuSnapshot.registers.IP;
    return assembledProgram.addressToLine[ip] ?? null;
  }, [assembledProgram, cpuSnapshot.registers.IP, simState]);

  const errorLines = useMemo(
    () =>
      simState === 'ERROR_COMPILACION'
        ? diagnostics.filter((d) => d.severity === 'ERROR').map((d) => d.lineNumber)
        : [],
    [diagnostics, simState],
  );

  const canExecute = (simState === 'COMPILADO_OK' || simState === 'PAUSADO') && !pendingInput;

  return (
    <div className="h-screen w-screen flex flex-col bg-white text-black overflow-hidden">
      <input
        ref={fileInputRef}
        type="file"
        accept=".asm,.ASM,.txt"
        className="hidden"
        onChange={handleFilePicked}
      />

      <Toolbar
        simState={simState}
        isDebugFocus={isDebugFocus}
        speedMs={speedMs}
        explorerOpen={explorerOpen}
        canRun={canExecute}
        canStep={canExecute}
        canPause={simState === 'EJECUTANDO'}
        canReset={simState !== 'EDITANDO' && simState !== 'ERROR_COMPILACION'}
        activeProjectName={activeProject.name}
        activeFileName={activeFile.name}
        onToggleExplorer={() => setExplorerOpen((o) => !o)}
        onNewProject={() => setNewProjectOpen(true)}
        onImportAsm={handleImportAsm}
        onExportAsm={() => downloadAsmFile(activeFile.name, activeFile.content)}
        onExportZip={() => void downloadProjectZip(activeProject)}
        onCompile={handleCompile}
        onRun={handleRun}
        onStep={handleStep}
        onPause={handlePause}
        onReset={handleReset}
        onExitDebugFocus={handleExitDebugFocus}
        onChangeSpeed={setSpeedMs}
      />

      <div className="flex flex-1 min-h-0 overflow-hidden">
        {!isDebugFocus && explorerOpen && (
          <ProjectExplorer
            projects={workspace.projects}
            activeProjectId={activeProject.id}
            activeFileId={activeFile.id}
            onSelectFile={handleSelectFile}
            onNewProject={() => setNewProjectOpen(true)}
            onImportAsm={handleImportAsm}
            onCreateFile={handleCreateFile}
            onDeleteFile={handleDeleteFile}
            onDeleteProject={handleDeleteProject}
          />
        )}

        <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
          <CodeEditorPane
            ref={editorRef}
            files={activeProject.files}
            openFileIds={activeProject.openFileIds}
            activeFile={activeFile}
            simState={simState}
            isDebugFocus={isDebugFocus}
            activeLine={activeExecutionLine}
            errorLines={errorLines}
            onSelectTab={(fileId) => handleSelectFile(activeProject.id, fileId)}
            onCloseTab={handleCloseTab}
            onChangeContent={handleEditorChange}
            onToggleBreakpoint={handleToggleBreakpoint}
          />

          <BottomDockPane
            activeTab={activeBottomTab}
            onSelectTab={setActiveBottomTab}
            simState={simState}
            consoleOutput={consoleOutput}
            pendingInput={pendingInput}
            onSubmitInputChar={handleSubmitInputChar}
            onSubmitInputLine={handleSubmitInputLine}
            onClearConsole={() => {
              ioRef.current.clearScreen();
              setConsoleOutput('');
            }}
            memory={cpuRef.current.getMemory()}
            memoryVersion={memoryVersion}
            cs={cpuSnapshot.registers.CS}
            ip={cpuSnapshot.registers.IP}
            ds={cpuSnapshot.registers.DS}
            es={cpuSnapshot.registers.ES}
            ss={cpuSnapshot.registers.SS}
            sp={cpuSnapshot.registers.SP}
            diagnostics={diagnostics}
            onJumpToLine={(line) => editorRef.current?.jumpToLine(line)}
          />
        </main>

        <CpuInspectorPane snapshot={cpuSnapshot} />
      </div>

      <NewProjectModal
        open={newProjectOpen}
        onClose={() => setNewProjectOpen(false)}
        onCreate={handleCreateProject}
      />
    </div>
  );
}

export default App;
