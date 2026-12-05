import { Shortcuts } from './Shortcuts.js';
import { TouchKeyboard } from './TouchKeyboard.js';
import { useTouchKeyboard } from './touch-setting.js';

/** The keyboard layer over every screen: shortcut keys, and the on-screen keyboard on touch machines. */
export function KeyboardLayer() {
  const touch = useTouchKeyboard();
  return (
    <>
      <Shortcuts />
      <TouchKeyboard enabled={touch} />
    </>
  );
}
