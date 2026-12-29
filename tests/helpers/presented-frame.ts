import type { Page } from '@playwright/test'
import type { BootedGameWindow } from '../game-test-handle'

/** The table from the gameplay view averages ~120-150 on 0..255; black or unlit is below ~30. */
export const DRAWN = 40

/**
 * Mean RGB of the presented frame, on either backend. A WebGPU canvas can be copied only once its
 * frame is submitted, so this reads at the end of the frame. The browser must keep its Vulkan surface:
 * with `--disable-vulkan-surface` the copy is all zeros.
 */
export function presentedMean(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const game = (window as BootedGameWindow).game!
        // The table fills the gameplay view; the menu's view of the whole machine is mostly dark room.
        game.cameraController!.setMachineView(false)
        game.engine.onEndFrameObservable.addOnce(() => {
          const source = game.engine.getRenderingCanvas()!
          const copy = document.createElement('canvas')
          copy.width = source.width
          copy.height = source.height
          const context = copy.getContext('2d')!
          context.drawImage(source, 0, 0)
          const { data } = context.getImageData(0, 0, copy.width, copy.height)
          let sum = 0
          for (let i = 0; i < data.length; i += 4) sum += (data[i]! + data[i + 1]! + data[i + 2]!) / 3
          resolve(sum / (data.length / 4))
        })
      }),
  )
}
