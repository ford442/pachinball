/**
 * Pachinball Leaderboard System
 *
 * Global high-score table on the live arcade service (#444, src/arcade).
 * - Auto-refreshes every 30 seconds
 * - Retro LCD-style UI overlay
 * - Filtered by current map + adventure level
 * - A run submitted offline waits on this device and goes out on `online`
 */

import type { LeaderboardEntry, ScoreSubmission, SubmitResult } from '../arcade/arcade-api'
import { createTimerScope } from '../core/timers'
import { VANILLA_RULES_HASH } from '../rules/rules-hash'

export type { LeaderboardEntry, ScoreSubmission, SubmitResult }

/** The arcade client, fetched on first use: the overlay chunk loads at boot, the client need not. */
const arcade = () => import('../arcade/arcade-api')

export class LeaderboardSystem {
  private scores: LeaderboardEntry[] = []
  private lastRefresh = 0
  private refreshTimer: number | null = null
  private readonly timers = createTimerScope()
  private isRefreshing = false
  private currentMapId = 'neon-helix'
  private currentAdventureLevel?: string
  /** The rules the board is played under (#556): another machine's rules on the same table are another board. */
  private currentRulesHash = VANILLA_RULES_HASH
  private onSpectateCallback: ((replayId: string) => void) | null = null

  // Polling retry state
  private consecutiveFailures = 0
  private maxRetries = 5
  private baseInterval = 30000 // 30 seconds base
  private maxInterval = 300000 // 5 minutes max
  private isPaused = false

  // UI Elements
  private overlay: HTMLElement | null = null
  private scoreList: HTMLElement | null = null
  private isVisible = false

  /** The `online` listener; aborted by `dispose()`. */
  private readonly listeners = new AbortController()

