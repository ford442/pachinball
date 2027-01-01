import { Color3 } from '@babylonjs/core/Maths/math.color'
import { Scene } from '@babylonjs/core/scene'
import type { Engine } from '@babylonjs/core/Engines/engine'
import type { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine'

import { GameState, PhysicsSystem, BallAnimator, SettingsManager, SURFACES, color, detectAccessibility, HapticManager, getSoundSystem } from './game-elements'
import { MagSpinFeeder, NanoLoomFeeder, PrismCoreFeeder, GaussCannonFeeder, QuantumTunnelFeeder } from './objects/feeders'
import { GameStateManager } from './game/game-state'
import { EventBus } from './core/event-bus'
import { GameInputManager } from './game/game-input'
import { GameUIManager } from './game/game-ui'
import { GameConfig, GAME_TUNING } from './config'


import { GameRenderer, type RendererHost } from './game/game-renderer'
import { GameCabinetBuilder, type CabinetBuilderHost } from './game/game-cabinet-builder'
import { GameSceneBuilder, type SceneBuilderHost } from './game/game-scene-builder'
import { GamePhysicsController } from './game/physics/physics-controller'
import { SimDisplayState } from './game/sim-display-state'
import { emissive, PALETTE } from './game-elements/visual-language'
import type { PhysicsHost } from './game/physics/types'
import { GameInputActions, type InputActionsHost } from './game/game-input-actions'
import { GameScenario, type ScenarioHost } from './game/game-scenario'
import { GameSlotAdventure, type SlotAdventureHost } from './game/game-slot-adventure'
import { GameSettingsUI, type SettingsUIHost } from './game/game-settings-ui'
import { isPhysicsTuningEnabled } from './game-elements/physics-tuning'
import type { DebugHost } from './game/game-debug'
import { GameLifecycle, type LifecycleHost } from './game/game-lifecycle'
import { GameSystemsInitializer } from './game/game-systems-init'
import { disposeGame } from './game/game-disposer'
import { GameHUD, type HUDHost } from './game/game-hud'
import { GameMapCabinet, type MapCabinetHost } from './game/game-map-cabinet'
import type { DebugStageKey } from './game/checkpoint-debug'
import { GameDelegates } from './game/game-delegates'
import { getChallengeSystem } from './replay/challenge-system'
import { installSimClock } from './core/sim-clock'
import { FrameScheduler, type FrameFault } from './core/frame-scheduler'
import type { SimFaultReport } from './core/fault-window'
import { SimFaultPolicy } from './game/sim-fault-policy'
import { runBallReset, runDevCheat, runMidRunSwitch } from './game/run-assists'
import { bootError, bootWarn } from './boot-log'
import { engineDrawCallCount } from './engine/create-engine'
import type { MachineDescriptor } from './schemas/machine'
import { MachineMenu } from './machine/machine-menu'
import { ControlsMenu } from './controls/controls-menu'
import { PartyMenu, type PartyContext } from './party/party-menu'
import { runPlayfieldOf } from './table/playfield'
import { resolveGameScreens } from './game/game-screens'
import { profileStore } from './profile/profile-store'

export interface GameOptions {
  /** The machine to build (resolved by `src/machine/machine-loader.ts`); null or absent for the vanilla table. */
  machine?: MachineDescriptor | null
}

export class Game
  extends GameDelegates
  implements
    RendererHost,
    CabinetBuilderHost,
    SceneBuilderHost,
    InputActionsHost,
    ScenarioHost,
    SlotAdventureHost,
    SettingsUIHost,
    DebugHost,
    LifecycleHost,
    HUDHost,
    MapCabinetHost,
    PhysicsHost
{
  private disposed = false
  /**
   * The one owner of `engine.runRenderLoop` (#488 §4). Its loop calls `renderFrame()` (looked up per
   * frame, so a harness may wrap it), which runs the phases; disposed with the Game's signal.
   */
  readonly frameScheduler: FrameScheduler
  /** The start screen's machine row and picker, and this machine's best-score key (#658). */
  readonly machineMenu: MachineMenu
  /** The controls screen's buttons, the key hints and gamepad menu navigation (#659). */
  readonly controlsMenu: ControlsMenu
  /** Local party matches: pass the device around (`src/party/`). */
  readonly party: PartyMenu

  constructor(engine: Engine | WebGPUEngine, physics: PhysicsSystem = new PhysicsSystem(), options: GameOptions = {}) {
    super(engine)
    this.physics = physics
    this.machine = options.machine ?? null
    this.frameScheduler = new FrameScheduler(engine, {
      signal: this.signal,
      frame: () => this.renderFrame(),
      onFault: (fault) => this.onFrameFault(fault),
    })
    this.machineMenu = new MachineMenu({
      signal: this.signal,
      frames: this.frameScheduler,
      machine: this.machine,
      location: window.location,
      onError: (message) => this.uiManager?.showMessage(message, 3000),
    })
    this.controlsMenu = new ControlsMenu({
      signal: this.signal,
      frames: this.frameScheduler,
      isPaused: () => this.stateManager?.isPaused() ?? false,
      isPlaying: () => this.stateManager?.isPlaying() ?? false,
      isOtherDialogOpen: () => this.machineMenu.isOpen(),
      onError: (message) => this.uiManager?.showMessage(message, 3000),
    })
    this.party = new PartyMenu(this.partyContext())
  }

  private partyContext(): PartyContext {
    return {
      signal: this.signal,
      frames: this.frameScheduler,
      machine: this.machine,
      isCampaignSelected: () => this.campaignStartSelected,
      isReplaying: () => this.replayRunner.isPlaying(),
      isPlaying: () => this.stateManager?.isPlaying() ?? false,
      score: () => this.score,
      startGame: async () => { await this.lifecycle?.startGame() },
      returnToMenu: () => {
        // Left from the pause menu: resume first, so the audio context runs again.
        if (this.stateManager.isPaused()) this.lifecycle?.togglePause()
        this.setGameState(GameState.MENU)
      },
      stopRecording: (score) => this.replayRecorder.stop(score) ?? this.replayRecorder.getLastPayload(),
      prepareSharedStart: (start) => this.physicsController?.prepareSharedStart(start),
      stopGhost: () => this.ghostRace?.stop(),
      announce: (text) => this.display?.setCallout(text),
      showBackbox: () => this.cameraController?.setMachineView(true),
      burst: (rarity, durationMs) => this.cabinetLighting?.triggerRewardBurst(rarity, durationMs),
      prefersCalm: () => this.accessibility.reducedMotion || this.accessibility.photosensitiveMode === true,
      onError: (message) => this.uiManager?.showMessage(message, 3000),
    }
  }

  /** What a physics / sim fault does to the run (#503 A3). */
  private readonly simFaultPolicy = new SimFaultPolicy({
    replayRunner: this.replayRunner,
    isRunLive: () => this.stateManager?.isPlaying() ?? false,
    frame: () => this.frameScheduler.getFrameCount(),
    onUnranked: (reason, ended) => this.eventBus?.emit('run:unranked', { reason, ended }),
    endRun: (reason) => {
      if (this.signal.aborted) return
      bootError(`[Game] ending the run: repeated sim faults (${reason})`)
      this.setGameState(GameState.GAME_OVER)
    },
    defer: (fn) => queueMicrotask(fn),
  })

  /**
   * A frame system threw (#503 A3). Presentation systems are quarantined by the scheduler (and
   * announced as `'system:quarantined'`); a physics / sim fault goes to `onSimFault`.
   */
  private onFrameFault(fault: FrameFault): void {
    bootError(
      `[Game] frame system ${fault.phase}/${fault.name} threw${fault.quarantined ? ' — quarantined' : ''}:`,
      fault.error,
    )
    if (fault.quarantined) {
      this.eventBus?.emit('system:quarantined', { phase: fault.phase, name: fault.name, message: fault.message })
    }
    if (fault.sim) this.onSimFault({ phase: fault.phase === 'physics' ? 'physics' : 'sim', name: fault.name, message: fault.message })
  }

  /**
   * A physics / sim fault: a frame system in those phases, or a contact handler inside the step
   * (`PhysicsHost.onSimFault`). See `SimFaultPolicy`.
   */
  readonly onSimFault = (fault: SimFaultReport): void => {
    this.simFaultPolicy.report(fault)
  }

  /** This run is submitted with `ranked: false` (`HUDHost`): a sim fault, or a key no replay records. */
  get runUnranked(): boolean {
    return this.simFaultPolicy.isUnranked()
  }

  get runUnrankedNotice(): string | null {
    return this.simFaultPolicy.getNotice()
  }

  disqualifyRun(notice: string): void {
    if (this.simFaultPolicy.disqualify(notice)) this.uiManager?.showMessage(notice, 3000)
  }

  /** `[` / `]` in the holo-deck: any track, locked or not. */
  private cycleTrackCheat(direction: 1 | -1): void {
    if (!this.adventureMode?.isActive()) return
    runDevCheat(this, () => this.slotAdventure?.cycleAdventureTrack(direction))
  }

  /** A new run starts ranked with a clean fault window (`LifecycleHost.startGame`). */
  resetRunFaults(): void {
    this.simFaultPolicy.reset()
  }

  /** Distance fog is a motion cue; reduced-motion players get none. */
  private applyFogPreference(scene: Scene, reducedMotion: boolean): void {
    if (reducedMotion) {
      scene.fogMode = Scene.FOGMODE_NONE
      return
    }
    scene.fogMode = Scene.FOGMODE_EXP2
    scene.fogColor = Color3.FromHexString('#050510')
    scene.fogDensity = GameConfig.visuals.fogDensity
  }

  async init(): Promise<void> {
    if ('initAsync' in this.engine) {
      await this.engine.initAsync()
    }

    const scene = new Scene(this.engine)
    this.scene = scene
    scene.clearColor = color(SURFACES.VOID).toColor4(1)

    this.applyFogPreference(scene, this.accessibility?.reducedMotion ?? false)

    await this.runCheckpointStage('settings_ui', async () => {
      this.screens = resolveGameScreens(document)
      this.uiManager = new GameUIManager(scene, this.signal)

      const { signal } = this
      document.getElementById('start-btn')?.addEventListener('click', () => { void this.lifecycle?.startGame() }, { signal })
      document.getElementById('restart-btn')?.addEventListener('click', () => { void this.lifecycle?.startGame() }, { signal })
      document.getElementById('campaign-map-btn')?.addEventListener('click', () => { void this.toggleCampaignMap() }, { signal })
      this.uiManager?.setStartButtonEnabled(false)
      // Challenges v2 (#444): a `?challenge=<id>` link loads before the first game.
      const challengeV2 = () => import('./replay/challenge-v2')
      if (getChallengeSystem().getActiveChallenge()?.id) {
        getChallengeSystem().setResolving(challengeV2().then((m) => m.resolveLinkedChallenge(this)))
      }
      this.lazySingletonResets.push(() => {
        this.ghostRace?.dispose()
        this.ghostRace = null
      })
      const { bindDailyCascadeUI } = await import('./game/daily-cascade-ui')
      bindDailyCascadeUI({
        signal,
        getCampaignStageName: () =>
          this.adventureTrackProgression?.getCurrentTrackInfo()?.name ?? 'Neon Helix',
        onWeekly: () => void challengeV2().then((m) => m.playWeekly(this)),
        isCampaignSelected: () => this.campaignStartSelected,
        setCampaignSelected: (selected) => { this.campaignStartSelected = selected },
        fixedTable: runPlayfieldOf(this.machine?.playfield) ? this.machine?.name : undefined,
      })

      this.machineMenu.bind()
      this.controlsMenu.bind()
      this.party.bind()
      this.bestScore = profileStore.getBest(this.machineMenu.bestKey)

      const settings = SettingsManager.load()
      this.debugHUDEnabledInSettings = settings.enableDebugHUD
      this.physicsTuningEnabledInSettings = settings.enablePhysicsTuning
      this.scanlineEnabled = settings.scanlineEnabled
      SettingsManager.applyToConfig(settings)
      this.accessibility = detectAccessibility({
        reducedMotion: settings.reducedMotion,
        photosensitiveMode: settings.photosensitiveMode,
      })
      console.log('[Accessibility] Settings loaded:', settings, 'Accessibility:', this.accessibility)
      // The constructor set fog from the pre-settings default; honour the
      // saved reduced-motion preference (either way) now that it is known.
      if (this.scene) {
        this.applyFogPreference(this.scene, this.accessibility.reducedMotion)
      }

      this.hapticManager = new HapticManager({
        enabled: settings.hapticsEnabled && this.accessibility.hapticsEnabled,
        intensity: this.accessibility.hapticIntensity,
      })
    })

    await this.runCheckpointStage('render_bootstrap', () => {
      this.renderer = new GameRenderer(this)
      this.renderer.setupCamera()
      this.renderer.setupLighting()
      this.renderer.setupPostProcessing()
      this.renderer.createRoomEnvironment()
      this.renderer.setupResizeObserver()
      this.renderer.setupGraphicsQuality(this.frameScheduler, () =>
        this.uiManager?.showMessage('Graphics reduced for performance', 3000),
      )
    })

    await this.runCheckpointStage('core_helpers', () => {
      this.cabinetBuilder = new GameCabinetBuilder(this)
      this.sceneBuilder = new GameSceneBuilder(this)
      this.inputActions = new GameInputActions(this)
      this.scenarioManager = new GameScenario(this)
      this.slotAdventure = new GameSlotAdventure(this)
      this.settingsUI = new GameSettingsUI(this)
      if (isPhysicsTuningEnabled(this.physicsTuningEnabledInSettings)) {
        void this.ensurePhysicsTuningPanel().then((panel) => panel?.show())
      }
      this.lifecycle = new GameLifecycle(this)
      this.hud = new GameHUD(this)
      this.mapCabinet = new GameMapCabinet(this)
      this.updateHUD()

      this.settingsUI.setupSettingsUI()
      this.updateDeveloperSettingsVisibility()
    })

    await this.runCheckpointStage('state_setup', async () => {
      this.soundSystem = getSoundSystem()
      this.settingsUI?.setupMapSelector()

      this.eventBus = new EventBus()
      // The backbox state gameplay gates on, owned by the sim (#528); the DisplaySystem follows the same events.
      this.displayState = new SimDisplayState(this.eventBus)
      this.soundSystem.bindEventBus(this.eventBus)
      this.stateManager = new GameStateManager({
        onStateChange: (oldState, newState) => {
          console.log(`[Game] State changed: ${GameState[oldState]} -> ${GameState[newState]}`)
        },
      })
      this.stateManager.setEventBus(this.eventBus)
      this.physicsController = new GamePhysicsController(this)
      // Ball-save, combo / streak windows, gold swarms and plunger charge read
      // the controller's gameplay clock, not wall time (#441).
      installSimClock(this.physicsController.simClock)
    })

    await this.runCheckpointStage('physics', () => this.physics.init())
    this.systemsInitializer = new GameSystemsInitializer(this)
    await this.systemsInitializer.initAll()

    this.ballAnimator = new BallAnimator(scene)
    this.ballAnimator.setMeshResolver((body) => this.ballManager?.presentation?.meshForBody(body) ?? null)

    await this.runCheckpointStage('input_runtime', () => {
      // Provide scene reference so the per-frame plunger animation can find meshes by name
      // The rod's charge glow is presentation: the cyan emissive at the given intensity.
      this.inputActions?.setScene(scene, (mat, level) => mat.emissiveColor?.copyFrom(emissive(PALETTE.CYAN, level)))
      // Keys and buttons that change the table or the run: off while a party match is on.
      const solo = <A extends unknown[]>(run: (...args: A) => void) => (...args: A): void => {
        if (!this.party.isActive()) run(...args)
      }
      this.inputManager = new GameInputManager(scene, this.physics, {
        onFlipperLeft: (pressed) => this.inputActions?.handleFlipperLeft(pressed),
        onFlipperRight: (pressed) => this.inputActions?.handleFlipperRight(pressed),
        onPlunger: () => {
          const didLaunch = this.inputActions?.handlePlunger()
          if (didLaunch) {
            this.eventBus?.emit('ball:launched')
            this.ballManager?.startBallSaveGraceWindow()
          }
        },
        onPlungerChargeStart: () => this.inputActions?.startPlungerCharge(),
        onPlungerChargeRelease: (chargeLevel) => this.inputActions?.releasePlungerCharge(chargeLevel),
        onPlungerChargeUpdate: (chargeLevel) => {
          this.inputActions?.updatePlungerCharge(chargeLevel)
          this.inputActions?.updatePlungerVisual(scene, chargeLevel)
        },
        onNudge: (direction) => this.physicsController?.applyNudge(direction),
        onPause: () => this.lifecycle?.togglePause(),
        onReset: solo(() => runBallReset(this, () => this.resetBall())),
        onStart: () => { if (!this.machineMenu.isOpen()) void this.lifecycle?.startGame() },
        onMachines: solo(() => { if (!this.machineMenu.isOpen()) void this.machineMenu.open() }),
        isSuspended: () => this.controlsMenu.isBlocking() || this.party.isOpen(),
        onAdventureToggle: solo(() => runMidRunSwitch(this, () => this.toggleAdventure())),
        onTrackNext: () => this.cycleTrackCheat(1),
        onTrackPrev: () => this.cycleTrackCheat(-1),
        onJackpotTrigger: solo(() => runDevCheat(this, () => this.lifecycle?.triggerJackpot())),
        onDebugHUD: () => {
          if (!this.isDebugHUDKeyboardEnabled()) return
          this.debugHUD?.toggle()
        },
        onForceSlotSpin: solo(() => runDevCheat(this, () => this.slotAdventure?.forceSlotSpin())),
        onMapSwitch: solo((index: number) => {
          const mapId = this.mapManager?.getMapSystem().getMapIds()[index]
          if (mapId !== undefined) {
            this.mapManager?.switchTableMap(mapId)
          }
        }),
        onMapCycle: solo(() => this.mapManager?.cycleTableMap()),
        onCabinetCycle: solo(() => { void this.cabinetManager?.cycleCabinetPreset() }),
        onCameraToggle: () => { this.isCameraFollowMode = !this.isCameraFollowMode },
        onLevelSelectToggle: () => { void this.toggleCampaignMap() },
        onLeaderboardToggle: solo(() => {
          void this.overlays.ensure().then(() => {
            if (!this.signal.aborted) this.overlays.leaderboard.toggle()
          })
        }),
        onDynamicModeToggle: solo(() => this.scenarioManager?.toggleDynamicMode()),
        onScenarioCycle: solo(() => this.scenarioManager?.cycleScenario()),
        onPerfMonitorToggle: () => this.togglePerformanceMonitor(),
        onFreeMapTestToggle: () => { void this.toggleFreeMapTestMode() },
        getState: () => this.stateManager.getState(),
        getTiltActive: () => this.tiltActive,
        getAdventureActive: () => this.adventureMode?.isActive() ?? false,
      })

      this.inputManager.configurePlungerCharge({
        maxChargeTime: GameConfig.plunger.maxChargeTime,
        minImpulse: GameConfig.plunger.minImpulse,
        maxImpulse: GameConfig.plunger.maxImpulse,
      })

      this.inputManager.setupGamepad({
        deadZone: 0.15,
        vibrationEnabled: !this.accessibility.reducedMotion,
      }, this.signal)

      const touchLeftBtn = document.getElementById('touch-left')
      const touchRightBtn = document.getElementById('touch-right')
      const touchPlungerBtn = document.getElementById('touch-plunger')
      const touchNudgeBtn = document.getElementById('touch-nudge')
      this.inputManager.setupTouchControls(touchLeftBtn, touchRightBtn, touchPlungerBtn, touchNudgeBtn, this.signal)

      const urlParams = new URLSearchParams(window.location.search)
      const replayParam = urlParams.get('replay')
      if (replayParam) {
        void this.startSpectateReplay(replayParam)
      }
      // Live spectate (#444 Slice E): the opt-in broadcast, Watch live and `?live=<id>`.
      void import('./game/live-ui').then((m) => { this.liveUI = m.startLiveUI(this) })

      this.registerFrameSystems(scene)
      this.frameScheduler.start()

      this.showDebugUI = new URLSearchParams(window.location.search).has('debug')
      if (this.showDebugUI) {
        this.inputManager?.enableLatencyTracking(true)
        this.settingsUI?.setupLatencyOverlay()
      }
    })

    this.ready = true

    await this.systemsInitializer.postInitManagers()

    this.lifecycle?.setGameState(GameState.MENU)
  }

  /** One frame: every scheduler phase in order (the scheduler's render loop calls this). */
  renderFrame(): void {
    this.frameScheduler.tick()
  }

  /**
   * The frame, as scheduler systems (#488 §4): input → physics → sim → visuals → render → hud.
   * Everything a frame draws is computed before `scene.render()` in that frame — cabinet lighting
   * and spinners used to update after it, one frame late.
   * Gates, traps, launchers, feeders, captures, stuck balls, combo / tilt windows and adventure
   * clocks run inside the fixed step (`stepFixed`, which the replay verifier drives), not here.
   */
  private registerFrameSystems(scene: Scene): void {
    const s = this.frameScheduler
    const { signal } = this
    s.register({
      phase: 'input',
      name: 'latency-display',
      update: () => this.settingsUI?.updateLatencyDisplay(this.inputManager || undefined),
    }, { signal })
    s.register({
      phase: 'physics',
      name: 'fixed-step',
      update: () => {
        this.performanceMonitor.frameStart()
        this.performanceMonitor.physicsStart()
        this.physicsController?.stepFixed(this.inputManager, this.inputActions, this.replayRunner, this.replayRecorder)
        this.performanceMonitor.physicsEnd()
        this.settingsUI?.updatePhysicsDebugRenderer()
      },
    }, { signal })
    s.register({ phase: 'sim', name: 'table', update: () => this.physicsController?.updateSim() }, { signal })
    s.register({ phase: 'sim', name: 'adventure', update: (dt) => this.updateAdventure(dt) }, { signal })
    s.register({ phase: 'visuals', name: 'table-visuals', update: () => this.physicsController?.updateVisuals() }, { signal })
    s.register({ phase: 'visuals', name: 'cabinet', update: (dt) => this.updateCabinetVisuals(dt) }, { signal })
    s.register({ phase: 'render', name: 'scene', update: () => scene.render() }, { signal })
    s.register({ phase: 'hud', name: 'hud', update: (dt) => this.updateFrameHUD(dt) }, { signal })
  }

  /** `PhysicsHost.stepAdventureProgression`: goal and time-limit clocks, once per fixed step. */
  stepAdventureProgression(dt: number): void {
    this.adventureGoalTracker?.update(dt)
    this.adventureProgressionSupervisor?.update(dt, this.score)
    if (this.adventureMode?.isActive() && this.adventureGoalTracker && this.adventureProgressionSupervisor) {
      this.adventureGoalTracker.syncTrackScore(
        this.adventureProgressionSupervisor.getScoreDelta(this.score),
      )
      this.updateHUD()
    }
  }

  private updateAdventure(dt: number): void {
    this.adventureCinematicSystem?.update(dt)
    this.adventureCinematicTriggers?.update()
    this.adventureUIStateManager?.updateAnimations(dt)
  }

  private updateCabinetVisuals(dt: number): void {
    this.cabinetLighting?.update(dt)
    for (const visual of this.spinnerVisuals) {
      this.spinnerBuilder?.updateSpinner(visual, dt)
    }
  }

  private updateFrameHUD(dt: number): void {
    if (this.adventureProgressionSupervisor && this.adventureProgressionSupervisor.getTimeRemaining() > 0) {
      const trackInfo = this.adventureTrackProgression?.getCurrentTrackInfo()
      if (trackInfo) {
        this.uiManager?.updateCountdownTimer(
          this.adventureProgressionSupervisor.getTimeRemaining(),
          trackInfo.timeLimitSeconds,
        )
      }
    }

    this.performanceMonitor.updateEngineMetrics(
      engineDrawCallCount(this.engine),
      this.physics.getActiveBodyCount(),
    )
    this.performanceMonitor.setParticleCount(this.effects?.getActiveParticleCount() ?? 0)
    this.performanceMonitor.setGoldBallCount(this.ballManager?.getGoldBallCount() ?? 0)
    this.performanceMonitor.frameEnd()

    if (this.debugHUD?.isHUDVisible()) {
      const snapshot = this.debugHelper?.buildDebugSnapshot(dt, this.lives)
      if (snapshot) this.debugHUD.update(snapshot)
      this.debugHUD.updatePanel('EventBus', this.eventBusLog.getPanelData())
      const framePanel = this.debugHelper?.buildFramePanel()
      if (framePanel) this.debugHUD.updatePanel('Frame', framePanel)
    }
  }

  public async runCheckpointStage(
    stage: DebugStageKey,
    init: () => void | Promise<void>,
    optional = false,
  ): Promise<boolean> {
    if (!this.checkpointDebug.isStageEnabled(stage)) {
      this.checkpointDebug.markStageSkipped(stage)
      return false
    }
    try {
      await this.checkpointDebug.runStage(stage, init)
      return true
    } catch (error) {
      if (optional) {
        // Swallowed on purpose, so it must reach the prod console (console.* is stripped there).
        bootWarn(`Optional stage ${stage} failed`, error)
        return false
      }
      throw error
    }
  }

  public scheduleCosmeticSceneBuild(): void {
    if (!this.checkpointDebug.isStageEnabled('scene_cosmetic')) {
      this.checkpointDebug.markStageSkipped('scene_cosmetic')
      return
    }
    if (this.cosmeticSceneBuilt) {
      return
    }
    const buildCosmetic = () => {
      if (this.cosmeticSceneBuilt || this.disposed) return
      void this.runCheckpointStage('scene_cosmetic', () => {
        this.sceneBuilder?.buildCosmeticScene()
        this.cosmeticSceneBuilt = true
      }, true)
    }
    if ('requestIdleCallback' in window) {
      requestIdleCallback(buildCosmetic, { timeout: GAME_TUNING.timing.idleCallbackTimeoutMs })
    } else {
      this.timers.setTimeout(buildCosmetic, GAME_TUNING.timing.cosmeticFallbackDelayMs)
    }
  }

  public setupFeederEventHandlers(): void {
    if (!this.effects || !this.ballManager || !this.scene) return
    this.magSpinFeeder = new MagSpinFeeder(this.scene, this.physics.getWorld(), this.physics.getPhysicsApi(), GameConfig.magSpin)
    this.nanoLoomFeeder = new NanoLoomFeeder(this.scene, this.physics.getWorld(), this.physics.getPhysicsApi(), GameConfig.nanoLoom)
    this.prismCoreFeeder = new PrismCoreFeeder(this.scene, this.physics.getWorld(), this.physics.getPhysicsApi(), GameConfig.prismCore)
    void this.magSpinFeeder.loadInsertGltf(this.qualityTier)
    void this.nanoLoomFeeder.loadInsertGltf(this.qualityTier)
    void this.prismCoreFeeder.loadInsertGltf(this.qualityTier)
    this.gaussCannon = new GaussCannonFeeder(this.scene, this.physics.getWorld(), this.physics.getPhysicsApi(), GameConfig.gaussCannon)
    this.quantumTunnel = new QuantumTunnelFeeder(this.scene, this.physics.getWorld(), this.physics.getPhysicsApi(), GameConfig.quantumTunnel)
    this.quantumTunnel.setPoseSnapRequester((body) => this.physicsController?.requestPoseSnap(body))
  }

  /** Wire feeder callbacks after AdventureManager is ready (postInitManagers). */
  public wireFeederEventHandlers(): void {
    this.adventureManager?.setFeeders({
      ...(this.magSpinFeeder ? { magSpin: this.magSpinFeeder } : {}),
      ...(this.nanoLoomFeeder ? { nanoLoom: this.nanoLoomFeeder } : {}),
      ...(this.prismCoreFeeder ? { prismCore: this.prismCoreFeeder } : {}),
      ...(this.gaussCannon ? { gaussCannon: this.gaussCannon } : {}),
      ...(this.quantumTunnel ? { quantumTunnel: this.quantumTunnel } : {}),
    })
    this.adventureManager?.updateSystems({
      effects: this.effects,
      display: this.display,
      displayState: this.displayState,
      ballManager: this.ballManager,
      soundSystem: this.soundSystem,
    })
    this.adventureManager?.setupFeederEventHandlers()
  }

  /** Stops only this Game's loop: the engine is shared, so never `engine.stopRenderLoop()` bare. */
  pauseRendering(): void {
    this.frameScheduler.pause()
  }

  /** Restarts this Game's own loop; a disposed Game (and its scheduler) stays stopped. */
  resumeRendering(): void {
    if (this.disposed) return
    this.frameScheduler.resume()
  }

  dispose(): void {
    // Idempotent: a second call (HMR, tests, a retry after a failed init) is a no-op.
    if (this.disposed) return
    this.disposed = true
    // The engine outlives the Game; leave its loop running and a second Game would
    // render alongside this dead one. (The signal disposes it too; this is explicit and first.)
    this.frameScheduler.dispose()
    disposeGame(this)
    installSimClock(null)
  }
}
