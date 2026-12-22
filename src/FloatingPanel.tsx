/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useEffect, useRef, useState, type ReactNode, type MouseEvent as ReactMouseEvent } from 'react';

type Point = { x: number; y: number };
type Size = { width: number; height: number };

const MARGIN = 8;

function clampPosition(pos: Point, size: Size): Point {
  const maxX = Math.max(MARGIN, window.innerWidth - size.width - MARGIN);
  const maxY = Math.max(MARGIN, window.innerHeight - size.height - MARGIN);
  return {
    x: Math.min(Math.max(pos.x, MARGIN), maxX),
    y: Math.min(Math.max(pos.y, MARGIN), maxY),
  };
}

export default function FloatingPanel({
  defaultPosition,
  defaultSize,
  minWidth = 260,
  minHeight = 180,
  maxWidth,
  maxHeight,
  children,
  onFocus,
  zIndex = 20,
}: {
  defaultPosition: Point;
  defaultSize: Size;
  minWidth?: number;
  minHeight?: number;
  maxWidth?: number;
  maxHeight?: number;
  children: ReactNode;
  onFocus?: () => void;
  zIndex?: number;
}) {
  const [position, setPosition] = useState<Point>(() => clampPosition(defaultPosition, defaultSize));
  const [size, setSize] = useState<Size>(defaultSize);
  const dragRef = useRef<{ startX: number; startY: number; origin: Point } | null>(null);
  const resizeRef = useRef<{ startX: number; startY: number; origin: Size } | null>(null);

  // Re-clamp on window resize so panels never end up fully off-screen.
  useEffect(() => {
    const onResize = () => setPosition((p) => clampPosition(p, size));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [size]);

  const onDragMove = useCallback((event: MouseEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    setPosition({ x: drag.origin.x + (event.clientX - drag.startX), y: drag.origin.y + (event.clientY - drag.startY) });
  }, []);

  const onDragUp = useCallback(() => {
    dragRef.current = null;
    window.removeEventListener('mousemove', onDragMove);
    window.removeEventListener('mouseup', onDragUp);
    setPosition((p) => clampPosition(p, size));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size]);

  const onGripMouseDown = useCallback(
    (event: ReactMouseEvent) => {
      event.preventDefault();
      onFocus?.();
      dragRef.current = { startX: event.clientX, startY: event.clientY, origin: position };
      window.addEventListener('mousemove', onDragMove);
      window.addEventListener('mouseup', onDragUp);
    },
    [position, onDragMove, onDragUp, onFocus],
  );

  const onResizeMove = useCallback(
    (event: MouseEvent) => {
      const resize = resizeRef.current;
      if (!resize) return;
      const nextWidth = Math.max(minWidth, resize.origin.width + (event.clientX - resize.startX));
      const nextHeight = Math.max(minHeight, resize.origin.height + (event.clientY - resize.startY));
      setSize({
        width: maxWidth ? Math.min(nextWidth, maxWidth) : nextWidth,
        height: maxHeight ? Math.min(nextHeight, maxHeight) : nextHeight,
      });
    },
    [minWidth, minHeight, maxWidth, maxHeight],
  );

  const onResizeUp = useCallback(() => {
    resizeRef.current = null;
    window.removeEventListener('mousemove', onResizeMove);
    window.removeEventListener('mouseup', onResizeUp);
  }, [onResizeMove]);

  const onResizeMouseDown = useCallback(
    (event: ReactMouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      onFocus?.();
      resizeRef.current = { startX: event.clientX, startY: event.clientY, origin: size };
      window.addEventListener('mousemove', onResizeMove);
      window.addEventListener('mouseup', onResizeUp);
    },
    [size, onResizeMove, onResizeUp, onFocus],
  );

  return (
    <div
      className="floatingPanel"
      style={{ left: position.x, top: position.y, width: size.width, height: size.height, zIndex }}
      onMouseDownCapture={onFocus}
    >
      <div className="floatingPanelGrip" onMouseDown={onGripMouseDown} title="Drag to move">
        <span />
        <span />
        <span />
      </div>
      <div className="floatingPanelContent">{children}</div>
      <div className="floatingPanelResizeHandle" onMouseDown={onResizeMouseDown} title="Drag to resize">
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.3">
          <path d="M9 1L1 9M9 5L5 9M9 9L9 9" strokeLinecap="round" />
        </svg>
      </div>
    </div>
  );
}
