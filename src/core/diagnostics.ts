export type DiagnosticSeverity = 'ERROR' | 'WARNING';
export type DiagnosticCategory = 'COMPILATION' | 'LOGIC';

export interface AsmDiagnostic {
  readonly lineNumber: number;
  readonly severity: DiagnosticSeverity;
  readonly category?: DiagnosticCategory;
  readonly message: string;
  readonly suggestion: string;
  readonly sourceLine: string;
}

export function formatDiagnostic(d: AsmDiagnostic): string {
  const prefix =
    d.category === 'LOGIC' || d.severity === 'WARNING'
      ? 'Error lógico'
      : 'Error de compilación';
  const sug = d.suggestion.trim() ? ` Sugerencia: ${d.suggestion}` : '';
  return `${prefix} en línea ${d.lineNumber}: ${d.message}${sug}`;
}
