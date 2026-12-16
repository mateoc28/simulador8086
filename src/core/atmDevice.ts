import { IoPortAccessContext, IoPortDevice, IoPortRange } from './ports';

export const ATM_PORTS = {
  KEYPAD: 110, // 6Eh
  SIDE_BUTTONS: 111, // 6Fh
  CARD_CTRL: 112, // 70h
  CARD_DATA: 113, // 71h
  CASH_CTRL: 114, // 72h
  AMOUNT_LOW: 115, // 73h (16-bit AX Little-Endian)
  AMOUNT_HIGH: 116, // 74h
  RECEIPT_CTRL: 117, // 75h
  AUX_CTRL: 118, // 76h
} as const;

export const ATM_KEY_CODES = {
  ENTER: 0x0d, // 13
  CLEAR: 0x08, // 8
  CANCEL: 0x1b, // 27
  STAR: 0x2a, // 42 ('*')
  HASH: 0x23, // 35 ('#')
} as const;

export const ATM_SIDE_BITS = {
  L1: 0x01,
  L2: 0x02,
  L3: 0x04,
  L4: 0x08,
  R1: 0x10,
  R2: 0x20,
  R3: 0x40,
  R4: 0x80,
} as const;

export type AtmSideButtonId = keyof typeof ATM_SIDE_BITS;

export const ATM_CARD_STATUS = {
  PRESENT: 0x01,
  REMOVED_ACK: 0x02,
  RETAINED: 0x04,
  CARDLESS_MODE: 0x08,
  LED_ON: 0x10,
  EJECTED_WAIT: 0x20,
} as const;

export const ATM_CARD_CMD = {
  IDLE_OFF: 0x00,
  LED_ON: 0x01,
  EJECT: 0x02,
  RETAIN: 0x03,
  CARDLESS_ON: 0x04,
  CLEAR_SESSION: 0x05,
} as const;

export const ATM_CASH_STATUS = {
  SLOT_OPEN: 0x01,
  CASH_IN_SLOT: 0x02,
  DEPOSIT_CONFIRMED: 0x04,
  WITHDRAW_TAKEN: 0x08,
  LED_ON: 0x10,
} as const;

export const ATM_CASH_CMD = {
  CLOSE_IDLE: 0x00,
  OPEN_FOR_DEPOSIT: 0x01,
  DISPENSE_CASH: 0x02,
  ACCEPT_DEPOSIT: 0x03,
  LED_ON: 0x04,
  NEXT_BILL_BATCH: 0x05,
} as const;

export const ATM_BILL_DENOMINATIONS = [1, 5, 10, 20] as const;
export type AtmBillDenomination = (typeof ATM_BILL_DENOMINATIONS)[number];
export const ATM_MAX_BILLS_PER_BATCH = 20;

export const ATM_CARD_DATA_CMD = {
  RESET_CARDLESS_ACC: 0x20,
} as const;

export const ATM_RECEIPT_STATUS = {
  PENDING: 0x01,
  TAKEN_ACK: 0x02,
  LED_ON: 0x04,
} as const;

export const ATM_RECEIPT_CMD = {
  CLEAR: 0x00,
  PRINT_ISSUE: 0x01,
  ACK_TAKEN: 0x02,
} as const;

export const ATM_AUX_STATUS = {
  BUTTON_PRESSED: 0x01,
  SENSOR_ACTIVE: 0x02,
  LED_ON: 0x04,
} as const;

export const ATM_AUX_CMD = {
  CLEAR_ALL: 0x00,
  LED_ON: 0x01,
  ACK_INPUTS: 0x02,
} as const;

export interface AtmCardProfile {
  readonly id: number;
  readonly label: string;
  readonly last4: string;
  readonly pin: string; // 4 dígitos ASCII
  readonly checkingBalance: number;
  readonly savingsBalance: number;
  readonly status: number; // 1 = Activa, 2 = Bloqueada
}

