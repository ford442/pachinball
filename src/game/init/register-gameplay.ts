/**
 * Init stage `scene_gameplay`: the table's objects, the ball manager and adventure mode — the
 * gameplay objects that sit on the physics world.
 *
 * Split out of `game-systems-init.ts`; runs after `registerRendering`.
 */


import { GameConfig } from '../../config'
import { BallManager } from '../../game-elements'
import { BallPresentation } from '../../game-elements/ball-presentation'
import { GameObjects } from '../../objects'
import { AdventureMode } from '../../adventure'
import type { Game } from '../../game'
import type { InitContext } from './init-context'
import type { PhysicsBody } from '../../core/physics-api'

export function registerGameplay(game: Game, { scene, world, rapier }: InitContext): void {
  game.gameObjects = new GameObjects(scene, world, rapier, GameConfig)
  // Teleports snap the interpolated pose (#523); the controller is resolved at call time.
  const requestPoseSnap = (body: PhysicsBody): void => game.physicsController?.requestPoseSnap(body)
  game.ballManager = new BallManager(world, rapier, new BallPresentation(scene, game.gameObjects.getBindings(), requestPoseSnap, game.lightRig?.ball))
  game.ballManager.setOnGoldBallCollected((type, points) => {
    console.log(`[Game] Gold ball collected: ${type}, points: ${points}`)
  })
  // Wire fresnel rim event subscriptions (fever:start / fever:end → gold ball rims)
  if (game.effects) {
    game.effects.setEventBus(game.eventBus)
    game.effects.setBallMeshProvider(game.ballManager)
  }
  game.adventureMode = new AdventureMode(scene, world, rapier)
  game.adventureMode.setAccessibilityConfig(game.accessibility)
  game.adventureMode.setPoseSnapRequester(requestPoseSnap)

  game.setupFeederEventHandlers()
}
