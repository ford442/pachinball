/**
 * Game Lifecycle — State transitions, camera mode, start/pause/reset, jackpot.
 */

import type { PhysicsSystem } from '../game-elements/physics'
import { peekAudioEngine } from '../audio/audio-engine'
import { Scene } from '@babylonjs/core/scene'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import {
  GameState,
  BallType,
  SettingsManager,
  detectAccessibility,
  type QualityPreset,
  getScoringBreakdownManager,
  type GameSettings,
} from '../game-elements'
import { getDailyCascadeState } from '../cascade/daily-cascade-state'
import type { StartMachine } from '../cascade/start-machine'
import { applyRunRules, resetRunState, resolveRunRules, resolveRunStart, startSeed, type RunRulesTarget, type RunStartInput } from './run-start'
import { VANILLA_RULES_HASH, vanillaRunRules } from '../rules'
import type { MachineDescriptor } from '../schemas/machine'
import type { TablePlayfield } from '../table/playfield'
import { DisplayState } from '../display/display-types'
import { initSessionRng, getSessionSeed } from '../core/seeded-rng'
import { getChallengeSystem } from '../replay/challenge-system'
import { REPLAY_SCHEMA_VERSION } from '../replay/replay-recorder'
import type { NudgeState } from './physics/types'
import type { EffectsSystem } from '../effects'
import type { DisplaySystem } from '../display'
import type { BallManager } from '../game-elements/ball-manager'
import type { BallStackVisual } from '../game-elements/ball-stack-visual'
import type { GameObjects } from '../objects'
import type { SoundSystem } from '../audio/sound-system'
import type { HapticManager } from '../game-elements/haptics'
import type { GameStateManager } from './game-state'
import type { EventBus } from '../core/event-bus'
import type { TimerScope } from '../core/timers'
import type { AdventureMode } from '../adventure'
import { CameraController, CameraMode } from '../game-elements/camera-controller'
import type { TableMapManager } from './game-maps'
import type { GameUIManager } from './game-ui'
import { GAME_TUNING } from '../config'
import { DEFAULT_TABLE_MAP_ID, TABLE_MAPS } from '../config/table-maps'
import { isMobileDevice } from '../engine/engine-options'
import type { GameScreens } from './game-screens'
import type { PartyMenu } from '../party/party-menu'
import { profileStore } from '../profile/profile-store'

/** Caller-owned out-vector for `getBallPosition`; consumers clone what they keep. */
const scratchBallPos = new Vector3()

export interface LifecycleHost {
  readonly signal: AbortSignal
  readonly timers: TimerScope
  /** The race ghost of the active challenge (#444 Slice D). */
  readonly ghostRace?: import('../replay/ghost-race').GhostRace | null
  readonly stateManager: GameStateManager
  readonly effects: EffectsSystem | null
  readonly display: DisplaySystem | null
  readonly ballManager: BallManager | null
  readonly ballStackVisual: BallStackVisual | null
  readonly gameObjects: GameObjects | null
  readonly soundSystem: SoundSystem
  readonly hapticManager: HapticManager | null
  readonly eventBus: EventBus
  readonly adventureMode: AdventureMode | null
  readonly cameraController: CameraController | null
  readonly mapManager: TableMapManager | null
  readonly uiManager: GameUIManager | null
  readonly physics: PhysicsSystem | null
  readonly scene: Scene | null
  readonly tableCam: import('@babylonjs/core/Cameras/targetCamera').TargetCamera | null
  readonly renderer: { setQualityPreset(preset: QualityPreset): void; syncAccessibility(): void } | null
  readonly replayRecorder?: import('../game-elements').ReplayRecorder
  readonly replayRunner?: import('../game-elements').ReplayRunner
  readonly currentMapId?: string | null
  /** The machine the page booted on (`?machine=`): a live run plays its rules (#556). */
  readonly machine: MachineDescriptor | null
  /** The machine's best-score key (#658). */
  readonly machineMenu: { readonly bestKey: string }
  /** Local party matches: which starts are turns, and whose a game over was. */
  readonly party: Pick<PartyMenu, 'claimStart' | 'endTurn' | 'isActive' | 'confirmLeave' | 'refresh'>
  /** Where a run's rules program goes (`ScoringBridge.setRules`). */
  readonly physicsController: { readonly scoringBridge: NonNullable<RunRulesTarget['scoringBridge']> } | null
  accessibility: import('../game-elements').AccessibilityConfig