export const ATM_CARD_PROFILES: readonly AtmCardProfile[] = [
  {
    id: 1,
    label: 'Débito Clásica',
    last4: '4821',
    pin: '1234',
    checkingBalance: 1500,
    savingsBalance: 3200,
    status: 1,
  },
  {
    id: 2,
    label: 'Cuenta Oro',
    last4: '9015',
    pin: '4321',
    checkingBalance: 2500,
    savingsBalance: 5000,
    status: 1,
  },
];

export interface AtmSnapshot {
  readonly keypadQueueLength: number;
  readonly pendingKeyCode: number;
  readonly sideButtonMask: number;
  readonly cardPresent: boolean;
  readonly cardEjectedWait: boolean;
  readonly cardRemovedAck: boolean;
  readonly cardRetained: boolean;
  readonly cardlessMode: boolean;
  readonly cardLedOn: boolean;
  readonly cardlessAccountNumber: string;
  readonly selectedCardProfile: AtmCardProfile;
  readonly cashSlotOpen: boolean;
  readonly cashMode: 'idle' | 'deposit' | 'dispense';
  readonly cashInSlot: boolean;
  readonly cashDepositConfirmed: boolean;
  readonly cashWithdrawTaken: boolean;
  readonly cashLedOn: boolean;
  readonly billCounts: Readonly<Record<AtmBillDenomination, number>>;
  readonly totalBillsInserted: number;
  readonly maxBillsPerBatch: number;
  readonly amount16: number;
  readonly receiptPending: boolean;
  readonly receiptTakenAck: boolean;
  readonly receiptLedOn: boolean;
  readonly auxButtonPressed: boolean;
  readonly auxSensorActive: boolean;
  readonly auxLedOn: boolean;
  readonly hasActivity: boolean;
}

export class AtmHardwareDevice implements IoPortDevice {
  readonly id = 'atm-hardware';
  readonly name = 'Cajero Automático ATM (110–118)';
  readonly ranges: readonly IoPortRange[] = [
    { start: ATM_PORTS.KEYPAD, end: ATM_PORTS.AUX_CTRL },
  ];

  private keypadQueue: number[] = [];
  private sideButtonMask = 0;

  private cardProfileIndex = 0;
  private cardDataSelector = 0;
  private cardPresent = false;
  private cardEjectedWait = false;
  private cardRemovedAck = false;
  private cardRetained = false;
  private cardlessMode = false;
  private cardLedOn = false;
  private cardlessAccountNumber = '';

  private cashSlotOpen = false;
  private cashMode: 'idle' | 'deposit' | 'dispense' = 'idle';
  private cashInSlot = false;
  private cashDepositConfirmed = false;
  private cashWithdrawTaken = false;
  private cashLedOn = false;
  private billCounts: Record<AtmBillDenomination, number> = { 1: 0, 5: 0, 10: 0, 20: 0 };

  private amount16 = 0;

  private receiptPending = false;
  private receiptTakenAck = false;
  private receiptLedOn = false;

  private auxButtonPressed = false;
  private auxSensorActive = false;
  private auxLedOn = false;

  private activity = false;

  reset(): void {
    this.keypadQueue = [];
    this.sideButtonMask = 0;

    this.cardDataSelector = 0;
    this.cardPresent = false;
    this.cardEjectedWait = false;
    this.cardRemovedAck = false;
    this.cardRetained = false;
    this.cardlessMode = false;
    this.cardLedOn = false;
    this.cardlessAccountNumber = '';

    this.cashSlotOpen = false;
    this.cashMode = 'idle';
    this.cashInSlot = false;
    this.cashDepositConfirmed = false;
    this.cashWithdrawTaken = false;
    this.cashLedOn = false;
    this.resetBillCounts();

    this.amount16 = 0;

    this.receiptPending = false;
    this.receiptTakenAck = false;
    this.receiptLedOn = false;

    this.auxButtonPressed = false;
    this.auxSensorActive = false;
    this.auxLedOn = false;

    this.activity = false;
  }

  private resetBillCounts(): void {
    this.billCounts = { 1: 0, 5: 0, 10: 0, 20: 0 };
  }

  getTotalBillsInserted(): number {
    return this.billCounts[1] + this.billCounts[5] + this.billCounts[10] + this.billCounts[20];
  }

