import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AssembledProgram,
  AsmDiagnostic,
  Assembler8086,
  BufferedIoDevice,
  Cpu8086,
  CpuExecutionSnapshot,
  detectDeviceFromPorts,
  hasAtmPorts,
  PendingInputState,
  PeripheralBinding,
  VirtualDeviceKind,
} from './core';
import { BottomDockPane } from './components/BottomDockPane';
import { CodeEditorHandle, CodeEditorPane } from './components/CodeEditorPane';
import { CpuInspectorPane, CpuSnapshot } from './components/CpuInspectorPane';
import { NewProjectModal } from './components/NewProjectModal';
import { ProjectExplorer } from './components/ProjectExplorer';
import { ResizeHandle } from './components/ResizeHandle';
import { Toolbar } from './components/Toolbar';
import { UserInterfaceWindow } from './components/UserInterfaceWindow';
import {
  createDefaultComHelloWorldProject,
  createProjectFromTemplate,
  downloadAsmFile,
  downloadProjectZip,
  IdeLayoutSizes,
  loadDisplayPrefsFromStorage,
  loadLayoutFromStorage,
  loadWorkspaceFromStorage,
  saveDisplayPrefsToStorage,
  saveLayoutToStorage,
  saveWorkspaceToStorage,
  uid,
} from './ide/storage';
import { findExampleOrTemplateById, ProjectTemplate } from './ide/templates';
import { AsmFile, AsmProject, BottomTabId, DisplayFormatPrefs, SimulatorState } from './ide/types';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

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

type StepOutcome =
  | { kind: 'ok'; delayMs: number }
  | { kind: 'halted' }
  | { kind: 'input' }
  | { kind: 'rebooted' };

const MAX_UI_RUN_STEPS = 20_000;
const MAX_STEP_HISTORY = 120;

