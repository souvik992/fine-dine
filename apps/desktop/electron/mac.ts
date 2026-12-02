// The Mac app (no installer script there): the Mac's own menus, and "This Mac is the main computer", which on Windows is
// the installer's "Install as master" + "Start with Windows". P2-17: when it is on, DinePOS itself runs the outlet
// server (electron/server-host.ts, icon in the menu bar) and opens when someone signs in to the Mac.
import { app, dialog, type MenuItemConstructorOptions } from 'electron';
import { setMacMainComputer } from './main-computer.js';

export const IS_MAC = process.platform === 'darwin';

/** The Mac's app menu (About, Hide, Quit) and Edit menu: without it ⌘C / ⌘V / ⌘Q do not work in text boxes. */
export function macMenus(extra: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return [
    { role: 'appMenu' },
    ...extra,
    { role: 'editMenu' },
  ];
}

export interface MacServerMenu {
  /** The server runs in this DinePOS. */
  isOn(): boolean;
  turnOn(): void;
  rebuild(): void;
}

/** The terminal's "Server" menu on a Mac. */
export function macServerMenu(m: MacServerMenu): MenuItemConstructorOptions {
  return {
    label: 'Server',
    submenu: [
      {
        label: 'This Mac is the main computer (runs the DinePOS server)',
        type: 'checkbox',
        checked: m.isOn(),
        click: (item) => {
          setMacMainComputer(app.getPath('userData'), item.checked);
          if (item.checked) m.turnOn();
          else {
            if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: false });
            // the server keeps running until DinePOS quits: terminals may be in the middle of a bill
            void dialog.showMessageBox({ type: 'info', message: 'This Mac will stop being the main computer when DinePOS quits.', detail: 'The server keeps running until then, so other terminals can finish their bills.' });
          }
          m.rebuild();
        },
      },
    ],
  };
}
