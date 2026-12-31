/**
 * The debug HUD's "Frame" panel: per-phase CPU time from the frame scheduler and the graphics
 * governor's state (#488 §4, #671). Only built while the HUD is visible.
 */

import { FRAME_PHASES, type FramePhaseTimings } from '../core/frame-scheduler'
import type { GraphicsQualityInfo } from './graphics-quality'

export function formatFramePanel(
  timings: FramePhaseTimings,
  graphics: GraphicsQualityInfo | null,
): Record<string, string | number> {
  const panel: Record<string, string | number> = { 'cpu total': `${timings.total.toFixed(2)} ms` }
  for (const phase of FRAME_PHASES) {
    panel[phase] = `${timings.phases[phase].toFixed(2)} ms`
  }
  if (graphics) {
    const { level, ceiling } = graphics
    panel['quality tier'] = level.tier === ceiling.tier ? level.tier : `${level.tier} (of ${ceiling.tier})`
    panel['quality step'] = graphics.step
    panel['step reason'] = graphics.reason
    panel['render scale'] = `${level.scale.toFixed(3)}x (${graphics.minScale.toFixed(2)}–${graphics.maxScale.toFixed(2)})`
    panel.display = graphics.displayMs === null ? 'unknown' : `${Math.round(1000 / graphics.displayMs)} Hz`
    panel['frame times'] = graphics.source
    panel.DPR = graphics.devicePixelRatio
  }
  return panel
}
