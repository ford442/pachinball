import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { buildSimBundle, SIM_BUNDLE } from './scripts/lib/sim-bundle.mjs'

/**
 * The build a replay was recorded on, and the build that verified it (#444):
 * the commit, `-dirty` when the tree has uncommitted changes.
 * `PACHINBALL_BUILD_ID` overrides it (CI, a release tag).
 */
function resolveBuildId(): string {
  if (process.env.PACHINBALL_BUILD_ID) return process.env.PACHINBALL_BUILD_ID
  const git = (args: string) => execSync(`git ${args}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  try {
    const sha = git('rev-parse --short=12 HEAD')
    return git('status --porcelain --untracked-files=no') ? `${sha}-dirty` : sha
  } catch {
    return 'unknown'
  }
}

const BUILD_ID = resolveBuildId()

/**
 * SHA-256 (hex) of the physics binary this build ships (#490 Slice B): `public/wasm/PhysicsModule.wasm`,
 * which `vite build` copies to `dist/wasm/` byte for byte (`check:dist-wasm`). `npm run build` runs
 * `build:wasm` before Vite loads this file, so it is the binary players run. Null in a Rapier-only tree.
 * Stamped into every tape (`wasmSha256`) so the verifier replays a run on the binary it was played on.
 */
function resolveWasmSha256(): string | null {
  try {
    return createHash('sha256').update(readFileSync(fileURLToPath(new URL('./public/wasm/PhysicsModule.wasm', import.meta.url)))).digest('hex')
  } catch {
    return null
  }
}

const WASM_SHA256 = resolveWasmSha256()

/**
 * `dist/build-info.json`: the replay verifier reports `buildId` as its verifier_version and checks
 * `wasmSha256` against the archived build's own `wasm/PhysicsModule.wasm`.
 */
function buildInfo(): Plugin {
  return {
    name: 'pachinball-build-info',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'build-info.json',
        source: `${JSON.stringify({ buildId: BUILD_ID, wasmSha256: WASM_SHA256 })}\n`,
      })
    },
  }
}

/**
 * `dist/sim/node-replay.mjs` (#528): the headless replay runner — this build's TypeScript tick,
 * Babylon-free — as one Node module. The replay verifier runs it on this build's own
 * `wasm/PhysicsModule.wasm` (`VERIFIER_RUNNER=node`). The build fails if the bundle would import
 * `@babylonjs/*` (`scripts/lib/sim-bundle.mjs`).
 */
function simBundle(): Plugin {
  let env: Record<string, unknown> = {}
  return {
    name: 'pachinball-sim-bundle',
    apply: 'build',
    configResolved(config) {
      env = config.env
    },
    async writeBundle(options) {
      const outDir = options.dir ?? 'dist'
      await buildSimBundle({ outfile: join(outDir, SIM_BUNDLE), buildId: BUILD_ID, wasmSha256: WASM_SHA256, env })
    },
  }
}

/**
 * `build.sourcemap: 'hidden'` writes `.map` files next to the bundles. They are for symbolicating
 * a production stack offline (#503 A5), not for players: move them out of `dist/` (which
 * deploy.py uploads whole) into `dist-sourcemaps/`, keeping their relative paths.
 */
function sourcemapsOutOfDist(): Plugin {
  return {
    name: 'pachinball-sourcemaps-out-of-dist',
    apply: 'build',
    writeBundle(options, bundle) {
      const outDir = options.dir ?? 'dist'
      const mapsDir = join(dirname(outDir), 'dist-sourcemaps')
      for (const fileName of Object.keys(bundle)) {
        if (!fileName.endsWith('.map')) continue
        const to = join(mapsDir, fileName)
        mkdirSync(dirname(to), { recursive: true })
        renameSync(join(outDir, fileName), to)
      }
    },
  }
}

const isBabylonLoaders = (id: string) => id.includes('node_modules/@babylonjs/loaders')
/**
 * Babylon's own audio engines. The game never runs them: the engine is created with
 * `audioEngine: false` (src/engine/engine-options.ts) and src/audio owns the one AudioContext. They
 * are still statically imported by the engine classes, so the chunks they `import()` must not count
 * as app-reachable.
 */
const isBabylonAudio = (id: string) => /node_modules\/@babylonjs\/core\/Audio(V2)?\//.test(id)

/**
 * Babylon 9 lazy-loads much of itself through `import()`: shaders, the glTF extensions, OpenPBR,
 * Gaussian splatting, KHR_interactivity's FlowGraph. Two facts about the module graph keep that
 * laziness in the build:
 *
 * - `isBoot`: on a chain of *static* imports from the entry. Only those `@babylonjs/core` modules go
 *   in the `babylon-core` chunk; pinning every core module there would pull the lazy targets back
 *   into the boot chunk.
 * - `isAppReachable`: reachable from the entry by static or dynamic imports *without* passing through
 *   `@babylonjs/loaders` (or a dynamic import made by Babylon's unused audio engines). A lazy chunk that is not is only ever fetched by the glTF loader on behalf of
 *   a model extension none of our GLBs uses, so it gets a `babylon-lazy-` name and the service worker skips it.
 * - `isLoaderCore`: a `@babylonjs/loaders` module the app imports, or one those import statically
 *   (the glTF 2.0 loader and its extension registry). Only these go in the `babylon-loaders` chunk;
 *   the extensions the registry `import()`s on demand get chunks of their own.
 */
function babylonChunkGraph() {
  let boot = new Set<string>()
  let app = new Set<string>()
  let loaderCore = new Set<string>()
  const plugin: Plugin = {
    name: 'babylon-chunk-graph',
    apply: 'build',
    buildEnd() {
      const ids = [...this.getModuleIds()]
      const walk = (
        withDynamic: boolean,
        enter: (id: string) => boolean,
        from?: string[],
        followDynamicFrom: (id: string) => boolean = () => true,
      ) => {
        const seen = new Set<string>()
        const stack = from ?? ids.filter((id) => this.getModuleInfo(id)?.isEntry)
        for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
          if (seen.has(id) || !enter(id)) continue
          seen.add(id)
          const info = this.getModuleInfo(id)
          if (!info) continue
          stack.push(...info.importedIds)
          if (withDynamic && followDynamicFrom(id)) stack.push(...info.dynamicallyImportedIds)
        }
        return seen
      }
      boot = walk(false, () => true)
      app = walk(true, (id) => !isBabylonLoaders(id), undefined, (id) => !isBabylonAudio(id))
      const loaderRoots = ids.filter((id) => {
        const info = isBabylonLoaders(id) ? this.getModuleInfo(id) : null
        return !!info && [...info.importers, ...info.dynamicImporters].some((by) => !isBabylonLoaders(by))
      })
      loaderCore = walk(false, isBabylonLoaders, loaderRoots)
    },
  }
  return {
    plugin,
    isBoot: (id: string) => boot.has(id),
    isAppReachable: (id: string) => app.has(id),
    isLoaderCore: (id: string) => loaderCore.has(id),
  }
}

const babylonChunks = babylonChunkGraph()

/** `src/schemas/` modules on the boot path; every other schema module loads with its loader. */
const BOOT_SCHEMA_MODULES = new Set(['record-kit.ts', 'settings.ts', 'storage.ts', 'replay.ts', 'profile-core.ts'])
const SCHEMAS_DIR = fileURLToPath(new URL('./src/schemas/', import.meta.url))
const ARCADE_DIR = fileURLToPath(new URL('./src/arcade/', import.meta.url))

/** True for a module that imports Valibot only from a lazily loaded chunk. */
function isLazySchemaImporter(importer: string): boolean {
  const file = importer.split('?')[0] ?? importer
  if (file.startsWith(ARCADE_DIR)) return true
  return file.startsWith(SCHEMAS_DIR) && !BOOT_SCHEMA_MODULES.has(file.slice(SCHEMAS_DIR.length))
}

/**
 * Valibot ships as one ES module, and Rollup puts a module in one chunk with
 * every export any chunk uses. Boot code imports it (settings, stored
 * records), so the functions only the lazy track / machine / weekly / arcade
 * schemas use (`variant`, `tuple`, `lazy`, `strictObject`, the bound checks)
 * would land in the entry. Those schemas resolve `valibot` to a second
 * module instance instead (`?lazy-schema`), tree-shaken on its own into their
 * chunks: the entry carries only what boot reads (#505 §A, docs/SCHEMAS.md).
 * Valibot schemas are plain objects, so the two instances compose.
 */
function lazySchemaValibot(): Plugin {
  return {
    name: 'lazy-schema-valibot',
    apply: 'build',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (source !== 'valibot' || !importer || !isLazySchemaImporter(importer)) return null
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
      return resolved ? `${resolved.id}?lazy-schema` : null
    },
  }
}

