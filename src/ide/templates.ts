export interface ProjectTemplate {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  defaultProjectName: string;
  files: Array<{ name: string; content: string }>;
}

export const PROJECT_TEMPLATES: readonly ProjectTemplate[] = [
  {
    id: 'hola-mundo-int21',
    title: 'Hola Mundo INT 21h',
    subtitle: 'Programa .COM clásico con salida de texto y retorno a DOS',
    badge: '.COM',
    defaultProjectName: 'HolaMundo8086',
    files: [
      {
        name: 'main.asm',
        content: `; Programa estándar compatible con emu8086 (.COM)
ORG 100h

MOV DX, OFFSET mensaje
MOV AH, 09h
INT 21h

MOV DL, 0Dh
MOV AH, 02h
INT 21h
MOV DL, 0Ah
INT 21h

MOV AL, 0
MOV AH, 4Ch
INT 21h

mensaje DB 'Hola desde Simulador Intel 8086!$'
`,
      },
    ],
  },
  {
    id: 'com-vacio',
    title: 'Programa .COM vacío',
    subtitle: 'Esqueleto mínimo con ORG 100h listo para experimentar',
    badge: '.COM',
    defaultProjectName: 'ProgramaCOM',
    files: [
      {
        name: 'main.asm',
        content: `; Plantilla .COM vacía (ORG 100h)
ORG 100h

; Tu código comienza aquí
MOV AX, 0198Ch
MOV BX, 0004h
ADD AX, BX

HLT
`,
      },
    ],
  },
  {
    id: 'exe-segmentos',
    title: 'Estructura .EXE con segmentos',
    subtitle: 'Modelo SMALL con .STACK, .DATA, .CODE, PROC y @DATA',
    badge: '.EXE',
    defaultProjectName: 'ProyectoEXE',
    files: [
      {
        name: 'main.asm',
        content: `; Estructura completa .EXE compatible con emu8086 / MASM
.MODEL SMALL
.STACK 100h

.DATA
    titulo  DB 'Simulador 8086 - Modo Segmentado .EXE', 0Dh, 0Ah, '$'
    valorA  DW 15
    valorB  DW 27
    suma    DW 0

.CODE
main PROC
    MOV AX, @DATA
    MOV DS, AX          ; Inicializa segmento de datos

    MOV DX, OFFSET titulo
    MOV AH, 09h
    INT 21h

    MOV AX, valorA
    ADD AX, valorB
    MOV suma, AX        ; Guarda resultado (42 = 002Ah) en .DATA

    MOV AL, 0
    MOV AH, 4Ch
    INT 21h
main ENDP
END main
`,
      },
    ],
  },
  {
    id: 'teclado-bucles',
    title: 'Lectura de teclado y bucles',
    subtitle: 'Entrada interactiva INT 21h (01h / 0Ah), CALL, LOOP y pila',
    badge: 'I/O',
    defaultProjectName: 'TecladoYBucles',
    files: [
      {
        name: 'main.asm',
        content: `; Lectura interactiva de teclado y cálculo con CALL / LOOP / Pila
ORG 100h

MOV DX, OFFSET prompt1
MOV AH, 09h
INT 21h

MOV AH, 01h             ; Lee 1 carácter con eco en AL
INT 21h
MOV opcion, AL

MOV DX, OFFSET prompt2
MOV AH, 09h
INT 21h

MOV DX, OFFSET buffer
MOV AH, 0Ah             ; Lee una línea completa hasta Enter
INT 21h

MOV AX, 0
MOV CX, 5
CALL sumar_serie
PUSH AX                 ; Guarda 000Fh en SS:SP
POP BX                  ; Recupera en BX

MOV DX, OFFSET listo
MOV AH, 09h
INT 21h

MOV AL, 0
MOV AH, 4Ch
INT 21h

sumar_serie:
ciclo:
    ADD AX, CX
    LOOP ciclo
    RET

prompt1 DB 'Presiona una tecla: $'
prompt2 DB 0Dh, 0Ah, 'Escribe tu nombre y pulsa Enter: $'
listo   DB 0Dh, 0Ah, 'Serie 1..5 calculada en AX/BX (000Fh).$'
opcion  DB 0
buffer  DB 20, 0, 20 DUP('$')
`,
      },
    ],
  },
];

export function createSampleWorkspaceProjects(): Array<{
  templateId: string;
  name: string;
  files: Array<{ name: string; content: string }>;
}> {
  return [
    {
      templateId: PROJECT_TEMPLATES[0].id,
      name: PROJECT_TEMPLATES[0].defaultProjectName,
      files: PROJECT_TEMPLATES[0].files,
    },
    {
      templateId: PROJECT_TEMPLATES[2].id,
      name: PROJECT_TEMPLATES[2].defaultProjectName,
      files: PROJECT_TEMPLATES[2].files,
    },
  ];
}
