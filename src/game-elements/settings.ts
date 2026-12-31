import { GameConfig } from '../config'
import type { AudioSourceMode } from '../audio/audio-sample-bank'
import { pickDefined } from '../schemas/record-kit'
import { profileStore } from '../profile/profile-store'


/** "Auto" is the detected tier; a tier is a ceiling the graphics governor never goes above. */
export type QualityPreset = 'auto' | 'low' | 'medium' | 'high'

/** `qualityPresetVersion` written since the preset can be "Auto". */
const QUALITY_PRESET_VERSION = 2

export interface GameSettings {
  reducedMotion: boolean
  shakeIntensity: number
  photosensitiveMode: boolean
  qualityPreset: QualityPreset
  enableFog: boolean
  enableShadows: boolean
  scanlineWeight: number
  scanlineEnabled: boolean
  scanlineIntensityMultiplier: number
  enableDebugHUD: boolean
  enablePhysicsTuning: boolean
  masterVolume: number
  musicVolume: number
  sfxVolume: number
  muted: boolean
  audioSource: AudioSourceMode
  /** Duck impact voices independently of camera reduced-motion. */
  reducedAudio: boolean
  /** User preference for vibration; no-op when Vibration API missing (iOS Safari). */
  hapticsEnabled: boolean
}

export class SettingsManager {
  static load(): GameSettings {
    const defaults: GameSettings = {
      reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      shakeIntensity: 0.08,
      photosensitiveMode: false,
      qualityPreset: 'auto',
      enableFog: true,
      enableShadows: true,
      scanlineWeight: 1.0,
      scanlineEnabled: true,
      scanlineIntensityMultiplier: 1.0,
      enableDebugHUD: false,
      enablePhysicsTuning: false,
      masterVolume: 0.8,
      musicVolume: 0.6,
      sfxVolume: 0.9,
      muted: false,
      audioSource: 'samples',
      reducedAudio: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      hapticsEnabled: true,
    }
    
    try {
      const parsed = profileStore.get('settings')
      if (parsed) {
        const { scanlineIntensity, qualityPresetVersion, ...stored } = parsed
        // Older builds saved `medium` with any other setting, picked or not; low and high were picks.
        if (qualityPresetVersion === undefined && stored.qualityPreset === 'medium') stored.qualityPreset = 'auto'
        const migratedScanlineWeight = parsed.scanlineWeight ?? scanlineIntensity ?? defaults.scanlineWeight
        const migratedScanlineIntensityMultiplier =
          parsed.scanlineIntensityMultiplier ?? parsed.scanlineWeight ?? defaults.scanlineIntensityMultiplier
        return {
          ...defaults,
          ...pickDefined(stored),
          scanlineWeight: migratedScanlineWeight,
          scanlineIntensityMultiplier: migratedScanlineIntensityMultiplier,
          scanlineEnabled: parsed.scanlineEnabled ?? defaults.scanlineEnabled,
          audioSource: parsed.audioSource ?? 'samples',
          reducedAudio: parsed.reducedAudio ?? parsed.reducedMotion === true,
        }
      }
    } catch {
      // Ignore localStorage errors
    }
    return defaults
  }
  
  static save(settings: GameSettings): void {
    try {
      profileStore.set('settings', { ...settings, qualityPresetVersion: QUALITY_PRESET_VERSION })
    } catch {
      // Ignore localStorage errors
    }
  }
  
  static applyToConfig(settings: GameSettings): void {
    GameConfig.camera.reducedMotion = settings.reducedMotion
    GameConfig.camera.shakeIntensity = settings.reducedMotion ? 0 : settings.shakeIntensity
    GameConfig.accessibility.photosensitiveMode = settings.photosensitiveMode
    GameConfig.audio.reducedAudio = settings.reducedAudio || settings.reducedMotion
    
    // Apply photosensitive mode - disable all flashing
    if (settings.photosensitiveMode) {
      GameConfig.visuals.enableParticles = false
    }
  }
}