  private computeBillBatchTotal(): number {
    return (
      this.billCounts[1] * 1 +
      this.billCounts[5] * 5 +
      this.billCounts[10] * 10 +
      this.billCounts[20] * 20
    );
  }

  hasActivity(): boolean {
    return this.activity;
  }

  // --- Acciones interactivas desde la UI del ATM ---

  selectCardProfile(profileIndex: number): void {
    this.cardProfileIndex = Math.max(0, Math.min(ATM_CARD_PROFILES.length - 1, profileIndex));
  }

  getSelectedCardProfile(): AtmCardProfile {
    return ATM_CARD_PROFILES[this.cardProfileIndex] ?? ATM_CARD_PROFILES[0];
  }

  pushKeypadCode(code: number): void {
    this.activity = true;
    const byte = code & 0xff;
    if (byte === 0) return;
    if (this.keypadQueue.length < 32) {
      this.keypadQueue.push(byte);
    }
  }

  pushKeypadChar(ch: string): void {
    if (!ch) return;
    this.pushKeypadCode(ch.charCodeAt(0) & 0xff);
  }

  pressSideButton(button: AtmSideButtonId): void {
    this.activity = true;
    this.sideButtonMask = (this.sideButtonMask | ATM_SIDE_BITS[button]) & 0xff;
  }

  insertCard(): void {
    if (this.cardPresent) return;
    this.activity = true;
    this.cardPresent = true;
    this.cardEjectedWait = false;
    this.cardRemovedAck = false;
    this.cardRetained = false;
    this.cardlessMode = false;
    this.cardDataSelector = 0;
  }

  removeCardByUser(): void {
    if (!this.cardPresent) return;
    this.activity = true;
    this.cardPresent = false;
    this.cardEjectedWait = false;
    this.cardRemovedAck = true;
    this.cardLedOn = false;
  }

  insertBill(denom: AtmBillDenomination): boolean {
    if (!this.cashSlotOpen || this.cashMode !== 'deposit' || this.cashDepositConfirmed) {
      return false;
    }
    if (this.getTotalBillsInserted() >= ATM_MAX_BILLS_PER_BATCH) {
      return false;
    }
    this.activity = true;
    this.billCounts[denom] = (this.billCounts[denom] ?? 0) + 1;
    this.amount16 = this.computeBillBatchTotal() & 0xffff;
    this.cashInSlot = this.getTotalBillsInserted() > 0;
    return true;
  }

  removeBill(denom: AtmBillDenomination): boolean {
    if (!this.cashSlotOpen || this.cashMode !== 'deposit' || this.cashDepositConfirmed) {
      return false;
    }
    if ((this.billCounts[denom] ?? 0) <= 0) {
      return false;
    }
    this.activity = true;
    this.billCounts[denom] -= 1;
    this.amount16 = this.computeBillBatchTotal() & 0xffff;
    this.cashInSlot = this.getTotalBillsInserted() > 0;
    return true;
  }

  clearDepositedBills(): void {
    if (!this.cashSlotOpen || this.cashMode !== 'deposit' || this.cashDepositConfirmed) {
      return;
    }
    this.activity = true;
    this.resetBillCounts();
    this.amount16 = 0;
    this.cashInSlot = false;
  }

  insertCashByUser(): void {
    if (!this.cashSlotOpen || this.cashMode !== 'deposit') return;
    this.activity = true;
    this.cashInSlot = true;
    this.cashDepositConfirmed = true;
  }

  takeCashByUser(): void {
    if (!this.cashInSlot || this.cashMode !== 'dispense') return;
    this.activity = true;
    this.cashInSlot = false;
    this.cashSlotOpen = false;
    this.cashMode = 'idle';
    this.cashWithdrawTaken = true;
    this.cashLedOn = false;
  }

  takeReceiptByUser(): void {
    if (!this.receiptPending) return;
    this.activity = true;
    this.receiptPending = false;
    this.receiptTakenAck = true;
    this.receiptLedOn = false;
  }

