import type { DeclaredPeripheral } from './assembler';
import { ATM_PORTS, AtmHardwareDevice } from './atmDevice';
import { hex8 } from './formatters';
import { PIXEL_PORTS, PixelScreenDevice } from './pixelScreen';
import {
  IoPortAccessContext,
  IoPortDevice,
  IoPortRange,
  PortBusManager,
  PortLogEntry,
  UnhandledPortPolicy,
} from './ports';

export type { PortLogEntry } from './ports';

export type VirtualDeviceKind = 'microwave' | 'toaster';
export type PeripheralKind = 'seven_seg' | 'leds' | 'keypad' | 'buttons';
export type SevenSegMode = 'dec' | 'hex' | 'ascii' | 'raw';

export interface PeripheralBinding {
  id: string;
  kind: PeripheralKind;
  port: number;
  label: string;
  enabled: boolean;
  source: 'user' | 'program';
  sevenSegMode?: SevenSegMode;
  buttonLabels?: string[];
}

export interface UiClickEvent {
  seq: number;
  code: number;
  row: number;
  col: number;
  charCode: number;
  source: 1 | 2 | 3; // 1=Pantalla BIOS/Píxeles, 2=Consola Texto, 3=Botón/Zona
  label?: string;
}

export interface UiOutputEntry {
  port: number;
  value: number;
  width: 8 | 16;
  seq: number;
}

export interface MicrowaveState {
  keypadQueue: number[]; // Port A0h (160)
  doorOpen: boolean; // Port A1h (161) bit 0
  hasFood: boolean; // Port A1h (161) bit 1
  actuatorMask: number; // Port A2h (162): bit0=magnetron, bit1=turntable, bit2=light, bit3=fan, bit4=beeper
  displayMinutes: number; // Port A3h (163)
  displaySeconds: number; // Port A4h (164)
  statusMode: number; // Port A5h (165): 0=Listo, 1=Baja, 2=Media, 3=Alta, 4=Pausa, 5=Fin, 6=Puerta
  secondPulsePending: boolean; // Port A6h (166) bit 0
  secondAccumMs: number;
  foodTempC: number; // Port A7h (167)
  turntableAngle: number; // 0..359 deg smooth visual rotation
}

export interface ToasterState {
  eventQueue: number[]; // Port B0h (176): 'S'=Bajar palanca/Iniciar, 'C'=Cancelar/Expulsar
  hasBread: boolean; // Port B1h (177) bit 0
  defrostMode: boolean; // Port B1h (177) bit 2
  actuatorMask: number; // Port B2h (178): bit0=electroiman palanca, bit1=resistencias, bit2=LED activo, bit3=campana
  dialLevel: number; // Port B3h (179): nivel 1..5
  remainingSeconds: number; // Port B4h (180): segundos restantes en display
  secondPulsePending: boolean; // Port B5h (181) bit 0
  secondAccumMs: number;
  coilGlow: number; // 0..100 intensidad incandescente de resistencias
  toastBrowning: number; // 0..100 nivel de dorado del pan
  leverProgress: number; // 0=arriba (expulsado), 100=abajo (enclavado)
  manualPressHoldMs: number;
}

export const IO_PORTS = {
  // Pantalla Gráfica de Píxeles + Cursor (40h..49h)
  PIXEL_X: PIXEL_PORTS.X,
  PIXEL_Y: PIXEL_PORTS.Y,
  PIXEL_R: PIXEL_PORTS.R,
  PIXEL_G: PIXEL_PORTS.G,
  PIXEL_B: PIXEL_PORTS.B,
  PIXEL_CMD: PIXEL_PORTS.CMD,
  PIXEL_PALETTE: PIXEL_PORTS.PALETTE_PLOT,
  PIXEL_MOVE: PIXEL_PORTS.CURSOR_MOVE,
  PIXEL_WIDTH: PIXEL_PORTS.WIDTH,
  PIXEL_HEIGHT: PIXEL_PORTS.HEIGHT,

  // Microondas (A0h..A7h)
  MW_KEYPAD: 0xa0,
  MW_SENSORS: 0xa1,
  MW_ACTUATORS: 0xa2,
  MW_DISP_MIN: 0xa3,
  MW_DISP_SEC: 0xa4,
  MW_STATUS: 0xa5,
  MW_TIMER_TICK: 0xa6,
  MW_FOOD_TEMP: 0xa7,

  // Tostadora (B0h..B5h)
  TOAST_INPUT: 0xb0,
  TOAST_SENSORS: 0xb1,
  TOAST_ACTUATORS: 0xb2,
  TOAST_DIAL: 0xb3,
  TOAST_DISPLAY: 0xb4,
  TOAST_TIMER_TICK: 0xb5,

  // Controlador dinámico de Periféricos desde código ensamblador (F0h..F3h)
  DEV_CTRL_TYPE: 0xf0,
  DEV_CTRL_PORT: 0xf1,
  DEV_CTRL_CMD: 0xf2,
  DEV_CTRL_STATUS: 0xf3,

  // Cajero Automático ATM (110..118 / 6Eh..76h)
  ATM_KEYPAD: ATM_PORTS.KEYPAD,
  ATM_SIDE_BUTTONS: ATM_PORTS.SIDE_BUTTONS,
  ATM_CARD_CTRL: ATM_PORTS.CARD_CTRL,
  ATM_CARD_DATA: ATM_PORTS.CARD_DATA,
  ATM_CASH_CTRL: ATM_PORTS.CASH_CTRL,
  ATM_AMOUNT_LOW: ATM_PORTS.AMOUNT_LOW,
  ATM_AMOUNT_HIGH: ATM_PORTS.AMOUNT_HIGH,
  ATM_RECEIPT_CTRL: ATM_PORTS.RECEIPT_CTRL,
  ATM_AUX_CTRL: ATM_PORTS.AUX_CTRL,

  // Bus de Clics y Respuestas de Interfaz de Usuario (IN F0h..F5h / OUT 80h..81h)
  UI_CLICK_EVENT: 0xf0,
  UI_CLICK_ROW: 0xf1,
  UI_CLICK_COL: 0xf2,
  UI_CLICK_CHAR: 0xf4,
  UI_CLICK_SOURCE: 0xf5,
  UI_OUT_STATUS: 0x80,
  UI_OUT_DATA: 0x81,
} as const;

