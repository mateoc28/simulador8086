export type SimulatorState =
  | 'EDITANDO'
  | 'COMPILADO_OK'
  | 'ERROR_COMPILACION'
  | 'EJECUTANDO'
  | 'PAUSADO'
  | 'TERMINADO';

export interface AsmFile {
  id: string;
  name: string;
  content: string;
  breakpoints: number[]; // 1-based line numbers
}

export interface AsmProject {
  id: string;
  name: string;
  templateId: string;
  createdAt: number;
  updatedAt: number;
  activeFileId: string;
  openFileIds: string[];
  files: AsmFile[];
}

export type BottomTabId = 'console' | 'memory' | 'stack' | 'diagnostics';
