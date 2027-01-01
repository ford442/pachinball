import type { PhysicsBody } from '../../core/physics-api'

import type { BumperRef } from '../../game-elements/types'
import type { Vec3Like } from '../../core/vec3-scalar'
import { ComboSystem, type ComboHitType } from '../../game-elements/combo-system'
import { getScoringBreakdownManager } from '../../game-elements/scoring-breakdown'
import { ComboMultiplierSystem } from '../../game-elements/combo-multiplier-system'
import { BonusTallySystem } from '../../game-elements/bonus-tally-system'
import { GoldBallStreakSystem } from '../../game-elements/gold-ball-streak-system'
import { BallType, GAME_TUNING, GameConfig } from '../../config'
import { DisplayState } from '../../display/display-types'
import { TABLE_MAPS } from '../../config/table-maps'
import { PALETTE } from '../../game-elements/visual-palette'
import type { PhysicsHost } from './types'
import { getFeverScoreMultiplier, applyFeverGoldMultiplier } from './scoring-multipliers'
import { FIXED_TIMESTEP, simClockMs, simClockSeconds } from '../../core/sim-clock'
import { createTimerScope } from '../../core/timers'
import type { RulesEventName } from '../../schemas/rules-program'
import {
  RulesEngine,
  VANILLA_RULES_HASH,
  vanillaRunRules,
  type RulesDisplayState,
  type RulesEmit,
  type RulesEventContext,
  type RulesSink,
  type RunRules,
} from '../../rules'

const RULES_DISPLAY: Record<RulesDisplayState, DisplayState> = {
  idle: DisplayState.IDLE,
  reach: DisplayState.REACH,
  fever: DisplayState.FEVER,
  jackpot: DisplayState.JACKPOT,
}

/**
 * ScoringBridge — owns combo/fever/tally/streak state, score awards, and the
 * ball-loss scoring path. Wired into GamePhysicsController so the collision
 * dispatchers can call scoring hooks without owning scoring state.
 *
 * This is the single owner of both combo mechanics; nothing outside this class
 * reads `comboSystem`/`comboMultiplierSystem` directly. They track different
 * things and are intentionally not merged (different windows/thresholds — see
 * `GAME_TUNING.combo` vs `GAME_TUNING.feedback`):
 *  - `comboSystem` (ComboSystem) — distinct-obstacle-type chain tracker. Its
 *    `comboCount` is the number the FEVER threshold (`GAME_TUNING.combo.feverThreshold`)
 *    reads, and it emits `combo:started` / `combo:extended` / `combo:chain` / `combo:broken`.
 *  - `comboMultiplierSystem` (ComboMultiplierSystem) — rolling-window score
 *    multiplier. `host.comboMultiplier` (read by the HUD and debug HUD) always
 *    comes from here; it emits `combo:multiplier:changed`.
 *
 * What an event is *worth* is the run's rules program (#556): the collision
 * handlers, the drain and the combo clock raise events into `RulesEngine`
 * (`dispatchRules`), and the program's actions come back through the sink below
 * — points via `awardScore`, combo hits, multiball, ball save, kickback, the
 * backbox state and EventBus events; presentation cues go out as `rules:cue`.
 * The combo / chain trackers, the gold-ball streak, the bonus tally and ball
 * loss stay here: the machinery a program's events and values come from.
 */
export class ScoringBridge {
  private readonly timers = createTimerScope()
  private readonly host: PhysicsHost
  private readonly comboSystem: ComboSystem
  private readonly comboMultiplierSystem: ComboMultiplierSystem
  private readonly bonusTallySystem: BonusTallySystem
  private readonly goldBallStreakSystem: GoldBallStreakSystem
  private readonly scoringBreakdown = getScoringBreakdownManager()
  /** The rules this run plays under (`setRules`), and their engine. */
  private runRules: RunRules = vanillaRunRules()
  private runRulesHash = VANILLA_RULES_HASH
  private rules: RulesEngine
  /** A program action added balls during this dispatch: the handle caches need a rebuild. */
  private rulesAddedBalls = false