  constructor() {
    this.createOverlay()
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => void this.flushQueue(), { signal: this.listeners.signal })
    }
  }

  /** Send runs that were submitted without a network; refreshes the board when any went through. */
  async flushQueue(): Promise<number> {
    const sent = await arcade().then((a) => a.flushQueuedRuns()).catch(() => 0)
    if (sent > 0) void this.refresh(true)
    return sent
  }

  /**
   * Set the current map/level context for filtering
   */
  setContext(mapId: string, adventureLevel?: string, rulesHash: string = VANILLA_RULES_HASH): void {
    this.currentMapId = mapId
    this.currentAdventureLevel = adventureLevel
    this.currentRulesHash = rulesHash
    void this.refresh(true) // Force refresh on context change
  }

  /**
   * Start auto-refresh with exponential backoff on failures
   */
  start(): void {
    this.stop() // Clear existing timer
    this.consecutiveFailures = 0
    this.isPaused = false
    void this.refresh()
    this.scheduleNextRefresh()
  }

  /**
   * Schedule next refresh with exponential backoff
   */
  private scheduleNextRefresh(): void {
    if (this.isPaused) return

    // Calculate interval with exponential backoff: base * 2^failures
    const interval = Math.min(
      this.baseInterval * Math.pow(2, this.consecutiveFailures),
      this.maxInterval
    )

    this.refreshTimer = this.timers.setTimeout(() => {
      void this.refresh().then(() => {
        this.scheduleNextRefresh()
      })
    }, interval)

    console.log(`[Leaderboard] Next refresh in ${Math.round(interval / 1000)}s (failures: ${this.consecutiveFailures})`)
  }

  /**
   * Stop auto-refresh
   */
  stop(): void {
    if (this.refreshTimer) {
      this.timers.clearTimeout(this.refreshTimer)
      this.refreshTimer = null
    }
  }

  /**
   * Pause polling (e.g., when tab is hidden)
   */
  pause(): void {
    this.isPaused = true
    this.stop()
  }

  /**
   * Resume polling
   */
  resume(): void {
    this.isPaused = false
    this.scheduleNextRefresh()
  }

  /**
   * Fetch latest scores from backend
   */
  async refresh(force = false): Promise<void> {
    // Throttle refreshes
    const now = Date.now()
    if (!force && now - this.lastRefresh < 5000) return

    if (this.isRefreshing) return
    this.isRefreshing = true

    try {
      this.scores = await (await arcade()).fetchLeaderboard(this.currentMapId, this.currentAdventureLevel, 10, this.currentRulesHash)
      this.lastRefresh = now
      
      // Reset failure count on success
      this.consecutiveFailures = 0
      
      this.updateUI()
      console.log(`[Leaderboard] Refreshed: ${this.scores.length} scores`)
    } catch (err) {
      this.consecutiveFailures++
      console.warn(`[Leaderboard] Refresh failed (${this.consecutiveFailures}/${this.maxRetries}):`, err)
      // Never leave the panel blank: offline (or no arcade endpoint) is a state, not an empty list.
      if (this.scores.length === 0) this.showStatus('Leaderboard unavailable offline. Scores will appear when you are back online.')
      
      if (this.consecutiveFailures >= this.maxRetries) {
        console.error('[Leaderboard] Max retries exceeded. Pausing polling for 5 minutes.')
        this.pause()
        this.timers.setTimeout(() => {
          console.log('[Leaderboard] Resuming polling after pause')
          this.consecutiveFailures = Math.floor(this.maxRetries / 2) // Partial reset
          this.resume()
        }, 300000) // 5 minutes
      }
    } finally {
      this.isRefreshing = false
    }
  }

  /**
   * Submit a finished run: its replay (`ReplayRecorder.toJSON`) when there is
   * one, then the score citing it. Offline, the run is queued (`queued: true`).
   */
  async submitScore(score: ScoreSubmission, replayJson?: string): Promise<SubmitResult> {
    const result = await (await arcade()).submitRun(score, replayJson)
    if (result.success) void this.refresh(true)
    return result
  }

  /**
   * Get player's rank for current map; null when the service cannot be reached.
   */
  async getPlayerRank(score: number): Promise<number | null> {
    try {
      return await (await arcade()).fetchPlayerRank(this.currentMapId, score, this.currentAdventureLevel, this.currentRulesHash)
    } catch {
      return null
    }
  }

  /**
   * Check player's rank for current map (alias for getPlayerRank)
   */
  async checkRank(score: number): Promise<number | null> {
    return this.getPlayerRank(score)
  }

  /**
   * Toggle leaderboard visibility
   */
  toggle(): void {
    this.isVisible = !this.isVisible
    if (this.overlay) {
      this.overlay.style.display = this.isVisible ? 'block' : 'none'
    }
    if (this.isVisible) {
      void this.refresh()
    }
  }

  /**
   * Show the leaderboard
   */
  show(): void {
    this.isVisible = true
    if (this.overlay) {
      this.overlay.style.display = 'block'
    }
    if (this.scores.length === 0 && this.lastRefresh === 0) this.showStatus('Loading scores…')
    void this.refresh()
  }

  /**
   * Hide the leaderboard
   */
  hide(): void {
    this.isVisible = false
    if (this.overlay) {
      this.overlay.style.display = 'none'
    }
  }

  /**
   * Create the leaderboard UI overlay
   */
  private createOverlay(): void {
    const overlay = document.createElement('div')
    overlay.id = 'leaderboard-overlay'
    overlay.style.cssText = `
      position: fixed;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      width: min(400px, calc(100vw - 32px));
      box-sizing: border-box;
      max-height: 80vh;
      background: rgba(0, 0, 0, 0.9);
      border: 2px solid #00ff88;
      border-radius: 8px;
      padding: 20px;
      font-family: var(--font-ui);
      color: #00ff88;
      display: none;
      z-index: 1000;
      overflow-y: auto;
      box-shadow: 0 0 20px rgba(0, 255, 136, 0.3);
    `

    const title = document.createElement('h2')
    title.textContent = 'HIGH SCORES'
    title.style.cssText = `
      margin: 0 0 15px 0;
      text-align: center;
      font-size: 24px;
      text-shadow: 0 0 10px #00ff88;
      letter-spacing: 3px;
    `
    overlay.appendChild(title)

    const scoreList = document.createElement('div')
    scoreList.id = 'leaderboard-scores'
    overlay.appendChild(scoreList)

    const closeBtn = document.createElement('button')
    closeBtn.textContent = 'CLOSE'
    closeBtn.style.cssText = `
      display: block;
      margin: 15px auto 0;
      padding: 8px 20px;
      background: transparent;
      border: 1px solid #00ff88;
      color: #00ff88;
      cursor: pointer;
      font-family: inherit;
      font-size: 14px;
    `
    closeBtn.onmouseenter = () => {
      closeBtn.style.background = '#00ff88'
      closeBtn.style.color = '#000'
    }
    closeBtn.onmouseleave = () => {
      closeBtn.style.background = 'transparent'
      closeBtn.style.color = '#00ff88'
    }
    closeBtn.onclick = () => this.hide()
    overlay.appendChild(closeBtn)

    document.body.appendChild(overlay)
    this.overlay = overlay
    this.scoreList = scoreList
  }

  /** One centred line in the (empty) score list: loading, offline. */
  private showStatus(text: string): void {
    if (!this.scoreList) return
    const line = document.createElement('div')
    line.setAttribute('role', 'status')
    line.style.cssText = 'text-align: center; padding: 20px;'
    line.textContent = text
    this.scoreList.replaceChildren(line)
  }

  setOnSpectateCallback(cb: (replayId: string) => void): void {
    this.onSpectateCallback = cb
  }

  /**
   * Update the UI with current scores
   */
  private updateUI(): void {
    if (!this.scoreList) return

    if (this.scores.length === 0) {
      this.scoreList.innerHTML = '<div style="text-align: center; padding: 20px;">No scores yet</div>'
      return
    }

    this.scoreList.innerHTML = ''
    this.scores.forEach((entry, index) => {
      const row = document.createElement('div')
      row.style.cssText = `
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 8px;
        margin: 4px 0;
        background: ${index % 2 === 0 ? 'rgba(0, 255, 136, 0.1)' : 'transparent'};
        border-left: 3px solid ${index < 3 ? '#ffd700' : '#00ff88'};
      `

      const left = document.createElement('span')
      left.textContent = `${entry.rank}. ${entry.name}`

      const right = document.createElement('div')
      right.style.cssText = 'display: flex; gap: 10px; align-items: center;'

      const scoreVal = document.createElement('span')
      scoreVal.style.fontWeight = 'bold'
      scoreVal.textContent = entry.score.toLocaleString()
      right.appendChild(scoreVal)

      // Replayed and confirmed by the verifier (#444); unconfirmed runs leave the board after a day.
      const check = document.createElement('span')
      check.className = entry.verified ? 'lb-verified' : 'lb-pending'
      check.textContent = entry.verified ? '✓' : '…'
      check.title = entry.verified ? 'Verified: the replay reproduces this score' : 'Being verified'
      check.style.cssText = `width: 1em; text-align: center; color: ${entry.verified ? '#00ff88' : 'rgba(255, 255, 255, 0.45)'};`
      right.appendChild(check)

      if (entry.replay_id) {
        const replayBtn = document.createElement('button')
        replayBtn.title = 'Watch Replay Spectate'
        replayBtn.textContent = '▶'
        replayBtn.style.cssText = `
          background: rgba(0, 240, 255, 0.2);
          border: 1px solid #00f0ff;
          color: #00f0ff;
          border-radius: 4px;
          cursor: pointer;
          font-size: 11px;
          padding: 2px 6px;
        `
        replayBtn.onclick = (e) => {
          e.stopPropagation()
          if (this.onSpectateCallback && entry.replay_id) {
            this.hide()
            this.onSpectateCallback(entry.replay_id)
          }
        }
        right.appendChild(replayBtn)
      }

      row.appendChild(left)
      row.appendChild(right)
      this.scoreList!.appendChild(row)
    })
  }

  /**
   * Clean up resources
   */
  dispose(): void {
    this.listeners.abort()
    // Also cancels the 5-minute resume timer, which would otherwise restart polling
    // on a disposed instance.
    this.timers.dispose()
    this.stop()
    if (this.overlay) {
      this.overlay.remove()
      this.overlay = null
    }
    this.scoreList = null
  }
}

// Singleton instance
let leaderboardInstance: LeaderboardSystem | null = null

export function getLeaderboardSystem(): LeaderboardSystem {
  if (!leaderboardInstance) {
    leaderboardInstance = new LeaderboardSystem()
  }
  return leaderboardInstance
}

export function resetLeaderboardSystem(): void {
  leaderboardInstance?.dispose()
  leaderboardInstance = null
}
