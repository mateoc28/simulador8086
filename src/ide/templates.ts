export interface ProjectTemplate {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  defaultProjectName: string;
  files: Array<{ name: string; content: string }>;
}

export const COM_HELLO_WORLD_TEMPLATE: ProjectTemplate = {
  id: 'hola-mundo-int21',
  title: 'Programa .COM (Por defecto)',
  subtitle: 'Formato .COM clásico con ORG 100h, salida INT 21h y retorno limpio',
  badge: '.COM',
  defaultProjectName: 'ProgramaCOM',
  files: [
    {
      name: 'main.com',
      content: `ORG 100h
MOV DX, OFFSET msg
MOV AH, 09h
INT 21h
RET
msg DB 'Hola mundo!$'
`,
    },
  ],
};

export const MICROWAVE_TEMPLATE: ProjectTemplate = {
  id: 'microondas-realista',
  title: 'Microondas Realista (Puertos A0h–A7h)',
  subtitle: 'Display digital MM:SS, plato giratorio, teclado, sensor de puerta y temporizador',
  badge: '.COM / E/S',
  defaultProjectName: 'Microondas8086',
  files: [
    {
      name: 'microondas.com',
      content: `; ==========================================================================
; SIMULADOR DE HORNO MICROONDAS EN ENSAMBLADOR 8086 (.COM)
; ==========================================================================
; Mapa de Puertos de Entrada/Salida (IN / OUT):
;   A0h (IN)  : Cola del teclado ('0'-'9', 'C'=Limpiar, 'W'=Potencia,
;               'S'=Start/+30s, 'P'=Pausa)
;   A1h (IN)  : Sensores (bit 0 = Puerta abierta, bit 1 = Hay alimento)
;   A2h (OUT) : Actuadores fisicos:
;                 bit 0 (01h) = Magnetron (calor)
;                 bit 1 (02h) = Motor plato giratorio
;                 bit 2 (04h) = Luz interior
;                 bit 3 (08h) = Ventilador
;                 bit 4 (10h) = Beeper (pitido final)
;   A3h (OUT) : Display 7 segmentos - Minutos (00..99)
;   A4h (OUT) : Display 7 segmentos - Segundos (00..59)
;   A5h (OUT) : Modo/Estado en pantalla (0=Listo, 1..3=Potencia,
;               4=Pausa, 5=Terminado, 6=Puerta abierta)
;   A6h (IN)  : Pulso de reloj de hardware de 1 segundo (bit 0 = 1 cada 1s)
;   A7h (IN)  : Sensor de temperatura interna del alimento (°C)
; ==========================================================================

ORG 100h
JMP inicio

; Variables de estado en memoria RAM
minuto    DB 0
segundo   DB 0
activo    DB 0      ; 1 = cocinando/girando, 0 = detenido
potencia  DB 3      ; 1 = Baja (30%), 2 = Media (60%), 3 = Alta (100%)
puerta_ab DB 0      ; ultimo estado detectado de puerta
beep_cnt  DB 0      ; contador de duracion del pitido final

inicio:
    CALL actualizar_pantalla

bucle:
    ; 1. Verificar sensor de seguridad de la puerta (Puerto A1h, bit 0)
    IN AL, 0A1h
    TEST AL, 01h
    JZ puerta_cerrada
    MOV activo, 0
    MOV puerta_ab, 1
    MOV AL, 04h             ; Solo luz interior encendida (motor y magnetron OFF)
    OUT 0A2h, AL
    MOV AL, 6               ; Estado 6 = PUERTA ABIERTA
    OUT 0A5h, AL
    JMP leer_teclado

puerta_cerrada:
    CMP puerta_ab, 0
    JE leer_teclado
    MOV puerta_ab, 0
    CALL actualizar_pantalla

leer_teclado:
    ; 2. Consultar teclado matricial del microondas (Puerto A0h)
    IN AL, 0A0h
    CMP AL, 0
    JE revisar_beeper
    CALL procesar_tecla

revisar_beeper:
    ; 3. Controlar la duracion del pitido al finalizar
    CMP beep_cnt, 0
    JE revisar_timer
    DEC beep_cnt
    CMP beep_cnt, 0
    JNE revisar_timer
    CALL actualizar_pantalla

revisar_timer:
    ; 4. Si esta activo, leer pulso de 1 segundo (Puerto A6h) y descontar
    CMP activo, 1
    JNE espera_tick
    IN AL, 0A6h
    TEST AL, 01h
    JZ espera_tick
    CALL descontar_segundo

espera_tick:
    ; Interrupcion BIOS INT 15h / AH=86h: esperar 50 ms (50,000 us = 0000:C350h)
    MOV CX, 0000h
    MOV DX, 0C350h
    MOV AH, 86h
    INT 15h
    JMP bucle

; --- Subrutina: interpretar tecla ingresada por el usuario (en AL) ---
procesar_tecla PROC
    CMP AL, 'C'
    JNE chk_pausa
    MOV activo, 0
    MOV minuto, 0
    MOV segundo, 0
    MOV beep_cnt, 0
    CALL actualizar_pantalla
    RET

chk_pausa:
    CMP AL, 'P'
    JNE chk_potencia
    MOV activo, 0
    MOV beep_cnt, 0
    CALL actualizar_pantalla
    RET

chk_potencia:
    CMP AL, 'W'
    JNE chk_start
    INC potencia
    CMP potencia, 4
    JB pot_ok
    MOV potencia, 1
pot_ok:
    CALL actualizar_pantalla
    RET

chk_start:
    CMP AL, 'S'
    JNE chk_digito
    ; Bloqueo de seguridad: no arrancar si la puerta esta abierta
    IN AL, 0A1h
    TEST AL, 01h
    JNZ fin_tecla
    CMP activo, 1
    JE ya_cocinando
    MOV AL, minuto
    OR AL, segundo
    JNZ encender_horno
ya_cocinando:
    CALL sumar_30s
encender_horno:
    MOV activo, 1
    MOV beep_cnt, 0
    CALL actualizar_pantalla
    RET

chk_digito:
    CMP AL, '0'
    JB fin_tecla
    CMP AL, '9'
    JA fin_tecla
    SUB AL, '0'
    MOV BL, AL              ; BL = digito numerico (0..9)
    MOV beep_cnt, 0

    ; Desplazar digitos en el display MM:SS (ej: 1, 3, 0 -> 01:30)
    XOR AH, AH
    MOV AL, segundo
    MOV CL, 10
    DIV CL                  ; AL = decenas de seg, AH = unidades de seg
    MOV BH, AL              ; Decenas de segundo pasan a minutos
    MOV AL, AH
    MUL CL
    ADD AL, BL
    CMP AL, 60
    JB seg_ok
    SUB AL, 60
    INC BH
seg_ok:
    MOV segundo, AL

    XOR AH, AH
    MOV AL, minuto
    DIV CL
    MOV AL, AH
    MUL CL
    ADD AL, BH
    CMP AL, 99
    JBE min_ok
    MOV AL, 99
min_ok:
    MOV minuto, AL
    CALL actualizar_pantalla

fin_tecla:
    RET
procesar_tecla ENDP

; --- Subrutina: sumar 30 segundos al temporizador ---
sumar_30s PROC
    MOV AL, segundo
    ADD AL, 30
    CMP AL, 60
    JB s30_ok
    SUB AL, 60
    INC minuto
s30_ok:
    MOV segundo, AL
    RET
sumar_30s ENDP

; --- Subrutina: descontar 1 segundo en cuenta regresiva ---
descontar_segundo PROC
    CMP segundo, 0
    JA dec_sec_simple
    CMP minuto, 0
    JE coccion_terminada
    DEC minuto
    MOV segundo, 59
    CALL actualizar_pantalla
    RET

dec_sec_simple:
    DEC segundo
    MOV AL, minuto
    OR AL, segundo
    JZ coccion_terminada
    CALL actualizar_pantalla
    RET

coccion_terminada:
    MOV activo, 0           ; Detiene el plato giratorio y el magnetron
    MOV minuto, 0
    MOV segundo, 0
    MOV beep_cnt, 14        ; Activa el beeper brevemente
    CALL actualizar_pantalla
    RET
descontar_segundo ENDP

; --- Subrutina: actualizar displays y actuadores por puertos OUT ---
actualizar_pantalla PROC
    MOV AL, minuto
    OUT 0A3h, AL
    MOV AL, segundo
    OUT 0A4h, AL

    IN AL, 0A1h
    TEST AL, 01h
    JZ disp_cerrada
    MOV AL, 04h             ; Luz interior ON, plato y magnetron OFF
    OUT 0A2h, AL
    MOV AL, 6
    OUT 0A5h, AL
    RET

disp_cerrada:
    CMP activo, 1
    JNE disp_detenido
    MOV AL, 0Fh             ; Magnetron + Plato giratorio + Luz + Ventilador ON
    OUT 0A2h, AL
    MOV AL, potencia
    OUT 0A5h, AL
    RET

disp_detenido:
    CMP beep_cnt, 0
    JE disp_sin_beep
    MOV AL, 10h             ; Bit 4 = Beeper ON (motores apagados)
    OUT 0A2h, AL
    MOV AL, 5               ; Estado 5 = TERMINADO
    OUT 0A5h, AL
    RET

disp_sin_beep:
    MOV AL, 00h             ; Apagar actuadores
    OUT 0A2h, AL
    MOV AL, minuto
    OR AL, segundo
    JNZ disp_pausado
    MOV AL, 0               ; Estado 0 = LISTO
    OUT 0A5h, AL
    RET

disp_pausado:
    MOV AL, 4               ; Estado 4 = PAUSADO
    OUT 0A5h, AL
    RET
actualizar_pantalla ENDP
`,
    },
  ],
};

