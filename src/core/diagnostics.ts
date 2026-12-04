export type DiagnosticSeverity = 'ERROR' | 'WARNING';

export interface AsmDiagnostic {
  readonly lineNumber: number;
  readonly severity: DiagnosticSeverity;
  readonly message: string;
  readonly suggestion: string;
  readonly sourceLine: string;
}

export function formatDiagnostic(d: AsmDiagnostic): string {
  const prefix = d.severity === 'ERROR' ? 'Error' : 'Aviso';
  const sug = d.suggestion.trim() ? ` Sugerencia: ${d.suggestion}` : '';
  return `${prefix} en línea ${d.lineNumber}: ${d.message}${sug}`;
}
