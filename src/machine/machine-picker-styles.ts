import { PALETTE } from '../game-elements/visual-palette'

/** The picker's stylesheet: it lives and leaves with the dialog, like the campaign map's. */
export function machinePickerStyles(): string {
  return `
.machine-picker {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
  background: rgba(0, 0, 0, 0.88);
}
.machine-picker-panel {
  display: flex;
  flex-direction: column;
  width: min(860px, 100%);
  max-height: 100%;
  border: 2px solid ${PALETTE.CYAN};
  border-radius: 12px;
  background: #0a0a1a;
  color: #e8f8ff;
}
.machine-picker-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
}
.machine-picker-title { margin: 0; color: ${PALETTE.CYAN}; font-size: 1.2rem; }
/* hud.css styles every button as a menu button; undo that in here. */
.machine-picker button { margin: 0; text-transform: none; transition: none; }
.machine-picker-close { width: 44px; height: 44px; padding: 0; font-size: 1.4rem; }
.machine-picker-status { margin: 0; padding: 16px; }
.machine-picker-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 220px), 1fr));
  /* Not auto: the touch stylesheet's button min-height would become the row height. */
  grid-auto-rows: max-content;
  gap: 12px;
  padding: 4px 16px 16px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.machine-picker .machine-card {
  display: grid;
  gap: 4px;
  align-content: start;
  padding: 8px;
  border: 2px solid #28405a;
  border-radius: 8px;
  background: #101728;
  color: #e8f8ff;
  text-align: left;
}
.machine-picker .machine-card:hover,
.machine-picker .machine-card:focus-visible { border-color: ${PALETTE.CYAN}; background: #16233c; box-shadow: none; }
.machine-picker .machine-card[aria-current] { border-color: ${PALETTE.GOLD}; }
.machine-card-poster { width: 100%; aspect-ratio: 16 / 9; border-radius: 4px; object-fit: cover; background: #05070e; }
.machine-card-name { font-size: 1rem; font-weight: 700; }
.machine-card-cabinet, .machine-card-best { font-size: 0.8rem; color: #b8cbe0; }
.machine-card-best { font-variant-numeric: tabular-nums; }
.machine-card-current { font-size: 0.8rem; color: ${PALETTE.GOLD}; }
@media (max-height: 480px), (max-width: 480px) {
  .machine-card-poster { aspect-ratio: 16 / 6; }
}
`
}