export const TOASTER_TEMPLATE: ProjectTemplate = {
  id: 'tostadora-electrica',
  title: 'Tostadora Eléctrica (Puertos B0h–B5h)',
  subtitle: 'Palanca con electroimán, perilla nivel 1–5, resistencias y eyección automática',
  badge: '.COM / E/S',
  defaultProjectName: 'Tostadora8086',
  files: [
    {
      name: 'tostadora.com',
      content: `; ==========================================================================
; SIMULADOR DE TOSTADORA ELECTRICA EN ENSAMBLADOR 8086 (.COM)
; ==========================================================================
; Mapa de Puertos de Entrada/Salida (IN / OUT):
;   B0h (IN)  : Eventos de control ('S' = Bajar palanca / Iniciar,
;               'C' = Boton Cancelar / Expulsar pan)
;   B1h (IN)  : Sensores de estado:
;                 bit 0 (01h) = Hay pan en las ranuras
;                 bit 1 (02h) = Palanca fisicamente abajo
;                 bit 2 (04h) = Modo Descongelar activo (+3 segundos)
;   B2h (OUT) : Actuadores fisicos:
;                 bit 0 (01h) = Electroiman (retiene la palanca abajo)
;                 bit 1 (02h) = Resistencias calefactoras incandescentes
;                 bit 2 (04h) = LED indicador de tostado
;                 bit 3 (08h) = Campana de aviso ("Pan listo!")
;   B3h (IN)  : Perilla giratoria de nivel de tostado (1 a 5)
;   B4h (OUT) : Display digital de tiempo restante (segundos)
;   B5h (IN)  : Pulso de reloj de 1 segundo (bit 0 = 1 cada segundo)
; ==========================================================================

ORG 100h
JMP inicio

; Variables de estado en memoria RAM
tostando    DB 0    ; 1 = tostado en curso, 0 = reposo
tiempo_seg  DB 0    ; segundos restantes en display
campana_cnt DB 0    ; duracion del aviso sonoro/visual al expulsar

inicio:
    CALL actualizar_tostadora

bucle:
    ; 1. Consultar eventos del panel ('S' = Palanca bajada, 'C' = Cancelar)
    IN AL, 0B0h
    CMP AL, 'S'
    JE iniciar_tostado
    CMP AL, 'C'
    JE cancelar_tostado
    JMP revisar_campana

iniciar_tostado:
    ; Verificar sensor de presencia de pan (Puerto B1h bit 0)
    IN AL, 0B1h
    TEST AL, 01h
    JZ sin_pan_no_arranca

    ; Calcular tiempo segun perilla de nivel 1..5 (Puerto B3h):
    ; tiempo = (nivel * 2) + 1  ->  3s, 5s, 7s, 9s, 11s
    IN AL, 0B3h
    SHL AL, 1
    INC AL
    MOV BL, AL

    ; Si esta activo el modo Descongelar (bit 2), sumar 3 segundos extra
    IN AL, 0B1h
    TEST AL, 04h
    JZ guardar_tiempo
    ADD BL, 3

guardar_tiempo:
    MOV tiempo_seg, BL
    MOV tostando, 1
    MOV campana_cnt, 0
    ; Reiniciar contador de pulso de 1s para contar segundos exactos
    XOR AL, AL
    OUT 0B5h, AL
    CALL actualizar_tostadora
    JMP revisar_campana

sin_pan_no_arranca:
    ; Sin pan: no se energiza el electroiman ni las resistencias
    MOV tostando, 0
    MOV tiempo_seg, 0
    CALL actualizar_tostadora
    JMP revisar_campana

cancelar_tostado:
    MOV tostando, 0
    MOV tiempo_seg, 0
    MOV campana_cnt, 0
    CALL actualizar_tostadora

revisar_campana:
    ; 2. Apagar la campana de aviso despues de un instante
    CMP campana_cnt, 0
    JE revisar_ciclo
    DEC campana_cnt
    CMP campana_cnt, 0
    JNE revisar_ciclo
    CALL actualizar_tostadora

revisar_ciclo:
    ; 3. Si esta tostando, validar que siga habiendo pan y leer pulso de 1s
    CMP tostando, 1
    JNE esperar_tick

    IN AL, 0B1h
    TEST AL, 01h
    JZ cancelar_tostado

    IN AL, 0B5h
    TEST AL, 01h
    JZ esperar_tick

    ; Descontar 1 segundo
    CMP tiempo_seg, 0
    JE terminar_tostado
    DEC tiempo_seg
    CMP tiempo_seg, 0
    JE terminar_tostado
    CALL actualizar_tostadora
    JMP esperar_tick

terminar_tostado:
    ; Liberar el electroiman (bit 0 = 0) para expulsar el pan hacia arriba
    MOV tostando, 0
    MOV tiempo_seg, 0
    MOV campana_cnt, 16
    CALL actualizar_tostadora

esperar_tick:
    ; BIOS INT 15h / AH=86h: pausa de 50 ms entre ciclos de muestreo
    MOV CX, 0000h
    MOV DX, 0C350h
    MOV AH, 86h
    INT 15h
    JMP bucle

; --- Subrutina: escribir tiempo restante y actuadores a puertos B4h y B2h ---
actualizar_tostadora PROC
    MOV AL, tiempo_seg
    OUT 0B4h, AL

    CMP tostando, 1
    JNE modo_reposo
    MOV AL, 07h             ; Electroiman (01h) + Resistencias (02h) + LED (04h)
    OUT 0B2h, AL
    RET

modo_reposo:
    CMP campana_cnt, 0
    JE todo_apagado
    MOV AL, 08h             ; Bit 3 = Campana ON, electroiman OFF (pan expulsado)
    OUT 0B2h, AL
    RET

todo_apagado:
    MOV AL, 00h             ; Todo apagado y palanca arriba
    OUT 0B2h, AL
    RET
actualizar_tostadora ENDP
`,
    },
  ],
};

export const ATM_TEMPLATE: ProjectTemplate = {
  id: 'cajero-automatico',
  title: 'Cajero Automático ATM (.COM)',
  subtitle: 'Pantalla de cajero, display 7-seg de saldo, LEDs de estado y botones/teclado',
  badge: '.COM / E/S',
  defaultProjectName: 'CajeroATM',
  files: [
    {
      name: 'cajero.com',
      content: `; ==========================================================================
; CAJERO AUTOMATICO (ATM) EN ENSAMBLADOR 8086 (.COM)
; ==========================================================================
; Periféricos conectados mediante directiva #PERIFERICO (Puertos IN / OUT):
;   CONSOLA          : Menu interactivo e historial por INT 21h / INT 16h
;   7SEG 20h DEC     : Display de 7 segmentos mostrando el saldo actual ($)
;   LEDS 10h         : Indicadores (D0=Listo, D1=Retiro, D2=Deposito, D7=Error)
;   BOTONES 31h      : Botones 1..4 equivalentes a las opciones del menu
; ==========================================================================

; @PERIFERICO CONSOLA, 7SEG 20h DEC "Saldo ($)", LEDS 10h "Estado Cajero", BOTONES 31h "Opciones 1-4"

ORG 100h
JMP inicio

saldo       DW 1000
msg_titulo  DB 0Dh, 0Ah, '=== CAJERO AUTOMATICO 8086 ===', 0Dh, 0Ah
            DB '1. Consultar saldo', 0Dh, 0Ah
            DB '2. Retirar 100 USD', 0Dh, 0Ah
            DB '3. Depositar 100 USD', 0Dh, 0Ah
            DB '4. Salir', 0Dh, 0Ah
            DB 'Seleccione opcion (1-4): $'
msg_saldo   DB 0Dh, 0Ah, '>> Saldo disponible: $'
msg_retiro  DB 0Dh, 0Ah, '>> Entregando 100 USD...', 0Dh, 0Ah, '$'
msg_depos   DB 0Dh, 0Ah, '>> Deposito de 100 USD acreditado.', 0Dh, 0Ah, '$'
msg_sin_f   DB 0Dh, 0Ah, '>> ERROR: Fondos insuficientes.', 0Dh, 0Ah, '$'
msg_adios   DB 0Dh, 0Ah, 'Gracias por usar el Cajero 8086. Retire su tarjeta.', 0Dh, 0Ah, '$'

inicio:
    CALL mostrar_menu
    MOV AL, 01h             ; LED D0 = Cajero listo
    OUT 10h, AL
    MOV AX, saldo
    OUT 20h, AX             ; Mostrar saldo inicial en Display 7-Seg

esperar_opcion:
    ; 1. Revisar botones fisicos del panel (Puerto 31h)
    IN AL, 31h
    CMP AL, 0
    JNE evaluar_opcion

    ; 2. Revisar teclado estandar BIOS (INT 16h AH=01h sin bloqueo)
    MOV AH, 01h
    INT 16h
    JZ pausa_espera
    MOV AH, 00h
    INT 16h                 ; Consumir tecla en AL

evaluar_opcion:
    CMP AL, '1'
    JE op_consultar
    CMP AL, '2'
    JE op_retirar
    CMP AL, '3'
    JE op_depositar
    CMP AL, '4'
    JE salir_cajero
    JMP esperar_opcion

pausa_espera:
    MOV CX, 0000h
    MOV DX, 0C350h          ; 50 ms (BIOS INT 15h / AH=86h)
    MOV AH, 86h
    INT 15h
    JMP esperar_opcion

; --- Subrutinas auxiliares (tambien prueban saltos largos en .COM) ---
mostrar_menu PROC
    MOV DX, OFFSET msg_titulo
    MOV AH, 09h
    INT 21h
    RET
mostrar_menu ENDP

imprimir_saldo PROC
    MOV DX, OFFSET msg_saldo
    MOV AH, 09h
    INT 21h

    MOV DL, '$'
    MOV AH, 02h
    INT 21h

    MOV AX, saldo
    CALL imprimir_decimal

    MOV DL, 0Dh
    MOV AH, 02h
    INT 21h
    MOV DL, 0Ah
    MOV AH, 02h
    INT 21h
    RET
imprimir_saldo ENDP

imprimir_decimal PROC
    PUSH AX
    PUSH BX
    PUSH CX
    PUSH DX
    XOR CX, CX
    MOV BX, 10
    CMP AX, 0
    JNE div_loop
    MOV DL, '0'
    MOV AH, 02h
    INT 21h
    JMP fin_dec
div_loop:
    XOR DX, DX
    DIV BX
    ADD DL, '0'
    PUSH DX
    INC CX
    CMP AX, 0
    JNE div_loop
print_loop:
    POP DX
    MOV AH, 02h
    INT 21h
    LOOP print_loop
fin_dec:
    POP DX
    POP CX
    POP BX
    POP AX
    RET
imprimir_decimal ENDP

; --- Manejadores de operaciones del Cajero ---
op_consultar:
    MOV AL, 01h
    OUT 10h, AL
    MOV AX, saldo
    OUT 20h, AX
    CALL imprimir_saldo
    CALL mostrar_menu
    JMP esperar_opcion

op_retirar:
    CMP saldo, 100
    JB fondos_insuficientes
    SUB saldo, 100
    MOV AL, 02h             ; LED D1 = Dispensando efectivo
    OUT 10h, AL
    MOV AX, saldo
    OUT 20h, AX
    MOV DX, OFFSET msg_retiro
    MOV AH, 09h
    INT 21h
    CALL imprimir_saldo
    CALL mostrar_menu
    JMP esperar_opcion

fondos_insuficientes:
    MOV AL, 80h             ; LED D7 = Alerta fondos insuficientes
    OUT 10h, AL
    MOV DX, OFFSET msg_sin_f
    MOV AH, 09h
    INT 21h
    CALL mostrar_menu
    JMP esperar_opcion

op_depositar:
    ADD saldo, 100
    MOV AL, 04h             ; LED D2 = Deposito recibido
    OUT 10h, AL
    MOV AX, saldo
    OUT 20h, AX
    MOV DX, OFFSET msg_depos
    MOV AH, 09h
    INT 21h
    CALL imprimir_saldo
    CALL mostrar_menu
    JMP esperar_opcion

salir_cajero:
    MOV AL, 00h
    OUT 10h, AL
    MOV DX, OFFSET msg_adios
    MOV AH, 09h
    INT 21h
    MOV AH, 4Ch
    INT 21h
`,
    },
  ],
};