export function hasAtmPorts(ports: Iterable<number>): boolean {
  for (const raw of ports) {
    const p = raw & 0xffff;
    if (p >= ATM_PORTS.KEYPAD && p <= ATM_PORTS.AUX_CTRL) return true;
  }
  return false;
}

export function detectDeviceFromPorts(ports: Iterable<number>): VirtualDeviceKind | null {
  let hasMicrowave = false;
  let hasToaster = false;

  for (const raw of ports) {
    const p = raw & 0xffff;
    if (p >= IO_PORTS.MW_KEYPAD && p <= IO_PORTS.MW_FOOD_TEMP) hasMicrowave = true;
    else if (p >= IO_PORTS.TOAST_INPUT && p <= IO_PORTS.TOAST_TIMER_TICK) hasToaster = true;
  }

  if (hasMicrowave) return 'microwave';
  if (hasToaster) return 'toaster';
  return null;
}

const DEFAULT_KIND_LABELS: Record<PeripheralKind, string> = {
  seven_seg: 'Display 7 Segmentos',
  leds: 'Banco de LEDs (8 bits)',
  keypad: 'Teclado Numérico',
  buttons: 'Botones de Acción',
};

export class VirtualDevicesController {
  private readonly portBus = new PortBusManager();
  readonly pixelScreen = new PixelScreenDevice(32, 32);
  readonly atm = new AtmHardwareDevice();

  private readonly lastPortWriteWidth = new Map<number, 8 | 16>();
  private readonly lastPortWriteValue = new Map<number, number>();
  private readonly portInputQueues = new Map<number, number[]>();

  private userPeripherals: PeripheralBinding[] = [];
  private programPeripherals: PeripheralBinding[] = [];
  private programConsoleDeclared = false;
  private pendingDevType = 0;
  private pendingDevPort = 0x20;

  // Bus de Clics y Respuestas OUT de la Interfaz de Usuario
  private uiClickQueue: UiClickEvent[] = [];
  private latestUiClick: UiClickEvent | null = null;
  private latchedUiClick: UiClickEvent | null = null;
  private uiClickSeq = 0;
  private customClickPort = 0xf0;
  private readonly uiOutputHistory = new Map<number, UiOutputEntry>();
  private uiOutputSeq = 0;

  microwave: MicrowaveState = {
    keypadQueue: [],
    doorOpen: false,
    hasFood: true,
    actuatorMask: 0,
    displayMinutes: 0,
    displaySeconds: 0,
    statusMode: 0,
    secondPulsePending: false,
    secondAccumMs: 0,
    foodTempC: 22,
    turntableAngle: 0,
  };

  toaster: ToasterState = {
    eventQueue: [],
    hasBread: true,
    defrostMode: false,
    actuatorMask: 0,
    dialLevel: 2,
    remainingSeconds: 0,
    secondPulsePending: false,
    secondAccumMs: 0,
    coilGlow: 0,
    toastBrowning: 0,
    leverProgress: 0,
    manualPressHoldMs: 0,
  };

  constructor() {
    this.registerCoreBusDevices();
  }

  private registerCoreBusDevices(): void {
    this.portBus.clearDevices();

    // 1. Pantalla Gráfica RGB + Cursor (40h..49h)
    this.portBus.registerDevice(this.pixelScreen);

    // 1b. Cajero Automático ATM (110..118 / 6Eh..76h)
    this.portBus.registerDevice(this.atm);

    // 2. Microondas (A0h..A7h)
    this.portBus.registerDevice({
      id: 'microwave',
      name: 'Microondas (A0h–A7h)',
      ranges: [{ start: IO_PORTS.MW_KEYPAD, end: IO_PORTS.MW_FOOD_TEMP }],
      onPortRead: (port, isWord) => this.readDeviceWordOrByte(port, isWord, (p) => this.readMicrowaveByte(p)),
      onPortWrite: (port, val, isWord) =>
        this.writeDeviceWordOrByte(port, val, isWord, (p, v) => this.writeMicrowaveByte(p, v)),
    });

    // 3. Tostadora (B0h..B5h)
    this.portBus.registerDevice({
      id: 'toaster',
      name: 'Tostadora (B0h–B5h)',
      ranges: [{ start: IO_PORTS.TOAST_INPUT, end: IO_PORTS.TOAST_TIMER_TICK }],
      onPortRead: (port, isWord) => this.readDeviceWordOrByte(port, isWord, (p) => this.readToasterByte(p)),
      onPortWrite: (port, val, isWord) =>
        this.writeDeviceWordOrByte(port, val, isWord, (p, v) => this.writeToasterByte(p, v)),
    });

    // 4. Bus de Clics UI & Plug-and-Play (F0h..F5h)
    this.portBus.registerDevice({
      id: 'ui-click-bus',
      name: 'Bus Clics UI / Periféricos (F0h–F5h)',
      ranges: [{ start: 0xf0, end: 0xf5 }],
      onPortRead: (port, isWord) => this.readDeviceWordOrByte(port, isWord, (p) => this.readUiControlByte(p)),
      onPortWrite: (port, val, isWord) =>
        this.writeDeviceWordOrByte(port, val, isWord, (p, v) => this.writeUiControlByte(p, v)),
    });

    // 5. Estado / Respuesta UI (80h..81h)
    this.portBus.registerDevice({
      id: 'ui-status-out',
      name: 'Estado / Respuesta UI (80h–81h)',
      ranges: [{ start: IO_PORTS.UI_OUT_STATUS, end: IO_PORTS.UI_OUT_DATA }],
      onPortRead: (port, isWord) =>
        this.readDeviceWordOrByte(port, isWord, (p) => this.portBus.backingMemory[p & 0xffff] & 0xff),
      onPortWrite: () => {
        // backingMemory y uiOutputHistory ya se actualizan desde PortBusManager y writePort8/16
      },
    });

    this.syncModularPeripheralDevice();
  }

