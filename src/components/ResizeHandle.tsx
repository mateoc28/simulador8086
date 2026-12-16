import React, { useCallback, useEffect, useRef, useState } from 'react';

interface ResizeHandleProps {
  /** 'vertical' = separador vertical que redimensiona ancho (col-resize); 'horizontal' = separador horizontal que redimensiona alto (row-resize) */
  direction: 'vertical' | 'horizontal';
  onResize: (deltaPx: number) => void;
  title?: string;
}

export const ResizeHandle: React.FC<ResizeHandleProps> = ({
  direction,
  onResize,
  title = 'Arrastra para redimensionar',
}) => {
  const [dragging, setDragging] = useState(false);
  const lastPosRef = useRef(0);
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      lastPosRef.current = direction === 'vertical' ? e.clientX : e.clientY;
      setDragging(true);
    },
    [direction],
  );

  useEffect(() => {
    if (!dragging) return;

    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = direction === 'vertical' ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      const current = direction === 'vertical' ? ev.clientX : ev.clientY;
      const delta = current - lastPosRef.current;
      if (delta !== 0) {
        lastPosRef.current = current;
        onResizeRef.current(delta);
      }
    };

    const onUp = () => {
      setDragging(false);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);

    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [dragging, direction]);

  const isVertical = direction === 'vertical';

  return (
    <div
      role="separator"
      aria-orientation={isVertical ? 'vertical' : 'horizontal'}
      title={title}
      onPointerDown={handlePointerDown}
      className={`shrink-0 relative flex items-center justify-center transition-colors select-none z-10 ${
        isVertical
          ? 'w-1.5 cursor-col-resize border-x border-slate-200/80'
          : 'h-1.5 cursor-row-resize border-y border-slate-200/80'
      } ${
        dragging
          ? 'bg-sky-500 border-sky-600'
          : 'bg-slate-200/80 hover:bg-sky-400/80'
      }`}
    >
      <div
        className={`rounded-full pointer-events-none ${
          isVertical ? 'w-0.5 h-8' : 'h-0.5 w-8'
        } ${dragging ? 'bg-white' : 'bg-slate-400'}`}
      />
    </div>
  );
};