export const INTERACTIVE_SCREEN_IO_TEMPLATE: ProjectTemplate = {
  id: 'pantalla-clics-io',
  title: 'Pantalla Interactiva (Clics IN F0h + OUT 80h/81h)',
  subtitle: 'Detecta clics de pantalla/botones y teclado sin periféricos externos, respondiendo en 80h/81h',
  badge: '.COM / UI',
  defaultProjectName: 'PantallaClicsIO',
  files: [
    {
      name: 'interfaz_clics.com',
      content: `; ==========================================================================
; PANTALLA INTERACTIVA (.COM) SIN PERIFERICOS EXTERNOS
; ==========================================================================
; Lee clics del usuario en Pantalla BIOS (INT 10h) o botones UI por puertos:
;   F0h (IN) : Codigo/ID del boton o caracter ASCII clicado (0 = sin clic)
;   F1h (IN) : Fila de la celda clicada (0..24, FFh si fue boton)
;   F2h (IN) : Columna de la celda clicada (0..79)
;   80h (OUT): Estado actual escrito hacia la Interfaz de Usuario
;   81h (OUT): Ultimo codigo/respuesta procesada
; ==========================================================================

ORG 100h
JMP inicio

msg_header DB '=== INTERFAZ DE USUARIO INTERACTIVA (.COM) ===', 0Dh, 0Ah
           DB 'Haz clic en [1] [2] [3] [4] o escribe con teclado:', 0Dh, 0Ah
           DB '  [1] Activar Estado 01h', 0Dh, 0Ah
           DB '  [2] Activar Estado 02h', 0Dh, 0Ah
           DB '  [3] Activar Estado 03h', 0Dh, 0Ah
           DB '  [4] Salir del programa', 0Dh, 0Ah, '$'
msg_clic   DB 0Dh, 0Ah, 'Clic/Tecla detectada -> Codigo: $'
msg_fin    DB 0Dh, 0Ah, 'Programa finalizado limpiamente.', 0Dh, 0Ah, '$'

inicio:
    MOV AX, 0003h       ; Activar Pantalla BIOS 80x25 (INT 10h)
    INT 10h
    MOV DX, OFFSET msg_header
    MOV AH, 09h
    INT 21h
    MOV AL, 01h
    OUT 80h, AL         ; Estado inicial 01h en Interfaz de Usuario

bucle:
    ; 1. Consultar clic en pantalla/botones (Puerto F0h)
    IN AL, 0F0h
    CMP AL, 0
    JNE procesar_evento

    ; 2. Consultar teclado estandar BIOS (INT 16h AH=01h sin bloqueo)
    MOV AH, 01h
    INT 16h
    JZ esperar
    MOV AH, 00h
    INT 16h

procesar_evento:
    MOV BL, AL
    OUT 81h, AL         ; Reflejar respuesta/codigo en puerto 81h

    IN AL, 0F1h         ; Leer fila clicada (F1h)
    MOV BH, AL
    IN AL, 0F2h         ; Leer columna clicada (F2h)

    MOV DX, OFFSET msg_clic
    MOV AH, 09h
    INT 21h
    MOV DL, BL
    MOV AH, 02h
    INT 21h

    CMP BL, '1'
    JE set_est_1
    CMP BL, '2'
    JE set_est_2
    CMP BL, '3'
    JE set_est_3
    CMP BL, '4'
    JE salir
    JMP esperar

set_est_1:
    MOV AL, 01h
    OUT 80h, AL
    JMP esperar

set_est_2:
    MOV AL, 02h
    OUT 80h, AL
    JMP esperar

set_est_3:
    MOV AL, 03h
    OUT 80h, AL
    JMP esperar

esperar:
    MOV CX, 0000h
    MOV DX, 0C350h      ; Pausa 50ms (INT 15h AH=86h)
    MOV AH, 86h
    INT 15h
    JMP bucle

salir:
    MOV AL, 00h
    OUT 80h, AL
    MOV DX, OFFSET msg_fin
    MOV AH, 09h
    INT 21h
    MOV AH, 4Ch
    INT 21h
`,
    },
  ],
};

export const PIXEL_SCREEN_IO_TEMPLATE: ProjectTemplate = {
  id: 'pantalla-pixeles-io',
  title: 'Pantalla Gráfica RGB + Cursor (40h–49h)',
  subtitle: 'Dibuja píxeles RGB de 24 bits y mueve el cursor gráfico usando puertos IN/OUT',
  badge: '.COM / RGB',
  defaultProjectName: 'PantallaRGB8086',
  files: [
    {
      name: 'graficos_rgb.com',
      content: `; ==========================================================================
; PANTALLA GRAFICA RGB DE 24 BITS + CURSOR (PUERTOS 40h–49h)
; ==========================================================================
; Mapa de Puertos IoPortDevice:
;   40h (IN/OUT): Coordenada X del cursor / pixel (0..Ancho-1)
;   41h (IN/OUT): Coordenada Y del cursor / pixel (0..Alto-1)
;   42h (IN/OUT): Canal Rojo   R (0..255)
;   43h (IN/OUT): Canal Verde  G (0..255)
;   44h (IN/OUT): Canal Azul   B (0..255)
;   45h (IN/OUT): Comando: 01h=Pintar, 02h=Pintar+Avanzar, 03h=Rellenar,
;                 04h=Mostrar cursor, 05h=Ocultar cursor, 06h=Limpiar,
;                 07h=Muestrear RGB del pixel en (X,Y) hacia 42h..44h
;   46h (OUT)   : Color rápido índice VGA 0..255 y pinta en cursor actual
;   47h (OUT)   : Mover cursor (0=Arriba, 1=Abajo, 2=Izquierda, 3=Derecha, 4=Inicio)
; ==========================================================================

ORG 100h
JMP inicio

inicio:
    ; Limpiar pantalla RGB e inicializar cursor en (0, 0)
    MOV AL, 06h
    OUT 45h, AL
    MOV AL, 04h         ; Mostrar cursor gráfico
    OUT 45h, AL

    ; Configurar fondo azul oscuro (R=15, G=23, B=42) y rellenar
    MOV AL, 15
    OUT 42h, AL
    MOV AL, 23
    OUT 43h, AL
    MOV AL, 42
    OUT 44h, AL
    MOV AL, 03h
    OUT 45h, AL

    ; Dibujar barra degradada RGB de 16 píxeles en la fila Y = 4 usando CALL y LOOP
    MOV AL, 4
    OUT 41h, AL
    MOV AL, 8
    OUT 40h, AL
    MOV CX, 16
    XOR BL, BL

bucle_barra:
    CALL pintar_paso_rgb
    LOOP bucle_barra

    ; Dibujar marco blanco superior/inferior de un bloque en (12, 10)
    MOV AL, 255
    OUT 42h, AL
    OUT 43h, AL
    OUT 44h, AL
    MOV AL, 10
    OUT 41h, AL
    MOV AL, 12
    OUT 40h, AL
    MOV CX, 8
barra_blanca:
    MOV AL, 02h         ; Pintar RGB y avanzar cursor a la derecha
    OUT 45h, AL
    LOOP barra_blanca

    ; Mover cursor 2 pasos abajo y leer el color del píxel pintado (4, 8)
    MOV AL, 01h
    OUT 47h, AL
    MOV AL, 01h
    OUT 47h, AL
    MOV AL, 8
    OUT 40h, AL
    MOV AL, 4
    OUT 41h, AL
    MOV AL, 07h         ; Muestrear (X,Y) hacia 42h..44h
    OUT 45h, AL
    IN AL, 42h
    MOV AH, AL
    IN AL, 44h          ; AH=R muestreado, AL=B muestreado
    OUT 81h, AL         ; Reflejar lectura en puerto 81h
    RET

pintar_paso_rgb PROC
    MOV AL, BL
    SHL AL, 4           ; R crece de 0 a 240
    OUT 42h, AL
    MOV AL, 240
    SUB AL, BL
    OUT 43h, AL         ; G decrece suavemente
    MOV AL, 180
    OUT 44h, AL         ; B constante
    MOV AL, 02h         ; Pintar y avanzar cursor a X+1
    OUT 45h, AL
    INC BL
    RET
pintar_paso_rgb ENDP
`,
    },
  ],
};