  private readonly rulesSink: RulesSink = {
    displayState: () => this.host.displayState.get(),
    award: (base, source, multiplier, tally, ctx) => {
      this.awardScore(base, source, ctx.position, multiplier)
      if (tally) this.bonusTallySystem.recordScore(tally, base)
    },
    comboHit: () => this.registerComboMultiplierHit(),
    multiball: (balls, reason) => this.startChainMultiball(reason, balls),
    addBalls: (count) => {
      this.host.ballManager?.spawnExtraBalls(count)
      this.rulesAddedBalls = true
    },
    ballSave: (ticks) => {
      this.host.ballManager?.ballSaveSystem.grant(simClockMs(), ticks * FIXED_TIMESTEP * 1000)
    },
    kickback: (impulse, ctx) => {
      if (!ctx.ball) return
      // The program means a standard ball: a light one (a small gold ball) leaves as fast, not three times faster.
      const scale = ctx.ball.mass() / GameConfig.ball.mass
      ctx.ball.applyImpulse({ x: impulse[0] * scale, y: impulse[1] * scale, z: impulse[2] * scale }, true)
    },
    resetBank: (bank) => this.host.gameObjects?.resetTargetBank(bank),
    setMagnet: (magnet, ticks) => this.host.gameObjects?.setMagnet(magnet, ticks),
    display: (state) => this.host.eventBus.emit('display:set', RULES_DISPLAY[state]),
    emit: (event) => this.emitRulesEvent(event),
    cue: (cue) => this.host.eventBus.emit('rules:cue', cue),
  }

  // Per-ball scoring coverage instrumentation (reset on launch; for debug/audit)
  private bumperHitsThisBall = 0
  private pointsThisBall = 0
  private zoneEntriesThisBall = 0
  private awardScoreCalls = 0

  private eventBusUnsubscribers: Array<() => void> = []

  constructor(host: PhysicsHost) {
    this.host = host
    this.goldBallStreakSystem = new GoldBallStreakSystem({
      windowSeconds: GAME_TUNING.goldBall.streakWindowSeconds,
      perBallBonus: GAME_TUNING.goldBall.streakPerBallBonus,
      maxMultiplier: GAME_TUNING.goldBall.streakMaxMultiplier,
    })
    this.comboSystem = new ComboSystem({
      expirySeconds: GAME_TUNING.combo.expirySeconds,
      chainWindowSeconds: GAME_TUNING.combo.chainWindowSeconds,
      chainDistinctThreshold: GAME_TUNING.combo.chainDistinctThreshold,
      chainMultiplier: GAME_TUNING.combo.chainMultiplier,
      chainCooldownSeconds: GAME_TUNING.combo.chainCooldownSeconds,
      namedChains: GAME_TUNING.combo.namedChains.map((chain) => ({
        ...chain,
        sequence: chain.sequence,
      })),
    })
    this.comboMultiplierSystem = new ComboMultiplierSystem({
      windowSeconds: GAME_TUNING.feedback.comboWindowSeconds,
      hitsPerMultiplier: GAME_TUNING.feedback.comboHitsPerMultiplier,
      maxMultiplier: GAME_TUNING.feedback.comboMaxMultiplier,
    })
    this.bonusTallySystem = new BonusTallySystem({
      comboPeakBase: GAME_TUNING.feedback.bonusTallyComboPeakBase,
    })
    this.rules = new RulesEngine(this.runRules, this.rulesSink)

    // Subscribe to 'points:awarded' from new obstacle builders so their scores
    // are reflected in the game score alongside legacy direct mutations.
    this.eventBusUnsubscribers.push(
      host.eventBus.on('points:awarded', (data) => {
        const comboMultiplier = this.comboMultiplierSystem.getState().multiplier
        const effectiveMultiplier = (data.multiplier ?? 1) * this.getActiveScoreMultiplier() * comboMultiplier * this.rules.getMultiplier()
        const awardedPoints = Math.round(data.amount * effectiveMultiplier)
        this.host.score += awardedPoints
        this.scoringBreakdown.recordScore(awardedPoints, data.source)
        // Also track in per-ball instrumentation (covers slot etc that emit points:awarded directly)
        this.pointsThisBall += awardedPoints
        if (data.source?.includes('bumper')) {
          this.bumperHitsThisBall++
        }
        if (effectiveMultiplier > 1) {
          this.host.eventBus.emit('score:multiplier', {
            basePoints: data.amount,
            awardedPoints,
            multiplier: effectiveMultiplier,
            source: data.source,
          })
        }
        if (data.position) {
          const pos = { x: data.position.x, y: data.position.y, z: data.position.z }
          this.host.effects?.spawnFloatingNumber(awardedPoints, pos)
          if (data.source?.includes('spinner')) {
            this.host.effects?.spawnBumperSpark(pos, PALETTE.CYAN)
            this.host.effects?.triggerImpactFlash(pos, 0.8, PALETTE.MAGENTA)
          } else if (data.source?.includes('trap')) {
            this.host.effects?.triggerImpactFlash(pos, 0.7, PALETTE.MAGENTA)
            this.host.effects?.addCameraShake(0.12)
          }
        }
        this.host.updateHUD()
      })
    )

    // A jackpot from any source (the gold-ball program, the slot machine) is a program event.
    this.eventBusUnsubscribers.push(
      host.eventBus.on('jackpot:start', () => {
        if (!this.host.stateManager.isPlaying()) return
        this.dispatchRules('jackpot')
      })
    )

    // Reset per-ball scoring counters on launch (instrumentation for coverage audit)
    this.eventBusUnsubscribers.push(
      host.eventBus.on('ball:launched', () => {
        this.resetBallScoreCounters()
      })
    )
  }

