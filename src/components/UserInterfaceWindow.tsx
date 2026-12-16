import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Crosshair,
  Eraser,
  GripHorizontal,
  Keyboard,
  Lightbulb,
  Maximize2,
  Minimize2,
  Monitor,
  MousePointerClick,
  Plus,
  Printer,
  Send,
  Settings2,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import {
  AssembledProgram,
  cp437GridChar,
  EGA_16_PALETTE,
  hasAtmPorts,
  hex8,
  parseHexByte,
  PendingInputState,
  PeripheralBinding,
  PeripheralKind,
  PIXEL_SCREEN_PRESETS,
  rgbToHex,
  SevenSegMode,
  VGA_256_PALETTE,
  VideoController,
  VirtualDeviceKind,
  VirtualDevicesController,
} from '../core';
import { AtmMachinePanel } from './AtmMachinePanel';

interface UserInterfaceWindowProps {
  open: boolean;
  inspectorWidth: number;
  assembledProgram: AssembledProgram | null;
  consoleOutput: string;
  printerOutput: string;
  pendingInput: PendingInputState | null;
  video: VideoController;
  devices: VirtualDevicesController;
  deviceVersion: number;
  detectedAppliance?: VirtualDeviceKind | null;
  userPeripherals: PeripheralBinding[];
  onUpdateUserPeripherals: (next: PeripheralBinding[]) => void;
  onSubmitInputChar: (ch: string, scanCode?: number) => void;
  onSubmitInputLine: (line: string) => void;
  onQueueKey: (ch: string, scanCode?: number) => void;
  onScreenCellClick?: (col: number, row: number, charCode: number) => void;
  onClearConsole: () => void;
  onDeviceMutated: () => void;
  onClose: () => void;
}

const SEVEN_SEG_MAP: Record<string, number> = {
  '0': 0b0111111,
  '1': 0b0000110,
  '2': 0b1011011,
  '3': 0b1001111,
  '4': 0b1100110,
  '5': 0b1101101,
  '6': 0b1111101,
  '7': 0b0000111,
  '8': 0b1111111,
  '9': 0b1101111,
  A: 0b1110111,
  B: 0b1111100,
  C: 0b0111001,
  D: 0b1011110,
  E: 0b1111001,
  F: 0b1110001,
  '-': 0b1000000,
  _: 0b0001000,
  H: 0b1110110,
  L: 0b0111000,
  P: 0b1110011,
  U: 0b0111110,
  O: 0b0111111,
  S: 0b1101101,
  ' ': 0,
};

const SevenSegDigit: React.FC<{ mask: number }> = ({ mask }) => {
  const on = (bit: number) => (mask & (1 << bit)) !== 0;
  const activeColor = '#0284c7';
  const offColor = '#e2e8f0';
  return (
    <svg viewBox="0 0 36 60" className="w-7 h-11">
      <polygon points="6,4 30,4 26,9 10,9" fill={on(0) ? activeColor : offColor} />
      <polygon points="31,6 31,28 26,25 26,10" fill={on(1) ? activeColor : offColor} />
      <polygon points="31,32 31,54 26,50 26,35" fill={on(2) ? activeColor : offColor} />
      <polygon points="6,56 30,56 26,51 10,51" fill={on(3) ? activeColor : offColor} />
      <polygon points="5,32 5,54 10,50 10,35" fill={on(4) ? activeColor : offColor} />
      <polygon points="5,6 5,28 10,25 10,10" fill={on(5) ? activeColor : offColor} />
      <polygon points="7,30 10,27 26,27 29,30 26,33 10,33" fill={on(6) ? activeColor : offColor} />
    </svg>
  );
};

function computeSevenSegDigits(
  binding: PeripheralBinding,
  devices: VirtualDevicesController,
): number[] {
  const mode = binding.sevenSegMode ?? 'dec';
  const writeInfo = devices.getPortWriteInfo(binding.port);
  const rawVal = writeInfo ? writeInfo.value : devices.getPortByte(binding.port);

  if (mode === 'raw') return [rawVal & 0x7f];
  if (mode === 'ascii') {
    const masks: number[] = [];
    for (let i = 0; i < 4; i++) {
      const ch = String.fromCharCode(devices.getPortByte(binding.port + i) & 0xff).toUpperCase();
      masks.push(SEVEN_SEG_MAP[ch] ?? 0);
    }
    return masks;
  }
  if (mode === 'hex') {
    const width = writeInfo?.width === 16 || rawVal > 0xff ? 4 : 2;
    const str = rawVal.toString(16).toUpperCase().padStart(width, '0').slice(-4);
    return str.split('').map((c) => SEVEN_SEG_MAP[c] ?? 0);
  }
  const clamped = Math.max(0, Math.min(65535, rawVal));
  return String(clamped)
    .padStart(4, '0')
    .split('')
    .map((c) => SEVEN_SEG_MAP[c] ?? 0);
}

const PERIPHERAL_KIND_OPTIONS: Array<{ value: PeripheralKind; label: string; defaultPort: string }> = [
  { value: 'seven_seg', label: 'Display 7 Segmentos', defaultPort: '20' },
  { value: 'leds', label: 'Banco de LEDs (8 bits)', defaultPort: '10' },
  { value: 'keypad', label: 'Teclado Numérico', defaultPort: '30' },
  { value: 'buttons', label: 'Botones de Acción', defaultPort: '31' },
];

