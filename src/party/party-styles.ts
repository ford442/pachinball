import { PALETTE } from '../game-elements/visual-palette'

/** Party mode's stylesheet: it lives and leaves with the match, like the controls screen's. */
export function partyStyles(): string {
  return `
/* The owner's best is not what a party turn plays for, and the table stays as the match set it. */
body.party-active #best,
body.party-active #table-pickers { display: none !important; }
/* Between turns the machine is behind the party screen, not the start screen. */
body.party-active #menu-overlay { visibility: hidden; }

.party-screen {
  position: fixed;
  inset: 0;
  z-index: 1100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
  background: rgba(0, 0, 0, 0.72);
  pointer-events: auto;
}
/* The backbox calls out the player above the panel. */
.party-screen.party-low {
  align-items: flex-end;
  background: linear-gradient(rgba(0, 0, 0, 0) 40%, rgba(0, 0, 0, 0.75));
}
.party-low .party-panel { max-height: 64%; }
.party-panel {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: min(420px, 100%);
  max-height: 100%;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 18px;
  border: 2px solid ${PALETTE.CYAN};
  border-radius: 12px;
  background: #0a0a1a;
  color: #e8f8ff;
  text-align: center;
}
.party-title { margin: 0; color: ${PALETTE.CYAN}; font-size: 1.5rem; overflow-wrap: anywhere; }
.party-note { margin: 0; color: #b8cbe0; font-size: 0.9rem; }
.party-target { margin: 0; color: ${PALETTE.GOLD}; font-size: 1.2rem; font-weight: 700; }
.party-field { display: flex; flex-direction: column; gap: 4px; text-align: left; font-size: 0.85rem; }
.party-field[hidden] { display: none; }
.party-screen input, .party-screen select {
  box-sizing: border-box;
  width: 100%;
  min-height: 44px;
  padding: 6px 10px;
  border: 1px solid #5a7894;
  border-radius: 6px;
  background: #101728;
  color: #e8f8ff;
  font: inherit;
  font-size: 1rem;
}
/* hud.css styles every button as a menu button; undo that in here. */
.party-screen button {
  margin: 0;
  width: 100%;
  min-height: 48px;
  padding: 8px 12px;
  border: 1px solid #5a7894;
  border-radius: 8px;
  background: #101728;
  color: #e8f8ff;
  font-size: 1rem;
  letter-spacing: normal;
  text-transform: none;
  box-shadow: none;
  transition: none;
  overflow-wrap: anywhere;
}
.party-screen button.party-primary { border-color: ${PALETTE.GOLD}; background: #2a2208; color: #ffe9a8; font-weight: 700; }
.party-screen button:hover:not(:disabled) { border-color: ${PALETTE.CYAN}; box-shadow: none; }
.party-screen :focus-visible { outline: 3px solid ${PALETTE.GOLD}; outline-offset: 2px; }
.party-screen button:disabled { opacity: 0.55; }
.party-standings { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.party-standings caption { padding-bottom: 4px; color: #b8cbe0; font-size: 0.85rem; }
.party-standings th, .party-standings td { padding: 6px 8px; border-bottom: 1px solid #28405a; text-align: left; overflow-wrap: anywhere; }
.party-standings th { color: #b8cbe0; font-size: 0.75rem; font-weight: 400; }
.party-standings .party-score { text-align: right; }

.party-hud {
  position: absolute;
  top: calc(env(safe-area-inset-top) + 56px);
  left: 50%;
  transform: translateX(-50%);
  z-index: 40;
  max-width: 92%;
  box-sizing: border-box;
  padding: 4px 14px;
  border: 1px solid ${PALETTE.GOLD};
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.72);
  color: #fff3c4;
  font-family: var(--font-ui);
  font-size: 0.85rem;
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
}
`
}