export function App() {
  const [workspace, setWorkspace] = useState(() => loadWorkspaceFromStorage());
  const [layout, setLayout] = useState<IdeLayoutSizes>(() => loadLayoutFromStorage());
  const [displayPrefs, setDisplayPrefs] = useState<DisplayFormatPrefs>(() =>
    loadDisplayPrefsFromStorage(),
  );
  const [explorerOpen, setExplorerOpen] = useState(true);
  const [newProjectOpen, setNewProjectOpen] = useState(false);

  const ioRef = useRef<BufferedIoDevice>(new BufferedIoDevice());
  const cpuRef = useRef<Cpu8086>(new Cpu8086(ioRef.current));
  const assemblerRef = useRef<Assembler8086>(new Assembler8086());

  const [simState, setSimState] = useState<SimulatorState>('EDITANDO');
  const [assembledProgram, setAssembledProgram] = useState<AssembledProgram | null>(null);
  const [diagnostics, setDiagnostics] = useState<readonly AsmDiagnostic[]>([]);
  const [speedMs, setSpeedMs] = useState(200);
  const [activeBottomTab, setActiveBottomTab] = useState<BottomTabId>('memory');
  const [userInterfaceOpen, setUserInterfaceOpen] = useState(false);
  const [consoleOutput, setConsoleOutput] = useState('');
  const [printerOutput, setPrinterOutput] = useState('');
  const [pendingInput, setPendingInput] = useState<PendingInputState | null>(null);
  const [memoryVersion, setMemoryVersion] = useState(0);
  const [deviceVersion, setDeviceVersion] = useState(0);
  const [detectedAppliance, setDetectedAppliance] = useState<VirtualDeviceKind | null>(null);
  const [userPeripherals, setUserPeripherals] = useState<PeripheralBinding[]>(() => {
    try {
      const raw = window.localStorage.getItem('sim8086_user_peripherals_v1');
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as PeripheralBinding[]) : [];
    } catch {
      return [];
    }
  });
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
  const runSessionStepsRef = useRef(0);
  const prevOutputLenRef = useRef(0);
  const prevPortActivityRef = useRef(false);
  const prevScreenAddressingRef = useRef(false);
  const prevPixelActiveRef = useRef(false);
  const prevAtmActiveRef = useRef(false);
  const lastDeviceTickRef = useRef(performance.now());

  const activeProject = useMemo(
    () =>
      workspace.projects.find((p) => p.id === workspace.activeProjectId) ??
      workspace.projects[0] ??
      null,
    [workspace],
  );

  const activeFile = useMemo(() => {
    if (!activeProject) return null;
    return (
      activeProject.files.find((f) => f.id === activeProject.activeFileId) ??
      activeProject.files[0] ??
      null
    );
  }, [activeProject]);

  const activeFileRef = useRef<AsmFile | null>(activeFile);
  activeFileRef.current = activeFile;

  const isAtmProgram = Boolean(
    activeProject?.templateId === 'cajero-atm-principal' ||
      (assembledProgram?.usedPorts && hasAtmPorts(assembledProgram.usedPorts)),
  );
  const isAtmProgramRef = useRef(isAtmProgram);
  isAtmProgramRef.current = isAtmProgram;

  const stepHistoryRef = useRef<Array<{ cpu: CpuExecutionSnapshot; instrText: string }>>([]);
  const [stepHistoryLen, setStepHistoryLen] = useState(0);

  const clearStepHistory = useCallback(() => {
    stepHistoryRef.current = [];
    setStepHistoryLen(0);
  }, []);

  // En modo Ejecución, Paso a Paso o Terminado activamos Modo Enfoque
  const isDebugFocus =
    Boolean(activeFile) &&
    (simState === 'EJECUTANDO' || simState === 'PAUSADO' || simState === 'TERMINADO');

  useEffect(() => {
    saveWorkspaceToStorage(workspace);
  }, [workspace]);

  useEffect(() => {
    saveLayoutToStorage(layout);
  }, [layout]);

  useEffect(() => {
    saveDisplayPrefsToStorage(displayPrefs);
  }, [displayPrefs]);

  const handleToggleDisplayPref = useCallback((key: 'hex' | 'dec' | 'bin' | 'ascii') => {
    setDisplayPrefs((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      if (!next.hex && !next.dec && !next.bin) {
        return prev;
      }
      return next;
    });
  }, []);

  // Asegurar modo claro limpio
  useEffect(() => {
    document.documentElement.classList.remove('dark');
  }, []);

  useEffect(() => {
    cpuRef.current.getDevices().setUserPeripherals(userPeripherals);
    setDeviceVersion((v) => v + 1);
    try {
      window.localStorage.setItem('sim8086_user_peripherals_v1', JSON.stringify(userPeripherals));
    } catch {
      // ignore storage quota errors
    }
  }, [userPeripherals]);

  const stopRunTimer = useCallback(() => {
    if (runTimerRef.current !== null) {
      window.clearTimeout(runTimerRef.current);
      runTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => stopRunTimer(), [stopRunTimer]);

  const syncBreakpointsToCpu = useCallback(
    (program: AssembledProgram | null, file: AsmFile | null) => {
      const cpu = cpuRef.current;
      if (!program || !program.success || !file) {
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
    },
    [],
  );

  const refreshViewFromCpu = useCallback((lastText: string) => {
    const cpu = cpuRef.current;
    const io = ioRef.current;
    const out = io.getOutput();
    const pending = cpu.getPendingInput();
    const portActive = cpu.getDevices().hasPortActivity();
    const screenActive = cpu.getVideo().usesScreenAddressing;
    const pixelActive = cpu.getDevices().pixelScreen.hasActivity();
    const atmActive = cpu.getDevices().getAtm().hasActivity();

    if (
      out.length > prevOutputLenRef.current ||
      pending ||
      (portActive && !prevPortActivityRef.current) ||
      (screenActive && !prevScreenAddressingRef.current) ||
      (pixelActive && !prevPixelActiveRef.current) ||
      (atmActive && !prevAtmActiveRef.current)
    ) {
      setUserInterfaceOpen(true);
    }
    prevOutputLenRef.current = out.length;
    prevPortActivityRef.current = portActive;
    prevScreenAddressingRef.current = screenActive;
    prevPixelActiveRef.current = pixelActive;
    prevAtmActiveRef.current = atmActive;

    setConsoleOutput(out);
    setPrinterOutput(io.getPrinterOutput());
    setPendingInput(pending);
    setMemoryVersion((v) => v + 1);
    setDeviceVersion((v) => v + 1);
    setCpuSnapshot((prev) => buildSnapshot(cpu, lastText, prev.cycleTick + 1));
  }, []);

  // Real-time hardware physics/animation loop while executing (cars, burner flame, microwave timer/dish)
  useEffect(() => {
    if (simState !== 'EJECUTANDO') return;
    lastDeviceTickRef.current = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const dt = Math.min(200, Math.max(10, now - lastDeviceTickRef.current));
      lastDeviceTickRef.current = now;
      cpuRef.current.getDevices().tick(dt);
      setDeviceVersion((v) => v + 1);
    }, 60);
    return () => window.clearInterval(timer);
  }, [simState]);

  const reportRuntimeLoopGuard = useCallback(
    (prog: AssembledProgram, ip: number) => {
      const lineNum = prog.addressToLine[ip] ?? 1;
      const srcLine = prog.lineToSource[lineNum] ?? '';
      const msg =
        'Posible bucle infinito en ejecución: el programa superó 20,000 instrucciones sin detenerse.';
      setDiagnostics((prev) => {
        if (prev.some((d) => d.message === msg)) return prev;
        return [
          ...prev,
          {
            lineNumber: lineNum,
            severity: 'WARNING',
            category: 'LOGIC',
            message: msg,
            suggestion:
              'Revisa saltos (JMP/Jcc/LOOP) o verifica que el programa termine con RET / INT 21h (AH=4Ch).',
            sourceLine: srcLine,
          },
        ];
      });
      refreshViewFromCpu('Pausado: posible bucle infinito (>20,000 instrucciones)');
      setSimState('PAUSADO');
    },
    [refreshViewFromCpu],
  );

  const handleCompile = useCallback(() => {
    if (!activeFile) return;
    stopRunTimer();
    clearStepHistory();
    resumeAfterInputRef.current = false;
    runSessionStepsRef.current = 0;
    prevOutputLenRef.current = 0;
    prevPortActivityRef.current = false;
    prevScreenAddressingRef.current = false;
    prevPixelActiveRef.current = false;
    prevAtmActiveRef.current = false;
    setUserInterfaceOpen(false);

    const prog = assemblerRef.current.assemble(activeFile.content);
    setDiagnostics(prog.diagnostics);

    if (!prog.success) {
      setAssembledProgram(null);
      setDetectedAppliance(null);
      setSimState('ERROR_COMPILACION');
      setActiveBottomTab('diagnostics');
      return;
    }

    ioRef.current.reset();
    cpuRef.current.loadProgram(prog);
    cpuRef.current.getDevices().setUserPeripherals(userPeripherals);
    syncBreakpointsToCpu(prog, activeFile);

    const detected = prog.usedPorts ? detectDeviceFromPorts(prog.usedPorts) : null;
    setDetectedAppliance(detected);

    setAssembledProgram(prog);
    setSimState('COMPILADO_OK');
    const firstIp = prog.initialIp;
    const firstLine = prog.addressToLine[firstIp];
    const firstText = firstLine ? prog.lineToSource[firstLine] : 'Compilado OK';
    refreshViewFromCpu(firstText || 'Compilado OK');
  }, [activeFile, refreshViewFromCpu, stopRunTimer, syncBreakpointsToCpu, userPeripherals]);

  const executeSingleStep = useCallback((): StepOutcome => {
    const cpu = cpuRef.current;
    const prog = programRef.current;
    if (!prog || cpu.isHalted()) return { kind: 'halted' };

    const ipBefore = cpu.getRegisters().get('IP', false);
    const lineBefore = prog.addressToLine[ipBefore];
    const instrText = lineBefore
      ? prog.lineToSource[lineBefore]
      : `IP=${ipBefore.toString(16).toUpperCase()}h`;

    if (!isAtmProgramRef.current) {
      const stack = stepHistoryRef.current;
      stack.push({ cpu: cpu.createSnapshot(), instrText });
      if (stack.length > MAX_STEP_HISTORY) {
        stack.shift();
      }
      setStepHistoryLen(stack.length);
    }

    cpu.step();

    if (cpu.consumeRebootRequest()) {
      clearStepHistory();
      ioRef.current.reset();
      cpu.loadProgram(prog);
      syncBreakpointsToCpu(prog, activeFileRef.current);
      refreshViewFromCpu(`${instrText} — Sistema reiniciado (INT 19h)`);
      return { kind: 'rebooted' };
    }

    const delayMs = cpu.consumePendingDelayMs();
    const pending = cpu.getPendingInput();
    if (pending) {
      refreshViewFromCpu(`${instrText} (esperando entrada)`);
      setUserInterfaceOpen(true);
      return { kind: 'input' };
    }

    if (cpu.isHalted()) {
      const reason = cpu.getHaltReason();
      refreshViewFromCpu(reason ? `${instrText} — ${reason}` : instrText);
      return { kind: 'halted' };
    }

    refreshViewFromCpu(instrText);
    return { kind: 'ok', delayMs };
  }, [clearStepHistory, refreshViewFromCpu, syncBreakpointsToCpu]);

  const handleStep = useCallback(() => {
    if (simState !== 'COMPILADO_OK' && simState !== 'PAUSADO') return;
    if (cpuRef.current.getPendingInput()) return;

    const outcome = executeSingleStep();
    if (outcome.kind === 'halted') {
      setSimState('TERMINADO');
    } else if (outcome.kind === 'rebooted') {
      setSimState('COMPILADO_OK');
    } else {
      setSimState('PAUSADO');
    }
  }, [executeSingleStep, simState]);

  const handleStepBack = useCallback(() => {
    if (isAtmProgramRef.current) return;
    if (simStateRef.current !== 'PAUSADO' && simStateRef.current !== 'TERMINADO') return;
    const stack = stepHistoryRef.current;
    if (stack.length === 0) return;

    const entry = stack.pop()!;
    setStepHistoryLen(stack.length);

    const cpu = cpuRef.current;
    cpu.restoreSnapshot(entry.cpu);

    prevOutputLenRef.current = ioRef.current.getOutput().length;
    prevPortActivityRef.current = cpu.getDevices().hasPortActivity();
    prevScreenAddressingRef.current = cpu.getVideo().usesScreenAddressing;
    prevPixelActiveRef.current = cpu.getDevices().pixelScreen.hasActivity();
    prevAtmActiveRef.current = cpu.getDevices().getAtm().hasActivity();

    const nextState: SimulatorState = stack.length === 0 ? 'COMPILADO_OK' : 'PAUSADO';
    setSimState(nextState);
    refreshViewFromCpu(`Retrocedido a: ${entry.instrText}`);
  }, [refreshViewFromCpu]);

  const scheduleNextRunTick = useCallback(
    (overrideDelayMs = 0) => {
      stopRunTimer();
      const baseDelay = speedRef.current;
      const progAtSchedule = programRef.current;
      const waitMs =
        overrideDelayMs > 0
          ? Math.min(5000, Math.max(4, overrideDelayMs))
          : baseDelay === 0 && progAtSchedule?.usesIoPorts
            ? 16
            : Math.max(4, baseDelay);

      runTimerRef.current = window.setTimeout(() => {
        if (simStateRef.current !== 'EJECUTANDO') return;
        const cpu = cpuRef.current;
        const prog = programRef.current;
        if (!prog) return;

        if (baseDelay === 0) {
          if (stepHistoryRef.current.length > 0) {
            clearStepHistory();
          }
          let lastInstr = '';
          let stepDelay = 0;
          let loopGuardHit = false;
          for (let i = 0; i < 200; i++) {
            if (cpu.isHalted() || cpu.getPendingInput()) break;
            if (!prog.usesIoPorts && runSessionStepsRef.current >= MAX_UI_RUN_STEPS) {
              loopGuardHit = true;
              break;
            }
            if (i > 0 && cpu.getBreakpoints().has(cpu.getRegisters().get('IP', false))) {
              refreshViewFromCpu(lastInstr || 'Breakpoint alcanzado');
              setSimState('PAUSADO');
              return;
            }
            const ipBefore = cpu.getRegisters().get('IP', false);
            const lineBefore = prog.addressToLine[ipBefore];
            lastInstr = lineBefore ? prog.lineToSource[lineBefore] : lastInstr;
            cpu.step();
            runSessionStepsRef.current++;

            if (cpu.consumeRebootRequest()) {
              ioRef.current.reset();
              cpu.loadProgram(prog);
              syncBreakpointsToCpu(prog, activeFileRef.current);
              refreshViewFromCpu(`${lastInstr} — Sistema reiniciado (INT 19h)`);
              setSimState('COMPILADO_OK');
              return;
            }

            const d = cpu.consumePendingDelayMs();
            if (d > 0) {
              stepDelay = d;
              break;
            }
          }

          if (loopGuardHit) {
            reportRuntimeLoopGuard(prog, cpu.getRegisters().get('IP', false));
            return;
          }

          if (cpu.getPendingInput()) {
            resumeAfterInputRef.current = true;
            refreshViewFromCpu(`${lastInstr} (esperando entrada)`);
            setSimState('PAUSADO');
            setUserInterfaceOpen(true);
            return;
          }
          if (cpu.isHalted()) {
            refreshViewFromCpu(cpu.getHaltReason() || lastInstr);
            setSimState('TERMINADO');
            return;
          }
          refreshViewFromCpu(lastInstr);
          scheduleNextRunTick(stepDelay);
        } else {
          const ipNow = cpu.getRegisters().get('IP', false);
          if (cpu.getExecutedInstructions() > 0 && cpu.getBreakpoints().has(ipNow)) {
            const lineNow = prog.addressToLine[ipNow];
            refreshViewFromCpu(`Breakpoint en línea ${lineNow ?? '?'}`);
            setSimState('PAUSADO');
            return;
          }
          if (!prog.usesIoPorts && runSessionStepsRef.current >= MAX_UI_RUN_STEPS) {
            reportRuntimeLoopGuard(prog, ipNow);
            return;
          }

          const outcome = executeSingleStep();
          runSessionStepsRef.current++;
          if (outcome.kind === 'halted') {
            setSimState('TERMINADO');
            return;
          }
          if (outcome.kind === 'rebooted') {
            setSimState('COMPILADO_OK');
            return;
          }
          if (outcome.kind === 'input') {
            resumeAfterInputRef.current = true;
            setSimState('PAUSADO');
            return;
          }
          scheduleNextRunTick(outcome.delayMs);
        }
      }, waitMs);
    },
    [
      clearStepHistory,
      executeSingleStep,
      refreshViewFromCpu,
      reportRuntimeLoopGuard,
      stopRunTimer,
      syncBreakpointsToCpu,
    ],
  );

  const handleRun = useCallback(() => {
    if (simState !== 'COMPILADO_OK' && simState !== 'PAUSADO') return;
    if (cpuRef.current.getPendingInput()) {
      setUserInterfaceOpen(true);
      return;
    }

    runSessionStepsRef.current = 0;
    const cpu = cpuRef.current;
    const prog = programRef.current;

    const detected = prog?.usedPorts ? detectDeviceFromPorts(prog.usedPorts) : null;
    setDetectedAppliance(detected);
    setUserInterfaceOpen(true);

    if (
      prog &&
      simState === 'PAUSADO' &&
      cpu.getBreakpoints().has(cpu.getRegisters().get('IP', false))
    ) {
      const outcome = executeSingleStep();
      if (outcome.kind === 'halted') {
        setSimState('TERMINADO');
        return;
      }
      if (outcome.kind === 'rebooted') {
        setSimState('COMPILADO_OK');
        return;
      }
      if (outcome.kind === 'input') {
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
    clearStepHistory();
    resumeAfterInputRef.current = false;
    runSessionStepsRef.current = 0;
    prevOutputLenRef.current = 0;
    prevPortActivityRef.current = false;
    prevScreenAddressingRef.current = false;
    prevPixelActiveRef.current = false;
    prevAtmActiveRef.current = false;
    setUserInterfaceOpen(false);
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
  }, [activeFile, clearStepHistory, refreshViewFromCpu, stopRunTimer, syncBreakpointsToCpu]);

  const handleExitDebugFocus = useCallback(() => {
    stopRunTimer();
    clearStepHistory();
    resumeAfterInputRef.current = false;
    runSessionStepsRef.current = 0;
    prevOutputLenRef.current = 0;
    prevPortActivityRef.current = false;
    prevScreenAddressingRef.current = false;
    prevPixelActiveRef.current = false;
    prevAtmActiveRef.current = false;
    setUserInterfaceOpen(false);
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
  }, [activeFile, clearStepHistory, refreshViewFromCpu, stopRunTimer, syncBreakpointsToCpu]);

  const handleSubmitInputChar = useCallback(
    (ch: string, scanCode?: number) => {
      cpuRef.current.provideInputChar(ch, scanCode);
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

  const handleQueueKey = useCallback(
    (ch: string, scanCode?: number) => {
      const pending = cpuRef.current.getPendingInput();
      if (pending && (pending.kind === 'char' || pending.kind === 'key')) {
        handleSubmitInputChar(ch, scanCode);
        return;
      }
      const code = ch.length > 0 ? ch.charCodeAt(0) & 0xff : 0;
      ioRef.current.queueInputKey(code, scanCode);
    },
    [handleSubmitInputChar],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F5') {
        e.preventDefault();
        if (!isDebugFocus && activeFileRef.current) handleCompile();
      } else if (e.key === 'F6' && e.shiftKey) {
        e.preventDefault();
        handleStepBack();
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
  }, [handleCompile, handlePause, handleRun, handleStep, handleStepBack, isDebugFocus]);

  const invalidateCompiledState = useCallback(() => {
    stopRunTimer();
    clearStepHistory();
    resumeAfterInputRef.current = false;
    setAssembledProgram(null);
    setDiagnostics([]);
    setSimState('EDITANDO');
    setPendingInput(null);
  }, [clearStepHistory, stopRunTimer]);

  const handleEditorChange = useCallback(
    (newContent: string) => {
      if (!activeProject || !activeFile) return;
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
    [activeFile, activeProject, invalidateCompiledState],
  );

  const handleToggleBreakpoint = useCallback(
    (lineNumber: number) => {
      if (!activeProject || !activeFile) return;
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
    [activeFile, activeProject, syncBreakpointsToCpu],
  );

  const handleSelectFile = useCallback(
    (projectId: string, fileId: string) => {
      if (activeProject && activeFile && projectId === activeProject.id && fileId === activeFile.id) {
        return;
      }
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
    [activeFile, activeProject, invalidateCompiledState],
  );

  const handleCloseTab = useCallback(
    (fileId: string) => {
      if (!activeProject || activeProject.openFileIds.length <= 1) return;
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
          p.id !== activeProject.id
            ? p
            : { ...p, openFileIds: nextOpen, activeFileId: nextActive },
        ),
      }));
    },
    [activeProject, invalidateCompiledState],
  );

  const handleCreateProject = useCallback(
    (template: ProjectTemplate, projectName: string) => {
      invalidateCompiledState();
      setUserInterfaceOpen(false);
      setDetectedAppliance(null);
      if (template.id === 'cajero-atm-principal') {
        setSpeedMs(0);
      }
      const created = createProjectFromTemplate(template, projectName);
      setWorkspace((prev) => ({
        projects: [...prev.projects, created],
        activeProjectId: created.id,
      }));
    },
    [invalidateCompiledState],
  );

  const handleOpenExample = useCallback(
    (templateId: string) => {
      const tpl = findExampleOrTemplateById(templateId);
      if (!tpl) return;
      invalidateCompiledState();
      setUserInterfaceOpen(false);
      if (tpl.id === 'microondas-realista') setDetectedAppliance('microwave');
      else if (tpl.id === 'tostadora-electrica') setDetectedAppliance('toaster');
      else setDetectedAppliance(null);

      if (tpl.id === 'cajero-atm-principal') {
        setSpeedMs(0);
      }

      const created = createProjectFromTemplate(tpl, tpl.defaultProjectName);
      setWorkspace((prev) => ({
        projects: [...prev.projects, created],
        activeProjectId: created.id,
      }));
    },
    [invalidateCompiledState],
  );

  const handleCreateComHelloWorld = useCallback(() => {
    invalidateCompiledState();
    setUserInterfaceOpen(false);
    setDetectedAppliance(null);
    const created = createDefaultComHelloWorldProject();
    setWorkspace((prev) => ({
      projects: [...prev.projects, created],
      activeProjectId: created.id,
    }));
  }, [invalidateCompiledState]);

  const handleCreateFile = useCallback(
    (projectId: string, fileName: string) => {
      invalidateCompiledState();
      const newFile: AsmFile = {
        id: uid('file'),
        name: fileName,
        content: `; ${fileName}\nORG 100h\n\nMOV AX, 0\nRET\n`,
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
      if (activeProject && activeFile && projectId === activeProject.id && fileId === activeFile.id) {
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
    [activeFile, activeProject, invalidateCompiledState, workspace.projects],
  );

  const handleDeleteProject = useCallback(
    (projectId: string) => {
      if (activeProject && projectId === activeProject.id) {
        invalidateCompiledState();
      }
      setWorkspace((prev) => {
        const remaining = prev.projects.filter((p) => p.id !== projectId);
        return {
          projects: remaining,
          activeProjectId:
            prev.activeProjectId === projectId ? remaining[0]?.id ?? null : prev.activeProjectId,
        };
      });
    },
    [activeProject, invalidateCompiledState],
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
      if (!activeProject) {
        const now = Date.now();
        const projectName = file.name.replace(/\.(com|asm|txt)$/i, '') || 'ProyectoImportado';
        const newProj: AsmProject = {
          id: uid('proj'),
          name: projectName,
          templateId: 'imported',
          createdAt: now,
          updatedAt: now,
          activeFileId: imported.id,
          openFileIds: [imported.id],
          files: [imported],
        };
        setWorkspace((prev) => ({
          projects: [...prev.projects, newProj],
          activeProjectId: newProj.id,
        }));
        return;
      }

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
    [activeProject, invalidateCompiledState],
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

  const logicWarningCount = useMemo(
    () =>
      diagnostics.filter(
        (d) => (d.category ?? (d.severity === 'ERROR' ? 'COMPILATION' : 'LOGIC')) === 'LOGIC',
      ).length,
    [diagnostics],
  );

  const canExecute =
    Boolean(activeFile) &&
    (simState === 'COMPILADO_OK' || simState === 'PAUSADO') &&
    !pendingInput;

  const handleResizeExplorer = useCallback((deltaPx: number) => {
    setLayout((prev) => ({
      ...prev,
      explorerWidth: clamp(prev.explorerWidth + deltaPx, 180, 440),
    }));
  }, []);

  const handleResizeBottomDock = useCallback((deltaPx: number) => {
    setLayout((prev) => ({
      ...prev,
      bottomDockHeight: clamp(prev.bottomDockHeight - deltaPx, 160, 620),
    }));
  }, []);

  const handleResizeInspector = useCallback((deltaPx: number) => {
    setLayout((prev) => ({
      ...prev,
      inspectorWidth: clamp(prev.inspectorWidth - deltaPx, 320, 760),
    }));
  }, []);

  return (
    <div className="h-screen w-screen flex flex-col bg-white text-black overflow-hidden">
      <input
        ref={fileInputRef}
        type="file"
        accept=".com,.asm,.COM,.ASM,.txt"
        className="hidden"
        onChange={handleFilePicked}
      />

      <Toolbar
        simState={simState}
        isDebugFocus={isDebugFocus}
        speedMs={speedMs}
        explorerOpen={explorerOpen}
        hasActiveFile={Boolean(activeFile)}
        canRun={canExecute}
        canStep={canExecute}
        showStepBack={!isAtmProgram}
        canStepBack={
          !isAtmProgram &&
          stepHistoryLen > 0 &&
          (simState === 'PAUSADO' || simState === 'TERMINADO')
        }
        canPause={simState === 'EJECUTANDO'}
        canReset={Boolean(activeFile) && simState !== 'EDITANDO' && simState !== 'ERROR_COMPILACION'}
        logicWarningCount={logicWarningCount}
        activeProjectName={activeProject?.name ?? null}
        activeFileName={activeFile?.name ?? null}
        userInterfaceOpen={userInterfaceOpen}
        onToggleUserInterface={() => setUserInterfaceOpen((o) => !o)}
        onToggleExplorer={() => setExplorerOpen((o) => !o)}
        onNewProject={() => setNewProjectOpen(true)}
        onOpenExample={handleOpenExample}
        onImportAsm={handleImportAsm}
        onExportAsm={() => {
          if (activeFile) downloadAsmFile(activeFile.name, activeFile.content);
        }}
        onExportZip={() => {
          if (activeProject) void downloadProjectZip(activeProject);
        }}
        onCompile={handleCompile}
        onRun={handleRun}
        onStep={handleStep}
        onStepBack={handleStepBack}
        onPause={handlePause}
        onReset={handleReset}
        onExitDebugFocus={handleExitDebugFocus}
        onChangeSpeed={setSpeedMs}
      />

      <div className="flex flex-1 min-h-0 overflow-hidden">
        {!isDebugFocus && explorerOpen && (
          <>
            <ProjectExplorer
              width={layout.explorerWidth}
              projects={workspace.projects}
              activeProjectId={activeProject?.id ?? null}
              activeFileId={activeFile?.id ?? null}
              onSelectFile={handleSelectFile}
              onNewProject={() => setNewProjectOpen(true)}
              onImportAsm={handleImportAsm}
              onCreateFile={handleCreateFile}
              onDeleteFile={handleDeleteFile}
              onDeleteProject={handleDeleteProject}
            />
            <ResizeHandle direction="vertical" onResize={handleResizeExplorer} />
          </>
        )}

        <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
          <CodeEditorPane
            ref={editorRef}
            files={activeProject?.files ?? []}
            openFileIds={activeProject?.openFileIds ?? []}
            activeFile={activeFile}
            simState={simState}
            isDebugFocus={isDebugFocus}
            activeLine={activeExecutionLine}
            errorLines={errorLines}
            onSelectTab={(fileId) => {
              if (activeProject) handleSelectFile(activeProject.id, fileId);
            }}
            onCloseTab={handleCloseTab}
            onChangeContent={handleEditorChange}
            onToggleBreakpoint={handleToggleBreakpoint}
            onNewProject={() => setNewProjectOpen(true)}
            onCreateComHelloWorld={handleCreateComHelloWorld}
            onOpenMainAtmProject={() => handleOpenExample('cajero-atm-principal')}
            onImportAsm={handleImportAsm}
          />

          <ResizeHandle direction="horizontal" onResize={handleResizeBottomDock} />

          <BottomDockPane
            height={layout.bottomDockHeight}
            activeTab={activeBottomTab}
            onSelectTab={setActiveBottomTab}
            simState={simState}
            displayPrefs={displayPrefs}
            onToggleDisplayPref={handleToggleDisplayPref}
            userInterfaceOpen={userInterfaceOpen}
            onToggleUserInterface={() => setUserInterfaceOpen((o) => !o)}
            hasPendingInput={Boolean(pendingInput)}
            devices={cpuRef.current.getDevices()}
            deviceVersion={deviceVersion}
            memory={cpuRef.current.getMemory()}
            memoryVersion={memoryVersion}
            assembledProgram={assembledProgram}
            cs={cpuSnapshot.registers.CS}
            ip={cpuSnapshot.registers.IP}
            ds={cpuSnapshot.registers.DS}
            dx={cpuSnapshot.registers.DX}
            si={cpuSnapshot.registers.SI}
            es={cpuSnapshot.registers.ES}
            di={cpuSnapshot.registers.DI}
            ss={cpuSnapshot.registers.SS}
            sp={cpuSnapshot.registers.SP}
            bp={cpuSnapshot.registers.BP}
            diagnostics={diagnostics}
            onJumpToLine={(line) => editorRef.current?.jumpToLine(line)}
            onDeviceMutated={() => setDeviceVersion((v) => v + 1)}
          />
        </main>

        <ResizeHandle direction="vertical" onResize={handleResizeInspector} />

        <CpuInspectorPane
          snapshot={cpuSnapshot}
          width={layout.inspectorWidth}
          displayPrefs={displayPrefs}
          onToggleDisplayPref={handleToggleDisplayPref}
        />
      </div>

      <UserInterfaceWindow
        open={userInterfaceOpen}
        inspectorWidth={layout.inspectorWidth}
        assembledProgram={assembledProgram}
        consoleOutput={consoleOutput}
        printerOutput={printerOutput}
        pendingInput={pendingInput}
        video={cpuRef.current.getVideo()}
        devices={cpuRef.current.getDevices()}
        deviceVersion={deviceVersion}
        detectedAppliance={detectedAppliance}
        userPeripherals={userPeripherals}
        onUpdateUserPeripherals={setUserPeripherals}
        onSubmitInputChar={handleSubmitInputChar}
        onSubmitInputLine={handleSubmitInputLine}
        onQueueKey={handleQueueKey}
        onScreenCellClick={(col, row) => {
          const mouse = cpuRef.current.getMouse();
          mouse.setPosition(col * 8, row * 8);
          mouse.setButtons(1);
        }}
        onClearConsole={() => {
          ioRef.current.clearScreen();
          cpuRef.current.getVideo().reset();
          cpuRef.current.getDevices().pixelScreen.reset(true);
          prevOutputLenRef.current = 0;
          prevScreenAddressingRef.current = false;
          prevPixelActiveRef.current = false;
          setConsoleOutput('');
          setPrinterOutput('');
          setDeviceVersion((v) => v + 1);
        }}
        onDeviceMutated={() => setDeviceVersion((v) => v + 1)}
        onClose={() => setUserInterfaceOpen(false)}
      />

      <NewProjectModal
        open={newProjectOpen}
        onClose={() => setNewProjectOpen(false)}
        onCreate={handleCreateProject}
      />
    </div>
  );
}

export default App;