  readonly screens: GameScreens

  score: number
  bestScore: number
  lives: number
  comboCount: number
  comboTimer: number
  goldBallStack: Array<{ type: BallType; timestamp: number }>
  sessionGoldBalls: number
  powerupActive: boolean
  powerupTimer: number
  tiltActive: boolean
  nudgeState: NudgeState

  updateHUD(): void
  resetBall(): void
  /** A new run starts ranked, with no sim faults counted (#503 A3). */
  resetRunFaults?(): void
  setGameState(state: GameState): void
  handleGameOverLeaderboard(): Promise<void>
  getBallPosition(out: import('@babylonjs/core/Maths/math.vector').Vector3): import('@babylonjs/core/Maths/math.vector').Vector3 | null
  /** Rebuild pins/bumpers/feeders for Daily Cascade / free-play or a machine's playfield before PLAYING. */
  applyDailyCascadeOnStart(machine: StartMachine, playfield: TablePlayfield | null): void
  /** Start mode "Campaign" is selected: a started game goes straight into the campaign. */
  readonly campaignStartSelected: boolean
  enterCampaignStage(): void
}

export class GameLifecycle {
  private readonly host: LifecycleHost
  private readonly scoringBreakdown = getScoringBreakdownManager()

  constructor(host: LifecycleHost) {
    this.host = host
    this.host.uiManager?.setPauseButtonHandler(() => this.togglePause())
  }

  setGameState(newState: GameState): void {
    const { stateManager } = this.host
    const { startScreen, menuOverlay, pauseOverlay, gameOverScreen, finalScore } = this.host.screens
    stateManager.setState(newState)
    this.host.cameraController?.setMachineView(newState === GameState.MENU)

    if (menuOverlay) menuOverlay.classList.remove('hidden')
    if (pauseOverlay) pauseOverlay.classList.add('hidden')
    if (startScreen) startScreen.classList.add('hidden')
    if (gameOverScreen) gameOverScreen.classList.add('hidden')

    switch (newState) {
      case GameState.MENU:
        if (startScreen) startScreen.classList.remove('hidden')
        break
      case GameState.PLAYING:
        if (menuOverlay) menuOverlay.classList.add('hidden')
        if (pauseOverlay) pauseOverlay.classList.add('hidden')
        this.focusGameplayCanvas()
        this.host.uiManager?.hidePauseMenu()
        peekAudioEngine()?.resumeSync()
        break
      case GameState.PAUSED:
        if (menuOverlay) menuOverlay.classList.add('hidden')
        if (pauseOverlay) pauseOverlay.classList.remove('hidden')
        this.host.uiManager?.showPauseMenu(this.buildPauseMenuSettings(), {
          onResume: () => this.togglePause(),
          ...(this.host.party.isActive()
            ? { restartLabel: 'Leave Match', onRestart: () => this.host.party.confirmLeave() }
            : { onRestart: () => { void this.startGame() } }),
          onSettingsChange: (next) => this.applyPauseSettings(next),
        })
        void peekAudioEngine()?.suspend()
        break
      case GameState.GAME_OVER:
        // A party turn: the match keeps the score. No best, breakdown, board or game-over screen.
        if (this.host.party.endTurn(this.host.score)) {
          this.host.updateHUD()
          break
        }
        {
          // A replay or live run someone else played is not this player's game (#444 Slice E).
          const ownGame = this.host.replayRecorder?.isRecording() ?? false
          const previousBest = this.host.bestScore
          const isNewBest = ownGame && this.host.score > previousBest
          if (isNewBest) {
            this.host.bestScore = this.host.score
            profileStore.setBest(this.host.machineMenu.bestKey, this.host.bestScore)
          }
          this.host.uiManager?.showScoringBreakdown(this.scoringBreakdown.getSnapshot(), {
            finalScore: this.host.score,
            bestScore: this.host.bestScore,
            bestDelta: isNewBest ? this.host.score - previousBest : 0,
          })
        }
        if (gameOverScreen) gameOverScreen.classList.remove('hidden')
        if (finalScore) finalScore.textContent = this.host.score.toString()
        this.host.updateHUD()
        if (this.host.replayRecorder?.isRecording()) {
          this.host.replayRecorder.stop(this.host.score)
          void this.host.handleGameOverLeaderboard()
        }
        break
    }
    this.host.party.refresh()
  }