  dispose(): void {
    this.timers.dispose()
    for (const unsub of this.eventBusUnsubscribers) {
      unsub()
    }
    this.eventBusUnsubscribers = []
  }

  // Instrumentation getters for scoring audit
  getBumperHitsThisBall(): number {
    return this.bumperHitsThisBall
  }
  getPointsThisBall(): number {
    return this.pointsThisBall
  }
  getZoneEntriesThisBall(): number {
    return this.zoneEntriesThisBall
  }
  getAwardScoreCalls(): number {
    return this.awardScoreCalls
  }
  resetBallScoreCounters(): void {
    this.bumperHitsThisBall = 0
    this.pointsThisBall = 0
    this.zoneEntriesThisBall = 0
    this.awardScoreCalls = 0
    this.host.zoneTriggerSystem?.resetBallCounters?.()
  }

  /**
   * The rules this run plays under (#556): a new engine on them, its state fresh. Called at the start
   * of every run — live (the machine's rules) and replayed (the tape's) — before the first step.
   */
  setRules(rules: RunRules, hash: string): void {
    this.runRules = rules
    this.runRulesHash = hash
    this.rules = new RulesEngine(rules, this.rulesSink)
  }

  getRunRules(): RunRules {
    return this.runRules
  }

  /** `rulesHash` of the rules this run plays under: the tape, the submission and the board carry it. */
  getRulesHash(): string {
    return this.runRulesHash
  }

  /** The program's engine (debug HUD, tests). */
  getRulesEngine(): RulesEngine {
    return this.rules
  }

  /**
   * Raise `event` into the run's program; returns the base points its handlers awarded. Balls a
   * handler added are in the dispatch sets when this returns.
   */
  dispatchRules(event: RulesEventName, ctx?: RulesEventContext): number {
    const awarded = this.rules.dispatch(event, ctx)
    if (this.rulesAddedBalls) {
      this.rulesAddedBalls = false
      this.host.rebuildHandleCaches()
    }
    return awarded
  }

  /** One fixed step of the program's timers and modes (`StepGameplay`). */
  tickRules(): void {
    this.rules.tick()
    if (this.rulesAddedBalls) {
      this.rulesAddedBalls = false
      this.host.rebuildHandleCaches()
    }
  }

