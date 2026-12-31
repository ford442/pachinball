import { EffectsConfig } from '../config'
import type { ParticleEffects } from './effects-particles'

const MAX_PARTICLES = { full: 100, reduced: 30 } as const

/**
 * The effects' share of the graphics governor's ladder (`src/engine/graphics-governor.ts`): on its last
 * rung, fewer particles and no enhanced impacts or trails. It used to watch the frame rate itself, and
 * took a 50 Hz display for a slow device.
 */
export class RuntimePerformanceController {
  private reduced = false
  private readonly particleEffects: ParticleEffects

  constructor(particleEffects: ParticleEffects) {
    this.particleEffects = particleEffects
  }

  setReduced(reduced: boolean): void {
    if (reduced === this.reduced) return
    this.reduced = reduced
    this.particleEffects.setMaxParticles(reduced ? MAX_PARTICLES.reduced : MAX_PARTICLES.full)
  }

  isReduced(): boolean {
    return this.reduced
  }

  areEnhancedEffectsEnabled(): boolean {
    return EffectsConfig.enableEnhancedEffects && !EffectsConfig.enableFallbackMode && !this.reduced
  }
}