export const UserInterfaceWindow: React.FC<UserInterfaceWindowProps> = ({
  open,
  inspectorWidth,
  assembledProgram,
  consoleOutput,
  printerOutput,
  pendingInput,
  video,
  devices,
  deviceVersion,
  userPeripherals,
  onUpdateUserPeripherals,
  onSubmitInputChar,
  onSubmitInputLine,
  onQueueKey,
  onScreenCellClick,
  onClearConsole,
  onDeviceMutated,
  onClose,
}) => {
  const [minimized, setMinimized] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [showConfig, setShowConfig] = useState(false);
  const [showPixelGrid, setShowPixelGrid] = useState(true);
  const [manualKeyboardOpen, setManualKeyboardOpen] = useState(false);
  const [consoleViewMode, setConsoleViewMode] = useState<'auto' | 'text' | 'bios'>('auto');
  const [lineInput, setLineInput] = useState('');
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [customClickPortHex, setCustomClickPortHex] = useState(() =>
    hex8(devices.getCustomClickPort()),
  );

  // Manual I/O Port Quick Tester (visible solo cuando se abre Configuración de Puertos)
  const [testPortHex, setTestPortHex] = useState('45');
  const [testValHex, setTestValHex] = useState('01');
  const [testInResult, setTestInResult] = useState<string | null>(null);

  // Add-peripheral form state
  const [newKind, setNewKind] = useState<PeripheralKind>('seven_seg');
  const [newPortHex, setNewPortHex] = useState('20');
  const [newLabel, setNewLabel] = useState('Display 7-Seg');
  const [newSegMode, setNewSegMode] = useState<SevenSegMode>('dec');

  const inputRef = useRef<HTMLInputElement>(null);
  const outputRef = useRef<HTMLDivElement>(null);
  const pixelCanvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const usedPortsSet = useMemo(
    () => new Set((assembledProgram?.usedPorts ?? []).map((p) => p & 0xffff)),
    [assembledProgram],
  );

  const activePeripherals = devices.getActivePeripherals();
  const pixelScreen = devices.pixelScreen;
  const pxW = pixelScreen.getWidth();
  const pxH = pixelScreen.getHeight();
  const pxCursor = pixelScreen.getCursor();
  const pxRgb = pixelScreen.getCurrentRgb();
  const pxVersion = pixelScreen.getVersion();

  const latestClick = devices.getLatestUiClick();
  const pendingClickCount = devices.getUiClickQueueLength();
  const activeClickPort = devices.getCustomClickPort();
  const uiOutputPorts = devices.getUiOutputPorts();

  const atmDevice = devices.getAtm();
  const usesAtmHardware = useMemo(
    () => hasAtmPorts(usedPortsSet) || atmDevice.hasActivity(),
    [atmDevice, usedPortsSet],
  );

  // Visibilidad estrictamente contextual según lo que implementa el programa actual
  const usesPixelScreen = useMemo(() => {
    if (usesAtmHardware) return false;
    if (pixelScreen.hasActivity() || video.mode === 0x13) return true;
    for (let p = 0x40; p <= 0x49; p++) {
      if (usedPortsSet.has(p)) return true;
    }
    return false;
  }, [pixelScreen, usedPortsSet, usesAtmHardware, video.mode]);

  const usesClickInput = useMemo(() => {
    if (usesAtmHardware) return false;
    if (pendingClickCount > 0 || latestClick !== null) return true;
    for (const p of [0xf0, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, activeClickPort]) {
      if (usedPortsSet.has(p)) return true;
    }
    return false;
  }, [activeClickPort, latestClick, pendingClickCount, usedPortsSet, usesAtmHardware]);

  const usesAnyPorts = Boolean(
    usesAtmHardware ||
      assembledProgram?.usesIoPorts ||
      activePeripherals.length > 0 ||
      usesPixelScreen ||
      usesClickInput ||
      uiOutputPorts.length > 0 ||
      devices.hasPortActivity(),
  );

  const showConsoleSection =
    !usesAtmHardware &&
    (!usesPixelScreen ||
      Boolean(consoleOutput) ||
      Boolean(printerOutput) ||
      Boolean(pendingInput) ||
      video.usesScreenAddressing ||
      Boolean(assembledProgram?.usesConsoleOutput));

  const showKeyboardBar =
    Boolean(pendingInput) || Boolean(assembledProgram?.usesKeyboardInput) || manualKeyboardOpen;

  const cellSize = useMemo(() => {
    const targetMaxW = expanded ? 400 : 300;
    return Math.max(4, Math.min(14, Math.floor(targetMaxW / pxW)));
  }, [expanded, pxW]);

  // Si cambia a un programa básico sin puertos, ocultar el panel de configuración de puertos
  useEffect(() => {
    if (!usesAnyPorts && showConfig) {
      setShowConfig(false);
    }
  }, [showConfig, usesAnyPorts]);

  useEffect(() => {
    if (open && pendingInput) {
      setMinimized(false);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open, pendingInput]);

  useEffect(() => {
    if (outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [consoleOutput]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const winW = usesAtmHardware ? (expanded ? 820 : 740) : expanded ? 690 : 540;
      const maxX = Math.max(12, window.innerWidth - inspectorWidth - winW - 12);
      const maxY = Math.max(54, window.innerHeight - 90);
      const nextX = Math.max(
        12,
        Math.min(maxX, dragRef.current.origX + (e.clientX - dragRef.current.startX)),
      );
      const nextY = Math.max(
        54,
        Math.min(maxY, dragRef.current.origY + (e.clientY - dragRef.current.startY)),
      );
      setPos({ x: nextX, y: nextY });
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [expanded, inspectorWidth, usesAtmHardware]);

  // Render PixelScreenDevice RGB framebuffer + visual graphical cursor + optional VGA 13h sync
  useEffect(() => {
    if (!open || minimized || !usesPixelScreen) return;
    const canvas = pixelCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const totalW = pxW * cellSize;
    const totalH = pxH * cellSize;
    if (canvas.width !== totalW || canvas.height !== totalH) {
      canvas.width = totalW;
      canvas.height = totalH;
    }

    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, totalW, totalH);

    const buf = pixelScreen.getPixelBuffer();
    const isMode13hActive = !pixelScreen.hasActivity() && video.mode === 0x13;

    for (let y = 0; y < pxH; y++) {
      for (let x = 0; x < pxW; x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        if (isMode13hActive) {
          const vgaIdx = video.getPixel(x, y);
          [r, g, b] = VGA_256_PALETTE[vgaIdx] ?? [0, 0, 0];
        } else {
          const idx = (y * pxW + x) * 3;
          r = buf[idx];
          g = buf[idx + 1];
          b = buf[idx + 2];
        }
        if (r !== 0 || g !== 0 || b !== 0) {
          ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
          ctx.fillRect(x * cellSize, y * cellSize, cellSize, cellSize);
        }
      }
    }

    if (showPixelGrid && cellSize >= 5) {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x <= pxW; x++) {
        const px = x * cellSize + 0.5;
        ctx.moveTo(px, 0);
        ctx.lineTo(px, totalH);
      }
      for (let y = 0; y <= pxH; y++) {
        const py = y * cellSize + 0.5;
        ctx.moveTo(0, py);
        ctx.lineTo(totalW, py);
      }
      ctx.stroke();
    }

    if (pxCursor.visible) {
      const cx = pxCursor.x * cellSize;
      const cy = pxCursor.y * cellSize;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.strokeRect(cx + 1, cy + 1, Math.max(2, cellSize - 2), Math.max(2, cellSize - 2));
      ctx.strokeStyle = '#0284c7';
      ctx.lineWidth = 1;
      ctx.strokeRect(cx + 0.5, cy + 0.5, Math.max(2, cellSize - 1), Math.max(2, cellSize - 1));
    }
  }, [
    open,
    minimized,
    usesPixelScreen,
    pxW,
    pxH,
    cellSize,
    pxVersion,
    pxCursor.x,
    pxCursor.y,
    pxCursor.visible,
    showPixelGrid,
    pixelScreen,
    video,
    deviceVersion,
  ]);

  const effectiveConsoleMode: 'text' | 'bios' = useMemo(() => {
    if (consoleViewMode !== 'auto') return consoleViewMode;
    return video.usesScreenAddressing ? 'bios' : 'text';
  }, [consoleViewMode, video.usesScreenAddressing]);

  if (!open) return null;

  const handleConsoleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (pendingInput) {
      if (pendingInput.kind === 'line') {
        onSubmitInputLine(lineInput);
        setLineInput('');
      } else if (pendingInput.kind === 'char' || pendingInput.kind === 'key') {
        if (lineInput.length > 0) {
          onSubmitInputChar(lineInput[0]);
          setLineInput('');
        } else {
          onSubmitInputChar('\r', 0x1c);
        }
      }
      return;
    }
    if (lineInput.length > 0) {
      for (let i = 0; i < lineInput.length; i++) {
        onQueueKey(lineInput[i]);
      }
      onQueueKey('\r', 0x1c);
      setLineInput('');
    }
  };

  const handlePixelCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = pixelCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const col = Math.max(0, Math.min(pxW - 1, Math.floor(((e.clientX - rect.left) * scaleX) / cellSize)));
    const row = Math.max(0, Math.min(pxH - 1, Math.floor(((e.clientY - rect.top) * scaleY) / cellSize)));

    pixelScreen.setCursor(col, row);
    devices.pushUiClick({
      row,
      col,
      charCode: 0x01,
      source: 1,
      label: `Píxel (${col},${row})`,
    });
    onScreenCellClick?.(col, row, 0x01);
    onDeviceMutated();
  };

  const handleAddUserPeripheral = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseHexByte(newPortHex);
    if (parsed === null || parsed > 0xef) return;
    const defaultLabel =
      PERIPHERAL_KIND_OPTIONS.find((k) => k.value === newKind)?.label ?? 'Periférico';
    const nextItem: PeripheralBinding = {
      id: `user-${newKind}-${parsed}-${Date.now()}`,
      kind: newKind,
      port: parsed,
      label: newLabel.trim() || defaultLabel,
      enabled: true,
      source: 'user',
      sevenSegMode: newKind === 'seven_seg' ? newSegMode : undefined,
    };
    onUpdateUserPeripherals([...userPeripherals, nextItem]);
  };

  const handleUpdateClickPort = (hexStr: string) => {
    setCustomClickPortHex(hexStr);
    const parsed = parseHexByte(hexStr);
    if (parsed !== null && parsed <= 0xf0) {
      devices.setCustomClickPort(parsed);
      onDeviceMutated();
    }
  };

  const handleManualPortOut = () => {
    const p = parseHexByte(testPortHex);
    const v = parseHexByte(testValHex);
    if (p === null || v === null) return;
    devices.writePort8(p, v, { origin: 'UI' });
    setTestInResult(`OUT ${hex8(p)}h ← ${hex8(v)}h (${v})`);
    onDeviceMutated();
  };

  const handleManualPortIn = () => {
    const p = parseHexByte(testPortHex);
    if (p === null) return;
    const val = devices.readPort8(p, { origin: 'UI' });
    setTestInResult(`IN ${hex8(p)}h → ${hex8(val)}h (${val})`);
    onDeviceMutated();
  };

  const triggerBiosCellClick = (row: number, col: number, charCode: number) => {
    devices.pushUiClick({
      row,
      col,
      charCode,
      source: 1,
      label: `BIOS (${row},${col})`,
    });
    onScreenCellClick?.(col, row, charCode);
    onDeviceMutated();
  };

  const triggerConsoleCellClick = (row: number, col: number, charCode: number) => {
    devices.pushUiClick({
      row,
      col,
      charCode,
      source: 2,
      label: `Consola (${row},${col})`,
    });
    onDeviceMutated();
  };

  const triggerInteractiveButton = (btnIndex: number, label: string) => {
    const asciiCode = String(btnIndex + 1).charCodeAt(0);
    devices.pushUiClick({
      code: asciiCode,
      row: 0xff,
      col: btnIndex,
      charCode: asciiCode,
      source: 3,
      label,
    });
    onDeviceMutated();
  };

  const stylePos: React.CSSProperties = pos
    ? { left: `${pos.x}px`, top: `${pos.y}px` }
    : { left: '16px', bottom: '18px' };

  const grid = video.getPageGrid();
  const cursor = video.getCursor();
  const consoleLines = (consoleOutput || '').split(/\r?\n/);

  const headerTitle = usesAtmHardware
    ? 'Cajero Automático Universal (Puertos 110–118)'
    : activePeripherals.length > 0
      ? 'Interfaz de Usuario'
      : usesPixelScreen && !showConsoleSection
        ? 'Pantalla Gráfica RGB'
        : usesClickInput
          ? 'Pantalla Interactiva'
          : 'Pantalla y Consola';

  const windowWidthClass = usesAtmHardware
    ? expanded
      ? 'w-[820px]'
      : 'w-[740px]'
    : expanded
      ? 'w-[690px]'
      : 'w-[540px]';

  return (
    <div
      style={{
        ...stylePos,
        maxWidth: `calc(100vw - ${inspectorWidth + 24}px)`,
      }}
      data-dev-ver={deviceVersion}
      className={`fixed z-40 ${windowWidthClass} rounded-xl border border-slate-300 bg-white shadow-2xl flex flex-col overflow-hidden text-slate-900 transition-all ${
        pendingInput ? 'ring-2 ring-sky-500' : ''
      }`}
    >
      {/* Clean Contextual Header */}
      <div
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          const rect = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect();
          dragRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            origX: rect.left,
            origY: rect.top,
          };
        }}
        className="flex items-center justify-between px-3 py-2 bg-slate-100 border-b border-slate-200 text-slate-900 cursor-move select-none shrink-0 gap-2"
      >
        <div className="flex items-center gap-2 text-xs font-bold min-w-0">
          <GripHorizontal className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <Monitor className="w-4 h-4 text-sky-700 shrink-0" />
          <span className="truncate">{headerTitle}</span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {usesAnyPorts && (
            <button
              type="button"
              onClick={() => setShowConfig((s) => !s)}
              title="Configurar puertos y periféricos E/S"
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-semibold whitespace-nowrap shrink-0 transition-colors ${
                showConfig
                  ? 'bg-sky-600 text-white border-sky-700'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-200'
              }`}
            >
              <Settings2 className="w-3 h-3" />
              <span>Puertos</span>
            </button>
          )}

          <button
            type="button"
            onClick={onClearConsole}
            title="Limpiar salida"
            className="p-1 rounded hover:bg-slate-200 text-slate-700"
          >
            <Eraser className="w-3.5 h-3.5" />
          </button>

          {(usesAtmHardware || activePeripherals.length > 0 || usesPixelScreen || effectiveConsoleMode === 'bios') && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              title={expanded ? 'Tamaño compacto' : 'Ampliar ventana'}
              className="px-1.5 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-200 text-slate-800 text-[10.5px] font-mono font-bold whitespace-nowrap shrink-0"
            >
              {expanded ? '1x' : '2x'}
            </button>
          )}

          <button
            type="button"
            onClick={() => setMinimized((m) => !m)}
            title={minimized ? 'Expandir' : 'Minimizar'}
            className="p-1 rounded hover:bg-slate-200 text-slate-700"
          >
            {minimized ? <Maximize2 className="w-3.5 h-3.5" /> : <Minimize2 className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            onClick={onClose}
            title="Cerrar"
            className="p-1 rounded hover:bg-red-100 hover:text-red-700 text-slate-700"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {!minimized && (
        <div className="flex flex-col gap-3 p-3.5 max-h-[84vh] overflow-y-auto bg-slate-50">
          {usesAtmHardware && (
            <section className="shrink-0">
              <AtmMachinePanel
                video={video}
                devices={devices}
                printerOutput={printerOutput}
                onDeviceMutated={onDeviceMutated}
              />
            </section>
          )}

          {/* ========================================================== */}
          {/* 1. CONSOLA / PANTALLA DE TEXTO                             */}
          {/* ========================================================== */}
          {showConsoleSection && (
            <section className="shrink-0 rounded-lg border border-slate-300 bg-white overflow-hidden">
              <div className="flex items-center justify-between px-3 py-1.5 bg-slate-100 border-b border-slate-200 text-[11px]">
                <div className="flex items-center gap-1.5 font-bold text-slate-800">
                  <Terminal className="w-3.5 h-3.5 text-sky-700" />
                  <span>Pantalla</span>
                </div>

                <div className="flex items-center gap-1">
                  <div className="inline-flex items-center rounded bg-slate-200/80 p-0.5">
                    <button
                      type="button"
                      onClick={() => setConsoleViewMode('text')}
                      className={`px-2 py-0.5 rounded text-[11px] font-semibold whitespace-nowrap transition-colors ${
                        effectiveConsoleMode === 'text'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Texto
                    </button>
                    <button
                      type="button"
                      onClick={() => setConsoleViewMode('bios')}
                      className={`px-2 py-0.5 rounded text-[11px] font-semibold whitespace-nowrap transition-colors ${
                        effectiveConsoleMode === 'bios'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      BIOS {video.cols}×{video.rows}
                    </button>
                  </div>

                  {!pendingInput && !assembledProgram?.usesKeyboardInput && (
                    <button
                      type="button"
                      onClick={() => setManualKeyboardOpen((v) => !v)}
                      title="Mostrar u ocultar entrada de teclado"
                      className={`p-1 rounded border transition-colors ${
                        manualKeyboardOpen
                          ? 'bg-sky-600 text-white border-sky-700'
                          : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-200'
                      }`}
                    >
                      <Keyboard className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>

              {effectiveConsoleMode === 'text' ? (
                <div
                  ref={outputRef}
                  className="p-3 font-mono text-[13px] leading-relaxed text-slate-900 bg-white min-h-[120px] max-h-60 overflow-auto"
                >
                  {consoleOutput ? (
                    consoleLines.map((line, rIdx) => (
                      <div key={rIdx} className="whitespace-pre-wrap break-all min-h-[1.25em]">
                        {line.length === 0 ? (
                          <span>&nbsp;</span>
                        ) : usesClickInput ? (
                          Array.from(line).map((ch, cIdx) => (
                            <span
                              key={cIdx}
                              onClick={() => triggerConsoleCellClick(rIdx, cIdx, ch.charCodeAt(0))}
                              title={`Clic en (${rIdx},${cIdx})`}
                              className="cursor-pointer hover:bg-sky-100 rounded-xs"
                            >
                              {ch}
                            </span>
                          ))
                        ) : (
                          line
                        )}
                      </div>
                    ))
                  ) : (
                    <span className="text-slate-500 text-xs font-sans">
                      La salida impresa por el programa aparecerá aquí.
                    </span>
                  )}
                </div>
              ) : (
                <div className="p-2.5 bg-slate-50 overflow-auto max-h-60">
                  <div className="inline-block font-mono text-[11px] leading-[1.2] bg-white border border-slate-300 rounded p-1.5 select-none">
                    {grid.map((row, rIdx) => (
                      <div key={rIdx} className="whitespace-pre">
                        {row.map((cell, cIdx) => {
                          const isCursor = !video.cursorHidden && cursor.row === rIdx && cursor.col === cIdx;
                          const fgIdx = cell.attr & 0x0f;
                          const bgIdx = (cell.attr >> 4) & 0x07;
                          const customCellStyle =
                            cell.attr !== 0x07
                              ? {
                                  color: fgIdx === 7 ? '#0f172a' : EGA_16_PALETTE[fgIdx],
                                  backgroundColor: bgIdx === 0 ? 'transparent' : EGA_16_PALETTE[bgIdx],
                                }
                              : undefined;
                          return (
                            <span
                              key={cIdx}
                              onClick={() => triggerBiosCellClick(rIdx, cIdx, cell.char)}
                              title={`Celda (${rIdx},${cIdx})`}
                              style={customCellStyle}
                              className={`inline-block w-[1ch] text-center ${
                                usesClickInput ? 'cursor-pointer hover:bg-sky-100' : ''
                              } ${isCursor ? 'bg-sky-600 text-white font-bold' : 'text-slate-900'}`}
                            >
                              {cp437GridChar(cell.char)}
                            </span>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {printerOutput && (
                <div className="px-3 py-1.5 bg-slate-50 border-t border-slate-200 text-xs flex items-start gap-2">
                  <Printer className="w-3.5 h-3.5 text-slate-600 mt-0.5 shrink-0" />
                  <span className="font-mono text-slate-800 whitespace-pre-wrap">{printerOutput}</span>
                </div>
              )}

              {showKeyboardBar && (
                <form
                  onSubmit={handleConsoleSubmit}
                  className={`px-3 py-2 border-t border-slate-200 flex items-center gap-2 ${
                    pendingInput ? 'bg-sky-50' : 'bg-slate-50'
                  }`}
                >
                  <Keyboard className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                  <input
                    ref={inputRef}
                    type="text"
                    value={lineInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (pendingInput && (pendingInput.kind === 'char' || pendingInput.kind === 'key')) {
                        if (val.length > 0) {
                          onSubmitInputChar(val[val.length - 1]);
                          setLineInput('');
                        }
                        return;
                      }
                      setLineInput(val);
                    }}
                    placeholder={
                      pendingInput
                        ? pendingInput.kind === 'line'
                          ? 'Escribe una línea y pulsa Enter...'
                          : 'Pulsa una tecla para continuar...'
                        : 'Enviar tecla o texto al programa...'
                    }
                    className="flex-1 px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-1 focus:ring-sky-500"
                  />
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold whitespace-nowrap shrink-0"
                  >
                    <Send className="w-3 h-3" />
                    <span>Enviar</span>
                  </button>
                </form>
              )}
            </section>
          )}

          {/* ========================================================== */}
          {/* 2. PERIFÉRICOS DEL PROGRAMA (ej. Cajero ATM, 7-Seg, LEDs)  */}
          {/* ========================================================== */}
          {activePeripherals.length > 0 && (
            <section className="shrink-0 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {activePeripherals.map((binding) => {
                const portVal = devices.getPortByte(binding.port);
                const writeInfo = devices.getPortWriteInfo(binding.port);

                if (binding.kind === 'seven_seg') {
                  const digits = computeSevenSegDigits(binding, devices);
                  return (
                    <div
                      key={binding.id}
                      className="rounded-lg border border-slate-300 bg-white p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-slate-900">{binding.label}</span>
                        <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                          {writeInfo ? writeInfo.value : portVal}
                        </span>
                      </div>
                      <div className="flex items-center justify-center gap-1.5 py-2 rounded-md bg-slate-50 border border-slate-200">
                        {digits.map((mask, i) => (
                          <SevenSegDigit key={i} mask={mask} />
                        ))}
                      </div>
                    </div>
                  );
                }

                if (binding.kind === 'leds') {
                  return (
                    <div
                      key={binding.id}
                      className="rounded-lg border border-slate-300 bg-white p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-slate-900 inline-flex items-center gap-1.5">
                          <Lightbulb className="w-3.5 h-3.5 text-amber-600" />
                          {binding.label}
                        </span>
                        <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                          {hex8(portVal)}h
                        </span>
                      </div>
                      <div className="grid grid-cols-8 gap-1 py-2 px-1.5 rounded-md bg-slate-50 border border-slate-200">
                        {[7, 6, 5, 4, 3, 2, 1, 0].map((bit) => {
                          const lit = (portVal & (1 << bit)) !== 0;
                          return (
                            <div key={bit} className="flex flex-col items-center gap-1">
                              <span
                                className={`w-3.5 h-3.5 rounded-full border transition-colors ${
                                  lit
                                    ? 'bg-emerald-500 border-emerald-700'
                                    : 'bg-slate-200 border-slate-300'
                                }`}
                              />
                              <span className="font-mono text-[9.5px] text-slate-600">D{bit}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                }

                if (binding.kind === 'keypad') {
                  return (
                    <div
                      key={binding.id}
                      className="rounded-lg border border-slate-300 bg-white p-3 space-y-2 sm:col-span-2"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-slate-900">{binding.label}</span>
                        <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                          Puerto {hex8(binding.port)}h
                        </span>
                      </div>
                      <div className="grid grid-cols-4 gap-1.5">
                        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', 'C', 'E'].map((k) => (
                          <button
                            key={k}
                            type="button"
                            onClick={() => {
                              devices.pushPeripheralKey(binding.port, k.charCodeAt(0));
                              onDeviceMutated();
                            }}
                            className="py-2 rounded-md border border-slate-300 bg-slate-50 hover:bg-sky-50 hover:border-sky-400 active:scale-[0.98] font-mono text-xs font-bold text-slate-900 transition-all cursor-pointer"
                          >
                            {k}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                }

                return (
                  <div
                    key={binding.id}
                    className="rounded-lg border border-slate-300 bg-white p-3 space-y-2 sm:col-span-2"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-slate-900">{binding.label}</span>
                      <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                        Puerto {hex8(binding.port)}h
                      </span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {[1, 2, 3, 4].map((num) => (
                        <button
                          key={num}
                          type="button"
                          onClick={() => {
                            devices.pushPeripheralKey(binding.port, String(num).charCodeAt(0));
                            onDeviceMutated();
                          }}
                          className="py-2 px-3 min-h-[38px] rounded-md border border-slate-300 bg-slate-50 hover:bg-sky-50 hover:border-sky-400 active:scale-[0.98] font-sans text-xs font-bold text-slate-900 whitespace-nowrap transition-all cursor-pointer"
                        >
                          Opción {num}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </section>
          )}

          {/* ========================================================== */}
          {/* 3. PANTALLA GRÁFICA RGB (Solo cuando usa puertos 40h-49h)  */}
          {/* ========================================================== */}
          {usesPixelScreen && (
            <section className="shrink-0 rounded-lg border border-slate-300 bg-white overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-slate-100 border-b border-slate-200 text-[11px]">
                <div className="flex items-center gap-2 font-bold text-slate-800">
                  <Crosshair className="w-3.5 h-3.5 text-sky-700" />
                  <span>Pantalla Gráfica RGB</span>
                  <span className="font-mono font-normal text-slate-500 tabular-nums">
                    {pxW}×{pxH}
                  </span>
                </div>

                <div className="flex items-center gap-1">
                  <select
                    aria-label="Resolución de pantalla de píxeles"
                    value={`${pxW}x${pxH}`}
                    onChange={(e) => {
                      const [w, h] = e.target.value.split('x').map(Number);
                      pixelScreen.resize(w, h);
                      onDeviceMutated();
                    }}
                    className="px-1.5 py-0.5 rounded border border-slate-300 bg-white text-[11px] font-mono font-semibold text-slate-800"
                  >
                    {PIXEL_SCREEN_PRESETS.map((preset) => (
                      <option key={preset.label} value={`${preset.width}x${preset.height}`}>
                        {preset.label}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={() => setShowPixelGrid((g) => !g)}
                    className={`px-2 py-0.5 rounded border text-[11px] font-semibold whitespace-nowrap ${
                      showPixelGrid
                        ? 'bg-sky-600 text-white border-sky-700'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-200'
                    }`}
                  >
                    Rejilla
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      pixelScreen.reset(true);
                      onDeviceMutated();
                    }}
                    className="px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-200 text-slate-700 text-[11px] font-semibold whitespace-nowrap"
                  >
                    Limpiar
                  </button>
                </div>
              </div>

              <div className="p-3 flex flex-col sm:flex-row items-center sm:items-start gap-3 bg-white">
                <canvas
                  ref={pixelCanvasRef}
                  onClick={handlePixelCanvasClick}
                  title="Haz clic para mover el cursor gráfico"
                  style={{ imageRendering: 'pixelated' }}
                  className="block cursor-crosshair rounded border border-slate-300 shrink-0"
                />

                <div className="flex-1 min-w-0 w-full space-y-2 text-[11.5px] font-mono tabular-nums">
                  <div className="flex items-center justify-between px-2.5 py-1.5 rounded border border-slate-200 bg-slate-50">
                    <span className="text-slate-600">Cursor</span>
                    <strong className="text-slate-900">
                      ({pxCursor.x}, {pxCursor.y}) · {pxCursor.visible ? 'Visible' : 'Oculto'}
                    </strong>
                  </div>
                  <div className="flex items-center justify-between px-2.5 py-1.5 rounded border border-slate-200 bg-slate-50">
                    <span className="text-slate-600">Color RGB</span>
                    <span className="inline-flex items-center gap-1.5 font-bold text-slate-900">
                      <span
                        className="w-3.5 h-3.5 rounded-xs border border-slate-400"
                        style={{ backgroundColor: rgbToHex(pxRgb.r, pxRgb.g, pxRgb.b) }}
                      />
                      {rgbToHex(pxRgb.r, pxRgb.g, pxRgb.b)}
                    </span>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* ========================================================== */}
          {/* 4. CONTROLES DE CLICS UI (Solo cuando usa puertos F0h-F5h) */}
          {/* ========================================================== */}
          {usesClickInput && (
            <section className="shrink-0 rounded-lg border border-slate-300 bg-white p-3 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-bold text-slate-800">
                  <MousePointerClick className="w-3.5 h-3.5 text-sky-700" />
                  <span>Botones Interactivos</span>
                  <span className="font-mono text-[11px] font-normal text-slate-500 tabular-nums">
                    · Cola: {pendingClickCount}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  {[1, 2, 3, 4].map((num) => (
                    <button
                      key={num}
                      type="button"
                      onClick={() => triggerInteractiveButton(num - 1, `Botón [${num}]`)}
                      className="px-3 py-1.5 rounded-md border border-slate-300 bg-slate-50 hover:bg-sky-50 hover:border-sky-400 font-mono text-xs font-bold text-slate-900 whitespace-nowrap"
                    >
                      [{num}]
                    </button>
                  ))}
                </div>
              </div>

              {(latestClick || uiOutputPorts.length > 0) && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-600 pt-1 border-t border-slate-100">
                  {latestClick && (
                    <span>
                      Último clic: <strong className="text-slate-900">{latestClick.label ?? 'Evento'}</strong>
                    </span>
                  )}

                  {uiOutputPorts.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                      {uiOutputPorts.map((entry) => (
                        <span key={entry.port} className="font-bold text-sky-800">
                          OUT {hex8(entry.port)}h: {hex8(entry.value)}h
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {/* ========================================================== */}
          {/* 5. CONFIGURACIÓN AVANZADA DE PUERTOS (Solo bajo demanda)   */}
          {/* ========================================================== */}
          {usesAnyPorts && showConfig && (
            <section className="shrink-0 rounded-lg border border-slate-300 bg-white p-3 space-y-2.5 text-xs">
              <div className="font-bold text-slate-900">
                Configuración de Puertos E/S y Prueba Manual (IN / OUT)
              </div>

              {usesAtmHardware && (() => {
                const atmSnap = atmDevice.getSnapshot();
                return (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 p-2 rounded border border-sky-200 bg-sky-50/50 text-[10.5px] font-mono tabular-nums">
                    <div><strong>110 (6Eh):</strong> cola {atmSnap.keypadQueueLength}</div>
                    <div><strong>111 (6Fh):</strong> {hex8(atmSnap.sideButtonMask)}h</div>
                    <div><strong>112 (70h):</strong> {atmSnap.cardPresent ? 'CARD IN' : atmSnap.cardRetained ? 'RETENIDA' : atmSnap.cardlessMode ? 'SIN TARJ' : 'VACIO'}</div>
                    <div><strong>113 (71h):</strong> {atmSnap.cardlessMode ? (atmSnap.cardlessAccountNumber || 'SIN CTA') : `****${atmSnap.selectedCardProfile.last4}`}</div>
                    <div><strong>114 (72h):</strong> {atmSnap.cashMode.toUpperCase()} ({atmSnap.totalBillsInserted}/{atmSnap.maxBillsPerBatch})</div>
                    <div><strong>115–116:</strong> ${atmSnap.amount16}</div>
                    <div><strong>117 (75h):</strong> {atmSnap.receiptPending ? 'TICKET' : 'LISTO'}</div>
                    <div><strong>118 (76h):</strong> LED {atmSnap.auxLedOn ? 'ON' : 'OFF'}</div>
                  </div>
                );
              })()}

              <div className="flex flex-wrap items-center gap-2 p-2 rounded border border-slate-200 bg-slate-50">
                <label className="text-[11px] font-semibold text-slate-700">Puerto (Hex):</label>
                <input
                  type="text"
                  value={testPortHex}
                  onChange={(e) => setTestPortHex(e.target.value)}
                  className="w-14 px-1.5 py-0.5 rounded border border-slate-300 bg-white font-mono text-xs font-bold"
                />
                <label className="text-[11px] font-semibold text-slate-700">Valor:</label>
                <input
                  type="text"
                  value={testValHex}
                  onChange={(e) => setTestValHex(e.target.value)}
                  className="w-14 px-1.5 py-0.5 rounded border border-slate-300 bg-white font-mono text-xs font-bold"
                />
                <button
                  type="button"
                  onClick={handleManualPortOut}
                  className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white font-mono text-[11px] font-bold"
                >
                  OUT
                </button>
                <button
                  type="button"
                  onClick={handleManualPortIn}
                  className="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-700 text-white font-mono text-[11px] font-bold"
                >
                  IN
                </button>
                {testInResult && (
                  <span className="font-mono text-[11px] font-bold text-slate-800 ml-auto">
                    {testInResult}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 p-2 rounded border border-slate-200 bg-slate-50">
                <label className="text-[11px] font-semibold text-slate-700">
                  Puerto espejo para clics (F0h por defecto):
                </label>
                <input
                  type="text"
                  value={customClickPortHex}
                  onChange={(e) => handleUpdateClickPort(e.target.value)}
                  className="w-14 px-1.5 py-0.5 rounded border border-slate-300 bg-white font-mono text-xs font-bold"
                />
              </div>

              <form
                onSubmit={handleAddUserPeripheral}
                className="flex flex-wrap items-end gap-1.5 p-2 rounded border border-slate-200 bg-slate-50"
              >
                <div>
                  <label className="block text-[10px] font-bold text-slate-600">Tipo</label>
                  <select
                    value={newKind}
                    onChange={(e) => {
                      const val = e.target.value as PeripheralKind;
                      setNewKind(val);
                      const opt = PERIPHERAL_KIND_OPTIONS.find((o) => o.value === val);
                      if (opt) {
                        setNewPortHex(opt.defaultPort);
                        setNewLabel(opt.label);
                      }
                    }}
                    className="px-1.5 py-1 rounded border border-slate-300 bg-white text-[11px] font-semibold"
                  >
                    {PERIPHERAL_KIND_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-slate-600">Puerto (h)</label>
                  <input
                    type="text"
                    value={newPortHex}
                    onChange={(e) => setNewPortHex(e.target.value)}
                    className="w-14 px-1.5 py-1 rounded border border-slate-300 bg-white font-mono text-[11px] font-bold"
                  />
                </div>
                <div className="flex-1 min-w-[100px]">
                  <label className="block text-[10px] font-bold text-slate-600">Etiqueta</label>
                  <input
                    type="text"
                    value={newLabel}
                    onChange={(e) => setNewLabel(e.target.value)}
                    className="w-full px-1.5 py-1 rounded border border-slate-300 bg-white text-[11px]"
                  />
                </div>
                {newKind === 'seven_seg' && (
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600">Formato</label>
                    <select
                      value={newSegMode}
                      onChange={(e) => setNewSegMode(e.target.value as SevenSegMode)}
                      className="px-1.5 py-1 rounded border border-slate-300 bg-white text-[11px] font-mono"
                    >
                      <option value="dec">DEC</option>
                      <option value="hex">HEX</option>
                      <option value="ascii">ASCII</option>
                      <option value="raw">RAW</option>
                    </select>
                  </div>
                )}
                <button
                  type="submit"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-bold"
                >
                  <Plus className="w-3 h-3" />
                  <span>Conectar</span>
                </button>
              </form>

              {userPeripherals.length > 0 && (
                <div className="space-y-1">
                  {userPeripherals.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between px-2 py-1 rounded border border-slate-200 bg-slate-50 text-[11px]"
                    >
                      <span className="font-semibold text-slate-800">
                        {item.label} <code className="text-sky-800">({hex8(item.port)}h)</code>
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateUserPeripherals(userPeripherals.filter((p) => p.id !== item.id))
                        }
                        className="p-0.5 text-red-600 hover:bg-red-50 rounded"
                        title="Desconectar periférico"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
};