  private emitRulesEvent(event: RulesEmit): void {
    switch (event) {
      case 'fever:start':
        this.host.eventBus.emit('fever:start')
        return
      case 'fever:end':
        this.host.eventBus.emit('fever:end')
        return
      case 'reach:start':
        this.host.eventBus.emit('reach:start')
        return
      case 'jackpot:start':
        this.host.eventBus.emit('jackpot:start')
        return
    }
  }

  /**
   * Add `basePoints` × multiball × combo × `rulesMultiplier` (the program's playfield × mode
   * multiplier; 1 under the vanilla rules) to the score.
   */
  awardScore(basePoints: number, source: string, position?: Vec3Like, rulesMultiplier = 1): number {
    this.awardScoreCalls++
    const multiballMultiplier = this.getActiveScoreMultiplier()
    const comboMultiplier = this.comboMultiplierSystem.getState().multiplier
    const totalMultiplier = multiballMultiplier * comboMultiplier * rulesMultiplier
    const awardedPoints = Math.round(basePoints * totalMultiplier)
    this.host.score += awardedPoints
    this.scoringBreakdown.recordScore(awardedPoints, source)
    // Instrumentation: track per-ball awards
    this.pointsThisBall += awardedPoints
    if (source.includes('bumper')) {
      this.bumperHitsThisBall++
    }
    if (position) {
      this.host.effects?.spawnFloatingNumber(awardedPoints, position)
    }
    if (totalMultiplier > 1) {
      this.host.eventBus.emit('score:multiplier', {
        basePoints,
        awardedPoints,
        multiplier: totalMultiplier,
        source,
      })
    }
    return awardedPoints
  }

  sweepBonusTally(): void {
    const comboState = this.comboMultiplierSystem.reset()
    this.bonusTallySystem.recordComboPeak(comboState.peakCombo)
    const { total, breakdown } = this.bonusTallySystem.sweep()
    if (total > 0) {
      this.host.score += total
      this.host.eventBus.emit('bonus:tally:start', { totalBonus: total, breakdown })
      this.host.eventBus.emit('bonus:tally:complete', { totalBonus: total })
      this.host.effects?.setBloomEnergy(2.0)
      this.timers.setTimeout(() => this.host.effects?.setBloomEnergy(1.0), GAME_TUNING.timing.tiltBloomResetMs)
    }
  }

  startChainMultiball(reason: 'jackpot' | 'gold-threshold', targetBalls: number): void {
    const result = this.host.ballManager?.triggerForcedMultiball(targetBalls, reason)
    if (!result?.started) return

    this.host.eventBus.emit('multiball:start', {
      reason,
      ballsInPlay: result.ballsInPlay,
      scoreMultiplier: result.scoreMultiplier,
      chainLevel: result.chainLevel,
    })
    this.host.showMessage(`MULTIBALL x${Number(result.scoreMultiplier.toFixed(2)).toString()}`, 1800)

    if (!this.host.accessibility.reducedMotion) {
      this.host.effects?.addCameraShake(0.05)
    }

    this.host.updateHUD()
    this.host.rebuildHandleCaches()
  }

  activateHologramCatch(ball: PhysicsBody, bumper: PhysicsBody, bumperVisualMap: Map<PhysicsBody, BumperRef>): void {
    const visual = bumperVisualMap.get(bumper)
    // The hologram's centre as plain data (#528): it used to be read off the hologram mesh.
    const target = visual?.hologramAnchor
    if (!target) return
    this.host.ballManager?.activateHologramCatch(ball, target, 4.0)
    this.host.effects?.playBeep(880)
    this.host.eventBus.emit('reach:start')
    this.host.eventBus.emit('display:set', DisplayState.REACH)
    this.host.effects?.setLightingMode('reach', 4.0)
  }

