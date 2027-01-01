import type { QualityPreset } from '../game-elements/settings'

export interface PopupConfig {
  duration?: number
  fadeIn?: number
  fadeOut?: number
}

export interface HUDData {
  score: number
  lives: number
  ballsInPlay?: number
  combo?: number
  scoreMultiplier?: number
  maxCombo?: number
  bestScore?: number
}

export interface GoldBallCounts {
  goldPlated: number
  solidGold: number
}

export interface AdventureGoal {
  description: string
  current: number
  target: number
}

export interface ScoringBreakdownDisplayOptions {
  finalScore?: number
  bestScore?: number
  bestDelta?: number
  rewardShards?: number
  autoDismissMs?: number
}

export interface PauseMenuSettings {
  masterVolume: number
  shakeEnabled: boolean
  scanlinesEnabled: boolean
  qualityPreset: QualityPreset
  reducedMotion: boolean
  photosensitiveMode: boolean
  hapticsEnabled: boolean
}

export interface PauseMenuHandlers {
  onResume: () => void
  onRestart: () => void
  /** What the restart button says instead ("Leave Match" in party mode). */
  restartLabel?: string
  onSettingsChange: (next: PauseMenuSettings) => void
}