  triggerAuxButton(): void {
    this.activity = true;
    this.auxButtonPressed = true;
  }

  triggerAuxSensor(): void {
    this.activity = true;
    this.auxSensorActive = true;
  }

  getSnapshot(): AtmSnapshot {
    return {
      keypadQueueLength: this.keypadQueue.length,
      pendingKeyCode: this.keypadQueue[0] ?? 0,
      sideButtonMask: this.sideButtonMask,
      cardPresent: this.cardPresent,
      cardEjectedWait: this.cardEjectedWait,
      cardRemovedAck: this.cardRemovedAck,
      cardRetained: this.cardRetained,
      cardlessMode: this.cardlessMode,
      cardLedOn: this.cardLedOn,
      cardlessAccountNumber: this.cardlessAccountNumber,
      selectedCardProfile: this.getSelectedCardProfile(),
      cashSlotOpen: this.cashSlotOpen,
      cashMode: this.cashMode,
      cashInSlot: this.cashInSlot,
      cashDepositConfirmed: this.cashDepositConfirmed,
      cashWithdrawTaken: this.cashWithdrawTaken,
      cashLedOn: this.cashLedOn,
      billCounts: { ...this.billCounts },
      totalBillsInserted: this.getTotalBillsInserted(),
      maxBillsPerBatch: ATM_MAX_BILLS_PER_BATCH,
      amount16: this.amount16,
      receiptPending: this.receiptPending,
      receiptTakenAck: this.receiptTakenAck,
      receiptLedOn: this.receiptLedOn,
      auxButtonPressed: this.auxButtonPressed,
      auxSensorActive: this.auxSensorActive,
      auxLedOn: this.auxLedOn,
      hasActivity: this.activity,
    };
  }

  // --- Interfaz IoPortDevice (100% conectado al bus IN/OUT del 8086) ---

  onPortRead(port: number, isWord: boolean, _context?: IoPortAccessContext): number {
    this.activity = true;
    const p = port & 0xffff;
    if (!isWord) {
      return this.readByteInternal(p);
    }
    const lo = this.readByteInternal(p);
    const hi = this.readByteInternal((p + 1) & 0xffff);
    return ((hi << 8) | lo) & 0xffff;
  }

  onPortWrite(port: number, value: number, isWord: boolean, _context?: IoPortAccessContext): void {
    this.activity = true;
    const p = port & 0xffff;
    if (!isWord) {
      this.writeByteInternal(p, value & 0xff);
      return;
    }
    this.writeByteInternal(p, value & 0xff);
    this.writeByteInternal((p + 1) & 0xffff, (value >> 8) & 0xff);
  }

  private readByteInternal(port: number): number {
    switch (port) {
      case ATM_PORTS.KEYPAD:
        return this.keypadQueue[0] ?? 0;

      case ATM_PORTS.SIDE_BUTTONS:
        return this.sideButtonMask & 0xff;

      case ATM_PORTS.CARD_CTRL: {
        let mask = 0;
        if (this.cardPresent) mask |= ATM_CARD_STATUS.PRESENT;
        if (this.cardRemovedAck) mask |= ATM_CARD_STATUS.REMOVED_ACK;
        if (this.cardRetained) mask |= ATM_CARD_STATUS.RETAINED;
        if (this.cardlessMode) mask |= ATM_CARD_STATUS.CARDLESS_MODE;
        if (this.cardLedOn) mask |= ATM_CARD_STATUS.LED_ON;
        if (this.cardEjectedWait) mask |= ATM_CARD_STATUS.EJECTED_WAIT;
        return mask;
      }

      case ATM_PORTS.CARD_DATA:
        return this.readCardFieldByte();

      case ATM_PORTS.CASH_CTRL: {
        let mask = 0;
        if (this.cashSlotOpen) mask |= ATM_CASH_STATUS.SLOT_OPEN;
        if (this.cashInSlot) mask |= ATM_CASH_STATUS.CASH_IN_SLOT;
        if (this.cashDepositConfirmed) mask |= ATM_CASH_STATUS.DEPOSIT_CONFIRMED;
        if (this.cashWithdrawTaken) mask |= ATM_CASH_STATUS.WITHDRAW_TAKEN;
        if (this.cashLedOn) mask |= ATM_CASH_STATUS.LED_ON;
        return mask;
      }

      case ATM_PORTS.AMOUNT_LOW:
        return this.amount16 & 0xff;

      case ATM_PORTS.AMOUNT_HIGH:
        return (this.amount16 >> 8) & 0xff;

      case ATM_PORTS.RECEIPT_CTRL: {
        let mask = 0;
        if (this.receiptPending) mask |= ATM_RECEIPT_STATUS.PENDING;
        if (this.receiptTakenAck) mask |= ATM_RECEIPT_STATUS.TAKEN_ACK;
        if (this.receiptLedOn) mask |= ATM_RECEIPT_STATUS.LED_ON;
        return mask;
      }

      case ATM_PORTS.AUX_CTRL: {
        let mask = 0;
        if (this.auxButtonPressed) mask |= ATM_AUX_STATUS.BUTTON_PRESSED;
        if (this.auxSensorActive) mask |= ATM_AUX_STATUS.SENSOR_ACTIVE;
        if (this.auxLedOn) mask |= ATM_AUX_STATUS.LED_ON;
        return mask;
      }

      default:
        return 0;
    }
  }