export const ATM_HARDWARE_TEMPLATE: ProjectTemplate = {
  id: 'cajero-atm-principal',
  title: 'Cajero Automático ATM (Proyecto Principal)',
  subtitle: 'Cajero universal gobernado al 100% por puertos IN/OUT 110–118 (Tarjeta, Sin Tarjeta, Términos en Depósitos, Billetes Reales USD y Ticket)',
  badge: 'ATM · 110–118',
  defaultProjectName: 'CajeroATM8086',
  files: [
    {
      name: 'cajero_atm.com',
      content: `; ==========================================================================
; CAJERO AUTOMATICO UNIVERSAL 8086 — PROYECTO PRINCIPAL (.COM)
; ==========================================================================
; Toda la interaccion de hardware se gobierna exclusivamente por puertos I/O:
;   110 (6Eh) IN/OUT : Teclado numerico ('0'-'9','*','#', 0Dh=ENTER, 08h=CLEAR, 1Bh=CANCEL)
;                      OUT 110, AL confirma y consume tecla (FFh limpia cola)
;   111 (6Fh) IN/OUT : Botones laterales L1..L4 (bits 0..3) y R1..R4 (bits 4..7)
;                      OUT 111, AL limpia bits reconocidos (0 = limpia todos)
;   112 (70h) IN/OUT : Ranura CARD (IN bits: 01h=Presente, 02h=Retirada, 04h=Retenida,
;                      08h=SinTarjeta, 10h=LED, 20h=Expulsada | OUT: 01=LED, 02=Expulsar,
;                      03=Retener, 04=ModoSinTarjeta, 05=LimpiarSesion)
;   113 (71h) OUT/IN : Datos tarjeta (OUT 0..9 -> IN byte PIN/saldos) o cuenta sin tarjeta
;                      (OUT 20h reinicia cuenta; OUT '0'..'9' registra digito; IN -> 1 si >=4 dig)
;   114 (72h) IN/OUT : Ranura CASH (IN bits: 01h=Abierta, 02h=Billetes, 04h=DepOK,
;                      08h=RetiroOK | OUT: 00=Cerrar, 01=AbrirDep, 02=Dispensar,
;                      03=Aceptar, 04=LED, 05=NuevoLoteBilletes)
;   115 (73h-74h)    : Monto 16 bits Little-Endian (IN/OUT AX, 115) — suma en tiempo real
;   117 (75h) IN/OUT : Impresora RECEIPT (IN: 01h=Pendiente, 02h=Retirado | OUT: 01=Emitir, 02=Ack)
;   118 (76h) IN/OUT : Pulsador luminoso (bit 0), Sensor optico (bit 1), LED (OUT bit 0)
; ==========================================================================

P_KEYPAD    EQU 110
P_SIDE      EQU 111
P_CARD      EQU 112
P_CARD_DATA EQU 113
P_CASH      EQU 114
P_MONTO     EQU 115
P_RECIBO    EQU 117
P_AUX       EQU 118

ORG 100h
JMP inicio

; --- Variables de sesion y estado en RAM ---
card_pin      DB '0000'
pin_ing       DB '0000'
pin_len       DB 0
intentos_pin  DB 3
bal_corr      DW 0
bal_ahor      DW 0
cuenta_sel    DB 0          ; 0 = Corriente, 1 = Ahorros
tipo_op       DB 0          ; 1=Dep Tarj, 2=Ret Tarj, 3=Cheque, 4=Dep SinTarj, 5=Pago Efec
tipo_sin_tarj DB 0          ; 1 = Deposito en cuenta, 2 = Pago en efectivo
monto_op      DW 0
monto_acum    DW 0
monto_lote    DW 0
prev_lote     DW 0FFFFh
cta_buf       DB '                $'
cta_len       DB 0
cheque_buf    DB '        $'
cheque_len    DB 0
aux_activo    DB 0

; --- Textos genericos de interfaz (pantalla 40x16, L1..L4 y R1..R4 en filas 6,8,10,12) ---
s_barra       DB '========================================$'
s_titulo      DB '    CAJERO AUTOMATICO UNIVERSAL 8086    $'
s_bienv1      DB 'INSERTA TU TARJETA EN RANURA [CARD]$'
s_bienv2      DB 'NO LA RETIRES, SIGUE INSTRUCCIONES$'
s_card_gfx1   DB 0C4h, 0C4h, 0DAh, 0C4h, 0C4h, 0C4h, 0BFh, 0C4h, 0C4h, '$'
s_card_gfx2   DB 0B3h, ' ', 01Eh, ' ', 0B3h, '$'
s_card_gfx3   DB 0C0h, 0C4h, 0C4h, 0C4h, 0D9h, '$'
s_opt_sintarj DB 'DEPOSITOS O TRANSACC. SIN TARJETA >$'
s_aux_msg     DB 'ASISTENCIA/SENSOR AUX ACTIVO (P.118)$'

; --- Menu Transacciones Sin Tarjeta ---
s_st_tit      DB 'TRANSACCIONES SIN TARJETA:$'
s_st_dep_l1   DB '< DEPOSITO EN CUENTA$'
s_st_chq_r2   DB 'CHEQUES SIN TARJETA >$'
s_st_pago_l3  DB '< PAGO EN EFECTIVO$'
s_cancel_r4   DB 'CANCELAR >$'
s_salir_r4    DB 'SALIR >$'

; --- Ingreso de numero de cuenta sin tarjeta ---
s_cta_dep_hdr DB 'DEPOSITO EN CUENTA - SIN TARJETA$'
s_cta_pag_hdr DB 'PAGO EN EFECTIVO - SIN TARJETA$'
s_cta_prompt  DB 'DIGITE CUENTA (4-16 DIG) Y CONTINUAR:$'
s_cta_lbl     DB 'CUENTA #: $'
s_cta_min_err DB 'INGRESE AL MENOS 4 DIGITOS DE CUENTA.$'
s_cont_l1     DB '< CONTINUAR$'
s_corr_l2     DB '< CORREGIR$'
s_medio_tit   DB 'SELECCIONE MODALIDAD DE DEPOSITO:$'
s_med_efec_l1 DB '< EFECTIVO (BILLETES)$'
s_med_chq_l2  DB '< CHEQUES$'

; --- Terminos y condiciones (exclusivo de depositos) ---
s_term_tit1   DB 'DECLARACION DE ORIGEN DE FONDOS$'
s_term_tit2   DB 'TERMINOS Y CONDICIONES DEL DEPOSITO$'
s_term_acep   DB '< ACEPTO$'
s_term_txt1   DB 'DECLARO QUE LOS FONDOS SON LICITOS$'
s_term_txt2   DB 'Y AUTORIZO VERIFICACION EN RANURA.$'
s_term_no     DB '< NO ACEPTO$'

; --- Ranura CASH interactiva por billetes reales ($1, $5, $10, $20) ---
s_cash_b_tit  DB 'INGRESE BILLETES EN RANURA [CASH]$'
s_cash_acep   DB '< ACEPTAR$'
s_cash_mas    DB '< MAS BILLETES$'
s_cash_lote   DB 'LOTE ACTUAL: $'
s_cash_acum   DB 'TOTAL ACUM.: $'
s_cash_lim    DB 'BILLETES USD ($1/$5/$10/$20) MAX 20/LOTE$'
s_cash_min    DB 'INGRESE AL MENOS UN BILLETE EN [CASH].$'

; --- Flujo con tarjeta ---
s_pin_tit     DB 'TARJETA DETECTADA - VERIFICACION PIN$'
s_pin_sub     DB 'DIGITE 4 DIGITOS Y PULSE [ENTER]$'
s_pin_lbl     DB 'PIN: ____$'
s_pin_help    DB '[CLEAR] Borrar      [CANCEL] Salir$'
s_pin_try     DB 'INTENTOS RESTANTES: $'
s_pin_err     DB 'PIN INCORRECTO. INTENTE NUEVAMENTE.$'
s_ret_tit     DB 'TARJETA RETENIDA POR SEGURIDAD$'
s_ret_sub     DB 'EXCEDIO 3 INTENTOS DE PIN FALLIDOS.$'

s_cta_tit     DB 'SELECCIONE TIPO DE CUENTA:$'
s_cta_corr    DB '< CUENTA CORRIENTE$'
s_cta_ahor    DB '< CUENTA DE AHORROS$'

s_menu_corr   DB 'CUENTA: CORRIENTE   SALDO: $'
s_menu_ahor   DB 'CUENTA: AHORROS     SALDO: $'
s_op_dep      DB '< DEPOSITAR$'
s_op_ret      DB '< RETIRAR$'
s_op_con      DB '< CONSULTAR SALDO$'
s_op_chg      DB '< CAMBIAR CUENTA$'

s_ret_tit_op  DB 'RETIRO DE EFECTIVO (USD)$'
s_ing_monto   DB 'INGRESE MONTO Y PULSE [ENTER]:$'
s_espacios    DB '          $'
s_cash_ret1   DB 'DISPENSANDO EFECTIVO EN [CASH]...$'
s_cash_ret2   DB 'MONTO DISPENSADO: $'
s_cash_ret3   DB 'PULSE [Retirar efectivo] EN CASH$'
s_fondos_err  DB 'FONDOS INSUFICIENTES EN LA CUENTA.$'
s_con_tit     DB 'CONSULTA DE SALDO DISPONIBLE$'
s_volver_l1   DB '< VOLVER AL MENU$'
s_ret_tar_r4  DB 'RETIRAR TARJETA >$'

; --- Cheques sin tarjeta ---
s_chq_tit     DB 'CHEQUES SIN TARJETA$'
s_chq_num     DB 'INGRESE NUM. CHEQUE (1-8 DIG) + ENTER:$'
s_chq_ref     DB 'CHEQUE #: $'
s_chq_conf    DB 'CONFIRME DATOS DEL CHEQUE:$'
s_chq_ok_l1   DB '< CONFIRMAR CHEQUE$'
s_cash_dep2   DB 'MONTO: $'

; --- Comprobante, exito y expulsion ---
s_rec_esp     DB 'IMPRIMIENDO COMPROBANTE...$'
s_rec_ret     DB 'PULSE [Ticket listo] EN RECEIPT$'
s_exito_tit   DB '*** TRANSACCION EXITOSA ***$'
s_exito_sub   DB 'GRACIAS POR USAR NUESTRO CAJERO$'
s_exito_fin   DB '< FINALIZAR$'
s_tar_esp     DB 'RETIRE SU TARJETA DE RANURA [CARD]$'
s_tar_btn     DB 'PULSE [Retirar tarjeta] PARA FINALIZAR$'

; --- Textos de comprobante impreso (INT 21h / AH=05h) ---
r_head        DB '=== COMPROBANTE CAJERO 8086 ===', 0Dh, 0Ah, '$'
r_op_dep      DB 'OP: DEPOSITO EN EFECTIVO', 0Dh, 0Ah, '$'
r_op_ret      DB 'OP: RETIRO DE EFECTIVO', 0Dh, 0Ah, '$'
r_op_chq      DB 'OP: CHEQUE SIN TARJETA', 0Dh, 0Ah, '$'
r_op_st_dep   DB 'OP: DEPOSITO EN CUENTA (SIN TARJETA)', 0Dh, 0Ah, '$'
r_op_st_pag   DB 'OP: PAGO EN EFECTIVO (SIN TARJETA)', 0Dh, 0Ah, '$'
r_cta_c       DB 'CUENTA: CORRIENTE', 0Dh, 0Ah, '$'
r_cta_a       DB 'CUENTA: AHORROS', 0Dh, 0Ah, '$'
r_cta_st      DB 'CUENTA DESTINO: $'
r_ref_chq     DB 'CHEQUE #: $'
r_medio_usd   DB 'MEDIO: EFECTIVO USD', 0Dh, 0Ah, '$'
r_monto       DB 'MONTO: $'
r_saldo       DB 'NUEVO SALDO: $'
r_usd_nl      DB ' USD', 0Dh, 0Ah, '$'
r_foot        DB 'ESTADO: TRANSACCION EXITOSA', 0Dh, 0Ah, '===============================', 0Dh, 0Ah, '$'

inicio:
    MOV AX, 0001h           ; Modo texto 40x25 para pantalla ATM
    INT 10h
    MOV AH, 01h
    MOV CX, 2000h           ; Ocultar cursor parpadeante
    INT 10h

ciclo_inicio:
    MOV aux_activo, 0
    XOR AL, AL
    OUT P_CASH, AL          ; Cerrar ranura CASH
    OUT P_RECIBO, AL        ; Limpiar RECEIPT
    OUT P_SIDE, AL          ; Limpiar botones laterales
    OUT P_AUX, AL           ; Apagar LED auxiliar
    MOV AL, 05h
    OUT P_CARD, AL          ; Limpiar flags de sesion anterior
    MOV AL, 0FFh
    OUT P_KEYPAD, AL        ; Vaciar cola del teclado
    CALL dibujar_inicio

esperar_inicio:
    ; 1. Revisar insercion de tarjeta en ranura CARD (Puerto 112 bit 0)
    IN AL, P_CARD
    TEST AL, 01h
    JNZ tarjeta_insertada

    ; 2. Revisar boton lateral en inicio (Puerto 111: R4=80h Transacciones Sin Tarjeta)
    IN AL, P_SIDE
    CMP AL, 0
    JE rev_aux_inicio
    OUT P_SIDE, AL
    TEST AL, 80h            ; R4 -> Menu Transacciones Sin Tarjeta
    JNZ ir_sin_tarjeta

rev_aux_inicio:
    ; 3. Revisar pulsador luminoso o sensor optico inferior (Puerto 118 bits 0..1)
    IN AL, P_AUX
    TEST AL, 03h
    JZ pausa_inicio
    MOV AL, 03h
    OUT P_AUX, AL
    JMP mostrar_aux_inicio

activar_aux_inicio:
    MOV AL, 01h
    OUT P_AUX, AL

mostrar_aux_inicio:
    MOV aux_activo, 1
    MOV DH, 14
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_aux_msg
    CALL mostrar_txt

pausa_inicio:
    CALL pausa_poll
    JMP esperar_inicio

ir_sin_tarjeta:
    JMP flujo_sin_tarjeta

; ==========================================================================
; FLUJO SIN TARJETA (Menu -> Cuenta 113 -> Efectivo/Cheques -> Terminos -> CASH)
; ==========================================================================
flujo_sin_tarjeta:
    MOV AL, 04h             ; Activar CARDLESS_MODE en puerto 112
    OUT P_CARD, AL
    MOV AL, 01h
    OUT P_AUX, AL
    XOR AL, AL
    OUT P_SIDE, AL
    MOV AL, 0FFh
    OUT P_KEYPAD, AL

    CALL limpiar_pantalla
    CALL dibujar_marco_atm

    MOV DH, 4
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_st_tit
    CALL mostrar_txt

    MOV DH, 6
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_st_dep_l1
    CALL mostrar_txt

    MOV DH, 8
    MOV DL, 19
    CALL ir_xy
    MOV DX, OFFSET s_st_chq_r2
    CALL mostrar_txt

    MOV DH, 10
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_st_pago_l3
    CALL mostrar_txt

    MOV DH, 12
    MOV DL, 30
    CALL ir_xy
    MOV DX, OFFSET s_cancel_r4
    CALL mostrar_txt

esp_st_menu:
    IN AL, P_CARD
    TEST AL, 01h            ; Si inserta tarjeta en mitad del menu, pasar a tarjeta
    JNZ st_cambio_tarjeta

    IN AL, P_SIDE
    CMP AL, 0
    JE st_rev_key
    OUT P_SIDE, AL
    TEST AL, 01h            ; L1 -> Deposito en cuenta
    JNZ st_ir_deposito
    TEST AL, 20h            ; R2 -> Cheques sin tarjeta
    JNZ st_ir_cheques
    TEST AL, 04h            ; L3 -> Pago en efectivo
    JNZ st_ir_pago
    TEST AL, 80h            ; R4 -> Cancelar
    JNZ st_cancelar

st_rev_key:
    IN AL, P_KEYPAD
    CMP AL, 0
    JE st_pausa
    OUT P_KEYPAD, AL
    CMP AL, 1Bh
    JE st_cancelar
st_pausa:
    CALL pausa_poll
    JMP esp_st_menu

st_cambio_tarjeta:
    JMP tarjeta_insertada
st_cancelar:
    JMP ciclo_inicio
st_ir_cheques:
    JMP flujo_cheque_sin_tarjeta
st_ir_deposito:
    MOV tipo_sin_tarj, 1
    MOV tipo_op, 4
    JMP st_pedir_cuenta
st_ir_pago:
    MOV tipo_sin_tarj, 2
    MOV tipo_op, 5

st_pedir_cuenta:
    CALL limpiar_cta_buf
    MOV cta_len, 0
    MOV AL, 20h             ; RESET_CARDLESS_ACC en puerto 113
    OUT P_CARD_DATA, AL
    XOR AL, AL
    OUT P_SIDE, AL
    MOV AL, 0FFh
    OUT P_KEYPAD, AL

    CALL limpiar_pantalla
    CALL dibujar_marco_atm
    MOV DH, 4
    MOV DL, 2
    CALL ir_xy
    CMP tipo_sin_tarj, 2
    JE hdr_pago_efec
    MOV DX, OFFSET s_cta_dep_hdr
    JMP hdr_st_ok
hdr_pago_efec:
    MOV DX, OFFSET s_cta_pag_hdr
hdr_st_ok:
    CALL mostrar_txt

    MOV DH, 5
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_cta_prompt
    CALL mostrar_txt

    MOV DH, 6
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_cont_l1
    CALL mostrar_txt

    MOV DH, 8
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_corr_l2
    CALL mostrar_txt

    MOV DH, 12
    MOV DL, 30
    CALL ir_xy
    MOV DX, OFFSET s_cancel_r4
    CALL mostrar_txt

    CALL mostrar_cta_linea

esp_cta_input:
    IN AL, P_SIDE
    CMP AL, 0
    JE rev_cta_key
    OUT P_SIDE, AL
    TEST AL, 01h            ; L1 -> Continuar
    JNZ cta_intentar_cont
    TEST AL, 02h            ; L2 -> Corregir
    JNZ cta_corregir
    TEST AL, 80h            ; R4 -> Cancelar
    JNZ st_cancelar

rev_cta_key:
    IN AL, P_KEYPAD
    CMP AL, 0
    JE cta_wait_pausa
    OUT P_KEYPAD, AL
    CMP AL, 1Bh             ; CANCEL
    JE st_cancelar
    CMP AL, 08h             ; CLEAR -> Corregir
    JE cta_corregir
    CMP AL, 0Dh             ; ENTER -> Continuar
    JE cta_intentar_cont

    CMP AL, '0'
    JB esp_cta_input
    CMP AL, '9'
    JA esp_cta_input
    CMP cta_len, 16
    JAE esp_cta_input

    XOR BX, BX
    MOV BL, cta_len
    MOV [cta_buf + BX], AL
    INC cta_len
    OUT P_CARD_DATA, AL     ; Registrar digito en puerto 113
    CALL mostrar_cta_linea
    JMP esp_cta_input

cta_corregir:
    CALL limpiar_cta_buf
    MOV cta_len, 0
    MOV AL, 20h
    OUT P_CARD_DATA, AL
    CALL mostrar_cta_linea
    JMP esp_cta_input

cta_wait_pausa:
    CALL pausa_poll
    JMP esp_cta_input

cta_intentar_cont:
    IN AL, P_CARD_DATA      ; Puerto 113 retorna 1 cuando cuenta >= 4 digitos
    CMP AL, 1
    JE cta_valida_ok
    MOV DH, 14
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_cta_min_err
    CALL mostrar_txt
    JMP esp_cta_input

cta_valida_ok:
    CMP tipo_sin_tarj, 2    ; Pago en efectivo va directo a Terminos + CASH
    JE st_iniciar_efectivo

    ; Deposito en cuenta: elegir Efectivo vs Cheques
    XOR AL, AL
    OUT P_SIDE, AL
    CALL limpiar_pantalla
    CALL dibujar_marco_atm
    MOV DH, 4
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_cta_lbl
    CALL mostrar_txt
    MOV DX, OFFSET cta_buf
    CALL mostrar_txt

    MOV DH, 5
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_medio_tit
    CALL mostrar_txt

    MOV DH, 6
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_med_efec_l1
    CALL mostrar_txt

    MOV DH, 8
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_med_chq_l2
    CALL mostrar_txt

    MOV DH, 12
    MOV DL, 30
    CALL ir_xy
    MOV DX, OFFSET s_cancel_r4
    CALL mostrar_txt

esp_medio_dep:
    IN AL, P_SIDE
    CMP AL, 0
    JE medio_rev_key
    OUT P_SIDE, AL
    TEST AL, 01h            ; L1 -> Efectivo (Billetes)
    JNZ st_iniciar_efectivo
    TEST AL, 02h            ; L2 -> Cheques
    JNZ st_elegir_cheques
    TEST AL, 80h            ; R4 -> Cancelar
    JNZ st_aborta_inicio

medio_rev_key:
    IN AL, P_KEYPAD
    CMP AL, 0
    JE medio_pausa
    OUT P_KEYPAD, AL
    CMP AL, 1Bh
    JE st_aborta_inicio
medio_pausa:
    CALL pausa_poll
    JMP esp_medio_dep

st_aborta_inicio:
    JMP ciclo_inicio
st_elegir_cheques:
    JMP flujo_cheque_sin_tarjeta

st_iniciar_efectivo:
    ; Terminos y condiciones obligatorios EXCLUSIVAMENTE antes de abrir CASH para deposito
    CALL pedir_terminos_deposito
    CMP AL, 1
    JNE st_aborta_inicio

    CALL depositar_billetes_reales
    CMP AL, 1
    JNE st_aborta_inicio

    ; Imprimir comprobante y esperar retiro del ticket en RECEIPT (117)
    CALL imprimir_comprobante_sin_tarj
    CALL esperar_retiro_recibo
    CALL mostrar_exito_sin_tarjeta
    JMP ciclo_inicio

; ==========================================================================
; FLUJO CON TARJETA (CARD 112/113 -> PIN 110 -> CUENTA -> OPERACIONES)
; ==========================================================================
tarjeta_insertada:
    MOV AL, 01h             ; Encender LED de ranura CARD
    OUT P_CARD, AL
    CALL cargar_datos_tarjeta
    MOV intentos_pin, 3

pedir_pin_loop:
    CALL dibujar_pantalla_pin
    MOV pin_len, 0

leer_pin_tecla:
    IN AL, P_CARD
    TEST AL, 01h
    JZ pin_sin_tarjeta

    IN AL, P_KEYPAD
    CMP AL, 0
    JNE pin_tiene_tecla
    CALL pausa_poll
    JMP leer_pin_tecla

pin_sin_tarjeta:
    JMP ciclo_inicio

pin_tiene_tecla:
    OUT P_KEYPAD, AL        ; Consumir tecla leida
    CMP AL, 1Bh             ; CANCEL -> Expulsar tarjeta
    JE pin_cancelar
    CMP AL, 08h             ; CLEAR -> Borrar digitos ingresados
    JE pin_borrar
    CMP AL, 0Dh             ; ENTER -> Validar si ya hay 4 digitos
    JE pin_confirmar

    CMP AL, '0'
    JB leer_pin_tecla
    CMP AL, '9'
    JA leer_pin_tecla
    CMP pin_len, 4
    JAE leer_pin_tecla

    XOR BX, BX
    MOV BL, pin_len
    MOV [pin_ing + BX], AL
    INC pin_len
    CALL dibujar_mascara_pin
    JMP leer_pin_tecla

pin_borrar:
    MOV pin_len, 0
    CALL dibujar_mascara_pin
    JMP leer_pin_tecla

pin_cancelar:
    JMP expulsar_sin_exito

pin_confirmar:
    CMP pin_len, 4
    JB leer_pin_tecla

    ; Comparar los 4 bytes de pin_ing vs card_pin
    MOV CX, 4
    XOR BX, BX
cmp_pin_bytes:
    MOV AL, [pin_ing + BX]
    CMP AL, [card_pin + BX]
    JNE pin_incorrecto
    INC BX
    LOOP cmp_pin_bytes
    JMP seleccionar_cuenta

pin_incorrecto:
    DEC intentos_pin
    CMP intentos_pin, 0
    JE retener_tarjeta_seguridad
    CALL dibujar_pantalla_pin
    MOV DH, 14
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_pin_err
    CALL mostrar_txt
    MOV pin_len, 0
    JMP leer_pin_tecla

retener_tarjeta_seguridad:
    MOV AL, 03h             ; Comando RETAIN en puerto 112
    OUT P_CARD, AL
    CALL limpiar_pantalla
    CALL dibujar_marco_atm
    MOV DH, 4
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_ret_tit
    CALL mostrar_txt
    MOV DH, 6
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_cont_l1
    CALL mostrar_txt
    MOV DH, 10
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_ret_sub
    CALL mostrar_txt

esp_retencion:
    IN AL, P_SIDE
    TEST AL, 01h            ; L1
    JNZ ack_retencion
    IN AL, P_KEYPAD
    CMP AL, 0
    JE ret_pausa
    OUT P_KEYPAD, AL
    CMP AL, 0Dh
    JE ack_retencion
    CMP AL, 1Bh
    JE ack_retencion
ret_pausa:
    CALL pausa_poll
    JMP esp_retencion

ack_retencion:
    XOR AL, AL
    OUT P_SIDE, AL
    JMP ciclo_inicio

; --- Seleccion de Cuenta (Corriente vs Ahorros) ---
seleccionar_cuenta:
    XOR AL, AL
    OUT P_SIDE, AL
    MOV AL, 0FFh
    OUT P_KEYPAD, AL
    CALL limpiar_pantalla
    CALL dibujar_marco_atm
    MOV DH, 4
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_cta_tit
    CALL mostrar_txt

    MOV DH, 6
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_cta_corr
    CALL mostrar_txt

    MOV DH, 8
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_cta_ahor
    CALL mostrar_txt

    MOV DH, 12
    MOV DL, 30
    CALL ir_xy
    MOV DX, OFFSET s_cancel_r4
    CALL mostrar_txt

esp_tipo_cuenta:
    IN AL, P_SIDE
    CMP AL, 0
    JE rev_cancel_cuenta
    OUT P_SIDE, AL
    TEST AL, 01h            ; L1 -> Cuenta Corriente
    JNZ elegir_corr
    TEST AL, 02h            ; L2 -> Cuenta de Ahorros
    JNZ elegir_ahor
    TEST AL, 80h            ; R4 -> Cancelar / Salir
    JNZ cancelar_desde_cuenta

rev_cancel_cuenta:
    IN AL, P_KEYPAD
    CMP AL, 0
    JE cta_pausa
    OUT P_KEYPAD, AL
    CMP AL, 1Bh
    JE cancelar_desde_cuenta
cta_pausa:
    CALL pausa_poll
    JMP esp_tipo_cuenta

elegir_corr:
    MOV cuenta_sel, 0
    JMP menu_operaciones

elegir_ahor:
    MOV cuenta_sel, 1
    JMP menu_operaciones

cancelar_desde_cuenta:
    JMP expulsar_sin_exito

; --- Menu Principal de Operaciones ---
menu_operaciones:
    XOR AL, AL
    OUT P_SIDE, AL
    CALL limpiar_pantalla
    CALL dibujar_marco_atm

    MOV DH, 4
    MOV DL, 2
    CALL ir_xy
    CMP cuenta_sel, 0
    JNE hdr_ahor
    MOV DX, OFFSET s_menu_corr
    CALL mostrar_txt
    MOV AX, bal_corr
    JMP hdr_saldo
hdr_ahor:
    MOV DX, OFFSET s_menu_ahor
    CALL mostrar_txt
    MOV AX, bal_ahor
hdr_saldo:
    CALL mostrar_dolar
    CALL imprimir_u16_pan

    MOV DH, 6
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_op_dep
    CALL mostrar_txt

    MOV DH, 8
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_op_ret
    CALL mostrar_txt

    MOV DH, 10
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_op_con
    CALL mostrar_txt

    MOV DH, 12
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_op_chg
    CALL mostrar_txt

    MOV DH, 12
    MOV DL, 33
    CALL ir_xy
    MOV DX, OFFSET s_salir_r4
    CALL mostrar_txt

esp_menu_op:
    IN AL, P_SIDE
    CMP AL, 0
    JE rev_menu_key
    OUT P_SIDE, AL
    TEST AL, 01h            ; L1 -> Depositar
    JNZ ir_depositar
    TEST AL, 02h            ; L2 -> Retirar
    JNZ ir_retirar
    TEST AL, 04h            ; L3 -> Consultar Saldo
    JNZ ir_consultar
    TEST AL, 08h            ; L4 -> Cambiar Cuenta
    JNZ ir_cambiar_cta
    TEST AL, 80h            ; R4 -> Salir
    JNZ ir_salir_menu

rev_menu_key:
    IN AL, P_KEYPAD
    CMP AL, 0
    JE menu_pausa
    OUT P_KEYPAD, AL
    CMP AL, 1Bh             ; CANCEL -> Salir
    JE ir_salir_menu
menu_pausa:
    CALL pausa_poll
    JMP esp_menu_op

ir_depositar:
    JMP op_depositar
ir_retirar:
    JMP op_retirar
ir_consultar:
    JMP op_consultar
ir_cambiar_cta:
    JMP seleccionar_cuenta
ir_salir_menu:
    JMP expulsar_sin_exito

; ==========================================================================
; OPERACION 1: DEPOSITAR BILLETES REALES (Terminos -> Puertos 114, 115-116, 117)
; ==========================================================================
op_depositar:
    MOV tipo_op, 1
    ; Terminos y condiciones exclusivamente en depositos
    CALL pedir_terminos_deposito
    CMP AL, 1
    JNE dep_abortado

    CALL depositar_billetes_reales
    CMP AL, 1
    JNE dep_abortado

    ; Sumar monto al saldo de la cuenta seleccionada
    MOV AX, monto_op
    CMP cuenta_sel, 0
    JNE sumar_ahor
    ADD bal_corr, AX
    JMP emitir_recibo_tarjeta
sumar_ahor:
    ADD bal_ahor, AX
    JMP emitir_recibo_tarjeta

dep_abortado:
    JMP menu_operaciones

; ==========================================================================
; OPERACION 2: RETIRAR EFECTIVO (Sin Terminos — Puertos 110, 114, 115-116, 117)
; ==========================================================================
op_retirar:
    MOV tipo_op, 2
    CALL limpiar_pantalla
    CALL dibujar_marco_atm
    MOV DH, 4
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_ret_tit_op
    CALL mostrar_txt
    CALL pedir_monto_16
    CMP AX, 0
    JE ret_abortado

    CALL obtener_saldo_actual
    CMP AX, monto_op
    JAE ret_saldo_ok

    ; Fondos insuficientes
    MOV DH, 14
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_fondos_err
    CALL mostrar_txt
    MOV DH, 12
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_cont_l1
    CALL mostrar_txt
esp_err_fondos:
    IN AL, P_SIDE
    CMP AL, 0
    JE err_fondos_rev_key
    OUT P_SIDE, AL
    TEST AL, 08h            ; L4 -> Continuar (fila 12)
    JNZ err_fondos_listo
err_fondos_rev_key:
    IN AL, P_KEYPAD
    CMP AL, 0
    JE err_fondos_pausa
    OUT P_KEYPAD, AL
    CMP AL, 0Dh
    JE err_fondos_listo
    CMP AL, 1Bh
    JE err_fondos_listo
err_fondos_pausa:
    CALL pausa_poll
    JMP esp_err_fondos
err_fondos_listo:
    XOR AL, AL
    OUT P_SIDE, AL
ret_abortado:
    JMP menu_operaciones

ret_saldo_ok:
    MOV AX, monto_op
    OUT P_MONTO, AX
    MOV AL, 02h             ; DISPENSE_CASH en puerto 114
    OUT P_CASH, AL

    CALL limpiar_pantalla
    CALL dibujar_marco_atm
    MOV DH, 4
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_cash_ret1
    CALL mostrar_txt
    MOV DH, 6
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_cash_ret2
    CALL mostrar_txt
    CALL mostrar_dolar
    MOV AX, monto_op
    CALL imprimir_u16_pan
    MOV DH, 8
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_cash_ret3
    CALL mostrar_txt

esp_cash_ret:
    IN AL, P_CASH
    TEST AL, 08h            ; Bit 3 = WITHDRAW_TAKEN
    JNZ confirmar_retiro_cash
    CALL pausa_poll
    JMP esp_cash_ret

confirmar_retiro_cash:
    XOR AL, AL
    OUT P_CASH, AL          ; Cerrar ranura CASH
    MOV AX, monto_op
    CMP cuenta_sel, 0
    JNE restar_ahor
    SUB bal_corr, AX
    JMP emitir_recibo_tarjeta
restar_ahor:
    SUB bal_ahor, AX

; ==========================================================================
; IMPRESION Y ENTREGA DE COMPROBANTE (INT 21h AH=05h + Puerto 117)
; ==========================================================================
emitir_recibo_tarjeta:
    CALL imprimir_comprobante_tarjeta
    CALL esperar_retiro_recibo
    JMP expulsar_con_exito

; ==========================================================================
; OPERACION 3: CONSULTAR SALDO (Sin Terminos)
; ==========================================================================
op_consultar:
    CALL limpiar_pantalla
    CALL dibujar_marco_atm
    MOV DH, 4
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_con_tit
    CALL mostrar_txt

    MOV DH, 8
    MOV DL, 2
    CALL ir_xy
    CMP cuenta_sel, 0
    JNE con_ahor_lbl
    MOV DX, OFFSET s_menu_corr
    CALL mostrar_txt
    MOV AX, bal_corr
    JMP con_val
con_ahor_lbl:
    MOV DX, OFFSET s_menu_ahor
    CALL mostrar_txt
    MOV AX, bal_ahor
con_val:
    CALL mostrar_dolar
    CALL imprimir_u16_pan

    MOV DH, 6
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_volver_l1
    CALL mostrar_txt

    MOV DH, 12
    MOV DL, 23
    CALL ir_xy
    MOV DX, OFFSET s_ret_tar_r4
    CALL mostrar_txt

esp_consulta:
    IN AL, P_SIDE
    CMP AL, 0
    JE con_rev_key
    OUT P_SIDE, AL
    TEST AL, 01h            ; L1 -> Volver
    JNZ con_volver
    TEST AL, 80h            ; R4 -> Retirar tarjeta
    JNZ con_salir
con_rev_key:
    IN AL, P_KEYPAD
    CMP AL, 0
    JE con_pausa
    OUT P_KEYPAD, AL
    CMP AL, 0Dh
    JE con_volver
    CMP AL, 1Bh
    JE con_salir
con_pausa:
    CALL pausa_poll
    JMP esp_consulta
con_volver:
    JMP menu_operaciones
con_salir:
    JMP expulsar_sin_exito

; ==========================================================================
; EXPULSION DE TARJETA Y RETORNO SEGURO (Puerto 112)
; ==========================================================================
expulsar_con_exito:
    CALL limpiar_pantalla
    CALL dibujar_marco_atm
    MOV DH, 4
    MOV DL, 6
    CALL ir_xy
    MOV DX, OFFSET s_exito_tit
    CALL mostrar_txt
    MOV DH, 7
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_tar_esp
    CALL mostrar_txt
    MOV DH, 9
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_tar_btn
    CALL mostrar_txt
    MOV AL, 02h             ; Comando EJECT en ranura CARD
    OUT P_CARD, AL
    JMP esp_retiro_tarjeta

expulsar_sin_exito:
    CALL limpiar_pantalla
    CALL dibujar_marco_atm
    MOV DH, 4
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_tar_esp
    CALL mostrar_txt
    MOV DH, 6
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_tar_btn
    CALL mostrar_txt
    MOV AL, 02h             ; Comando EJECT en ranura CARD
    OUT P_CARD, AL

esp_retiro_tarjeta:
    IN AL, P_CARD
    TEST AL, 02h            ; Bit 1 = REMOVED_ACK
    JNZ fin_sesion_tarjeta
    CALL pausa_poll
    JMP esp_retiro_tarjeta

fin_sesion_tarjeta:
    JMP ciclo_inicio

; ==========================================================================
; FLUJO DE CHEQUES SIN TARJETA (Puertos 111, 112=04h, 110, 115-116, 117)
; ==========================================================================
flujo_cheque_sin_tarjeta:
    MOV tipo_op, 3
    MOV AL, 04h             ; Activar CARDLESS_MODE en puerto 112
    OUT P_CARD, AL

    CALL limpiar_pantalla
    CALL dibujar_marco_atm
    MOV DH, 4
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_chq_tit
    CALL mostrar_txt
    MOV DH, 6
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_chq_num
    CALL mostrar_txt
    MOV DH, 10
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_pin_help
    CALL mostrar_txt

    CALL limpiar_cheque_buf
    MOV cheque_len, 0
    CALL mostrar_cheque_linea

esp_cheque_num:
    IN AL, P_KEYPAD
    CMP AL, 0
    JNE chq_num_tecla
    CALL pausa_poll
    JMP esp_cheque_num

chq_num_tecla:
    OUT P_KEYPAD, AL
    CMP AL, 1Bh             ; CANCEL
    JE chq_cancelar
    CMP AL, 08h             ; CLEAR
    JE chq_borrar_num
    CMP AL, 0Dh             ; ENTER
    JE chq_num_ok

    CMP AL, '0'
    JB esp_cheque_num
    CMP AL, '9'
    JA esp_cheque_num
    CMP cheque_len, 8
    JAE esp_cheque_num

    XOR BX, BX
    MOV BL, cheque_len
    MOV [cheque_buf + BX], AL
    INC cheque_len
    CALL mostrar_cheque_linea
    JMP esp_cheque_num

chq_borrar_num:
    CALL limpiar_cheque_buf
    MOV cheque_len, 0
    CALL mostrar_cheque_linea
    JMP esp_cheque_num

chq_cancelar:
    JMP ciclo_inicio

chq_num_ok:
    CMP cheque_len, 0
    JE esp_cheque_num

    ; Paso 2: Monto del cheque (16 bits)
    CALL limpiar_pantalla
    CALL dibujar_marco_atm
    MOV DH, 4
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_chq_tit
    CALL mostrar_txt
    MOV DH, 5
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_chq_ref
    CALL mostrar_txt
    MOV DX, OFFSET cheque_buf
    CALL mostrar_txt

    CALL pedir_monto_16
    CMP AX, 0
    JE chq_cancelar

    MOV AX, monto_op
    OUT P_MONTO, AX         ; Publicar monto 16 bits en puertos 115-116

    ; Paso 3: Pantalla de confirmacion
    CALL limpiar_pantalla
    CALL dibujar_marco_atm
    MOV DH, 4
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_chq_conf
    CALL mostrar_txt
    MOV DH, 8
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_chq_ref
    CALL mostrar_txt
    MOV DX, OFFSET cheque_buf
    CALL mostrar_txt
    MOV DH, 10
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_cash_dep2
    CALL mostrar_txt
    CALL mostrar_dolar
    MOV AX, monto_op
    CALL imprimir_u16_pan

    MOV DH, 6
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_chq_ok_l1
    CALL mostrar_txt
    MOV DH, 12
    MOV DL, 30
    CALL ir_xy
    MOV DX, OFFSET s_cancel_r4
    CALL mostrar_txt

esp_chq_confirm:
    IN AL, P_SIDE
    CMP AL, 0
    JE chq_rev_key
    OUT P_SIDE, AL
    TEST AL, 01h            ; L1 -> Confirmar cheque
    JNZ ejecutar_cheque
    TEST AL, 80h            ; R4 -> Cancelar
    JNZ chq_cancelar
chq_rev_key:
    IN AL, P_KEYPAD
    CMP AL, 0
    JE chq_conf_pausa
    OUT P_KEYPAD, AL
    CMP AL, 0Dh
    JE ejecutar_cheque
    CMP AL, 1Bh
    JE chq_cancelar
chq_conf_pausa:
    CALL pausa_poll
    JMP esp_chq_confirm

ejecutar_cheque:
    CALL imprimir_comprobante_cheque
    CALL esperar_retiro_recibo
    CALL mostrar_exito_sin_tarjeta
    JMP ciclo_inicio

; ==========================================================================
; SUBRUTINAS: TERMINOS DE DEPOSITO, BILLETES REALES, RECIBOS Y HARDWARE
; ==========================================================================

; Muestra Declaracion / Terminos (SOLO en depositos) -> AL=1 Acepta, AL=0 Rechaza
pedir_terminos_deposito PROC
    XOR AL, AL
    OUT P_SIDE, AL
    MOV AL, 0FFh
    OUT P_KEYPAD, AL
    CALL limpiar_pantalla
    CALL dibujar_marco_atm

    MOV DH, 4
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_term_tit1
    CALL mostrar_txt

    MOV DH, 5
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_term_tit2
    CALL mostrar_txt

    MOV DH, 6
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_term_acep
    CALL mostrar_txt

    MOV DH, 8
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_term_txt1
    CALL mostrar_txt

    MOV DH, 9
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_term_txt2
    CALL mostrar_txt

    MOV DH, 12
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_term_no
    CALL mostrar_txt

    MOV DH, 12
    MOV DL, 30
    CALL ir_xy
    MOV DX, OFFSET s_cancel_r4
    CALL mostrar_txt

esp_term_dec:
    IN AL, P_SIDE
    CMP AL, 0
    JE term_rev_key
    OUT P_SIDE, AL
    TEST AL, 01h            ; L1 -> Acepto
    JNZ term_ok
    TEST AL, 88h            ; L4 (08h) No acepto o R4 (80h) Cancelar
    JNZ term_no

term_rev_key:
    IN AL, P_KEYPAD
    CMP AL, 0
    JE term_pausa
    OUT P_KEYPAD, AL
    CMP AL, 0Dh             ; ENTER -> Acepto
    JE term_ok
    CMP AL, 1Bh             ; CANCEL -> No acepto
    JE term_no
term_pausa:
    CALL pausa_poll
    JMP esp_term_dec

term_ok:
    MOV AL, 1
    RET
term_no:
    XOR AL, AL
    RET
pedir_terminos_deposito ENDP

; Abre ranura CASH (114=01h) para ingresar billetes reales ($1/$5/$10/$20)
; Permite varios lotes con L2 (< MAS BILLETES -> OUT 114, 05h) y confirma con L1 o boton Aceptar
; Devuelve AL=1 (monto_op > 0) o AL=0 si cancela
depositar_billetes_reales PROC
    MOV monto_acum, 0
    MOV monto_lote, 0
    MOV prev_lote, 0FFFFh
    XOR AL, AL
    OUT P_SIDE, AL
    MOV AL, 0FFh
    OUT P_KEYPAD, AL
    MOV AL, 01h             ; OPEN_FOR_DEPOSIT en puerto 114
    OUT P_CASH, AL

    CALL limpiar_pantalla
    CALL dibujar_marco_atm

    MOV DH, 4
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_cash_b_tit
    CALL mostrar_txt

    MOV DH, 6
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_cash_acep
    CALL mostrar_txt

    MOV DH, 8
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_cash_mas
    CALL mostrar_txt

    MOV DH, 12
    MOV DL, 30
    CALL ir_xy
    MOV DX, OFFSET s_cancel_r4
    CALL mostrar_txt

    MOV DH, 14
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_cash_lim
    CALL mostrar_txt

esp_billetes_loop:
    IN AX, P_MONTO          ; Leer suma en vivo desde puertos 115-116
    MOV monto_lote, AX
    CMP AX, prev_lote
    JE billetes_sin_cambio
    MOV prev_lote, AX
    CALL redibujar_totales_billetes

billetes_sin_cambio:
    ; 1. Revisar confirmacion directa desde boton Aceptar en CASH (Puerto 114 bit 2)
    IN AL, P_CASH
    TEST AL, 04h
    JNZ billetes_try_confirmar

    ; 2. Revisar botones laterales L1 (Aceptar), L2 (Mas billetes), R4 (Cancelar)
    IN AL, P_SIDE
    CMP AL, 0
    JE billetes_rev_key
    OUT P_SIDE, AL
    TEST AL, 01h            ; L1 -> Aceptar deposito total
    JNZ billetes_try_confirmar
    TEST AL, 02h            ; L2 -> Sumar lote actual y abrir nuevo lote
    JNZ billetes_siguiente_lote
    TEST AL, 80h            ; R4 -> Cancelar
    JNZ billetes_cancelar

billetes_rev_key:
    IN AL, P_KEYPAD
    CMP AL, 0
    JE billetes_pausa
    OUT P_KEYPAD, AL
    CMP AL, 1Bh             ; CANCEL
    JE billetes_cancelar
    CMP AL, 0Dh             ; ENTER
    JE billetes_try_confirmar

billetes_pausa:
    CALL pausa_poll
    JMP esp_billetes_loop

billetes_siguiente_lote:
    MOV AX, monto_lote
    ADD monto_acum, AX
    MOV monto_lote, 0
    MOV prev_lote, 0FFFFh
    MOV AL, 05h             ; NEXT_BILL_BATCH: limpia bandeja para mas billetes
    OUT P_CASH, AL
    JMP esp_billetes_loop

billetes_try_confirmar:
    MOV AX, monto_acum
    ADD AX, monto_lote
    CMP AX, 0
    JNE billetes_confirmar_ok
    ; Si el usuario pulso Aceptar sin billetes, avisar y reabrir bandeja
    MOV AL, 01h
    OUT P_CASH, AL
    MOV DH, 14
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_cash_min
    CALL mostrar_txt
    JMP esp_billetes_loop

billetes_confirmar_ok:
    MOV monto_op, AX
    OUT P_MONTO, AX         ; Publicar total consolidado en puertos 115-116
    MOV AL, 03h             ; ACCEPT_DEPOSIT
    OUT P_CASH, AL
    XOR AL, AL
    OUT P_CASH, AL          ; Cerrar ranura y apagar LED CASH
    MOV AL, 1
    RET

billetes_cancelar:
    XOR AL, AL
    OUT P_CASH, AL
    MOV monto_op, 0
    XOR AL, AL
    RET
depositar_billetes_reales ENDP

redibujar_totales_billetes PROC
    MOV DH, 10
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_cash_lote
    CALL mostrar_txt
    CALL mostrar_dolar
    MOV AX, monto_lote
    CALL imprimir_u16_pan
    MOV DX, OFFSET s_espacios
    CALL mostrar_txt

    MOV DH, 11
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_cash_acum
    CALL mostrar_txt
    CALL mostrar_dolar
    MOV AX, monto_acum
    ADD AX, monto_lote
    CALL imprimir_u16_pan
    MOV DX, OFFSET s_espacios
    CALL mostrar_txt
    RET
redibujar_totales_billetes ENDP

mostrar_exito_sin_tarjeta PROC
    XOR AL, AL
    OUT P_SIDE, AL
    MOV AL, 0FFh
    OUT P_KEYPAD, AL
    CALL limpiar_pantalla
    CALL dibujar_marco_atm

    MOV DH, 5
    MOV DL, 6
    CALL ir_xy
    MOV DX, OFFSET s_exito_tit
    CALL mostrar_txt

    MOV DH, 7
    MOV DL, 4
    CALL ir_xy
    MOV DX, OFFSET s_exito_sub
    CALL mostrar_txt

    MOV DH, 9
    MOV DL, 10
    CALL ir_xy
    MOV DX, OFFSET s_cash_dep2
    CALL mostrar_txt
    CALL mostrar_dolar
    MOV AX, monto_op
    CALL imprimir_u16_pan

    MOV DH, 12
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_exito_fin
    CALL mostrar_txt

esp_exito_st:
    IN AL, P_SIDE
    CMP AL, 0
    JE exito_rev_key
    OUT P_SIDE, AL
    TEST AL, 08h            ; L4 -> Finalizar (fila 12)
    JNZ exito_fin
exito_rev_key:
    IN AL, P_KEYPAD
    CMP AL, 0
    JE exito_pausa
    OUT P_KEYPAD, AL
    CMP AL, 0Dh
    JE exito_fin
    CMP AL, 1Bh
    JE exito_fin
exito_pausa:
    CALL pausa_poll
    JMP esp_exito_st
exito_fin:
    XOR AL, AL
    OUT P_SIDE, AL
    RET
mostrar_exito_sin_tarjeta ENDP

cargar_datos_tarjeta PROC
    ; Leer PIN (indices 1..4 del puerto 113)
    MOV CX, 4
    MOV BX, 0
    MOV AL, 1
loop_pin_card:
    OUT P_CARD_DATA, AL
    PUSH AX
    IN AL, P_CARD_DATA
    MOV [card_pin + BX], AL
    POP AX
    INC AL
    INC BX
    LOOP loop_pin_card

    ; Leer Saldo Corriente Little-Endian (indices 5 y 6)
    MOV AL, 5
    OUT P_CARD_DATA, AL
    IN AL, P_CARD_DATA
    MOV BL, AL
    MOV AL, 6
    OUT P_CARD_DATA, AL
    IN AL, P_CARD_DATA
    MOV BH, AL
    MOV bal_corr, BX

    ; Leer Saldo Ahorros Little-Endian (indices 7 y 8)
    MOV AL, 7
    OUT P_CARD_DATA, AL
    IN AL, P_CARD_DATA
    MOV BL, AL
    MOV AL, 8
    OUT P_CARD_DATA, AL
    IN AL, P_CARD_DATA
    MOV BH, AL
    MOV bal_ahor, BX
    RET
cargar_datos_tarjeta ENDP

obtener_saldo_actual PROC
    CMP cuenta_sel, 0
    JNE saldo_ahor_act
    MOV AX, bal_corr
    RET
saldo_ahor_act:
    MOV AX, bal_ahor
    RET
obtener_saldo_actual ENDP

dibujar_inicio PROC
    CALL limpiar_pantalla
    CALL dibujar_marco_atm
    MOV DH, 4
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_bienv1
    CALL mostrar_txt

    MOV DH, 5
    MOV DL, 3
    CALL ir_xy
    MOV DX, OFFSET s_bienv2
    CALL mostrar_txt

    MOV DH, 7
    MOV DL, 15
    CALL ir_xy
    MOV DX, OFFSET s_card_gfx1
    CALL mostrar_txt

    MOV DH, 8
    MOV DL, 17
    CALL ir_xy
    MOV DX, OFFSET s_card_gfx2
    CALL mostrar_txt

    MOV DH, 9
    MOV DL, 17
    CALL ir_xy
    MOV DX, OFFSET s_card_gfx3
    CALL mostrar_txt

    MOV DH, 12
    MOV DL, 5
    CALL ir_xy
    MOV DX, OFFSET s_opt_sintarj
    CALL mostrar_txt
    RET
dibujar_inicio ENDP

dibujar_pantalla_pin PROC
    CALL limpiar_pantalla
    CALL dibujar_marco_atm
    MOV DH, 4
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_pin_tit
    CALL mostrar_txt

    MOV DH, 6
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_pin_sub
    CALL mostrar_txt

    MOV DH, 8
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_pin_lbl
    CALL mostrar_txt

    MOV DH, 10
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_pin_help
    CALL mostrar_txt

    MOV DH, 12
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_pin_try
    CALL mostrar_txt
    MOV DL, intentos_pin
    ADD DL, '0'
    MOV AH, 02h
    INT 21h
    RET
dibujar_pantalla_pin ENDP

dibujar_mascara_pin PROC
    MOV DH, 8
    MOV DL, 7
    CALL ir_xy
    MOV CX, 4
    XOR BX, BX
mask_loop:
    CMP BL, pin_len
    JAE mask_vacio
    MOV DL, '*'
    JMP mask_out
mask_vacio:
    MOV DL, '_'
mask_out:
    MOV AH, 02h
    INT 21h
    INC BX
    LOOP mask_loop
    RET
dibujar_mascara_pin ENDP

limpiar_cta_buf PROC
    MOV CX, 16
    XOR BX, BX
lcta_loop:
    MOV [cta_buf + BX], ' '
    INC BX
    LOOP lcta_loop
    RET
limpiar_cta_buf ENDP

mostrar_cta_linea PROC
    MOV DH, 10
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_cta_lbl
    CALL mostrar_txt
    MOV DX, OFFSET cta_buf
    CALL mostrar_txt
    RET
mostrar_cta_linea ENDP

; Lee monto entero de 16 bits por teclado 110 -> devuelve en AX (0 si CANCEL)
pedir_monto_16 PROC
    MOV monto_op, 0
    MOV DH, 6
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_ing_monto
    CALL mostrar_txt

    MOV DH, 10
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_pin_help
    CALL mostrar_txt

    CALL mostrar_monto_linea

esp_monto_key:
    IN AL, P_KEYPAD
    CMP AL, 0
    JNE monto_tiene_key
    CALL pausa_poll
    JMP esp_monto_key

monto_tiene_key:
    OUT P_KEYPAD, AL
    CMP AL, 1Bh             ; CANCEL
    JE monto_cancelar
    CMP AL, 08h             ; CLEAR
    JE monto_limpiar
    CMP AL, 0Dh             ; ENTER
    JE monto_confirmar

    CMP AL, '0'
    JB esp_monto_key
    CMP AL, '9'
    JA esp_monto_key

    SUB AL, '0'
    XOR AH, AH
    MOV CX, AX
    MOV AX, monto_op
    MOV BX, 10
    MUL BX
    CMP DX, 0
    JNE esp_monto_key
    ADD AX, CX
    JC esp_monto_key
    MOV monto_op, AX
    CALL mostrar_monto_linea
    JMP esp_monto_key

monto_limpiar:
    MOV monto_op, 0
    CALL mostrar_monto_linea
    JMP esp_monto_key

monto_cancelar:
    MOV monto_op, 0
    XOR AX, AX
    RET

monto_confirmar:
    MOV AX, monto_op
    CMP AX, 0
    JE esp_monto_key
    RET
pedir_monto_16 ENDP

mostrar_monto_linea PROC
    MOV DH, 8
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_espacios
    CALL mostrar_txt
    MOV DH, 8
    MOV DL, 2
    CALL ir_xy
    CALL mostrar_dolar
    MOV AX, monto_op
    CALL imprimir_u16_pan
    RET
mostrar_monto_linea ENDP

limpiar_cheque_buf PROC
    MOV CX, 8
    XOR BX, BX
lchq_loop:
    MOV [cheque_buf + BX], ' '
    INC BX
    LOOP lchq_loop
    RET
limpiar_cheque_buf ENDP

mostrar_cheque_linea PROC
    MOV DH, 8
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_chq_ref
    CALL mostrar_txt
    MOV DX, OFFSET cheque_buf
    CALL mostrar_txt
    RET
mostrar_cheque_linea ENDP

esperar_retiro_recibo PROC
    MOV AL, 01h             ; Emitir ticket en RECEIPT (Puerto 117 = 01h)
    OUT P_RECIBO, AL
    CALL limpiar_pantalla
    CALL dibujar_marco_atm
    MOV DH, 4
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_rec_esp
    CALL mostrar_txt
    MOV DH, 6
    MOV DL, 2
    CALL ir_xy
    MOV DX, OFFSET s_rec_ret
    CALL mostrar_txt

esp_rec_loop:
    IN AL, P_RECIBO
    TEST AL, 02h            ; Bit 1 = TAKEN_ACK
    JNZ rec_retirado
    CALL pausa_poll
    JMP esp_rec_loop

rec_retirado:
    MOV AL, 02h             ; ACK_TAKEN
    OUT P_RECIBO, AL
    RET
esperar_retiro_recibo ENDP

imprimir_comprobante_sin_tarj PROC
    MOV DX, OFFSET r_head
    CALL imprimir_txt_recibo
    CMP tipo_sin_tarj, 2
    JE rec_st_pago
    MOV DX, OFFSET r_op_st_dep
    JMP rec_st_hdr_ok
rec_st_pago:
    MOV DX, OFFSET r_op_st_pag
rec_st_hdr_ok:
    CALL imprimir_txt_recibo
    MOV DX, OFFSET r_cta_st
    CALL imprimir_txt_recibo
    MOV DX, OFFSET cta_buf
    CALL imprimir_txt_recibo
    MOV DL, 0Dh
    MOV AH, 05h
    INT 21h
    MOV DL, 0Ah
    MOV AH, 05h
    INT 21h
    MOV DX, OFFSET r_medio_usd
    CALL imprimir_txt_recibo
    MOV DX, OFFSET r_monto
    CALL imprimir_txt_recibo
    MOV DL, '$'
    MOV AH, 05h
    INT 21h
    MOV AX, monto_op
    CALL imprimir_u16_rec
    MOV DX, OFFSET r_usd_nl
    CALL imprimir_txt_recibo
    MOV DX, OFFSET r_foot
    CALL imprimir_txt_recibo
    RET
imprimir_comprobante_sin_tarj ENDP

imprimir_comprobante_tarjeta PROC
    MOV DX, OFFSET r_head
    CALL imprimir_txt_recibo
    CMP tipo_op, 1
    JNE rec_chk_ret
    MOV DX, OFFSET r_op_dep
    JMP rec_op_ok
rec_chk_ret:
    MOV DX, OFFSET r_op_ret
rec_op_ok:
    CALL imprimir_txt_recibo

    CMP cuenta_sel, 0
    JNE rec_cta_ahor
    MOV DX, OFFSET r_cta_c
    JMP rec_cta_ok
rec_cta_ahor:
    MOV DX, OFFSET r_cta_a
rec_cta_ok:
    CALL imprimir_txt_recibo

    MOV DX, OFFSET r_monto
    CALL imprimir_txt_recibo
    MOV DL, '$'
    MOV AH, 05h
    INT 21h
    MOV AX, monto_op
    CALL imprimir_u16_rec
    MOV DX, OFFSET r_usd_nl
    CALL imprimir_txt_recibo

    MOV DX, OFFSET r_saldo
    CALL imprimir_txt_recibo
    MOV DL, '$'
    MOV AH, 05h
    INT 21h
    CALL obtener_saldo_actual
    CALL imprimir_u16_rec
    MOV DX, OFFSET r_usd_nl
    CALL imprimir_txt_recibo

    MOV DX, OFFSET r_foot
    CALL imprimir_txt_recibo
    RET
imprimir_comprobante_tarjeta ENDP

imprimir_comprobante_cheque PROC
    MOV DX, OFFSET r_head
    CALL imprimir_txt_recibo
    MOV DX, OFFSET r_op_chq
    CALL imprimir_txt_recibo
    MOV DX, OFFSET r_ref_chq
    CALL imprimir_txt_recibo
    MOV DX, OFFSET cheque_buf
    CALL imprimir_txt_recibo
    MOV DL, 0Dh
    MOV AH, 05h
    INT 21h
    MOV DL, 0Ah
    MOV AH, 05h
    INT 21h
    MOV DX, OFFSET r_monto
    CALL imprimir_txt_recibo
    MOV DL, '$'
    MOV AH, 05h
    INT 21h
    MOV AX, monto_op
    CALL imprimir_u16_rec
    MOV DX, OFFSET r_usd_nl
    CALL imprimir_txt_recibo
    MOV DX, OFFSET r_foot
    CALL imprimir_txt_recibo
    RET
imprimir_comprobante_cheque ENDP

; --- Primitivas de video, impresora (AH=05h) y conversion decimal ---
limpiar_pantalla PROC
    MOV AH, 06h
    XOR AL, AL
    MOV BH, 07h
    XOR CX, CX
    MOV DX, 1827h
    INT 10h
    RET
limpiar_pantalla ENDP

dibujar_marco_atm PROC
    MOV DH, 0
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_barra
    CALL mostrar_txt
    MOV DH, 1
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_titulo
    CALL mostrar_txt
    MOV DH, 2
    MOV DL, 0
    CALL ir_xy
    MOV DX, OFFSET s_barra
    CALL mostrar_txt
    RET
dibujar_marco_atm ENDP

ir_xy PROC
    MOV AH, 02h
    XOR BH, BH
    INT 10h
    RET
ir_xy ENDP

mostrar_txt PROC
    MOV AH, 09h
    INT 21h
    RET
mostrar_txt ENDP

mostrar_dolar PROC
    PUSH AX
    PUSH DX
    MOV DL, '$'
    MOV AH, 02h
    INT 21h
    POP DX
    POP AX
    RET
mostrar_dolar ENDP

imprimir_txt_recibo PROC
    MOV SI, DX
rec_txt_loop:
    MOV DL, [SI]
    CMP DL, '$'
    JE rec_txt_fin
    MOV AH, 05h
    INT 21h
    INC SI
    JMP rec_txt_loop
rec_txt_fin:
    RET
imprimir_txt_recibo ENDP

imprimir_u16_pan PROC
    PUSH AX
    PUSH BX
    PUSH CX
    PUSH DX
    XOR CX, CX
    MOV BX, 10
    CMP AX, 0
    JNE p16_div
    MOV DL, '0'
    MOV AH, 02h
    INT 21h
    JMP p16_fin
p16_div:
    XOR DX, DX
    DIV BX
    ADD DL, '0'
    PUSH DX
    INC CX
    CMP AX, 0
    JNE p16_div
p16_out:
    POP DX
    MOV AH, 02h
    INT 21h
    LOOP p16_out
p16_fin:
    POP DX
    POP CX
    POP BX
    POP AX
    RET
imprimir_u16_pan ENDP

imprimir_u16_rec PROC
    PUSH AX
    PUSH BX
    PUSH CX
    PUSH DX
    XOR CX, CX
    MOV BX, 10
    CMP AX, 0
    JNE r16_div
    MOV DL, '0'
    MOV AH, 05h
    INT 21h
    JMP r16_fin
r16_div:
    XOR DX, DX
    DIV BX
    ADD DL, '0'
    PUSH DX
    INC CX
    CMP AX, 0
    JNE r16_div
r16_out:
    POP DX
    MOV AH, 05h
    INT 21h
    LOOP r16_out
r16_fin:
    POP DX
    POP CX
    POP BX
    POP AX
    RET
imprimir_u16_rec ENDP

pausa_poll PROC
    MOV CX, 0000h
    MOV DX, 7530h           ; 30 ms (INT 15h AH=86h)
    MOV AH, 86h
    INT 15h
    RET
pausa_poll ENDP
`,
    },
  ],
};

