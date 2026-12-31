import { PALETTE } from '../game-elements/visual-palette'

/** The controls screen's stylesheet: it lives and leaves with the dialog. */
export function controlsScreenStyles(): string {
  return `
.controls-screen {
  position: fixed;
  inset: 0;
  z-index: 1100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
  background: rgba(0, 0, 0, 0.9);
  pointer-events: auto;
}
.controls-panel {
  display: flex;
  flex-direction: column;
  width: min(720px, 100%);
  max-height: 100%;
  border: 2px solid ${PALETTE.CYAN};
  border-radius: 12px;
  background: #0a0a1a;
  color: #e8f8ff;
  text-align: left;
}
.controls-header, .controls-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
}
.controls-title { margin: 0; color: ${PALETTE.CYAN}; font-size: 1.2rem; }
/* hud.css styles every button as a menu button; undo that in here. */
.controls-screen button {
  margin: 0;
  min-width: 44px;
  min-height: 36px;
  padding: 4px 10px;
  border: 1px solid #5a7894;
  border-radius: 6px;
  background: #101728;
  color: #e8f8ff;
  font-size: 0.85rem;
  letter-spacing: normal;
  text-transform: none;
  box-shadow: none;
  transition: none;
}
.controls-screen button:hover:not(:disabled) { border-color: ${PALETTE.CYAN}; background: #16233c; box-shadow: none; }
.controls-screen button:focus-visible { outline: 3px solid ${PALETTE.GOLD}; outline-offset: 2px; }
.controls-screen button:disabled { opacity: 0.6; }
.controls-status { margin: 0; padding: 0 14px 6px; min-height: 1.4em; color: ${PALETTE.GOLD}; font-size: 0.9rem; }
.controls-list { margin: 0; padding: 0 14px; overflow-y: auto; overscroll-behavior: contain; list-style: none; }
.controls-row {
  display: grid;
  grid-template-columns: 9rem 1fr 1fr;
  gap: 4px 12px;
  align-items: center;
  padding: 8px 0;
  border-top: 1px solid #28405a;
}
.controls-action { font-weight: 700; }
.controls-screen button.controls-position { text-decoration: underline dotted; text-underline-offset: 3px; }
.controls-positions { margin: 0; padding: 0 14px 8px; color: #b8cbe0; font-size: 0.75rem; }
.controls-group { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.controls-group-name { color: #b8cbe0; font-size: 0.75rem; width: 100%; }
.controls-warning { grid-column: 1 / -1; margin: 0; color: ${PALETTE.GOLD}; font-size: 0.8rem; }
@media (max-width: 560px) {
  .controls-row { grid-template-columns: 1fr; }
}
`
}