  handleBallLoss(body: PhysicsBody): void {
    if (!this.host.stateManager.isPlaying()) return
    if (this.host.adventureMode?.isActive()) {
      const ballBodies = this.host.ballManager?.getBallBodies() || []
      const ballIndex = Math.max(0, ballBodies.indexOf(body))
      this.host.adventureMode.respawnBallAtStart(body, ballIndex)
      return
    }

    const wasPrimaryBall = body === this.host.ballManager?.getBallBody()
    const drainVel = body.linvel()
    const drainSpeed = Math.sqrt(drainVel.x ** 2 + drainVel.y ** 2 + drainVel.z ** 2)

    const comboBreak = this.comboSystem.breakCombo()
    if (comboBreak) {
      this.host.eventBus.emit('combo:broken', {
        finalComboCount: comboBreak.finalComboCount,
        chainLength: comboBreak.chainLength,
        lastType: comboBreak.lastType ?? undefined,
      })
      this.host.uiManager?.updateComboChainMeter(0, GAME_TUNING.combo.chainDistinctThreshold, false)
    }
    this.syncComboSnapshot()
    // Read before the program runs: a gold ball drained in FEVER scores FEVER's multiplier.
    const wasFeverActive = this.host.displayState.get() === DisplayState.FEVER
    this.dispatchRules('drain', { values: { primary: wasPrimaryBall ? 1 : 0 }, ball: body })

    const collected = this.host.ballManager?.collectBall(body)
    if (collected && collected.type !== BallType.STANDARD) {
      this.host.soundSystem.playGoldBallCollect(collected.type)
      // Ball stack visual updated by caller
      this.host.goldBallStack.push({ type: collected.type, timestamp: simClockMs() })
      this.host.sessionGoldBalls++
      const collectPos = { x: body.translation().x, y: body.translation().y, z: body.translation().z }

      // Apply the gold ball streak multiplier before scoring so the point
      // total already reflects it when spawnFloatingNumber() shows the value.
      const streak = this.goldBallStreakSystem.registerCollect(this.nowSeconds())
      const streakAdjustedBase = Math.round(collected.points * streak.multiplier)
      // Stacking: base → streak → fever → combo/multiball (awardScore)
      const feverDisplayState = wasFeverActive ? DisplayState.FEVER : DisplayState.IDLE
      const feverMultipliers = this.runRules.balls.feverMultipliers
      const feverMultiplier = getFeverScoreMultiplier(feverDisplayState, collected.type, feverMultipliers)
      const feverAdjustedBase = applyFeverGoldMultiplier(feverDisplayState, collected.type, streakAdjustedBase, feverMultipliers)
      if (feverMultiplier > 1) {
        this.host.eventBus.emit('score:multiplier', {
          basePoints: streakAdjustedBase,
          awardedPoints: feverAdjustedBase,
          multiplier: feverMultiplier,
          source: 'gold-ball-collect',
        })
      }
      const awardedPoints = this.awardScore(feverAdjustedBase, 'gold-ball-collect', collectPos)
      this.bonusTallySystem.recordScore('gold-ball', feverAdjustedBase)

      if (streak.isStreak) {
        this.host.eventBus.emit('gold-ball:streak', {
          streakCount: streak.streakCount,
          multiplier: streak.multiplier,
          bonusPoints: awardedPoints,
          ballType: collected.type,
        })
        this.host.showMessage(`STREAK x${streak.multiplier.toFixed(1)} +${awardedPoints}`, 1800)
      } else {
        this.host.showMessage(`+${awardedPoints}`, 1500)
      }

      if (collected.quickCollectBonus) {
        // Swarm quick-collect follows the same economy stack as regular gold
        // collection: base/streak member scoring is already handled above,
        // then quick-collect bonus receives fever before combo/multiball.
        const quickCollectAdjustedBase = applyFeverGoldMultiplier(
          feverDisplayState,
          collected.type,
          collected.quickCollectBonus.totalPoints,
          feverMultipliers,
        )
        const bonusAwarded = this.awardScore(
          quickCollectAdjustedBase,
          'gold-ball-quick-collect',
          collectPos,
        )
        this.bonusTallySystem.recordScore('gold-ball', quickCollectAdjustedBase)
        this.host.eventBus.emit('score:multiplier', {
          basePoints: collected.quickCollectBonus.totalPoints,
          awardedPoints: quickCollectAdjustedBase,
          multiplier: collected.quickCollectBonus.multiplier * feverMultiplier,
          source: 'gold-ball-quick-collect',
        })
        this.host.showMessage(`QUICK COLLECT x${collected.quickCollectBonus.multiplier.toFixed(1)} +${bonusAwarded}`, 1800)
      }

      this.dispatchRules('goldCollect', {
        kind: collected.type,
        values: { goldBalls: this.host.sessionGoldBalls, jackpot: collected.jackpotEligible ? 1 : 0 },
        ball: body,
        position: collectPos,
      })
      this.host.updateGoldBallDisplay()
    }

    this.host.ballManager?.removeBall(body)
    const multiballDrainResult = this.host.ballManager?.registerDrain(body)
    if (multiballDrainResult?.ballSaved) {
      this.host.eventBus.emit('multiball:save', { remainingMs: multiballDrainResult.ballSaveRemainingMs })
      this.host.showMessage('BALL SAVED', 1200)
      this.host.rebuildHandleCaches()
    }
    if (multiballDrainResult?.multiballEnded) {
      this.host.eventBus.emit('multiball:end', { ballsInPlay: multiballDrainResult.ballsInPlay })
      this.host.showMessage('MULTIBALL ENDED', 1400)
    }
    this.host.hapticManager?.ballLost()
    this.host.soundSystem.playImpact('drain', drainSpeed)
    this.host.display?.triggerDrainReaction()

    if (wasPrimaryBall) {
      const ballBodies = this.host.ballManager?.getBallBodies() || []
      const nextPrimary = ballBodies[0]
      if (nextPrimary) {
        this.host.ballManager?.setBallBody(nextPrimary)
      } else {
        if (this.host.handlePrimaryBallDrain()) {
          // Free-map test mode fully handles the drain by loading the next layout
          // and respawning a fresh launch-ready ball, so no life loss applies here.
          this.host.updateHUD()
        } else {
          // Check grace-window ball-save before life loss
          const nowMs = simClockMs()
          if (this.host.ballManager?.ballSaveSystem.canSave(nowMs)) {
            this.host.ballManager.ballSaveSystem.consumeSave()
            this.host.eventBus.emit('ball:save:triggered', { reason: 'grace-window' })
            this.host.showMessage('BALL SAVED', 1500)
            this.host.eventBus.emit('sound:play', { soundKey: 'ball-save', volume: 1.0 })
            // Reset combo multiplier but keep bonus tally for same ball continuation
            this.comboMultiplierSystem.reset()
            this.goldBallStreakSystem.reset()
            this.host.resetBall()
          } else {
            // Genuine drain — sweep bonus tally and reset all per-ball accumulators
            this.sweepBonusTally()
            this.goldBallStreakSystem.reset()
            this.host.lives--
            if (this.host.lives > 0) {
              this.host.resetBall()
              this.bonusTallySystem.reset()
              this.comboMultiplierSystem.reset()
            } else {
              this.host.setGameState(3) // GameState.GAME_OVER
            }
          }
        }
      }
    }
    this.host.updateHUD()
  }

