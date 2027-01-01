/**
 * The share of the distance to a target that exponential smoothing covers in `dt` seconds at `rate`
 * (1/s): `x += (target - x) * smoothingFactor(rate, dt)`.
 *
 * Use it instead of `rate * dt`, which eases by a different amount per second at each frame rate and
 * overshoots once `rate * dt` passes 1. While the target holds still, any split of the same time
 * lands on the same value, and the factor never passes 1.
 */
export function smoothingFactor(rate: number, dt: number): number {
  return 1 - Math.exp(-rate * dt)
}
