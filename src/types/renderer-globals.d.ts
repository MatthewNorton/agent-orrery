import type { AUBridge } from './contract';

declare global {
  /** The preload bridge; see src/preload.js. */
  var AU: AUBridge;
  /** Renderer namespace created by util.js; modules attach to it at load time. */
  var AUR: any;
  /** polish-math.js (UMD). */
  var AUR_POLISH: any;
  /** galaxy-layout.js (UMD). */
  var AUR_GALAXY: any;
  /** panel-layout.js (UMD). */
  var AUR_PANEL_LAYOUT: any;
  /** shortcuts.js (UMD). */
  var AUR_SHORTCUTS: typeof import('../renderer/shortcuts.js');
  /** travel-math.js (UMD). */
  var AUR_TRAVEL: typeof import('../renderer/travel-math.js');
}

export {};
