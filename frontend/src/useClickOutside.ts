import { useEffect, useRef } from "react";
import type { RefObject } from "react";

/**
 * Call *onClose* on a mousedown outside *ref* while *active*.
 *
 * The callback is kept in a ref so an inline arrow does not resubscribe the
 * document listener on every render.
 */
export function useClickOutside<T extends Element>(
  ref: RefObject<T | null>,
  active: boolean,
  onClose: () => void,
) {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!active) return;
    const handler = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        onCloseRef.current();
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [ref, active]);
}