  private writeByteInternal(port: number, val: number): void {
    const v = val & 0xff;
    switch (port) {
      case ATM_PORTS.KEYPAD:
        if (v === 0xff) {
          this.keypadQueue = [];
        } else {
          this.keypadQueue.shift();
        }
        break;

      case ATM_PORTS.SIDE_BUTTONS:
        if (v === 0) {
          this.sideButtonMask = 0;
        } else {
          this.sideButtonMask &= ~v;
        }
        break;

      case ATM_PORTS.CARD_CTRL:
        this.handleCardCommand(v);
        break;

      case ATM_PORTS.CARD_DATA:
        if (v === ATM_CARD_DATA_CMD.RESET_CARDLESS_ACC) {
          this.cardlessAccountNumber = '';
        } else if (v >= 0x30 && v <= 0x39 && !this.cardPresent) {
          if (this.cardlessAccountNumber.length < 16) {
            this.cardlessAccountNumber += String.fromCharCode(v);
          }
        } else {
          this.cardDataSelector = v;
        }
        break;

      case ATM_PORTS.CASH_CTRL:
        this.handleCashCommand(v);
        break;

      case ATM_PORTS.AMOUNT_LOW:
        this.amount16 = (this.amount16 & 0xff00) | v;
        break;

      case ATM_PORTS.AMOUNT_HIGH:
        this.amount16 = (this.amount16 & 0x00ff) | (v << 8);
        break;

      case ATM_PORTS.RECEIPT_CTRL:
        this.handleReceiptCommand(v);
        break;

      case ATM_PORTS.AUX_CTRL:
        if (v === ATM_AUX_CMD.CLEAR_ALL) {
          this.auxLedOn = false;
          this.auxButtonPressed = false;
          this.auxSensorActive = false;
        } else {
          this.auxLedOn = (v & ATM_AUX_CMD.LED_ON) !== 0;
          if ((v & ATM_AUX_CMD.ACK_INPUTS) !== 0) {
            this.auxButtonPressed = false;
            this.auxSensorActive = false;
          }
        }
        break;
    }
  }

  private readCardFieldByte(): number {
    if (!this.cardPresent && !this.cardEjectedWait) {
      if (this.cardlessMode) {
        return this.cardlessAccountNumber.length >= 4 ? 1 : 0;
      }
      return 0;
    }
    const profile = this.getSelectedCardProfile();
    switch (this.cardDataSelector) {
      case 0:
        return ((profile.status & 0x0f) << 4) | (profile.id & 0x0f);
      case 1:
      case 2:
      case 3:
      case 4:
        return profile.pin.charCodeAt(this.cardDataSelector - 1) & 0xff;
      case 5:
        return profile.checkingBalance & 0xff;
      case 6:
        return (profile.checkingBalance >> 8) & 0xff;
      case 7:
        return profile.savingsBalance & 0xff;
      case 8:
        return (profile.savingsBalance >> 8) & 0xff;
      case 9:
        return profile.status & 0xff;
      default:
        return 0;
    }
  }

