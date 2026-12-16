import React, { useState } from 'react';
import {
  Banknote,
  Check,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Minus,
  Receipt,
  RotateCcw,
  ScanLine,
} from 'lucide-react';
import {
  ATM_BILL_DENOMINATIONS,
  ATM_CARD_PROFILES,
  ATM_KEY_CODES,
  ATM_SIDE_BITS,
  AtmBillDenomination,
  AtmSideButtonId,
  cp437GridChar,
  EGA_16_PALETTE,
  VideoController,
  VirtualDevicesController,
} from '../core';

interface AtmMachinePanelProps {
  video: VideoController;
  devices: VirtualDevicesController;
  printerOutput: string;
  onDeviceMutated: () => void;
}

const LEFT_BUTTONS: readonly AtmSideButtonId[] = ['L1', 'L2', 'L3', 'L4'];
const RIGHT_BUTTONS: readonly AtmSideButtonId[] = ['R1', 'R2', 'R3', 'R4'];
const KEYPAD_ROWS: readonly (readonly string[])[] = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
  ['*', '0', '#'],
];

const BILL_ASSETS: Readonly<
  Record<AtmBillDenomination, { src: string; alt: string; accent: string }>
> = {
  1: {
    src: '/assets/bills/bill_1.png',
    alt: 'Billete de 1 dólar estadounidense',
    accent: 'border-slate-400',
  },
  5: {
    src: '/assets/bills/bill_5.png',
    alt: 'Billete de 5 dólares estadounidenses',
    accent: 'border-indigo-300',
  },
  10: {
    src: '/assets/bills/bill_10.png',
    alt: 'Billete de 10 dólares estadounidenses',
    accent: 'border-amber-300',
  },
  20: {
    src: '/assets/bills/bill_20.png',
    alt: 'Billete de 20 dólares estadounidenses',
    accent: 'border-sky-300',
  },
};

const SCREEN_ROWS = 16;
const SCREEN_COLS = 40;
const SIDE_OPTION_ROWS = new Set([6, 8, 10, 12]);

// Adapta atributos EGA del 8086 a una pantalla bancaria blanca de alto contraste
function resolveLightScreenColor(fgIdx: number, bgIdx: number, rawAttr: number): string {
  if (rawAttr === 0x07) return '#0F2B4C';
  if (bgIdx === 0) {
    switch (fgIdx) {
      case 0:
      case 7:
      case 15:
        return '#0F2B4C';
      case 8:
        return '#64748B';
      case 9:
      case 1:
        return '#1D4ED8';
      case 10:
      case 2:
        return '#047857';
      case 11:
      case 3:
        return '#0369A1';
      case 12:
      case 4:
        return '#B91C1C';
      case 14:
      case 6:
        return '#B45309';
      default:
        return EGA_16_PALETTE[fgIdx] ?? '#0F2B4C';
    }
  }
  return EGA_16_PALETTE[fgIdx] ?? '#0F2B4C';
}

const StatusPlaque: React.FC<{ label: string; active: boolean }> = ({ label, active }) => (
  <div className="w-full rounded-sm bg-[#172554] border border-[#1E3A8A] px-2 py-1 flex flex-col items-center gap-1 shadow-xs">
    <span className="text-[10.5px] font-bold tracking-[0.18em] text-slate-50 select-none">
      {label}
    </span>
    <span
      className={`h-[3px] w-full rounded-full transition-all ${
        active
          ? 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.9)]'
          : 'bg-[#0F172A]'
      }`}
    />
  </div>
);