  registerComboObstacleHit(type: ComboHitType): void {
    const result = this.comboSystem.registerChainHit(type, this.nowSeconds())
    this.syncComboSnapshot()
    this.emitComboProgressEvent(result.event)
    this.emitComboChainEvent(result.chain)
    if (!GameConfig.accessibility.photosensitiveMode && !this.host.effects?.areEffectsReduced() && result.chain.chainLength >= 2) {
      const mapColor = TABLE_MAPS[this.host.mapManager?.getCurrentMap() || 'neon-helix']?.baseColor || PALETTE.CYAN
      this.host.effects?.triggerCabinetShake(result.chain.chainLength >= 4 ? 'heavy' : 'medium', mapColor)
    }
    this.host.updateHUD()
  }

  registerComboMultiplierHit(): void {
    const result = this.comboMultiplierSystem.registerHit()
    this.host.comboMultiplier = result.multiplier
    if (result.changed) {
      this.host.eventBus.emit('combo:multiplier:changed', {
        multiplier: result.multiplier,
        comboCount: result.comboCount,
      })
    }
  }

  registerBumperHit(): ReturnType<ComboSystem['registerBumperHit']> {
    return this.comboSystem.registerBumperHit(this.nowSeconds())
  }

  getComboImpactTier(): 'light' | 'medium' | 'heavy' {
    if (this.host.accessibility.reducedMotion || GameConfig.accessibility.photosensitiveMode) {
      return 'light'
    }
    const chainLength = this.comboSystem.getSnapshot().chainProgress
    if (chainLength >= 4) return 'heavy'
    if (chainLength >= 2) return 'medium'
    return 'light'
  }