  private readDeviceWordOrByte(port: number, isWord: boolean, reader: (p: number) => number): number {
    if (!isWord) return reader(port & 0xffff) & 0xff;
    const lo = reader(port & 0xffff) & 0xff;
    const hi = reader((port + 1) & 0xffff) & 0xff;
    return ((hi << 8) | lo) & 0xffff;
  }

  private writeDeviceWordOrByte(
    port: number,
    value: number,
    isWord: boolean,
    writer: (p: number, v: number) => void,
  ): void {
    if (!isWord) {
      writer(port & 0xffff, value & 0xff);
      return;
    }
    writer(port & 0xffff, value & 0xff);
    writer((port + 1) & 0xffff, (value >> 8) & 0xff);
  }

  private syncModularPeripheralDevice(): void {
    this.portBus.unregisterDevice('modular-peripherals');

    const dynamicPorts = new Set<number>();
    for (const p of this.getActivePeripherals()) {
      const portNum = p.port & 0xff;
      if (!this.portBus.findDevice(portNum)) {
        dynamicPorts.add(portNum);
      }
    }
    for (const qPort of this.portInputQueues.keys()) {
      const p = qPort & 0xffff;
      if (!this.portBus.findDevice(p)) {
        dynamicPorts.add(p);
      }
    }
    if (this.customClickPort !== IO_PORTS.UI_CLICK_EVENT && !this.portBus.findDevice(this.customClickPort)) {
      dynamicPorts.add(this.customClickPort & 0xff);
    }

    if (dynamicPorts.size === 0) return;

    const ranges: IoPortRange[] = Array.from(dynamicPorts)
      .sort((a, b) => a - b)
      .map((p) => ({ start: p, end: p }));

    this.portBus.registerDevice({
      id: 'modular-peripherals',
      name: 'Periférico Enlazado',
      ranges,
      onPortRead: (port, isWord) =>
        this.readDeviceWordOrByte(port, isWord, (p) => this.readModularPeripheralByte(p)),
      onPortWrite: (port, val, isWord) =>
        this.writeDeviceWordOrByte(port, val, isWord, (p, v) => {
          this.portBus.backingMemory[p & 0xffff] = v & 0xff;
        }),
    });
  }

  reset(): void {
    this.portBus.reset();
    this.pixelScreen.reset(true);
    this.atm.reset();
    this.lastPortWriteWidth.clear();
    this.lastPortWriteValue.clear();
    this.portInputQueues.clear();
    this.programPeripherals = [];
    this.programConsoleDeclared = false;
    this.pendingDevType = 0;
    this.pendingDevPort = 0x20;
    this.uiClickQueue = [];
    this.latestUiClick = null;
    this.latchedUiClick = null;
    this.uiClickSeq = 0;
    this.uiOutputHistory.clear();
    this.uiOutputSeq = 0;

    this.microwave = {
      keypadQueue: [],
      doorOpen: false,
      hasFood: true,
      actuatorMask: 0,
      displayMinutes: 0,
      displaySeconds: 0,
      statusMode: 0,
      secondPulsePending: false,
      secondAccumMs: 0,
      foodTempC: 22,
      turntableAngle: 0,
    };

    this.toaster = {
      eventQueue: [],
      hasBread: true,
      defrostMode: false,
      actuatorMask: 0,
      dialLevel: 2,
      remainingSeconds: 0,
      secondPulsePending: false,
      secondAccumMs: 0,
      coilGlow: 0,
      toastBrowning: 0,
      leverProgress: 0,
      manualPressHoldMs: 0,
    };

    this.registerCoreBusDevices();
  }

  getPortBus(): PortBusManager {
    return this.portBus;
  }

  getPixelScreen(): PixelScreenDevice {
    return this.pixelScreen;
  }

  getAtm(): AtmHardwareDevice {
    return this.atm;
  }

  setUnhandledPortPolicy(policy: UnhandledPortPolicy): void {
    this.portBus.setUnhandledPolicy(policy);
  }

  getUnhandledPortPolicy(): UnhandledPortPolicy {
    return this.portBus.getUnhandledPolicy();
  }

  getRegisteredDevices(): readonly IoPortDevice[] {
    return this.portBus.getRegisteredDevices();
  }