export const AtmMachinePanel: React.FC<AtmMachinePanelProps> = ({
  video,
  devices,
  printerOutput,
  onDeviceMutated,
}) => {
  const [brokenBills, setBrokenBills] = useState<Partial<Record<AtmBillDenomination, boolean>>>({});
  const atm = devices.getAtm();
  const snap = atm.getSnapshot();
  const grid = video.getPageGrid();
  const cursor = video.getCursor();

  const pressKey = (code: number) => {
    atm.pushKeypadCode(code);
    onDeviceMutated();
  };

  const pressSide = (btn: AtmSideButtonId) => {
    atm.pressSideButton(btn);
    onDeviceMutated();
  };

  const ticketLines = printerOutput
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);

  const batchLimitReached = snap.totalBillsInserted >= snap.maxBillsPerBatch;

  return (
    <div className="rounded-xl border border-[#B4BECB] bg-gradient-to-b from-[#ECEFF4] via-[#E2E6EE] to-[#D6DCE6] p-3 shadow-inner text-[#0F2B4C] select-none">
      {/* Upper Chassis: Main Screen + Right Hardware Module */}
      <div className="flex flex-col md:flex-row gap-3 items-stretch">
        {/* Left/Center Main Module: L1..L4 + Screen + R1..R4 + CASH */}
        <div className="flex-1 min-w-0 rounded-lg border border-[#BCC6D4] bg-gradient-to-b from-[#F4F6FA] to-[#E6EBF2] p-2.5 shadow-inner flex flex-col justify-between gap-3">
          {/* Screen Row with aligned Side Buttons (aligned with screen rows 6, 8, 10, 12) */}
          <div className="flex items-start gap-1.5">
            {/* Left Physical Side Buttons L1..L4 + horizontal LED bar */}
            <div className="flex flex-col pt-[101px] gap-[6px] shrink-0">
              {LEFT_BUTTONS.map((btn) => {
                const isLit = (snap.sideButtonMask & ATM_SIDE_BITS[btn]) !== 0;
                return (
                  <div key={btn} className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => pressSide(btn)}
                      title={`Botón lateral izquierdo ${btn} (Puerto 111)`}
                      className="w-8 h-[26px] rounded-l-md rounded-r-xs border border-[#94A3B8] bg-gradient-to-b from-white to-[#E2E8F0] hover:from-white hover:to-[#FEF3C7] hover:border-amber-500 active:translate-y-px shadow-xs flex items-center justify-center text-[#0F2B4C] cursor-pointer transition-colors"
                    >
                      <ChevronRight className="w-4 h-4 stroke-[2.5]" />
                    </button>
                    <span
                      className={`w-2.5 h-1.5 rounded-xs border transition-all ${
                        isLit
                          ? 'bg-amber-400 border-amber-500 shadow-[0_0_6px_rgba(251,191,36,0.95)]'
                          : 'bg-[#1E293B] border-[#0F172A]'
                      }`}
                    />
                  </div>
                );
              })}
            </div>

            {/* Central Crisp White Light-Mode 8086 Banking Screen */}
            <div className="flex-1 min-w-0 rounded-md border-2 border-[#94A3B8] bg-white p-2 shadow-sm overflow-hidden">
              <div className="w-full min-w-0 font-mono text-[11px] leading-[1.45]">
                {Array.from({ length: SCREEN_ROWS }, (_, rIdx) => {
                  const rowCells = grid[rIdx] ?? [];
                  return (
                    <div
                      key={rIdx}
                      style={{ gridTemplateColumns: 'repeat(40, minmax(0, 1fr))' }}
                      className="grid items-center h-[16px] whitespace-pre"
                    >
                      {Array.from({ length: SCREEN_COLS }, (_, cIdx) => {
                        const cell = rowCells[cIdx] ?? { char: 0x20, attr: 0x07 };
                        const ch = cp437GridChar(cell.char);
                        const isCursor =
                          !video.cursorHidden && cursor.row === rIdx && cursor.col === cIdx;
                        const fgIdx = cell.attr & 0x0f;
                        const bgIdx = (cell.attr >> 4) & 0x07;
                        const isSideArrow =
                          SIDE_OPTION_ROWS.has(rIdx) &&
                          ((cIdx === 0 && ch === '<') || (cIdx >= 38 && ch === '>'));
                        const color = isCursor
                          ? '#FFFFFF'
                          : isSideArrow
                            ? '#D97706'
                            : resolveLightScreenColor(fgIdx, bgIdx, cell.attr);
                        const backgroundColor = isCursor
                          ? '#0F4C81'
                          : bgIdx === 0
                            ? 'transparent'
                            : EGA_16_PALETTE[bgIdx];

                        return (
                          <span
                            key={cIdx}
                            style={{ color, backgroundColor }}
                            className={`block w-full text-center ${
                              isSideArrow || rIdx <= 2 ? 'font-bold' : ''
                            }`}
                          >
                            {ch}
                          </span>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right Physical Side Buttons R1..R4 + horizontal LED bar */}
            <div className="flex flex-col pt-[101px] gap-[6px] shrink-0">
              {RIGHT_BUTTONS.map((btn) => {
                const isLit = (snap.sideButtonMask & ATM_SIDE_BITS[btn]) !== 0;
                return (
                  <div key={btn} className="flex items-center gap-1">
                    <span
                      className={`w-2.5 h-1.5 rounded-xs border transition-all ${
                        isLit
                          ? 'bg-amber-400 border-amber-500 shadow-[0_0_6px_rgba(251,191,36,0.95)]'
                          : 'bg-[#1E293B] border-[#0F172A]'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => pressSide(btn)}
                      title={`Botón lateral derecho ${btn} (Puerto 111)`}
                      className="w-8 h-[26px] rounded-r-md rounded-l-xs border border-[#94A3B8] bg-gradient-to-b from-white to-[#E2E8F0] hover:from-white hover:to-[#FEF3C7] hover:border-amber-500 active:translate-y-px shadow-xs flex items-center justify-center text-[#0F2B4C] cursor-pointer transition-colors"
                    >
                      <ChevronLeft className="w-4 h-4 stroke-[2.5]" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* CASH Plaque & Interactive Slot (Real Banknotes $1, $5, $10, $20) */}
          <div className="space-y-1.5 px-4">
            <StatusPlaque label="CASH" active={snap.cashLedOn} />
            <div className="rounded border border-[#94A3B8] bg-gradient-to-b from-[#CBD5E1] to-[#E2E8F0] p-2 shadow-inner min-h-[38px] flex flex-col items-center justify-center gap-2">
              {snap.cashSlotOpen && snap.cashMode === 'deposit' && !snap.cashDepositConfirmed ? (
                <div className="w-full space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] font-bold text-[#0F2B4C]">
                    <span className="inline-flex items-center gap-1">
                      <Banknote className="w-3.5 h-3.5 text-[#0F4C81]" />
                      <span>Haz clic en los billetes (USD) para ingresar al lote</span>
                    </span>
                    <span className="font-mono tabular-nums text-[#0F4C81]">
                      Billetes: {snap.totalBillsInserted} / {snap.maxBillsPerBatch}
                    </span>
                  </div>

                  {/* Clickable Real Banknote Cards ($1, $5, $10, $20 only) */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {ATM_BILL_DENOMINATIONS.map((denom) => {
                      const asset = BILL_ASSETS[denom];
                      const count = snap.billCounts[denom] ?? 0;
                      const subtotal = count * denom;
                      const disabled = batchLimitReached;
                      return (
                        <div
                          key={denom}
                          className={`rounded-md border bg-white p-1 shadow-xs flex flex-col gap-1 transition-all ${
                            count > 0
                              ? 'border-[#0F4C81] ring-1 ring-[#0F4C81]/30'
                              : asset.accent
                          }`}
                        >
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => {
                              atm.insertBill(denom);
                              onDeviceMutated();
                            }}
                            title={`Ingresar billete de $${denom} USD`}
                            className={`group relative w-full rounded overflow-hidden border border-slate-200 bg-slate-50 aspect-[2.25/1] flex items-center justify-center ${
                              disabled
                                ? 'opacity-50 cursor-not-allowed'
                                : 'cursor-pointer hover:brightness-105 active:scale-[0.98]'
                            }`}
                          >
                            {!brokenBills[denom] ? (
                              <img
                                src={asset.src}
                                alt={asset.alt}
                                referrerPolicy="no-referrer"
                                onError={() =>
                                  setBrokenBills((prev) => ({ ...prev, [denom]: true }))
                                }
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <span className="font-mono text-sm font-bold text-[#0F2B4C]">
                                ${denom} USD
                              </span>
                            )}
                            <span className="absolute bottom-0.5 right-0.5 px-1 py-0.2 rounded-xs bg-[#0F2B4C]/90 text-white font-mono text-[9.5px] font-bold tabular-nums">
                              +${denom}
                            </span>
                          </button>

                          <div className="flex items-center justify-between px-0.5 text-[10px] font-mono tabular-nums text-[#0F2B4C]">
                            <span className="font-bold">
                              ×{count} <span className="text-slate-500">(${subtotal})</span>
                            </span>
                            {count > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  atm.removeBill(denom);
                                  onDeviceMutated();
                                }}
                                title={`Quitar un billete de $${denom}`}
                                className="p-0.5 rounded border border-slate-300 bg-slate-100 hover:bg-rose-50 hover:border-rose-300 text-slate-700 hover:text-rose-700 cursor-pointer"
                              >
                                <Minus className="w-2.5 h-2.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {batchLimitReached && (
                    <div className="px-2 py-1 rounded border border-amber-400 bg-amber-50 text-amber-900 text-[10.5px] font-semibold text-center">
                      Límite de {snap.maxBillsPerBatch} billetes alcanzado en este lote: pulsa{' '}
                      <strong>Aceptar</strong> o usa <strong>Más billetes</strong> en pantalla.
                    </div>
                  )}

                  {/* Live Breakdown + Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-300/80">
                    <div className="text-[11px] font-mono tabular-nums text-[#0F2B4C]">
                      <span className="text-slate-600">Total lote USD:</span>{' '}
                      <strong className="text-sm text-[#0F4C81]">${snap.amount16}</strong>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={snap.totalBillsInserted === 0}
                        onClick={() => {
                          atm.clearDepositedBills();
                          onDeviceMutated();
                        }}
                        className="px-2 py-1 rounded border border-slate-400 bg-white hover:bg-slate-100 disabled:opacity-45 text-[#0F2B4C] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Limpiar</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          atm.insertCashByUser();
                          onDeviceMutated();
                        }}
                        className="px-3 py-1 rounded bg-[#0F4C81] hover:bg-[#0B3960] text-white text-[11px] font-bold inline-flex items-center gap-1.5 shadow-xs cursor-pointer tabular-nums"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>
                          Aceptar {snap.amount16 > 0 ? `($${snap.amount16})` : 'lote'}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              ) : snap.cashMode === 'dispense' && snap.cashInSlot ? (
                <button
                  type="button"
                  onClick={() => {
                    atm.takeCashByUser();
                    onDeviceMutated();
                  }}
                  className="w-full py-1.5 px-3 rounded bg-[#0F4C81] hover:bg-[#0B3960] text-white text-xs font-bold flex items-center justify-center gap-2 shadow-xs cursor-pointer"
                >
                  <Banknote className="w-4 h-4" />
                  <span className="tabular-nums">
                    Retirar efectivo {snap.amount16 > 0 ? `($${snap.amount16})` : ''}
                  </span>
                </button>
              ) : snap.cashDepositConfirmed ? (
                <span className="text-[11px] font-semibold text-[#0F2B4C]">
                  Verificando billetes ingresados...
                </span>
              ) : (
                <div className="w-full h-2.5 rounded-full bg-[#1E293B] border border-[#475569]" />
              )}
            </div>
          </div>
        </div>

        {/* Right Side Panel: RECEIPT, CARD, Auxiliary Button + Sensor */}
        <div className="w-full md:w-44 shrink-0 rounded-lg border border-[#BCC6D4] bg-gradient-to-b from-[#F4F6FA] to-[#E6EBF2] p-2.5 shadow-inner flex flex-col justify-between gap-2.5">
          {/* RECEIPT Slot */}
          <div className="space-y-1">
            <StatusPlaque label="RECEIPT" active={snap.receiptLedOn} />
            <div className="rounded border border-[#BCC6D4] bg-[#DCE2EC] p-1.5 flex flex-col items-center gap-1.5">
              <div className="w-full h-1.5 rounded-full bg-[#1E293B]" />
              {snap.receiptPending ? (
                <button
                  type="button"
                  onClick={() => {
                    atm.takeReceiptByUser();
                    onDeviceMutated();
                  }}
                  className="w-full rounded border border-[#0F4C81]/40 bg-white hover:bg-amber-50 p-1.5 text-left shadow-sm transition-colors cursor-pointer space-y-1"
                  title="Haz clic para retirar el ticket impreso (Puerto 117)"
                >
                  <div className="flex items-center justify-between text-[10px] font-bold text-[#0F4C81]">
                    <span className="inline-flex items-center gap-1">
                      <Receipt className="w-3 h-3" />
                      Ticket listo
                    </span>
                    <span className="text-amber-700">Retirar</span>
                  </div>
                  {ticketLines.length > 0 && (
                    <div className="font-mono text-[9px] leading-tight text-slate-700 border-t border-slate-200 pt-1 max-h-14 overflow-hidden">
                      {ticketLines.slice(-4).map((l, idx) => (
                        <div key={idx} className="truncate">
                          {l}
                        </div>
                      ))}
                    </div>
                  )}
                </button>
              ) : (
                <span className="text-[10px] text-slate-600 font-medium">Sin ticket pendiente</span>
              )}
            </div>
          </div>

          {/* CARD Slot */}
          <div className="space-y-1">
            <StatusPlaque label="CARD" active={snap.cardLedOn} />
            <div className="rounded border border-[#BCC6D4] bg-[#DCE2EC] p-1.5 space-y-1.5">
              <div className="w-full h-2 rounded bg-[#0F172A] flex items-center justify-center">
                <span className="text-[8px] font-mono text-slate-400 leading-none">▲</span>
              </div>

              {snap.cardRetained ? (
                <div className="px-2 py-1.5 rounded bg-rose-50 border border-rose-300 text-rose-900 text-[10.5px] font-bold text-center">
                  Tarjeta retenida
                </div>
              ) : snap.cardEjectedWait ? (
                <button
                  type="button"
                  onClick={() => {
                    atm.removeCardByUser();
                    onDeviceMutated();
                  }}
                  className="w-full py-1.5 px-2 rounded bg-[#0F4C81] hover:bg-[#0B3960] text-white text-[11px] font-bold flex items-center justify-center gap-1.5 shadow-xs cursor-pointer"
                >
                  <CreditCard className="w-3.5 h-3.5" />
                  <span>Retirar tarjeta</span>
                </button>
              ) : snap.cardPresent ? (
                <div className="px-2 py-1 rounded bg-sky-50 border border-sky-300 text-[#0F2B4C] text-[10.5px] font-semibold text-center tabular-nums">
                  Tarjeta **** {snap.selectedCardProfile.last4}
                </div>
              ) : (
                <div className="space-y-1">
                  <select
                    aria-label="Perfil de tarjeta"
                    value={snap.selectedCardProfile.id}
                    onChange={(e) => {
                      const idx = ATM_CARD_PROFILES.findIndex(
                        (p) => p.id === Number(e.target.value),
                      );
                      atm.selectCardProfile(idx >= 0 ? idx : 0);
                      onDeviceMutated();
                    }}
                    className="w-full px-1.5 py-1 rounded border border-slate-300 bg-white text-[10px] font-medium text-[#0F2B4C]"
                  >
                    {ATM_CARD_PROFILES.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label} · {p.last4} (PIN {p.pin})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      atm.insertCard();
                      onDeviceMutated();
                    }}
                    className="w-full py-1.5 px-2 rounded border border-[#94A3B8] bg-white hover:bg-amber-50 hover:border-amber-500 text-[#0F2B4C] text-[11px] font-bold flex items-center justify-center gap-1.5 shadow-xs cursor-pointer"
                  >
                    <CreditCard className="w-3.5 h-3.5 text-[#0F4C81]" />
                    <span>Insertar tarjeta</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Bottom Auxiliary Illuminated Button & Dark Optical Sensor (Port 118) */}
          <div className="flex items-center justify-center gap-2.5 pt-0.5">
            <button
              type="button"
              onClick={() => {
                atm.triggerAuxButton();
                onDeviceMutated();
              }}
              title="Pulsador luminoso auxiliar (Puerto 118 bit 0)"
              className="w-12 h-11 rounded border border-[#94A3B8] bg-[#E2E8F0] hover:bg-white p-1.5 flex flex-col items-center justify-between shadow-inner cursor-pointer"
            >
              <span
                className={`h-1 w-7 rounded-full transition-all ${
                  snap.auxLedOn
                    ? 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.9)]'
                    : 'bg-slate-600/40'
                }`}
              />
              <span className="w-7 h-5 bg-white border border-slate-300 rounded-xs shadow-xs" />
            </button>

            <button
              type="button"
              onClick={() => {
                atm.triggerAuxSensor();
                onDeviceMutated();
              }}
              title="Sensor óptico / sin contacto auxiliar (Puerto 118 bit 1)"
              className={`w-10 h-10 rounded border-2 flex items-center justify-center shadow-inner cursor-pointer transition-colors ${
                snap.auxSensorActive
                  ? 'bg-[#172554] border-amber-400 text-amber-300'
                  : 'bg-[#0F172A] border-slate-600 text-slate-400 hover:text-slate-200'
              }`}
            >
              <ScanLine className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Bottom Desk Keypad Shelf */}
      <div className="mt-3 rounded-lg border border-[#BCC6D4] bg-gradient-to-b from-[#E2E8F0] to-[#CBD5E1] px-4 py-2.5 shadow-inner flex justify-center">
        <div className="flex items-stretch gap-2.5">
          {/* 3x4 Numeric Metallic Keypad */}
          <div className="grid grid-cols-3 gap-1.5">
            {KEYPAD_ROWS.flat().map((keyChar) => (
              <button
                key={keyChar}
                type="button"
                onClick={() => pressKey(keyChar.charCodeAt(0))}
                className="w-12 h-8 rounded border border-[#94A3B8] bg-gradient-to-b from-white to-[#E2E8F0] hover:from-white hover:to-[#DBEAFE] active:translate-y-px font-mono text-xs font-bold text-[#0F2B4C] shadow-xs cursor-pointer"
              >
                {keyChar}
              </button>
            ))}
          </div>

          {/* Colored Function Column: CANCEL, CLEAR, ENTER */}
          <div className="flex flex-col justify-between gap-1.5">
            <button
              type="button"
              onClick={() => pressKey(ATM_KEY_CODES.CANCEL)}
              className="w-20 h-8 rounded border border-rose-800 bg-rose-700 hover:bg-rose-800 active:translate-y-px text-white text-[10.5px] font-bold tracking-wide shadow-xs cursor-pointer"
            >
              CANCEL
            </button>
            <button
              type="button"
              onClick={() => pressKey(ATM_KEY_CODES.CLEAR)}
              className="w-20 h-8 rounded border border-amber-600 bg-amber-400 hover:bg-amber-500 active:translate-y-px text-slate-950 text-[10.5px] font-bold tracking-wide shadow-xs cursor-pointer"
            >
              CLEAR
            </button>
            <button
              type="button"
              onClick={() => pressKey(ATM_KEY_CODES.ENTER)}
              className="w-20 h-[68px] rounded border border-[#0B3960] bg-[#0F4C81] hover:bg-[#0B3960] active:translate-y-px text-white text-[11px] font-bold tracking-wide shadow-xs cursor-pointer"
            >
              ENTER
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
