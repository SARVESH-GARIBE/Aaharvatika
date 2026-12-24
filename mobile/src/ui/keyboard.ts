import { useEffect, useState } from "react";
import { Keyboard, useWindowDimensions, type KeyboardEvent } from "react-native";

/**
 * How many pixels of the bottom of the window the on-screen keyboard covers right now.
 * A Modal does not reliably resize with the keyboard on Android (especially edge-to-edge), so the bottom sheet pads
 * itself by this much. When the window DID shrink for the keyboard, the keyboard top is already at the window's
 * bottom and the overlap is 0: nothing is counted twice. Pure part: see `overlapOf`.
 */
export const overlapOf = (keyboardTopY: number | null, windowHeight: number): number => (keyboardTopY === null ? 0 : Math.max(0, Math.round(windowHeight - keyboardTopY)));

export function useKeyboardOverlap(): { overlap: number; windowHeight: number } {
  const { height } = useWindowDimensions();
  const [top, setTop] = useState<number | null>(null);
  useEffect(() => {
    const show = Keyboard.addListener("keyboardDidShow", (e: KeyboardEvent) => setTop(e.endCoordinates.screenY));
    const hide = Keyboard.addListener("keyboardDidHide", () => setTop(null));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return { overlap: overlapOf(top, height), windowHeight: height };
}