  hasPortActivity(): boolean {
    return this.portBus.hasActivity() || this.pixelScreen.hasActivity() || this.atm.hasActivity();
  }

  getPortLogs(): readonly PortLogEntry[] {
    return this.portBus.getLogs();
  }

  // --- Modular Configurable Peripherals (User + Program) ---

  setUserPeripherals(bindings: PeripheralBinding[]): void {
    this.userPeripherals = bindings.map((b) => ({
      ...b,
      port: b.port & 0xff,
      source: 'user',
    }));
    this.syncModularPeripheralDevice();
  }

  getUserPeripherals(): readonly PeripheralBinding[] {
    return this.userPeripherals;
  }

  getProgramPeripherals(): readonly PeripheralBinding[] {
    return this.programPeripherals;
  }

  hasConsoleDeclared(): boolean {
    return this.programConsoleDeclared;
  }

  applyDeclaredPeripherals(declared?: readonly DeclaredPeripheral[]): void {
    this.programPeripherals = [];
    this.programConsoleDeclared = false;
    if (!declared || declared.length === 0) {
      this.syncModularPeripheralDevice();
      return;
    }

    for (const item of declared) {
      if (item.kind === 'console') {
        this.programConsoleDeclared = true;
        continue;
      }
      this.upsertProgramPeripheral(
        item.kind,
        item.port & 0xff,
        item.label ?? DEFAULT_KIND_LABELS[item.kind],
        item.sevenSegMode ?? 'dec',
      );
    }
    this.syncModularPeripheralDevice();
  }

  private upsertProgramPeripheral(
    kind: PeripheralKind,
    port: number,
    label: string,
    sevenSegMode: SevenSegMode = 'dec',
  ): void {
    const p = port & 0xff;
    const idx = this.programPeripherals.findIndex((b) => b.kind === kind && b.port === p);
    const entry: PeripheralBinding = {
      id: `prog-${kind}-${p}`,
      kind,
      port: p,
      label: label || DEFAULT_KIND_LABELS[kind],
      enabled: true,
      source: 'program',
      sevenSegMode,
    };
    if (idx >= 0) {
      this.programPeripherals[idx] = entry;
    } else {
      this.programPeripherals.push(entry);
    }
  }