  private focusGameplayCanvas(): void {
    const canvas = this.host.scene?.getEngine().getRenderingCanvas()
    if (!canvas) return
    if (!canvas.hasAttribute('tabindex')) {
      canvas.setAttribute('tabindex', '0')
    }
    canvas.focus({ preventScroll: true })
  }

  getCameraMode(): CameraMode {
    if (this.host.adventureMode?.isActive()) {
      return CameraMode.ADVENTURE
    }
    if (this.host.effects?.isJackpotActive) {
      return CameraMode.JACKPOT
    }
    const ballCount = this.host.ballManager?.getBallBodies().length || 0
    if (ballCount > 1) {
      return CameraMode.MULTIBALL
    }
    const ballBody = this.host.ballManager?.getBallBody()
    if (!ballBody) {
      return CameraMode.IDLE
    }
    const ballPos = ballBody.translation()
    if (ballPos.z < -8) {
      return CameraMode.UPPER_PLAY
    }
    if (ballPos.z > 5 || Math.abs(ballPos.x) > 8) {
      return CameraMode.FLIPPER_READY
    }
    return CameraMode.IDLE
  }

  async startGame(): Promise<void> {
    // Asked first, and synchronously: while a match is on, only its own turns start.
    const party = this.host.party.claimStart()
    if (party === 'refused') return
    // A `?challenge=<id>` link sets this game's seed and table (#444 Slice D).
    await getChallengeSystem().whenReady()
    if (this.host.signal.aborted) return
    const dailyState = getDailyCascadeState()
    const isReplaying = this.host.replayRunner?.isPlaying() ?? false
    const replayPayload = isReplaying ? this.host.replayRunner?.getPayload() ?? null : null
    // The rules this run plays under (#556): the tape's on a replay, the machine's on a live run.
    const runRules = await resolveRunRules({ replay: replayPayload, machine: this.host.machine ?? null })
    if (this.host.signal.aborted) return
    if (!runRules.ok) this.host.replayRunner?.reject('rules-mismatch', runRules.reason)
    const { rules, hash: rulesHash } = runRules.ok ? runRules : { rules: vanillaRunRules(), hash: VANILLA_RULES_HASH }
    // Machine, seed and table are shared with the headless replay runner (`run-start.ts`, #528).
    const runStart: RunStartInput = {
      replay: replayPayload ? { seed: replayPayload.seed, machine: replayPayload.machine, cascade: replayPayload.cascade ?? null } : null,
      challengeSeed: isReplaying || party ? null : getChallengeSystem().getActiveChallenge()?.seed ?? null,
      party,
      campaign: !party && this.host.campaignStartSelected,
      playfield: rules.playfield !== undefined,
    }
    const machine = resolveRunStart(runStart)

    if (machine.kind === 'weekly') {
      // Its generator is a lazy chunk. Awaited before the RNG is seeded, so nothing is half-built if the game is disposed meanwhile.
      await dailyState.loadWeekly()
      if (this.host.signal.aborted) return
    }

    const seed = startSeed(machine, runStart)
    initSessionRng(seed)
    // After the session RNG: the weekly machine draws its layout through
    // getLayoutRng, and the table must be rebuilt before the first recorded
    // step so the frame-0 fingerprint (static hash, pin occupancy) includes it.
    // A live run reads the machine's own copy of its playfield: the same table, with its colours.
    const playfield = rules.playfield ? (isReplaying ? rules.playfield : this.host.machine?.playfield ?? null) : null
    this.host.applyDailyCascadeOnStart(machine, playfield)

    if (!isReplaying && this.host.replayRecorder) {
      this.host.replayRecorder.start({
        version: REPLAY_SCHEMA_VERSION,
        buildId: __PACHINBALL_BUILD__,
        // The physics binary the verifier must replay this run on (#490 Slice B).
        ...(__PACHINBALL_WASM_SHA256__ ? { wasmSha256: __PACHINBALL_WASM_SHA256__ } : {}),
        mapId: this.host.currentMapId ?? DEFAULT_TABLE_MAP_ID,
        seed: getSessionSeed(),
        physicsEngine: this.host.physics?.getWasmMode() ?? 'rapier',
        renderer: (typeof window !== 'undefined' && window.currentRenderer === 'webgpu') ? 'webgpu' : 'webgl2',
        createdAt: new Date().toISOString(),
        cascade: dailyState.describeForReplay() ?? undefined,
        // A spectator rebuilds the same machine from `seed` alone.
        ...(machine.kind === 'weekly' ? { machine: 'weekly' as const } : {}),
        // The rules it was played under; carried inline unless they are this build's vanilla ones.
        rulesHash,
        ...(rulesHash === VANILLA_RULES_HASH ? {} : { rules }),
      })
    }
    applyRunRules({ scoringBridge: this.host.physicsController?.scoringBridge ?? null, ballManager: this.host.ballManager }, rules, rulesHash)

    this.scoringBreakdown.reset()
    this.host.uiManager?.hideScoringBreakdown()
    this.host.resetRunFaults?.()
    resetRunState(this.host)
    this.host.ballStackVisual?.clear()
    this.host.gameObjects?.resetPlayfield()
    this.host.ballManager?.removeExtraBalls()
    this.host.updateHUD()
    this.host.resetBall()

    // Sync-resume AudioContexts while the Start gesture is still trusted (#300).
    // Heavy sample decode continues in the background afterward.
    this.unlockAudioSync()
    this.requestMobileFullscreen()

    // Fire audio init in background — never block game start on it.
    // AudioContext.resume() can hang in headless/automated contexts
    // where the browser doesn't recognise the click as a trusted gesture.
    void this.initAudioInBackground()

    // Leaderboard context is set by the caller (Game)
    this.host.setGameState(GameState.PLAYING)
    if (!isReplaying && !party) this.host.ghostRace?.begin?.()

    // Campaign rides on the vanilla table: the stage builds once the table is live.
    if (runStart.campaign && !isReplaying) {
      this.host.enterCampaignStage()
    }
  }

