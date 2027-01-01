/** Different ways to cut the same stretch of time into frames, for frame-rate-independence tests. */

/** An even schedule: `seconds` at `fps`, which must be a whole number of frames. */
function even(seconds: number, fps: number): number[] {
  const count = Math.round(seconds * fps)
  if (Math.abs(count - seconds * fps) > 1e-9) throw new Error(`${seconds} s is not a whole number of frames at ${fps} fps`)
  return Array.from({ length: count }, () => 1 / fps)
}

/** Frames whose lengths differ by up to 8 times, 16 ms on average, the same every run; they add up to `seconds`. */
function uneven(seconds: number): number[] {
  const weights = Array.from({ length: Math.round(seconds / 0.016) }, (_, i) => 1 + ((i * 37) % 29) / 4)
  const total = weights.reduce((a, b) => a + b, 0)
  return weights.map((w) => (w / total) * seconds)
}

/** Every schedule covers `seconds`, so a frame-rate-independent system ends each in the same place. */
export function frameSchedules(seconds: number): { name: string; frames: number[] }[] {
  return [
    { name: '30 fps', frames: even(seconds, 30) },
    { name: '60 fps', frames: even(seconds, 60) },
    { name: '144 fps', frames: even(seconds, 144) },
    { name: 'uneven frames', frames: uneven(seconds) },
  ]
}