/**
 * Lazy glTF-loader chunks fetched on every model load (seen in the network log of a default boot):
 * the always-on `ExtrasAsMetadata` extension, the PBR material adapter and, since the Babylon bump,
 * the texture processor. tests/offline-boot.spec.ts
 * fails if another one joins them without being precached.
 */
const GLTF_ALWAYS_LOADED_CHUNKS = ['ExtrasAsMetadata', 'pbrMaterialLoadingAdapter', 'textureProcessor']

/**
 * Every adventure track is a JSON file loaded through a non-eager `import.meta.glob`
 * (`src/adventure/track-data-registry.ts`), so each is its own `assets/track-data-<ID>-<hash>.js`
 * chunk, out of the entry. They ARE precached: all 29 together are ~34 KiB (~6 KiB gzip), and
 * precaching keeps every track playable offline. The per-track ignores (#464 item 8) existed for
 * the TS builder chunks, which are gone (#505 §A).
 */
const TRACK_DATA_MODULE = /[\\/]src[\\/]adventure[\\/]track-data[\\/][^\\/]+\.json$/

/** Runtime caching for the local `storage_manager` (src/config/api.ts DEV_*_BASE); dev only. */
const localStorageManagerCaching = [
  {
    urlPattern: /^http:\/\/localhost:8000\/api\//,
    handler: 'NetworkFirst' as const,
    options: {
      cacheName: 'nexus-api-dev',
      networkTimeoutSeconds: 4,
      expiration: {
        maxEntries: 32,
        maxAgeSeconds: 60 * 60,
      },
      cacheableResponse: {
        statuses: [0, 200],
      },
    },
  },
  {
    urlPattern: /^http:\/\/localhost:8000\/pachinball\//,
    handler: 'CacheFirst' as const,
    options: {
      cacheName: 'nexus-remote-assets-dev',
      expiration: {
        maxEntries: 64,
        maxAgeSeconds: 30 * 24 * 60 * 60,
      },
      cacheableResponse: {
        statuses: [0, 200],
      },
    },
  },
]