  /**
   * Resume the single AudioEngine context without awaiting — must run on the Start gesture.
   */
  private unlockAudioSync(): void {
    try {
      peekAudioEngine()?.resumeSync()
    } catch {
      // ignore
    }
  }

  /** Best-effort fullscreen on mobile; silent no-op when unsupported (e.g. iOS Safari). */
  private requestMobileFullscreen(): void {
    if (typeof document === 'undefined' || typeof navigator === 'undefined') return
    if (!isMobileDevice()) return
    if (!document.fullscreenEnabled) return
    if (document.fullscreenElement) return
    const el = document.documentElement
    if (typeof el.requestFullscreen !== 'function') return
    void el.requestFullscreen().catch(() => {
      // iOS / permission denial — ignore
    })
  }

  private async initAudioInBackground(): Promise<void> {
    try {
      await Promise.race([
        this.host.soundSystem.init(),
        new Promise<void>((_, reject) =>
          this.host.timers.setTimeout(() => reject(new Error('Audio init timeout')), 5000)
        ),
      ])
      const savedSettings = SettingsManager.load()
      this.host.soundSystem.setAudioSource(savedSettings.audioSource)
      this.host.soundSystem.setMasterVolume(savedSettings.masterVolume)
      this.host.soundSystem.setMusicVolume(savedSettings.musicVolume)
      this.host.soundSystem.setSfxVolume(savedSettings.sfxVolume)
      if (savedSettings.muted !== this.host.soundSystem.getVolumeSettings().muted) {
        this.host.soundSystem.toggleMute()
      }
      // Resume may need a user gesture; if it fails we still have synth sounds ready
      try {
        await this.host.soundSystem.resume()
      } catch (resumeErr) {
        console.warn('[GameLifecycle] Audio resume failed (needs user gesture):', resumeErr)
      }
      if (this.host.soundSystem.getAudioSource() === 'samples') {
        await this.host.soundSystem.waitForSampleBank()
      }
      void this.host.soundSystem.playMusicStem('attract')
    } catch (err) {
      console.warn('[GameLifecycle] Audio init failed or timed out, continuing without sound:', err)
    }
  }

  togglePause(): void {
    const { stateManager } = this.host
    stateManager.togglePause()
    this.setGameState(stateManager.getState())
  }

  private buildPauseMenuSettings(): {
    masterVolume: number
    shakeEnabled: boolean
    scanlinesEnabled: boolean
    qualityPreset: QualityPreset
    reducedMotion: boolean
    photosensitiveMode: boolean
    hapticsEnabled: boolean
  } {
    const settings = SettingsManager.load()
    return {
      masterVolume: settings.masterVolume,
      shakeEnabled: settings.shakeIntensity > 0.001,
      scanlinesEnabled: settings.scanlineEnabled,
      qualityPreset: settings.qualityPreset,
      reducedMotion: settings.reducedMotion,
      photosensitiveMode: settings.photosensitiveMode,
      hapticsEnabled: settings.hapticsEnabled,
    }
  }

