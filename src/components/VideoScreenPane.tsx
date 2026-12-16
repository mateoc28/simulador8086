import React, { useEffect, useRef, useState } from 'react';
import { MousePointer2 } from 'lucide-react';
import { EGA_16_PALETTE, MouseState, VGA_256_PALETTE, VideoController } from '../core';

interface VideoScreenPaneProps {
  video: VideoController;
  mouse: MouseState;
  renderVersion: number;
  onMouseUpdate: () => void;
  onKeyInput: (ch: string, scanCode?: number) => void;
}

const KEY_TO_DOS: Record<string, { ascii: number; scanCode: number }> = {
  Enter: { ascii: 0x0d, scanCode: 0x1c },
  Backspace: { ascii: 0x08, scanCode: 0x0e },
  Tab: { ascii: 0x09, scanCode: 0x0f },
  Escape: { ascii: 0x1b, scanCode: 0x01 },
  ArrowUp: { ascii: 0x00, scanCode: 0x48 },
  ArrowDown: { ascii: 0x00, scanCode: 0x50 },
  ArrowLeft: { ascii: 0x00, scanCode: 0x4b },
  ArrowRight: { ascii: 0x00, scanCode: 0x4d },
};

export const VideoScreenPane: React.FC<VideoScreenPaneProps> = ({
  video,
  mouse,
  renderVersion,
  onMouseUpdate,
  onKeyInput,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const screenBoxRef = useRef<HTMLDivElement>(null);
  const [mouseHud, setMouseHud] = useState({ x: mouse.x, y: mouse.y, buttons: mouse.buttons });
  const [focused, setFocused] = useState(false);

  const isGraphics = video.mode === 0x13;
  const grid = video.getPageGrid(video.activePage);
  const cursor = video.getCursor(video.activePage);

  // Render VGA Mode 13h (320x200) onto canvas
  useEffect(() => {
    if (!isGraphics) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const img = ctx.createImageData(320, 200);
    const data = img.data;
    const buf = video.graphicsBuffer;
    for (let i = 0; i < 320 * 200; i++) {
      const colorIdx = buf[i] & 0xff;
      const [r, g, b] = VGA_256_PALETTE[colorIdx] ?? [0, 0, 0];
      const p = i * 4;
      data[p] = r;
      data[p + 1] = g;
      data[p + 2] = b;
      data[p + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }, [isGraphics, video, renderVersion]);

  const computeCoords = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const el = isGraphics ? canvasRef.current : screenBoxRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const rx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ry = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    const maxX = isGraphics ? 319 : 639;
    return {
      x: Math.round(rx * maxX),
      y: Math.round(ry * 199),
    };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const coords = computeCoords(e.clientX, e.clientY);
    if (!coords) return;
    mouse.setPosition(coords.x, coords.y);
    setMouseHud({ x: mouse.x, y: mouse.y, buttons: mouse.buttons });
    onMouseUpdate();
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    screenBoxRef.current?.focus();
    const coords = computeCoords(e.clientX, e.clientY);
    if (coords) {
      mouse.setPosition(coords.x, coords.y);
    }
    let mask = mouse.buttons;
    if (e.button === 0) mask |= 0x01;
    if (e.button === 2) mask |= 0x02;
    mouse.setButtons(mask);
    setMouseHud({ x: mouse.x, y: mouse.y, buttons: mouse.buttons });
    onMouseUpdate();
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    let mask = mouse.buttons;
    if (e.button === 0) mask &= ~0x01;
    if (e.button === 2) mask &= ~0x02;
    mouse.setButtons(mask);
    setMouseHud({ x: mouse.x, y: mouse.y, buttons: mouse.buttons });
    onMouseUpdate();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const special = KEY_TO_DOS[e.key];
    if (special) {
      e.preventDefault();
      onKeyInput(String.fromCharCode(special.ascii), special.scanCode);
      return;
    }
    if (e.key.length === 1) {
      e.preventDefault();
      onKeyInput(e.key);
    }
  };

  const pointerLeftPct = isGraphics ? (mouse.x / 319) * 100 : (mouse.x / 639) * 100;
  const pointerTopPct = (mouse.y / 199) * 100;

  return (
    <div className="h-full flex flex-col bg-slate-900 text-slate-100 select-none overflow-hidden">
      {/* Status header */}
      <div className="flex items-center justify-between px-3 py-1 bg-slate-800 border-b border-slate-700 text-xs font-mono">
        <div className="flex items-center gap-3">
          <span className="font-bold text-sky-300">
            Modo {video.mode.toString(16).toUpperCase().padStart(2, '0')}h (
            {isGraphics ? '320×200 256c' : `${video.cols}×${video.rows} Texto`})
          </span>
          <span>Pág: {video.activePage}</span>
          <span>
            Cursor: ({cursor.row},{cursor.col})
          </span>
        </div>
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1 text-slate-300">
            <MousePointer2 className="w-3.5 h-3.5 text-amber-300" />
            X:{isGraphics ? mouseHud.x * 2 : mouseHud.x} Y:{mouseHud.y} B:{mouseHud.buttons}
          </span>
          <span
            className={`px-1.5 py-0.5 rounded text-[11px] font-semibold ${
              focused ? 'bg-emerald-600 text-white' : 'bg-slate-700 text-slate-300'
            }`}
          >
            {focused ? 'Teclado activo' : 'Clic para teclado'}
          </span>
        </div>
      </div>

      {/* Screen surface */}
      <div className="flex-1 min-h-0 flex items-center justify-center p-2 overflow-auto bg-black">
        <div
          ref={screenBoxRef}
          tabIndex={0}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={handleKeyDown}
          onPointerMove={handlePointerMove}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onContextMenu={(e) => e.preventDefault()}
          className={`relative outline-none rounded border ${
            focused ? 'border-sky-500 ring-1 ring-sky-500/50' : 'border-slate-700'
          } ${isGraphics ? 'cursor-crosshair' : 'cursor-default'}`}
        >
          {isGraphics ? (
            <canvas
              ref={canvasRef}
              width={320}
              height={200}
              className="block w-[480px] max-w-full h-auto aspect-[320/200]"
              style={{ imageRendering: 'pixelated' }}
            />
          ) : (
            <div
              className="font-mono leading-none bg-black p-1"
              style={{
                display: 'grid',
                gridTemplateColumns: `repeat(${video.cols}, minmax(0, 1fr))`,
                fontSize: video.cols === 40 ? '15px' : '11.5px',
              }}
            >
              {grid.map((row, rIdx) =>
                row.map((cell, cIdx) => {
                  const fgIdx = cell.attr & 0x0f;
                  const bgIdx = video.blinkEnabled
                    ? (cell.attr >> 4) & 0x07
                    : (cell.attr >> 4) & 0x0f;
                  const fg = EGA_16_PALETTE[fgIdx] ?? '#AAAAAA';
                  const bg = EGA_16_PALETTE[bgIdx] ?? '#000000';
                  const isCursor =
                    !video.cursorHidden && cursor.row === rIdx && cursor.col === cIdx;
                  const chStr =
                    cell.char >= 32 && cell.char !== 127 ? String.fromCharCode(cell.char) : ' ';

                  return (
                    <span
                      key={`${rIdx}-${cIdx}`}
                      style={{
                        color: fg,
                        backgroundColor: bg,
                        width: video.cols === 40 ? '14px' : '9px',
                        height: video.cols === 40 ? '18px' : '14px',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        position: 'relative',
                      }}
                    >
                      {chStr}
                      {isCursor && (
                        <span
                          style={{
                            position: 'absolute',
                            left: 0,
                            right: 0,
                            bottom: 0,
                            height: '2px',
                            backgroundColor: fg,
                          }}
                        />
                      )}
                    </span>
                  );
                }),
              )}
            </div>
          )}

          {/* Mouse pointer overlay when INT 33h AX=0001h visible */}
          {mouse.visible && (
            <div
              className="pointer-events-none absolute -translate-x-0.5 -translate-y-0.5"
              style={{ left: `${pointerLeftPct}%`, top: `${pointerTopPct}%` }}
            >
              <div className="w-3 h-3 border-2 border-white bg-sky-500 rotate-45 shadow-sm" />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