  getActivePeripherals(): PeripheralBinding[] {
    const out: PeripheralBinding[] = [];
    const seen = new Set<string>();
    for (const p of this.programPeripherals) {
      if (!p.enabled) continue;
      const key = `${p.kind}:${p.port}`;
      seen.add(key);
      out.push(p);
    }
    for (const u of this.userPeripherals) {
      if (!u.enabled) continue;
      const key = `${u.kind}:${u.port}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(u);
      }
    }
    return out;
  }

  pushPeripheralKey(port: number, asciiOrByte: number): void {
    const p = port & 0xffff;
    const queue = this.portInputQueues.get(p) ?? [];
    queue.push(asciiOrByte & 0xff);
    this.portInputQueues.set(p, queue);
    this.syncModularPeripheralDevice();
  }

  getPeripheralQueueLength(port: number): number {
    return this.portInputQueues.get(port & 0xffff)?.length ?? 0;
  }

  getPortByte(port: number): number {
    return this.portBus.backingMemory[port & 0xffff] & 0xff;
  }

  getPortWriteInfo(port: number): { value: number; width: 8 | 16 } | null {
    const p = port & 0xffff;
    const val = this.lastPortWriteValue.get(p);
    const width = this.lastPortWriteWidth.get(p);
    if (val === undefined || width === undefined) return null;
    return { value: val, width };
  }

  // --- UI Click Input Bus (IN F0h..F5h + configurable click port) & OUT Responses ---

  setCustomClickPort(port: number): void {
    this.customClickPort = port & 0xff;
    this.syncModularPeripheralDevice();
  }

  getCustomClickPort(): number {
    return this.customClickPort;
  }

  pushUiClick(input: {
    code?: number;
    row: number;
    col: number;
    charCode?: number;
    source: 1 | 2 | 3;
    label?: string;
  }): UiClickEvent {
    const charCode = (input.charCode ?? 0x20) & 0xff;
    const explicitCode = input.code !== undefined ? input.code & 0xff : 0;
    const code =
      explicitCode !== 0
        ? explicitCode
        : charCode >= 0x21 && charCode <= 0x7e
          ? charCode
          : 0x01;

    this.uiClickSeq++;
    const ev: UiClickEvent = {
      seq: this.uiClickSeq,
      code,
      row: input.row & 0xff,
      col: input.col & 0xff,
      charCode,
      source: input.source,
      label: input.label,
    };

    this.uiClickQueue.push(ev);
    if (this.uiClickQueue.length > 32) {
      this.uiClickQueue.shift();
    }
    this.latestUiClick = ev;
    if (this.uiClickQueue.length === 1) {
      this.latchedUiClick = ev;
    }

    if (this.customClickPort !== IO_PORTS.UI_CLICK_EVENT) {
      this.pushPeripheralKey(this.customClickPort, code);
    }
    return ev;
  }

  getLatestUiClick(): UiClickEvent | null {
    return this.latestUiClick;
  }

  getUiClickQueueLength(): number {
    return this.uiClickQueue.length;
  }

  getUiOutputPorts(): UiOutputEntry[] {
    const boundOutputPorts = new Set<number>();
    for (const p of this.getActivePeripherals()) {
      if (p.kind === 'seven_seg' || p.kind === 'leds') {
        boundOutputPorts.add(p.port & 0xff);
      }
    }
    const list: UiOutputEntry[] = [];
    for (const entry of this.uiOutputHistory.values()) {
      if (!boundOutputPorts.has(entry.port)) {
        list.push(entry);
      }
    }
    return list.sort((a, b) => a.port - b.port);
  }

  private hasInputPeripheralAtPort(port: number): boolean {
    const p = port & 0xffff;
    for (const b of this.getActivePeripherals()) {
      if (b.port === p && (b.kind === 'keypad' || b.kind === 'buttons')) {
        return true;
      }
    }
    return false;
  }

  describePortDevice(port: number): string {
    const p = port & 0xffff;
    const bound = this.getActivePeripherals().find((b) => b.port === p);
    if (bound) return bound.label;
    if (p === IO_PORTS.PIXEL_X) return 'Píxel Cursor X (40h)';
    if (p === IO_PORTS.PIXEL_Y) return 'Píxel Cursor Y (41h)';
    if (p === IO_PORTS.PIXEL_R) return 'Píxel Color R (42h)';
    if (p === IO_PORTS.PIXEL_G) return 'Píxel Color G (43h)';
    if (p === IO_PORTS.PIXEL_B) return 'Píxel Color B (44h)';
    if (p === IO_PORTS.PIXEL_CMD) return 'Píxel Comando (45h)';
    if (p === IO_PORTS.PIXEL_PALETTE) return 'Píxel Paleta (46h)';
    if (p === IO_PORTS.PIXEL_MOVE) return 'Mover Cursor (47h)';
    if (p === IO_PORTS.PIXEL_WIDTH) return 'Ancho Pantalla (48h)';
    if (p === IO_PORTS.PIXEL_HEIGHT) return 'Alto Pantalla (49h)';
    if (p === ATM_PORTS.KEYPAD) return 'ATM Teclado (110 / 6Eh)';
    if (p === ATM_PORTS.SIDE_BUTTONS) return 'ATM Botones L/R (111 / 6Fh)';
    if (p === ATM_PORTS.CARD_CTRL) return 'ATM Tarjeta CARD (112 / 70h)';
    if (p === ATM_PORTS.CARD_DATA) return 'ATM Perfil Tarjeta (113 / 71h)';
    if (p === ATM_PORTS.CASH_CTRL) return 'ATM Ranura CASH (114 / 72h)';
    if (p === ATM_PORTS.AMOUNT_LOW) return 'ATM Monto 16b Lo (115 / 73h)';
    if (p === ATM_PORTS.AMOUNT_HIGH) return 'ATM Monto 16b Hi (116 / 74h)';
    if (p === ATM_PORTS.RECEIPT_CTRL) return 'ATM Ticket RECEIPT (117 / 75h)';
    if (p === ATM_PORTS.AUX_CTRL) return 'ATM Sensor/LED Aux (118 / 76h)';
    if (p === IO_PORTS.UI_CLICK_EVENT) return 'Clic UI (F0h)';
    if (p === IO_PORTS.UI_CLICK_ROW) return 'Fila Clic UI (F1h)';
    if (p === IO_PORTS.UI_CLICK_COL) return 'Columna Clic UI (F2h)';
    if (p === IO_PORTS.DEV_CTRL_STATUS) return 'Bus Periféricos (F3h)';
    if (p === IO_PORTS.UI_CLICK_CHAR) return 'Carácter Clic UI (F4h)';
    if (p === IO_PORTS.UI_CLICK_SOURCE) return 'Origen Clic UI (F5h)';
    if (p === IO_PORTS.UI_OUT_STATUS) return 'Estado UI (80h)';
    if (p === IO_PORTS.UI_OUT_DATA) return 'Respuesta UI (81h)';
    if (p === this.customClickPort && p !== IO_PORTS.UI_CLICK_EVENT) {
      return `Clic UI (${hex8(p)}h)`;
    }
    const registered = this.portBus.findDevice(p);
    if (registered) return registered.name;
    return 'Puerto E/S';
  }

  // --- Interactive UI Controls: Microwave ---

  pressMicrowaveKey(code: string): void {
    if (!code) return;
    const ascii = code.toUpperCase().charCodeAt(0) & 0xff;
    this.microwave.keypadQueue.push(ascii);
  }

  toggleMicrowaveDoor(force?: boolean): void {
    const next = force !== undefined ? force : !this.microwave.doorOpen;
    this.microwave.doorOpen = next;
    if (next) {
      this.microwave.actuatorMask &= ~0x03;
      this.microwave.actuatorMask |= 0x04;
    }
  }

  toggleMicrowaveFood(): void {
    this.microwave.hasFood = !this.microwave.hasFood;
  }

  // --- Interactive UI Controls: Toaster ---

  pressToasterLever(): void {
    this.toaster.eventQueue.push('S'.charCodeAt(0));
    this.toaster.leverProgress = 100;
    this.toaster.manualPressHoldMs = 220;
  }

  pressToasterCancel(): void {
    this.toaster.eventQueue.push('C'.charCodeAt(0));
    this.toaster.manualPressHoldMs = 0;
  }

  setToasterDial(level: number): void {
    this.toaster.dialLevel = Math.max(1, Math.min(5, Math.round(level)));
  }

  toggleToasterDefrost(): void {
    this.toaster.defrostMode = !this.toaster.defrostMode;
  }

  toggleToasterBread(): void {
    this.toaster.hasBread = !this.toaster.hasBread;
    if (this.toaster.hasBread) {
      this.toaster.toastBrowning = 0;
      this.toaster.actuatorMask &= ~0x08;
    }
  }

  insertFreshBread(): void {
    this.toaster.hasBread = true;
    this.toaster.toastBrowning = 0;
    this.toaster.actuatorMask &= ~0x08;
  }

  // --- CPU I/O Bus Interface ---

  readPort8(port: number, context?: IoPortAccessContext): number {
    return this.portBus.read8(port, context);
  }

  readPort16(port: number, context?: IoPortAccessContext): number {
    return this.portBus.read16(port, context);
  }

  private recordUiOutput(port: number, value: number, width: 8 | 16): void {
    const p = port & 0xffff;
    if (p > 0xef) return;
    if (p >= IO_PORTS.PIXEL_X && p <= IO_PORTS.PIXEL_HEIGHT) return;
    if (p >= IO_PORTS.MW_KEYPAD && p <= IO_PORTS.MW_FOOD_TEMP) return;
    if (p >= IO_PORTS.TOAST_INPUT && p <= IO_PORTS.TOAST_TIMER_TICK) return;
    this.uiOutputSeq++;
    this.uiOutputHistory.set(p, {
      port: p,
      value: width === 16 ? value & 0xffff : value & 0xff,
      width,
      seq: this.uiOutputSeq,
    });
  }

  writePort8(port: number, value: number, context?: IoPortAccessContext): void {
    const p = port & 0xffff;
    const v = value & 0xff;
    this.portBus.write8(p, v, context);
    this.lastPortWriteValue.set(p, v);
    this.lastPortWriteWidth.set(p, 8);
    this.recordUiOutput(p, v, 8);
  }

  writePort16(port: number, value: number, context?: IoPortAccessContext): void {
    const p = port & 0xffff;
    const v = value & 0xffff;
    this.portBus.write16(p, v, context);
    this.lastPortWriteValue.set(p, v);
    this.lastPortWriteWidth.set(p, 16);
    this.recordUiOutput(p, v, 16);
  }

  // --- Device Register Handlers ---

  private readModularPeripheralByte(p: number): number {
    if (this.hasInputPeripheralAtPort(p) || this.portInputQueues.has(p)) {
      const q = this.portInputQueues.get(p);
      if (!q || q.length === 0) return 0;
      return q.shift()! & 0xff;
    }
    return this.portBus.backingMemory[p & 0xffff] & 0xff;
  }

  private readUiControlByte(p: number): number {
    switch (p) {
      case IO_PORTS.UI_CLICK_EVENT: {
        if (this.uiClickQueue.length === 0) return 0;
        const ev = this.uiClickQueue.shift()!;
        this.latchedUiClick = ev;
        return ev.code & 0xff;
      }
      case IO_PORTS.UI_CLICK_ROW: {
        const ev = this.latchedUiClick ?? this.latestUiClick;
        return ev ? ev.row & 0xff : 0xff;
      }
      case IO_PORTS.UI_CLICK_COL: {
        const ev = this.latchedUiClick ?? this.latestUiClick;
        return ev ? ev.col & 0xff : 0xff;
      }
      case IO_PORTS.DEV_CTRL_STATUS:
        return this.getActivePeripherals().length & 0xff;
      case IO_PORTS.UI_CLICK_CHAR: {
        const ev = this.latchedUiClick ?? this.latestUiClick;
        return ev ? ev.charCode & 0xff : 0x00;
      }
      case IO_PORTS.UI_CLICK_SOURCE: {
        const ev = this.latchedUiClick ?? this.latestUiClick;
        return ev ? ev.source & 0xff : 0x00;
      }
      default:
        return this.portBus.backingMemory[p & 0xffff] & 0xff;
    }
  }

  private writeUiControlByte(p: number, v: number): void {
    switch (p) {
      case IO_PORTS.DEV_CTRL_TYPE:
        this.pendingDevType = v;
        return;
      case IO_PORTS.DEV_CTRL_PORT:
        this.pendingDevPort = v & 0xff;
        return;
      case IO_PORTS.DEV_CTRL_CMD: {
        if (this.pendingDevType === 0) {
          this.programPeripherals = [];
          this.syncModularPeripheralDevice();
          return;
        }
        const kindMap: Record<number, PeripheralKind> = {
          1: 'leds',
          2: 'seven_seg',
          3: 'keypad',
          4: 'buttons',
        };
        const kind = kindMap[this.pendingDevType];
        if (!kind) return;
        const enable = (v & 0x01) !== 0;
        const subMode = (v >> 1) & 0x03;
        const segModes: SevenSegMode[] = ['dec', 'hex', 'ascii', 'raw'];
        if (enable) {
          this.upsertProgramPeripheral(
            kind,
            this.pendingDevPort,
            DEFAULT_KIND_LABELS[kind],
            segModes[subMode] ?? 'dec',
          );
        } else {
          this.programPeripherals = this.programPeripherals.filter(
            (b) => !(b.kind === kind && b.port === this.pendingDevPort),
          );
        }
        this.syncModularPeripheralDevice();
        return;
      }
      default:
        return;
    }
  }

  private readMicrowaveByte(p: number): number {
    switch (p) {
      case IO_PORTS.MW_KEYPAD: {
        if (this.microwave.keypadQueue.length === 0) return 0;
        return this.microwave.keypadQueue.shift()! & 0xff;
      }
      case IO_PORTS.MW_SENSORS: {
        let mask = 0;
        if (this.microwave.doorOpen) mask |= 0x01;
        if (this.microwave.hasFood) mask |= 0x02;
        if ((this.microwave.actuatorMask & 0x01) !== 0 && !this.microwave.doorOpen) mask |= 0x04;
        return mask;
      }
      case IO_PORTS.MW_ACTUATORS:
        return this.microwave.actuatorMask & 0xff;
      case IO_PORTS.MW_DISP_MIN:
        return this.microwave.displayMinutes & 0xff;
      case IO_PORTS.MW_DISP_SEC:
        return this.microwave.displaySeconds & 0xff;
      case IO_PORTS.MW_STATUS:
        return this.microwave.statusMode & 0xff;
      case IO_PORTS.MW_TIMER_TICK: {
        const flag = this.microwave.secondPulsePending ? 1 : 0;
        this.microwave.secondPulsePending = false;
        return flag;
      }
      case IO_PORTS.MW_FOOD_TEMP:
        return Math.round(this.microwave.foodTempC) & 0xff;
      default:
        return 0;
    }
  }

  private writeMicrowaveByte(p: number, v: number): void {
    switch (p) {
      case IO_PORTS.MW_KEYPAD:
        if (v === 0) this.microwave.keypadQueue = [];
        return;
      case IO_PORTS.MW_ACTUATORS:
        this.microwave.actuatorMask = this.microwave.doorOpen ? v & ~0x03 : v;
        return;
      case IO_PORTS.MW_DISP_MIN:
        this.microwave.displayMinutes = Math.min(99, v);
        return;
      case IO_PORTS.MW_DISP_SEC:
        this.microwave.displaySeconds = Math.min(59, v);
        return;
      case IO_PORTS.MW_STATUS:
        this.microwave.statusMode = v;
        return;
      case IO_PORTS.MW_TIMER_TICK:
        this.microwave.secondPulsePending = (v & 0x01) !== 0;
        if (v === 0) this.microwave.secondAccumMs = 0;
        return;
      default:
        return;
    }
  }

  private readToasterByte(p: number): number {
    switch (p) {
      case IO_PORTS.TOAST_INPUT: {
        if (this.toaster.eventQueue.length === 0) return 0;
        return this.toaster.eventQueue.shift()! & 0xff;
      }
      case IO_PORTS.TOAST_SENSORS: {
        let mask = 0;
        if (this.toaster.hasBread) mask |= 0x01;
        if ((this.toaster.actuatorMask & 0x01) !== 0 || this.toaster.leverProgress >= 75) mask |= 0x02;
        if (this.toaster.defrostMode) mask |= 0x04;
        return mask;
      }
      case IO_PORTS.TOAST_ACTUATORS:
        return this.toaster.actuatorMask & 0xff;
      case IO_PORTS.TOAST_DIAL:
        return this.toaster.dialLevel & 0xff;
      case IO_PORTS.TOAST_DISPLAY:
        return this.toaster.remainingSeconds & 0xff;
      case IO_PORTS.TOAST_TIMER_TICK: {
        const flag = this.toaster.secondPulsePending ? 1 : 0;
        this.toaster.secondPulsePending = false;
        return flag;
      }
      default:
        return 0;
    }
  }

  private writeToasterByte(p: number, v: number): void {
    switch (p) {
      case IO_PORTS.TOAST_INPUT:
        if (v === 0) this.toaster.eventQueue = [];
        return;
      case IO_PORTS.TOAST_ACTUATORS:
        this.toaster.actuatorMask = v;
        return;
      case IO_PORTS.TOAST_DISPLAY:
        this.toaster.remainingSeconds = Math.min(99, v);
        return;
      case IO_PORTS.TOAST_TIMER_TICK:
        this.toaster.secondPulsePending = (v & 0x01) !== 0;
        if (v === 0) this.toaster.secondAccumMs = 0;
        return;
      default:
        return;
    }
  }

  // --- Real-Time Physics & Animation Tick ---

  tick(elapsedMs: number): void {
    const dt = Math.max(0, Math.min(250, elapsedMs));
    if (dt === 0) return;

    const mwMagnetron =
      (this.microwave.actuatorMask & 0x01) !== 0 && !this.microwave.doorOpen;
    const mwTurntable =
      (this.microwave.actuatorMask & 0x02) !== 0 && !this.microwave.doorOpen;

    if (mwTurntable) {
      this.microwave.turntableAngle = (this.microwave.turntableAngle + (dt / 1000) * 135) % 360;
    }

    if (mwMagnetron) {
      const powerFactor =
        this.microwave.statusMode === 1 ? 0.35 : this.microwave.statusMode === 2 ? 0.65 : 1.0;
      this.microwave.foodTempC = Math.min(
        98,
        this.microwave.foodTempC + (dt / 1000) * 3.8 * powerFactor,
      );
    } else if (this.microwave.foodTempC > 22) {
      this.microwave.foodTempC = Math.max(22, this.microwave.foodTempC - (dt / 1000) * 0.9);
    }

    this.microwave.secondAccumMs += dt;
    if (this.microwave.secondAccumMs >= 1000) {
      this.microwave.secondAccumMs %= 1000;
      this.microwave.secondPulsePending = true;
    }

    if (this.toaster.manualPressHoldMs > 0) {
      this.toaster.manualPressHoldMs = Math.max(0, this.toaster.manualPressHoldMs - dt);
    }

    const leverLatched = (this.toaster.actuatorMask & 0x01) !== 0;
    const coilsActive = (this.toaster.actuatorMask & 0x02) !== 0;

    if (leverLatched || this.toaster.manualPressHoldMs > 0) {
      this.toaster.leverProgress = Math.min(100, this.toaster.leverProgress + (dt / 1000) * 420);
    } else {
      this.toaster.leverProgress = Math.max(0, this.toaster.leverProgress - (dt / 1000) * 520);
    }

    if (coilsActive) {
      this.toaster.coilGlow = Math.min(100, this.toaster.coilGlow + (dt / 1000) * 90);
      if (this.toaster.hasBread) {
        this.toaster.toastBrowning = Math.min(100, this.toaster.toastBrowning + (dt / 1000) * 9.5);
      }
    } else {
      this.toaster.coilGlow = Math.max(0, this.toaster.coilGlow - (dt / 1000) * 55);
    }

    this.toaster.secondAccumMs += dt;
    if (this.toaster.secondAccumMs >= 1000) {
      this.toaster.secondAccumMs %= 1000;
      this.toaster.secondPulsePending = true;
    }
  }

  createSnapshot(): DevicesSnapshot {
    return {
      portBus: this.portBus.createSnapshot(),
      pixelScreen: this.pixelScreen.createSnapshot(),
      lastPortWriteWidth: Array.from(this.lastPortWriteWidth.entries()),
      lastPortWriteValue: Array.from(this.lastPortWriteValue.entries()),
      portInputQueues: Array.from(this.portInputQueues.entries()).map(([k, q]) => [k, [...q]]),
      programPeripherals: this.programPeripherals.map((p) => ({
        ...p,
        buttonLabels: p.buttonLabels ? [...p.buttonLabels] : undefined,
      })),
      programConsoleDeclared: this.programConsoleDeclared,
      pendingDevType: this.pendingDevType,
      pendingDevPort: this.pendingDevPort,
      uiClickQueue: this.uiClickQueue.map((e) => ({ ...e })),
      latestUiClick: this.latestUiClick ? { ...this.latestUiClick } : null,
      latchedUiClick: this.latchedUiClick ? { ...this.latchedUiClick } : null,
      uiClickSeq: this.uiClickSeq,
      customClickPort: this.customClickPort,
      uiOutputHistory: Array.from(this.uiOutputHistory.entries()).map(([k, v]) => [k, { ...v }]),
      uiOutputSeq: this.uiOutputSeq,
      microwave: {
        ...this.microwave,
        keypadQueue: [...this.microwave.keypadQueue],
      },
      toaster: {
        ...this.toaster,
        eventQueue: [...this.toaster.eventQueue],
      },
    };
  }

  restoreSnapshot(snap: DevicesSnapshot): void {
    this.portBus.restoreSnapshot(snap.portBus);
    this.pixelScreen.restoreSnapshot(snap.pixelScreen);

    this.lastPortWriteWidth.clear();
    for (const [k, v] of snap.lastPortWriteWidth) {
      this.lastPortWriteWidth.set(k, v);
    }

    this.lastPortWriteValue.clear();
    for (const [k, v] of snap.lastPortWriteValue) {
      this.lastPortWriteValue.set(k, v);
    }

    this.portInputQueues.clear();
    for (const [k, q] of snap.portInputQueues) {
      this.portInputQueues.set(k, [...q]);
    }

    this.programPeripherals = snap.programPeripherals.map((p) => ({
      ...p,
      buttonLabels: p.buttonLabels ? [...p.buttonLabels] : undefined,
    }));
    this.programConsoleDeclared = snap.programConsoleDeclared;
    this.pendingDevType = snap.pendingDevType;
    this.pendingDevPort = snap.pendingDevPort;

    this.uiClickQueue = snap.uiClickQueue.map((e) => ({ ...e }));
    this.latestUiClick = snap.latestUiClick ? { ...snap.latestUiClick } : null;
    this.latchedUiClick = snap.latchedUiClick ? { ...snap.latchedUiClick } : null;
    this.uiClickSeq = snap.uiClickSeq;
    this.customClickPort = snap.customClickPort;

    this.uiOutputHistory.clear();
    for (const [k, v] of snap.uiOutputHistory) {
      this.uiOutputHistory.set(k, { ...v });
    }
    this.uiOutputSeq = snap.uiOutputSeq;

    this.microwave = {
      ...snap.microwave,
      keypadQueue: [...snap.microwave.keypadQueue],
    };
    this.toaster = {
      ...snap.toaster,
      eventQueue: [...snap.toaster.eventQueue],
    };

    this.syncModularPeripheralDevice();
  }
}

export interface DevicesSnapshot {
  readonly portBus: import('./ports').PortBusSnapshot;
  readonly pixelScreen: import('./pixelScreen').PixelScreenSnapshot;
  readonly lastPortWriteWidth: Array<[number, 8 | 16]>;
  readonly lastPortWriteValue: Array<[number, number]>;
  readonly portInputQueues: Array<[number, number[]]>;
  readonly programPeripherals: PeripheralBinding[];
  readonly programConsoleDeclared: boolean;
  readonly pendingDevType: number;
  readonly pendingDevPort: number;
  readonly uiClickQueue: UiClickEvent[];
  readonly latestUiClick: UiClickEvent | null;
  readonly latchedUiClick: UiClickEvent | null;
  readonly uiClickSeq: number;
  readonly customClickPort: number;
  readonly uiOutputHistory: Array<[number, UiOutputEntry]>;
  readonly uiOutputSeq: number;
  readonly microwave: MicrowaveState;
  readonly toaster: ToasterState;
}
