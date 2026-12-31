# Table readability (#672), before / after

Before is `main` at 82e8db4; after is the #672 work. Production builds, WebGL2, MEDIUM tier, software
rendering (SwiftShader), 1440×900 unless noted. One frame each, so moving parts differ between sides.

| Image | What |
|-------|------|
| `idle.jpg` | Ball in play, lighting normal |
| `reach.jpg` | Reach state |
| `fever.jpg` | Fever state |
| `jackpot.jpg` | Jackpot sequence |
| `phone.jpg` | 412×839 portrait, touch |

Share of the upper playfield with every channel at 250 or more:

| View | idle | reach | fever | jackpot |
|------|------|-------|-------|---------|
| 1440×900 before | 25.4 % | 27.6 % | 32.8 % | 37.8 % |
| 1440×900 after | 0.21 % | 0.31 % | 0.34 % | 0.27 % |
| 700×500 after | 0.36 % | 0.43 % | 0.43 % | 0.34 % |
| 412×839 after | 0.08 % | 0.11 % | 0.13 % | 0.12 % |

700×500 was 31.6 % at idle before. To compare grades on a running build, `?tonemap=off|aces|neutral`
still overrides the default (`neutral`).

WebGPU draws about 13 levels darker than WebGL2 on average, with tone mapping on or off, before this
work as after it. Hues match.