export const EXAMPLE_TEMPLATES: readonly ProjectTemplate[] = [
  ATM_HARDWARE_TEMPLATE,
  PIXEL_SCREEN_IO_TEMPLATE,
  INTERACTIVE_SCREEN_IO_TEMPLATE,
  ATM_TEMPLATE,
  MICROWAVE_TEMPLATE,
  TOASTER_TEMPLATE,
  COM_HELLO_WORLD_TEMPLATE,
];

export const PROJECT_TEMPLATES: readonly ProjectTemplate[] = [
  ATM_HARDWARE_TEMPLATE,
  COM_HELLO_WORLD_TEMPLATE,
  {
    id: 'com-vacio',
    title: 'Programa .COM vacío',
    subtitle: 'Esqueleto mínimo .COM con ORG 100h y retorno por RET',
    badge: '.COM',
    defaultProjectName: 'MiProgramaCOM',
    files: [
      {
        name: 'main.com',
        content: `ORG 100h
MOV AX, 198Ch
MOV BX, 0004h
ADD AX, BX
RET
`,
      },
    ],
  },
  {
    id: 'exe-segmentos',
    title: 'Proyecto .EXE / .ASM segmentado',
    subtitle: 'Opción secundaria con .MODEL SMALL, .STACK, .DATA y .CODE',
    badge: '.ASM / .EXE',
    defaultProjectName: 'ProyectoEXE',
    files: [
      {
        name: 'main.asm',
        content: `.MODEL SMALL
.STACK 100h

.DATA
    titulo  DB 'Simulador 8086 - Modo Segmentado', 0Dh, 0Ah, '$'
    valorA  DW 15
    valorB  DW 27
    suma    DW 0

.CODE
main PROC
    MOV AX, @DATA
    MOV DS, AX

    MOV DX, OFFSET titulo
    MOV AH, 09h
    INT 21h

    MOV AX, valorA
    ADD AX, valorB
    MOV suma, AX

    MOV AH, 4Ch
    INT 21h
main ENDP
END main
`,
      },
    ],
  },
];

export function findExampleOrTemplateById(id: string): ProjectTemplate | undefined {
  return (
    EXAMPLE_TEMPLATES.find((t) => t.id === id) ??
    PROJECT_TEMPLATES.find((t) => t.id === id)
  );
}