  private handleCardCommand(cmd: number): void {
    switch (cmd) {
      case ATM_CARD_CMD.IDLE_OFF:
        this.cardLedOn = false;
        this.cardRemovedAck = false;
        break;
      case ATM_CARD_CMD.LED_ON:
        this.cardLedOn = true;
        break;
      case ATM_CARD_CMD.EJECT:
        this.cardLedOn = true;
        if (this.cardPresent) {
          this.cardEjectedWait = true;
          this.cardRemovedAck = false;
        } else {
          this.cardEjectedWait = false;
          this.cardRemovedAck = true;
        }
        break;
      case ATM_CARD_CMD.RETAIN:
        this.cardPresent = false;
        this.cardEjectedWait = false;
        this.cardRemovedAck = false;
        this.cardRetained = true;
        this.cardLedOn = false;
        break;
      case ATM_CARD_CMD.CARDLESS_ON:
        this.cardlessMode = true;
        this.cardLedOn = false;
        this.cardlessAccountNumber = '';
        break;
      case ATM_CARD_CMD.CLEAR_SESSION:
        this.cardRemovedAck = false;
        this.cardRetained = false;
        this.cardlessMode = false;
        this.cardEjectedWait = false;
        this.cardLedOn = false;
        this.cardlessAccountNumber = '';
        break;
    }
  }

  private handleCashCommand(cmd: number): void {
    switch (cmd) {
      case ATM_CASH_CMD.CLOSE_IDLE:
        this.cashSlotOpen = false;
        this.cashMode = 'idle';
        this.cashInSlot = false;
        this.cashDepositConfirmed = false;
        this.cashWithdrawTaken = false;
        this.cashLedOn = false;
        this.resetBillCounts();
        this.amount16 = 0;
        break;
      case ATM_CASH_CMD.OPEN_FOR_DEPOSIT:
        this.cashSlotOpen = true;
        this.cashMode = 'deposit';
        this.cashInSlot = false;
        this.cashDepositConfirmed = false;
        this.cashWithdrawTaken = false;
        this.cashLedOn = true;
        this.resetBillCounts();
        this.amount16 = 0;
        break;
      case ATM_CASH_CMD.DISPENSE_CASH:
        this.cashSlotOpen = true;
        this.cashMode = 'dispense';
        this.cashInSlot = true;
        this.cashDepositConfirmed = false;
        this.cashWithdrawTaken = false;
        this.cashLedOn = true;
        this.resetBillCounts();
        break;
      case ATM_CASH_CMD.ACCEPT_DEPOSIT:
        this.cashSlotOpen = false;
        this.cashMode = 'idle';
        this.cashInSlot = false;
        this.cashDepositConfirmed = false;
        this.cashLedOn = false;
        this.resetBillCounts();
        break;
      case ATM_CASH_CMD.LED_ON:
        this.cashLedOn = true;
        break;
      case ATM_CASH_CMD.NEXT_BILL_BATCH:
        this.cashSlotOpen = true;
        this.cashMode = 'deposit';
        this.cashInSlot = false;
        this.cashDepositConfirmed = false;
        this.cashLedOn = true;
        this.resetBillCounts();
        this.amount16 = 0;
        break;
    }
  }

  private handleReceiptCommand(cmd: number): void {
    switch (cmd) {
      case ATM_RECEIPT_CMD.CLEAR:
        this.receiptPending = false;
        this.receiptTakenAck = false;
        this.receiptLedOn = false;
        break;
      case ATM_RECEIPT_CMD.PRINT_ISSUE:
        this.receiptPending = true;
        this.receiptTakenAck = false;
        this.receiptLedOn = true;
        break;
      case ATM_RECEIPT_CMD.ACK_TAKEN:
        this.receiptPending = false;
        this.receiptTakenAck = false;
        this.receiptLedOn = false;
        break;
    }
  }
}