export default defineConfig(({ mode, command }) => ({
  // Use relative paths so assets resolve correctly when deployed to a subdirectory
  base: './',
  define: {
    __PACHINBALL_BUILD__: JSON.stringify(BUILD_ID),
    // Builds only: the dev server can outlive a `build:wasm`, and a stale hash is worse than none.
    __PACHINBALL_WASM_SHA256__: JSON.stringify(command === 'build' ? WASM_SHA256 : null),
  },
  // Keyed on Vite's `mode`, not NODE_ENV (#503 A5). Production keeps console.warn / console.error
  // (the only trace a player's failure leaves) and marks the chatty levels pure, so esbuild drops them.
  esbuild: {
    drop: mode === 'production' ? ['debugger'] : [],
    pure: mode === 'production' ? ['console.log', 'console.debug', 'console.info', 'console.time', 'console.timeEnd'] : [],
  },
  // Cross-origin isolation for `crossOriginIsolated`/SharedArrayBuffer support in
  // local dev + preview. Production (Apache, outside this repo) already serves the
  // same headers plus CORP on cross-origin assets — see docs/cross-origin-isolation.md.
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  // A fresh dev server must pre-bundle everything up front. A dependency it only finds on the first
  // page load makes it re-optimize and reload the page; on a slow CI runner that reload can land
  // after a test has already started the game, leaving it a new Game back in the menu.
  //  - `entries`: scan the app's one HTML entry. By default Vite scans every *.html under the root,
  //    and CI's WASM job clones emsdk into the checkout: its test pages import files that don't
  //    resolve, the whole scan fails, and *nothing* is pre-bundled.
  //  - `include`: the imports the scan still misses.
  optimizeDeps: {
    entries: ['index.html'],
    include: ['@babylonjs/core/Cameras/targetCamera', 'workbox-window'],
  },
  preview: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  build: {
    target: 'es2022',
    // Maps are emitted but not referenced from the bundles: a stack from the field can be
    // symbolicated offline without shipping the source to every player (#503 A5).
    sourcemap: 'hidden',
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Only the degrade / explicit-`rapier` path imports this, and only via
          // loadRapier()'s dynamic import (#412) — it is never in the entry graph.
          if (id.includes('@dimforge/rapier3d-compat')) return 'rapier'
          if (isBabylonLoaders(id)) return babylonChunks.isLoaderCore(id) ? 'babylon-loaders' : undefined
          if (id.includes('node_modules/@babylonjs/core')) {
            return babylonChunks.isBoot(id) ? 'babylon-core' : undefined
          }
          // No app-code manual chunks: Rollup hoists shared modules into them, so the entry ends up
          // statically importing (and index.html modulepreloading) them. A boot chunk the service
          // worker does not precache breaks the offline revisit (#503 A1); check-bundle-size.mjs
          // asserts every modulepreloaded chunk is precached.
          return undefined
        },
        chunkFileNames(chunk) {
          // One adventure track's JSON (a lazy glob entry), named for its track.
          if (chunk.moduleIds.length === 1 && TRACK_DATA_MODULE.test(chunk.moduleIds[0] ?? '')) {
            return 'assets/track-data-[name]-[hash].js'
          }
          // The lazy schemas' own Valibot instance (lazySchemaValibot): named for what it is, not `index`.
          if (chunk.moduleIds.length > 0 && chunk.moduleIds.every((id) => id.endsWith('?lazy-schema'))) {
            return 'assets/valibot-lazy-[hash].js'
          }
          // Rolldown's own runtime helper (`\0rolldown/runtime.js`, ~160 B) is in no module graph the
          // walk above sees, but the entry imports it statically (and index.html modulepreloads it):
          // it is a boot chunk, so it keeps a plain name and the service worker precaches it (#503 A1).
          const loaderOnly =
            chunk.moduleIds.length > 0 &&
            !chunk.moduleIds.some((id) => id.startsWith('\0rolldown/') || babylonChunks.isAppReachable(id))
          if (!loaderOnly || chunk.name === 'babylon-loaders') return 'assets/[name]-[hash].js'
          // The glTF loader import()s these for every GLB, extensions or not, so the boot's cabinet
          // load needs them: they join the precached `babylon-loaders-` family (#519 A2).
          return GLTF_ALWAYS_LOADED_CHUNKS.some((name) => chunk.name.startsWith(name))
            ? 'assets/babylon-loaders-[name]-[hash].js'
            : 'assets/babylon-lazy-[name]-[hash].js'
        },
      },
    },
  },
  // The worker is created with `type: 'module'`; emit it as one (#503 B).
  worker: { format: 'es' },
  plugins: [
    buildInfo(),
    simBundle(),
    sourcemapsOutOfDist(),
    babylonChunks.plugin,
    lazySchemaValibot(),
    VitePWA({
      // 'prompt': a new worker waits until the player accepts the update toast
      // (src/pwa/update-toast.ts). 'autoUpdate' reloaded the page whenever a new
      // worker activated, mid-ball included, and never called onNeedRefresh.
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: [
        'vite.svg',
        'icons/icon.svg',
        'icons/icon-192.png',
        'icons/icon-512.png',
        'backbox/attract.png',
        'audio/*.ogg',
      ],
      manifest: {
        name: 'Nexus Cascade',
        short_name: 'Nexus Cascade',
        description: 'Hybrid pachinko / pinball arcade cabinet — play offline after first visit.',
        start_url: './',
        scope: './',
        display: 'fullscreen',
        orientation: 'landscape',
        theme_color: '#0a0e1a',
        background_color: '#0a0e1a',
        categories: ['games', 'entertainment'],
        icons: [
          {
            src: 'icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // sw.js / workbox-*.js are not referenced by a source map comment anyway; the two .map files
        // were ~0.26 MiB of dead weight in dist/ (bundle maps go to dist-sourcemaps/, #503 A5).
        sourcemap: false,
        navigateFallback: 'index.html',
        // Unanchored: the game is served from /pachinball/, so its API paths are not at the root.
        navigateFallbackDenylist: [/\/api\//],
        cleanupOutdatedCaches: true,
        // The first install controls the open page at once (offline works without a reload).
        // Updates still wait for the toast: there is no skipWaiting.
        clientsClaim: true,
        // babylon-core exceeds Workbox's 2 MiB default
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        globPatterns: [
          // glb: cabinet / insert models (~40 KB) — the default classic cabinet loads one at boot
          '**/*.{js,css,html,wasm,glb,svg,png,ogg,env,webp,ico,txt,webmanifest}',
          // The static table-map list, fetched at every boot
          'maps.json',
          // Machine descriptors + their JSON Schemas, so `?machine=<id>` loads offline (#518)
          'machines/**/*.json',
          'schemas/**/*.json',
        ],
        // Backbox clips (state loops, tracks/, incidents/) stream on demand; their .webp
        // posters are not precached either — only the state posters (attract.png, …) are.
        globIgnores: [
          '**/backbox/**/*.mp4',
          '**/backbox/**/*.webm',
          '**/backbox/**/*.webp',
          // The glTF loader core (babylon-loaders-*.js, ~160 KB) IS precached: the default classic
          // cabinet loads its GLB at boot, so offline it would fall back to the procedural shell
          // (#519 A2). Only the code behind it that no shipped model uses stays out:
          // Babylon code only the glTF loader imports (extensions, OpenPBR, Gaussian splatting, …)
          '**/babylon-lazy-*.js',
          // Rapier (~2.15 MB): only the explicit `rapier` mode and the fail-closed
          // degrade (C++ bundle missing) load it; the C++ bundle is precached instead (#412)
          '**/rapier-*.js',
          // The update prompt only loads when a newer worker is waiting, i.e. online
          '**/update-toast-*.js',
          // Canvas reel atlas — runtime-cached on first reel use
          '**/reel.png',
        ],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/storage\.noahcohn\.com\/api\//,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'nexus-api',
              networkTimeoutSeconds: 4,
              expiration: {
                maxEntries: 32,
                maxAgeSeconds: 60 * 60,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /^https:\/\/storage\.noahcohn\.com\/pachinball\//,
            handler: 'CacheFirst',
            options: {
              cacheName: 'nexus-remote-assets',
              expiration: {
                maxEntries: 64,
                maxAgeSeconds: 30 * 24 * 60 * 60,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          ...(mode === 'production' ? [] : localStorageManagerCaching),
          {
            urlPattern: ({ sameOrigin, request, url }) =>
              sameOrigin &&
              (request.destination === 'script' || url.pathname.endsWith('.js')),
            handler: 'CacheFirst',
            options: {
              cacheName: 'nexus-js-chunks',
              expiration: {
                maxEntries: 64,
                maxAgeSeconds: 30 * 24 * 60 * 60,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: ({ sameOrigin, request }) =>
              sameOrigin &&
              (request.destination === 'image' ||
                request.destination === 'audio' ||
                request.destination === 'font' ||
                request.url.endsWith('.wasm') ||
                request.url.endsWith('.env')),
            handler: 'CacheFirst',
            options: {
              cacheName: 'nexus-static',
              expiration: {
                maxEntries: 128,
                maxAgeSeconds: 30 * 24 * 60 * 60,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
      // The dev server registers no service worker unless asked (PWA_DEV=1 npm run dev): its
      // CacheFirst rule for same-origin scripts would serve stale /src modules after an edit.
      devOptions: {
        enabled: process.env.PWA_DEV === '1',
        navigateFallback: 'index.html',
        type: 'module',
      },
    }),
  ],
}))