  getActiveScoreMultiplier(): number {
    return this.host.ballManager?.getChainStats().scoreMultiplier ?? 1
  }

  updateCombo(dt: number): void {
    const broken = this.comboSystem.update(dt)
    this.syncComboSnapshot()
    if (broken) {
      this.host.eventBus.emit('combo:broken', {
        finalComboCount: broken.finalComboCount,
        chainLength: broken.chainLength,
        lastType: broken.lastType ?? undefined,
      })
      this.host.uiManager?.updateComboChainMeter(0, GAME_TUNING.combo.chainDistinctThreshold, false)
      this.host.updateHUD()
      this.dispatchRules('comboExpire', { values: { finalCombo: broken.finalComboCount } })
    }

    const expired = this.comboMultiplierSystem.update(dt)
    if (expired) {
      this.bonusTallySystem.recordComboPeak(expired.peakCombo)
      if (expired.peakCombo > 0) {
        this.host.showMessage(`PEAK COMBO x${expired.peakCombo}`, 1200)
      }
    }
  }

  syncComboSnapshot(): void {
    const snapshot = this.comboSystem.getSnapshot()
    this.host.comboCount = snapshot.comboCount
    this.host.comboTimer = snapshot.comboTimer
    this.host.uiManager?.updateComboChainMeter(snapshot.chainProgress, snapshot.chainTarget, false)
  }

  emitComboProgressEvent(event: 'started' | 'extended' | null): void {
    if (!event) return
    const snapshot = this.comboSystem.getSnapshot()
    const payload = {
      comboCount: snapshot.comboCount,
      chainLength: snapshot.chainProgress,
      lastType: snapshot.lastType ?? undefined,
    }
    if (event === 'started') {
      this.host.eventBus.emit('combo:started', payload)
      return
    }
    this.host.eventBus.emit('combo:extended', payload)
  }

  emitComboChainEvent(chain: {
    triggered: boolean
    chainLength: number
    chainMultiplier: number
    namedChain: { name: string } | null
    bonusPoints: number
  }): void {
    if (!chain.triggered) return
    const snapshot = this.comboSystem.getSnapshot()
    const lastType = snapshot.lastType
    if (!lastType) return
    this.host.eventBus.emit('combo:chain', {
      comboCount: snapshot.comboCount,
      chainLength: chain.chainLength,
      lastType,
      chainName: chain.namedChain?.name,
      bonusPoints: chain.bonusPoints,
      multiplier: chain.chainMultiplier,
    })
    this.host.uiManager?.updateComboChainMeter(snapshot.chainProgress, snapshot.chainTarget, true)
    const chainLabel = chain.namedChain?.name ?? `CHAIN x${chain.chainLength}`
    this.host.showMessage(chain.bonusPoints > 0 ? `${chainLabel} +${chain.bonusPoints}` : chainLabel, 1600)
  }

  /** Combo / streak windows: the gameplay sim clock, never wall time (#441). */
  private nowSeconds(): number {
    return simClockSeconds()
  }
}