  private applyPauseSettings(next: {
    masterVolume: number
    shakeEnabled: boolean
    scanlinesEnabled: boolean
    qualityPreset: QualityPreset
    reducedMotion: boolean
    photosensitiveMode: boolean
    hapticsEnabled: boolean
  }): void {
    const current = SettingsManager.load()
    const updated: GameSettings = {
      ...current,
      masterVolume: Math.max(0, Math.min(1, next.masterVolume)),
      shakeIntensity: next.shakeEnabled ? Math.max(0.01, current.shakeIntensity || 0.08) : 0,
      scanlineEnabled: next.scanlinesEnabled,
      qualityPreset: next.qualityPreset,
      reducedMotion: next.reducedMotion,
      photosensitiveMode: next.photosensitiveMode,
      hapticsEnabled: next.hapticsEnabled,
    }

    SettingsManager.save(updated)
    SettingsManager.applyToConfig(updated)

    this.host.accessibility = detectAccessibility({
      reducedMotion: updated.reducedMotion,
      photosensitiveMode: updated.photosensitiveMode,
    })

    this.host.effects?.registerAccessibility(this.host.accessibility)
    this.host.display?.setAccessibility(this.host.accessibility)
    this.host.adventureMode?.setAccessibilityConfig(this.host.accessibility)
    this.host.display?.setPlayerScanlineEnabled(updated.scanlineEnabled)
    this.host.mapManager?.getLCDTableState().setPhotosensitiveMode(updated.photosensitiveMode)

    const hapticsOn =
      updated.hapticsEnabled &&
      !updated.reducedMotion &&
      this.host.accessibility.hapticsEnabled
    this.host.hapticManager?.setConfig({
      enabled: hapticsOn,
      intensity: this.host.accessibility.hapticIntensity,
    })

    this.host.soundSystem.setMasterVolume(updated.masterVolume)
    this.host.soundSystem.setMusicVolume(updated.musicVolume)
    this.host.soundSystem.setSfxVolume(updated.sfxVolume)
    if (updated.muted !== this.host.soundSystem.getVolumeSettings().muted) {
      this.host.soundSystem.toggleMute()
    }

    if (this.host.scene) {
      this.host.scene.fogMode = updated.reducedMotion ? Scene.FOGMODE_NONE : Scene.FOGMODE_EXP2
    }

    this.host.renderer?.syncAccessibility()
    this.host.renderer?.setQualityPreset(updated.qualityPreset)
  }

  resetBall(): void {
    this.host.ballManager?.resetBall()
    // applyEquippedRewards is called by Game wrapper
    this.host.updateHUD()
  }

  triggerJackpot(): void {
    if (!this.host.stateManager.isPlaying()) return
    console.log('JACKPOT TRIGGERED!')

    this.host.effects?.startJackpotSequence()
    this.host.effects?.setAtmosphereState('JACKPOT')
    this.host.eventBus.emit('jackpot:start')
    this.host.eventBus.emit('display:set', DisplayState.JACKPOT)
    this.host.soundSystem.triggerJackpotAudio()
    // Make bumpers visually explode with energy for the whole sequence
    this.host.gameObjects?.setBumperState('JACKPOT')

    if (!this.host.accessibility.reducedMotion) {
      const mapColor = TABLE_MAPS[this.host.mapManager?.getCurrentMap() || 'neon-helix']?.baseColor || '#ff00ff'
      this.host.effects?.triggerCabinetShake('jackpot', mapColor)
    }

    const scoreMultiplier = this.host.ballManager?.getChainStats().scoreMultiplier ?? 1
    const awardedJackpot = Math.round(GAME_TUNING.scoring.jackpotBonus * scoreMultiplier)
    this.host.score += awardedJackpot
    this.scoringBreakdown.recordScore(awardedJackpot, 'jackpot')
    if (scoreMultiplier > 1) {
      this.host.eventBus.emit('score:multiplier', {
        basePoints: GAME_TUNING.scoring.jackpotBonus,
        awardedPoints: awardedJackpot,
        multiplier: scoreMultiplier,
        source: 'jackpot',
      })
    }
    this.host.updateHUD()
    const pos = this.host.getBallPosition(scratchBallPos)
    if (pos) this.host.effects?.spawnFloatingNumber(awardedJackpot, pos)
  }
}
