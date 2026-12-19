import { useRef, type MouseEvent, type PointerEvent } from "react";

const DRAG_SLOP = 8;
type ViewportPointer = PointerEvent<HTMLDivElement>;

export function useTouchScroll(scrollBy: (pixels: number) => void) {
  const touch = useRef<{ id: number; x: number; y: number; dragging: boolean } | null>(null);
  const suppressClick = useRef(false);

  const end = (event: ViewportPointer) => {
    if (touch.current?.id === event.pointerId) touch.current = null;
  };

  return {
    onPointerDown(event: ViewportPointer) {
      if (event.isPrimary === false) return;
      suppressClick.current = false;
      touch.current =
        event.pointerType === "touch"
          ? { id: event.pointerId, x: event.clientX, y: event.clientY, dragging: false }
          : null;
    },
    onPointerMove(event: ViewportPointer) {
      const drag = touch.current;
      if (!drag || drag.id !== event.pointerId) return;
      const deltaY = drag.y - event.clientY;
      if (!drag.dragging) {
        const distance = Math.abs(deltaY);
        if (distance < DRAG_SLOP || distance <= Math.abs(event.clientX - drag.x)) return;
        // Leave taps on their row. A drag belongs to the viewport so it survives row recycling.
        event.currentTarget.setPointerCapture?.(event.pointerId);
        drag.dragging = true;
        suppressClick.current = true;
      }
      drag.y = event.clientY;
      scrollBy(deltaY);
    },
    onPointerUp: end,
    onPointerCancel: end,
    onLostPointerCapture(event: ViewportPointer) {
      if (event.target === event.currentTarget) end(event);
    },
    onClickCapture(event: MouseEvent<HTMLDivElement>) {
      if (!suppressClick.current || event.detail === 0) return;
      suppressClick.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
