/**
 * WASM physics parity runner — validates the compiled bundle against native C++ expectations.
 *
 * Native reference: native/tests/physics_world_test.cpp (Catch2)
 * Usage: node scripts/run-wasm-parity.mjs
 */

import { execFileSync, execSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// Node needs a bundle built with ENVIRONMENT=...,node. The shipped one in
// public/wasm/ is web,worker only (#442), so the default is the
// RelWithAsserts artefact (`npm run build:wasm:assert`), built here when
// missing. Override for bench artefacts, e.g.:
//   WASM_MODULE_PATH=native/build-bench/simd-lto/PhysicsModule.js node scripts/run-wasm-parity.mjs
const defaultModule = 'native/build-assert/PhysicsModule.js'
const wasmModulePath = path.resolve(root, process.env.WASM_MODULE_PATH ?? defaultModule)
const wasmModuleUrl = pathToFileURL(wasmModulePath).href
const buildNativeDir = path.join(root, 'native/build-native')
const nativeTest = path.join(buildNativeDir, 'physics_world_test')

if (!existsSync(wasmModulePath) && !process.env.WASM_MODULE_PATH) {
  console.log(`WASM module missing — building via npm run build:wasm:assert`)
  try {
    execSync('npm run build:wasm:assert', { cwd: root, stdio: 'inherit' })
  } catch {
    // Reported below.
  }
}
if (!existsSync(wasmModulePath)) {
  console.error(`WASM module missing: ${wasmModulePath}`)
  console.error('Build with: npm run build:wasm:assert (needs the Emscripten SDK in .emsdk-version)')
  process.exit(1)
}
console.log(`Using WASM module: ${wasmModulePath}`)

// 1. Native C++ reference (Catch2 suite via ctest or direct binary). The
//    snapshot test also drops the parity scene's blob for §snapshot below, and
//    the state-hash test its plunge hash for §state hash.
const snapshotFixture = path.join(buildNativeDir, 'snapshot_parity.bin')
const stateHashFixture = path.join(buildNativeDir, 'state_hash_parity.txt')
const nanQuarantineFixture = path.join(buildNativeDir, 'nan_quarantine_parity.txt')
const nativeEnv = {
  ...process.env,
  PACHINBALL_SNAPSHOT_FIXTURE: snapshotFixture,
  PACHINBALL_STATE_HASH_FIXTURE: stateHashFixture,
  PACHINBALL_NAN_QUARANTINE_FIXTURE: nanQuarantineFixture,
}
try {
  if (!existsSync(nativeTest)) {
    console.log('Native test binary missing — building via npm run test:native')
    execSync('npm run test:native', { cwd: root, stdio: 'inherit', env: nativeEnv })
  } else {
    execFileSync('ctest', ['--test-dir', buildNativeDir, '--output-on-failure'], {
      cwd: root,
      stdio: 'inherit',
      env: nativeEnv,
    })
  }
  console.log('PASS native physics_world_test')
} catch {
  console.error('Native physics_world_test missing or failed — run: npm run test:native')
  process.exit(1)
}

// 2. WASM bundle scenarios (same initial conditions as native tests)
const { default: factory } = await import(wasmModuleUrl)
const Module = await factory()

function runScenario(name, setup, assertFn) {
  const world = new Module.PhysicsWorld()
  setup(world)
  for (let i = 0; i < 120; i++) {
    world.step(1 / 60)
  }
  const ok = assertFn(world)
  world.delete()
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`)
  return ok
}

let failed = false

failed ||= !runScenario('wasm ball-on-box', (w) => {
  w.setGravity(0, -9.81, 0)
  // px,py,pz, hx,hy,hz, qx,qy,qz,qw, restitution, friction
  w.addStaticBox(0, 0, 0, 2, 0.5, 2, 0, 0, 0, 1, 0.4, 0.2)
  // px,py,pz, vx,vy,vz, mass,radius,restitution,damping, bodyType, shape, capsuleHalfHeight, friction, angularDamping
  w.createRigidBody(0, 2, 0, 0, 0, 0, 1, 0.25, 0.5, 0.02, 0, 0, 0.5, 0.2, 0.1)
}, (w) => {
  const y = w.getPosY(0)
  return y > 0.5 && y < 1.2
})

failed ||= !runScenario('wasm ball-on-capsule', (w) => {
  w.setGravity(0, -9.81, 0)
  w.addStaticCapsule(0, 1, 0, 0.4, 0.5, 0, 0, 0, 1, 0.4, 0.2)
  w.createRigidBody(0, 3, 0, 0, 0, 0, 1, 0.2, 0.5, 0.02, 0, 0, 0.5, 0.2, 0.1)
}, (w) => {
  const y = w.getPosY(0)
  return y > 1.0 && y < 3.5
})

failed ||= !runScenario('wasm ball+bumper drop', (w) => {
  w.setGravity(0, -9.81, -5)
  w.addStaticPlane(0, 1, 0, 0, 0.18, 1)
  w.createRigidBody(0, 2, 0, 0, 0, 0, 1, 0.25, 0.76, 0.1, 0, 0, 0.5, 0.14, 0.18)
  w.createRigidBody(0, 0.5, 0, 0, 0, 0, 0, 0.4, 0.94, 0, 1, 0, 0.5, 0.05, 0)
}, (w) => {
  const y = w.getPosY(0)
  return y < 2.0 && y > 0.3
})

failed ||= !runScenario('wasm kinematic capsule flings ball', (w) => {
  w.setGravity(0, 0, 0)
  w.createRigidBody(0, 1, 0, 5, 0, 0, 0, 0.4, 0.5, 0, 2, 1, 0.5, 0.2, 0)
  w.createRigidBody(0.58, 1, 0, 0, 0, 0, 1, 0.2, 0.5, 0, 0, 0, 0.5, 0.2, 0.1)
}, (w) => {
  return w.getVelX(1) > 1.0
})

failed ||= !runScenario('wasm spinning ball picks up tangential velocity', (w) => {
  w.setGravity(0, 0, 0)
  w.setRollingResistance(0)
  w.addStaticPlane(-1, 0, 0, -1, 0.8, 1)
  const id = w.createRigidBody(0.7, 0, 0, 2, 0, 0, 1, 0.25, 0.4, 0, 0, 0, 0.5, 0.8, 0)
  w.setAngularVelocity(id, 0, 10, 0)
}, (w) => {
  return w.getVelZ(0) > 0.15 && w.getAngVelY(0) < 10
})

// Side-by-side Rapier compare for the same spinning-ball / wall IC.
// Sequential-impulse vs Rapier's solver will not match bit-exactly; slack is
// documented below. μ_a = μ_b = 0.8 so Average and GeometricMean coincide.
{
  const dt = 1 / 60
  const steps = 120
  const vzSlack = 0.25
  const wySlack = 0.75

  const wasm = new Module.PhysicsWorld()
  wasm.setGravity(0, 0, 0)
  wasm.setRollingResistance(0)
  wasm.addStaticPlane(-1, 0, 0, -1, 0.8, 1)
  const wasmId = wasm.createRigidBody(0.7, 0, 0, 2, 0, 0, 1, 0.25, 0.4, 0, 0, 0, 0.5, 0.8, 0)
  wasm.setAngularVelocity(wasmId, 0, 10, 0)

  let rapierVz = null
  let rapierWy = null
  try {
    const RAPIER = await import('@dimforge/rapier3d-compat/rapier.es.js')
    try {
      await RAPIER.init({})
    } catch {
      try { await RAPIER.init() } catch { /* WASM already ready in some runners */ }
    }
    const rw = new RAPIER.World({ x: 0, y: 0, z: 0 })
    rw.integrationParameters.dt = dt
    // Inner face at x = 1, matching the WASM plane n·x = -1 with n = (-1,0,0).
    rw.createCollider(
      RAPIER.ColliderDesc.cuboid(0.5, 10, 10)
        .setTranslation(1.5, 0, 0)
        .setFriction(0.8)
        .setRestitution(0.4)
    )
    const rb = rw.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(0.7, 0, 0)
        .setLinvel(2, 0, 0)
        .setAngvel({ x: 0, y: 10, z: 0 })
        .setLinearDamping(0)
        .setAngularDamping(0)
        .setGravityScale(0)
    )
    rw.createCollider(
      RAPIER.ColliderDesc.ball(0.25).setFriction(0.8).setRestitution(0.4).setMass(1),
      rb
    )
    for (let i = 0; i < steps; i++) {
      wasm.step(dt)
      rw.step()
    }
    rapierVz = rb.linvel().z
    rapierWy = rb.angvel().y
    rw.free()
  } catch (err) {
    wasm.delete()
    console.error('Rapier init/step failed for spinning-ball compare:', err)
    failed = true
    console.log('FAIL wasm/rapier spinning-ball english')
  }

  if (rapierVz !== null) {
    const wasmVz = wasm.getVelZ(0)
    const wasmWy = wasm.getAngVelY(0)
    wasm.delete()
    const ok = wasmVz > 0.1 && rapierVz > 0.1
      && wasmWy < 10 && rapierWy < 10
      && Math.abs(wasmVz - rapierVz) <= vzSlack
      && Math.abs(wasmWy - rapierWy) <= wySlack
    console.log(
      `${ok ? 'PASS' : 'FAIL'} wasm/rapier spinning-ball english ` +
      `(vz wasm=${wasmVz.toFixed(3)} rapier=${rapierVz.toFixed(3)} ` +
      `wy wasm=${wasmWy.toFixed(3)} rapier=${rapierWy.toFixed(3)})`
    )
    if (!ok) failed = true
  }
}

function readContacts(mod, world) {
  const count = world.getContactCount()
  const ptr = world.getContactBufferPtr()
  if (!count || ptr == null) return []
  const heap = mod.HEAPF32
  if (!heap) throw new Error('Module.HEAPF32 missing — cannot drain contact buffer')
  const start = ptr >> 2
  const out = []
  for (let i = 0; i < count; i++) {
    const o = start + i * 12
    out.push({
      id1: heap[o],
      id2: heap[o + 1],
      nx: heap[o + 2],
      ny: heap[o + 3],
      nz: heap[o + 4],
      impulse: heap[o + 8],
      phase: heap[o + 9],
      sub: heap[o + 11],
    })
  }
  return out
}

// Rapier drainCollisionEvents emits begin/end only (`started` true then false).
// WASM Enter=0 / Exit=2 must match that edge order for a scripted rest-then-lift.
{
  const world = new Module.PhysicsWorld()
  world.setGravity(0, -9.81, 0)
  world.addStaticPlane(0, 1, 0, 0, 0.2, 1)
  world.createRigidBody(0, 0.25, 0, 0, 0, 0, 1, 0.25, 0, 0.05, 0, 0, 0.5, 0.5, 0.15)

  const planePhases = []
  for (let i = 0; i < 30; i++) {
    world.step(1 / 60)
    for (const c of readContacts(Module, world)) {
      if (c.id1 === -1 || c.id2 === -1) planePhases.push(c.phase)
    }
  }
  world.setBodyPosition(0, 0, 10, 0)
  world.setVelocity(0, 0, 0, 0)
  world.step(1 / 60)
  for (const c of readContacts(Module, world)) {
    if (c.id1 === -1 || c.id2 === -1) planePhases.push(c.phase)
  }
  world.delete()

  const edges = planePhases.filter((p) => p === 0 || p === 2)
  const rapierExpected = [0, 2] // Enter then Exit — Rapier begin/end
  const ok = edges.length >= 2 && edges[0] === rapierExpected[0] && edges[edges.length - 1] === rapierExpected[1]
    && planePhases.filter((p) => p === 0).length === 1
    && planePhases.some((p) => p === 1)
  console.log(`${ok ? 'PASS' : 'FAIL'} wasm/rapier enter-exit ordering (edges=${JSON.stringify(edges)} phases=${JSON.stringify(planePhases)})`)
  if (!ok) failed = true
}

{
  const world = new Module.PhysicsWorld()
  world.setGravity(0, 0, 0)
  const id = world.createRigidBody(0, 0, 0, 0, 0, 0, 1, 0.2, 0.4, 0, 0, 0, 0.5, 0.2, 0)
  const hid = world.createHinge(id, 0, 0, 0, 0, 1, 0, -3, 3)
  world.setHingeMotor(hid, 2, 50)
  for (let i = 0; i < 30; i++) world.step(1 / 60)
  const wy = world.getAngVelY(id)
  const ok = Math.abs(wy - 2) < 0.2 && Number.isFinite(world.getHingeAngle(hid))
  console.log(`${ok ? 'PASS' : 'FAIL'} wasm hinge motor omega (wy=${wy.toFixed(3)})`)
  if (!ok) failed = true
  world.delete()
}

// #383 Slice A — kinematic OBB mover: a rising piston must launch a resting ball.
{
  const world = new Module.PhysicsWorld()
  world.setGravity(0, -9.81, 0)
  const piston = world.addKinematicMover(0, 0, 0, 1, 0.1, 1, 0, 0, 0, 1, 0.3, 0.2)
  world.createRigidBody(0, 0.3, 0, 0, 0, 0, 1, 0.2, 0.3, 0, 0, 0, 0.5, 0.2, 0.1)
  for (let i = 0; i < 15; i++) world.step(1 / 60)
  const riseDist = 0.05
  const pistonVy = riseDist / (1 / 60)
  world.setNextKinematicTransform(piston, 0, riseDist, 0, 0, 0, 0, 1)
  world.step(1 / 60)
  const vy = world.getVelY(0)
  const ok = vy > pistonVy * 0.5
  console.log(`${ok ? 'PASS' : 'FAIL'} wasm kinematic mover launches resting ball (vy=${vy.toFixed(3)}, pistonVy=${pistonVy.toFixed(3)})`)
  if (!ok) failed = true
  world.delete()
}

// #383 Slice A — sensor volume: crossing ball emits exactly one Enter + one Exit, zero impulse.
{
  const world = new Module.PhysicsWorld()
  world.setGravity(0, 0, 0)
  const sensorId = world.addSensorVolume(0, 0, 0, 0.5, 0.5, 0.5, 0, 0, 0, 1)
  world.createRigidBody(-2, 0, 0, 2, 0, 0, 1, 0.1, 0.5, 0, 0, 0, 0.5, 0.5, 0)

  let enters = 0, exits = 0, impulseSeen = false
  for (let i = 0; i < 120; i++) {
    world.step(1 / 60)
    for (const c of readContacts(Module, world)) {
      if (c.id2 !== sensorId) continue
      if (c.impulse !== 0) impulseSeen = true
      if (c.phase === 0) enters++
      if (c.phase === 2) exits++
    }
  }
  const ok = enters === 1 && exits === 1 && !impulseSeen
  console.log(`${ok ? 'PASS' : 'FAIL'} wasm sensor volume enter/exit (enters=${enters} exits=${exits} impulseSeen=${impulseSeen})`)
  if (!ok) failed = true
  world.delete()
}

// #383 Slice A — collision-group filter: mutually exclusive masks never pair.
{
  const world = new Module.PhysicsWorld()
  world.setGravity(0, 0, 0)
  const a = world.createRigidBody(0, 0, 0, 0, 0, 0, 1, 0.3, 0.5, 0, 0, 0, 0.5, 0.2, 0.1)
  const b = world.createRigidBody(0.1, 0, 0, 0, 0, 0, 1, 0.3, 0.5, 0, 0, 0, 0.5, 0.2, 0.1)
  world.setCollisionGroups(a, 0x1, 0x1)
  world.setCollisionGroups(b, 0x2, 0x2)
  for (let i = 0; i < 5; i++) world.step(1 / 60)
  const ok = world.getContactCount() === 0
  console.log(`${ok ? 'PASS' : 'FAIL'} wasm filtered bodies never pair (contactCount=${world.getContactCount()})`)
  if (!ok) failed = true
  world.delete()
}

// #383 Slice B — static cylinder: side wall, end cap and rim all reflect.
{
  const world = new Module.PhysicsWorld()
  world.setGravity(0, 0, 0)
  const cylId = world.addStaticCylinder(0, 0, 0, 0.5, 2, 0, 0, 0, 1, 0.9, 0)
  world.createRigidBody(1.2, 0, 0, -4, 0, 0, 1, 0.1, 0.9, 0, 0, 0, 0.5, 0, 0)

  let normalX = null
  for (let i = 0; i < 60; i++) {
    world.step(1 / 60)
    for (const c of readContacts(Module, world)) {
      if (c.id2 === cylId && normalX === null) normalX = c.nx
    }
  }
  const vx = world.getVelX(0)
  const ok = cylId === -5000 && normalX !== null && Math.abs(normalX - 1) < 1e-3 && vx > 0.5
  console.log(`${ok ? 'PASS' : 'FAIL'} wasm static cylinder side reflect (id=${cylId} nx=${normalX} vx=${vx.toFixed(3)})`)
  if (!ok) failed = true
  world.delete()
}

{
  const world = new Module.PhysicsWorld()
  world.setGravity(0, 0, 0)
  const cylId = world.addStaticCylinder(0, 0, 0, 2, 0.5, 0, 0, 0, 1, 0.9, 0)
  world.createRigidBody(0.2, 1.5, 0, 0, -4, 0, 1, 0.1, 0.9, 0, 0, 0, 0.5, 0, 0)

  let normalY = null
  for (let i = 0; i < 60; i++) {
    world.step(1 / 60)
    for (const c of readContacts(Module, world)) {
      if (c.id2 === cylId && normalY === null) normalY = c.ny
    }
  }
  const vy = world.getVelY(0)
  const ok = normalY !== null && Math.abs(normalY - 1) < 1e-3 && vy > 0.5
  console.log(`${ok ? 'PASS' : 'FAIL'} wasm static cylinder end-cap reflect (ny=${normalY} vy=${vy.toFixed(3)})`)
  if (!ok) failed = true
  world.delete()
}

{
  const world = new Module.PhysicsWorld()
  world.setGravity(0, 0, 0)
  const R = 1, H = 0.5, d = Math.SQRT1_2
  const cylId = world.addStaticCylinder(0, 0, 0, R, H, 0, 0, 0, 1, 0.6, 0)
  world.createRigidBody(R + d * 0.9, H + d * 0.9, 0, -4 * d, -4 * d, 0, 1, 0.1, 0.6, 0, 0, 0, 0.5, 0, 0)

  let n = null
  for (let i = 0; i < 60; i++) {
    world.step(1 / 60)
    for (const c of readContacts(Module, world)) {
      if (c.id2 === cylId && n === null) n = { x: c.nx, y: c.ny, z: c.nz }
    }
  }
  const len = n ? Math.hypot(n.x, n.y, n.z) : 0
  const ok = n !== null && Number.isFinite(len) && Math.abs(len - 1) < 1e-3
    && n.x > 0.2 && n.y > 0.2 && Math.abs(n.z) < 1e-3
  console.log(`${ok ? 'PASS' : 'FAIL'} wasm static cylinder rim normal (n=${JSON.stringify(n)} |n|=${len.toFixed(4)})`)
  if (!ok) failed = true
  world.delete()
}

{
  const world = new Module.PhysicsWorld()
  world.setGravity(0, 0, 0)
  const sphId = world.addStaticSphere(0, 0, 0, 0.5, 0.9, 0)
  world.createRigidBody(0, 0, 1.2, 0, 0, -4, 1, 0.1, 0.9, 0, 0, 0, 0.5, 0, 0)

  let normalZ = null
  for (let i = 0; i < 60; i++) {
    world.step(1 / 60)
    for (const c of readContacts(Module, world)) {
      if (c.id2 === sphId && normalZ === null) normalZ = c.nz
    }
  }
  const vz = world.getVelZ(0)
  const ok = sphId === -8000 && normalZ !== null && Math.abs(normalZ - 1) < 1e-3 && vz > 0.5
  console.log(`${ok ? 'PASS' : 'FAIL'} wasm static sphere reflect (id=${sphId} nz=${normalZ} vz=${vz.toFixed(3)})`)
  if (!ok) failed = true
  world.delete()
}

{
  const world = new Module.PhysicsWorld()
  world.setGravity(0, 0, 0)
  const cylId = world.addStaticCylinder(0, 0, 0, 1, 2, 0, 0, 0, 1, 0.9, 0)
  const sphId = world.addStaticSphere(0, 6, 0, 1, 0.9, 0)
  world.setCollisionGroups(cylId, 0x0100, 0x0001)
  world.setCollisionGroups(sphId, 0x0100, 0x0001)
  const ghostA = world.createRigidBody(2, 0, 0, -4, 0, 0, 1, 0.1, 0.9, 0, 0, 0, 0.5, 0, 0)
  const ghostB = world.createRigidBody(2, 6, 0, -4, 0, 0, 1, 0.1, 0.9, 0, 0, 0, 0.5, 0, 0)
  world.setCollisionGroups(ghostA, 0x0004, 0x0002)
  world.setCollisionGroups(ghostB, 0x0004, 0x0002)

  let hits = 0
  for (let i = 0; i < 60; i++) {
    world.step(1 / 60)
    for (const c of readContacts(Module, world)) {
      if (c.id2 === cylId || c.id2 === sphId) hits++
    }
  }
  const ok = hits === 0 && world.getPosX(0) < -1 && world.getPosX(1) < -1
  console.log(`${ok ? 'PASS' : 'FAIL'} wasm filtered static cylinder/sphere pass-through (hits=${hits})`)
  if (!ok) failed = true
  world.delete()
}

{
  const world = new Module.PhysicsWorld()
  world.setGravity(0, 0, 0)
  const boxId = world.addStaticBox(0, 0, 0, 1, 1, 1, 0, 0, 0, 1, 0.9, 0)
  world.addStaticCylinder(0, 6, 0, 1, 2, 0, 0, 0, 1, 0.9, 0)
  world.addStaticSphere(0, 12, 0, 1, 0.9, 0)
  world.createRigidBody(4, 0, 0, -4, 0, 0, 1, 0.1, 0.9, 0, 0, 0, 0.5, 0, 0)

  let hitBefore = false
  for (let i = 0; i < 60; i++) {
    world.step(1 / 60)
    for (const c of readContacts(Module, world)) {
      if (c.id2 === boxId) hitBefore = true
    }
  }

  world.clearStaticGeometry()
  const reBoxId = world.addStaticBox(0, 40, 0, 1, 1, 1, 0, 0, 0, 1, 0.9, 0)
  world.setBodyPosition(0, 4, 0, 0)
  world.setVelocity(0, -4, 0, 0)
  let hitAfter = false
  for (let i = 0; i < 120; i++) {
    world.step(1 / 60)
    for (const c of readContacts(Module, world)) {
      if (c.id2 === boxId) hitAfter = true
    }
  }
  const x = world.getPosX(0)
  const ok = hitBefore && !hitAfter && reBoxId === boxId && x < -3
  console.log(
    `${ok ? 'PASS' : 'FAIL'} wasm clearStaticGeometry drops statics ` +
    `(hitBefore=${hitBefore} hitAfter=${hitAfter} reBoxId=${reBoxId} x=${x.toFixed(3)})`
  )
  if (!ok) failed = true
  world.delete()
}

// ---------------------------------------------------------------------------
// #383 Slice B — adventure geometry
// ---------------------------------------------------------------------------

/** Upload a triangle mesh through the heap, as PhysicsModule.ts does. */
function addMesh(world, vertices, indices, restitution = 0.1, friction = 0.05, doubleSided = false) {
  const vPtr = Module._malloc(vertices.byteLength)
  const iPtr = Module._malloc(indices.byteLength)
  Module.HEAPF32.set(vertices, vPtr >> 2)
  Module.HEAPU32.set(indices, iPtr >> 2)
  const id = world.addStaticTriangleMesh(
    vPtr, vertices.length / 3, iPtr, indices.length, restitution, friction, doubleSided
  )
  Module._free(vPtr)
  Module._free(iPtr)
  return id
}

/** Flat quad tilted `slopeDeg` about X, split on the 0–2 diagonal; +z is downhill. */
function rampMesh(halfWidth, halfLength, slopeDeg, centreY) {
  const s = Math.sin((slopeDeg * Math.PI) / 180)
  const c = Math.cos((slopeDeg * Math.PI) / 180)
  const corner = (x, z) => [x, centreY - z * s, z * c]
  return {
    vertices: Float32Array.from([
      ...corner(-halfWidth, -halfLength),
      ...corner(halfWidth, -halfLength),
      ...corner(halfWidth, halfLength),
      ...corner(-halfWidth, halfLength),
    ]),
    indices: Uint32Array.from([0, 3, 2, 0, 2, 1]),
  }
}

// Static cylinder: a ball dropped on a pin cap comes to rest on it.
failed ||= !runScenario('wasm ball rests on a static cylinder', (w) => {
  w.setGravity(0, -9.81, 0)
  w.addStaticCylinder(0, 0.5, 0, 0.6, 0.5, 0, 0, 0, 1, 0.1, 0.4)
  w.createRigidBody(0, 2, 0, 0, 0, 0, 1, 0.2, 0.1, 0, 0, 0, 0.5, 0.2, 0.1)
}, (w) => Math.abs(w.getPosY(0) - 1.2) < 0.08)

// Triangle mesh: a ball must roll downhill on a 15° ramp, not fall through it.
failed ||= !runScenario('wasm ball rolls down a triangle-mesh ramp', (w) => {
  w.setGravity(0, -9.81, 0)
  w.setRollingResistance(0)
  const { vertices, indices } = rampMesh(4, 6, 15, 2)
  addMesh(w, vertices, indices)
  w.createRigidBody(0, 3.35, -4, 0, 0, 0, 1, 0.2, 0.1, 0, 0, 0, 0.5, 0.05, 0.1)
}, (w) => w.getPosZ(0) > -3 && w.getVelZ(0) > 0.5 && w.getPosY(0) > 0)

// One-sidedness: approaching a mesh from behind its face must not collide.
failed ||= !runScenario('wasm one-sided mesh ignores contact from behind', (w) => {
  w.setGravity(0, 0, 0)
  const { vertices, indices } = rampMesh(4, 4, 0, 1)
  addMesh(w, vertices, indices)
  w.createRigidBody(0, 0, 0, 0, 3, 0, 1, 0.2, 0.5, 0, 0, 0, 0.5, 0.2, 0.1)
}, (w) => w.getPosY(0) > 1.5 && Math.abs(w.getVelY(0) - 3) < 0.1)

// Shaped sensors: a cylinder column fires exactly one enter and one exit.
{
  const world = new Module.PhysicsWorld()
  world.setGravity(0, 0, 0)
  const sensorId = world.addSensorVolumeShaped(1, 0, 0, 0, 0.5, 2, 0.5, 0, 0, 0, 1)
  world.createRigidBody(-2, 0, 0, 2, 0, 0, 1, 0.1, 0.5, 0, 0, 0, 0.5, 0.5, 0)

  let enters = 0, exits = 0, impulseSeen = false
  for (let i = 0; i < 120; i++) {
    world.step(1 / 60)
    for (const c of readContacts(Module, world)) {
      if (c.id2 !== sensorId) continue
      if (c.impulse !== 0) impulseSeen = true
      if (c.phase === 0) enters++
      if (c.phase === 2) exits++
    }
  }
  const ok = enters === 1 && exits === 1 && !impulseSeen
  console.log(`${ok ? 'PASS' : 'FAIL'} wasm cylinder sensor enter/exit (enters=${enters} exits=${exits})`)
  if (!ok) failed = true
  world.delete()
}

// #383 Slice B — static handle families are spaced 1000 apart, so overrunning
// one must be refused rather than aliasing the next family's base.
{
  const world = new Module.PhysicsWorld()
  let last = 0
  for (let i = 0; i < 1000; i++) {
    last = world.addStaticCylinder(i * 0.01, 0, 0, 0.1, 0.1, 0, 0, 0, 1, 0.4, 0.2)
  }
  const dropsBefore = world.getDroppedStaticCount()
  const overflow = world.addStaticCylinder(0, 0, 0, 0.1, 0.1, 0, 0, 0, 1, 0.4, 0.2)
  const sphere = world.addStaticSphere(0, 0, 0, 0.1, 0.4, 0.2)
  const ok = last === -5999 && dropsBefore === 0 && overflow > 0
    && world.getDroppedStaticCount() === 1 && sphere === -8000
  console.log(
    `${ok ? 'PASS' : 'FAIL'} wasm static handle family capacity ` +
    `(last=${last} overflow=${overflow} drops=${world.getDroppedStaticCount()} sphere=${sphere})`
  )
  if (!ok) failed = true
  world.delete()
}

// Kinematic cylinder platter drags a resting ball around with it.
{
  const world = new Module.PhysicsWorld()
  world.setGravity(0, -9.81, 0)
  const platter = world.addKinematicMoverShaped(1, 0, 0, 0, 2, 0.2, 2, 0, 0, 0, 1, 0, 1)
  world.createRigidBody(1, 0.45, 0, 0, 0, 0, 1, 0.2, 0, 0, 0, 0, 0.5, 1, 0.1)
  for (let i = 0; i < 20; i++) world.step(1 / 60)

  let angle = 0
  for (let i = 0; i < 40; i++) {
    angle += 2 * (1 / 60)
    world.setNextKinematicTransform(platter, 0, 0, 0, 0, Math.sin(angle / 2), 0, Math.cos(angle / 2))
    world.step(1 / 60)
  }
  // Right-handed spin about +Y carries +X toward -Z.
  const vz = world.getVelZ(0)
  const ok = vz < -0.3
  console.log(`${ok ? 'PASS' : 'FAIL'} wasm kinematic cylinder platter drags ball (vz=${vz.toFixed(3)})`)
  if (!ok) failed = true
  world.delete()
}

// Force field: an updraft lifts a ball against gravity, mass-independently.
failed ||= !runScenario('wasm force field lifts ball against gravity', (w) => {
  w.setGravity(0, -9.81, 0)
  w.addForceField(0, 5, 0, 2, 5, 2, 0, 0, 0, 1, 0, 20, 0, 0, true)
  w.createRigidBody(0, 2, 0, 0, 0, 0, 1, 0.2, 0.1, 0, 0, 0, 0.5, 0.2, 0.1)
  w.createRigidBody(1, 2, 0, 0, 0, 0, 8, 0.2, 0.1, 0, 0, 0, 0.5, 0.2, 0.1)
}, (w) => w.getPosY(0) > 2.5 && Math.abs(w.getPosY(0) - w.getPosY(1)) < 0.05)

// Axis-pull well: a ball inside is drawn horizontally toward the axis and never
// lifted; a ball outside the radius is untouched.
failed ||= !runScenario('wasm axis-pull field draws ball toward its axis', (w) => {
  w.setGravity(0, 0, 0)
  // px,py,pz, radius, halfHeight, strength, acceleration
  w.addAxisPullField(0, 0.5, 0, 3, 2, 10, true)
  w.createRigidBody(1, 0.5, 0, 0, 0, 0, 1, 0.2, 0.1, 0, 0, 0, 0.5, 0.2, 0.1)
  w.createRigidBody(5, 0.5, 0, 0, 0, 0, 1, 0.2, 0.1, 0, 0, 0, 0.5, 0.2, 0.1)
}, (w) => Math.abs(w.getPosX(0) - 1) > 0.05
  && Math.abs(w.getPosY(0) - 0.5) < 1e-3
  && Math.abs(w.getPosZ(0)) < 1e-3
  && Math.abs(w.getPosX(1) - 5) < 1e-6)

// Magnet: a ball crossing a point-pull field is caught and held near its centre;
// one that passes outside the radius is untouched.
failed ||= !runScenario('wasm point-pull field catches and holds a ball', (w) => {
  w.setGravity(0, 0, 0)
  // px,py,pz, radius, strength, maxPull, damping, acceleration
  w.addPointPullField(0, 0.5, 0, 2.5, 120, 40, 6, true)
  w.createRigidBody(2, 0.5, 0.4, -6, 0, 0, 1, 0.2, 0.1, 0, 0, 0, 0.5, 0.2, 0.1)
  w.createRigidBody(5, 0.5, 0.4, -1, 0, 0, 1, 0.2, 0.1, 0, 0, 0, 0.5, 0.2, 0.1)
}, (w) => Math.hypot(w.getPosX(0), w.getPosY(0) - 0.5, w.getPosZ(0)) < 0.2
  && w.getVelX(1) === -1)

// Dynamic box: a crate settles on a static box instead of sinking or exploding.
failed ||= !runScenario('wasm dynamic box rests on a static box', (w) => {
  w.setGravity(0, -9.81, 0)
  w.addStaticBox(0, -0.5, 0, 5, 0.5, 5, 0, 0, 0, 1, 0.1, 0.6)
  w.createBoxBody(0, 1, 0, 0, 0, 0, 2, 0.3, 0.3, 0.3, 0, 0.02, 0, 0.6, 0.1)
}, (w) => Math.abs(w.getPosY(0) - 0.3) < 0.1 && Math.abs(w.getVelY(0)) < 0.3)

// clearStaticGeometry: a track switch must not leave the old geometry behind.
{
  const world = new Module.PhysicsWorld()
  world.setGravity(0, -9.81, 0)
  world.addStaticBox(0, 0, 0, 5, 0.5, 5, 0, 0, 0, 1, 0.1, 0.4)
  const ball = world.createRigidBody(0, 2, 0, 0, 0, 0, 1, 0.2, 0.1, 0, 0, 0, 0.5, 0.2, 0.1)
  for (let i = 0; i < 90; i++) world.step(1 / 60)
  const restedY = world.getPosY(ball)

  world.clearStaticGeometry()
  world.setBodyPosition(ball, 0, 2, 0)
  world.setVelocity(ball, 0, 0, 0)
  for (let i = 0; i < 90; i++) world.step(1 / 60)
  const fellY = world.getPosY(ball)

  const ok = Math.abs(restedY - 0.7) < 0.1 && fellY < -3
  console.log(`${ok ? 'PASS' : 'FAIL'} wasm clearStaticGeometry removes colliders (rested=${restedY.toFixed(2)} fell=${fellY.toFixed(2)})`)
  if (!ok) failed = true
  world.delete()
}

// Repeated track switches must not leak geometry: the same scene rebuilt five
// times has to behave identically to the first build.
{
  const world = new Module.PhysicsWorld()
  world.setGravity(0, -9.81, 0)
  const ball = world.createRigidBody(0, 3, 0, 0, 0, 0, 1, 0.2, 0.1, 0, 0, 0, 0.5, 0.4, 0.1)
  const verts = Float32Array.from([-4, 1, -4, 4, 1, -4, 4, 1, 4, -4, 1, 4])
  const idx = Uint32Array.from([0, 3, 2, 0, 2, 1])

  const rested = []
  const contacts = []
  for (let cycle = 0; cycle < 5; cycle++) {
    world.clearStaticGeometry()
    addMesh(world, verts, idx, 0.1, 0.4)
    world.addStaticCylinder(1, 1.5, 0, 0.3, 0.5, 0, 0, 0, 1, 0.5, 0.3)
    world.addSensorVolumeShaped(0, -2, 1.5, 0, 0.5, 0.5, 0.5, 0, 0, 0, 1)
    world.setBodyPosition(ball, 0, 3, 0)
    world.setVelocity(ball, 0, 0, 0)
    for (let i = 0; i < 60; i++) world.step(1 / 60)
    rested.push(world.getPosY(ball))
    contacts.push(world.getContactCount())
  }
  const ok = rested.every((y) => Math.abs(y - rested[0]) < 1e-4) &&
             contacts.every((c) => c === contacts[0])
  console.log(
    `${ok ? 'PASS' : 'FAIL'} wasm repeated track switches leak no geometry ` +
    `(restY=[${rested.map((y) => y.toFixed(3)).join(',')}] contacts=[${contacts.join(',')}])`
  )
  if (!ok) failed = true
  world.delete()
}

// Side-by-side against Rapier: same 15° ramp as a trimesh in both engines.
// Tolerance is loose on purpose — the two solvers differ in detail; what must
// agree is that the ball stays on the surface and runs downhill at a similar rate.
{
  const dt = 1 / 60
  const steps = 120
  const { vertices, indices } = rampMesh(4, 6, 15, 2)

  const wasm = new Module.PhysicsWorld()
  wasm.setGravity(0, -9.81, 0)
  wasm.setRollingResistance(0)
  addMesh(wasm, vertices, indices)
  wasm.createRigidBody(0, 3.35, -4, 0, 0, 0, 1, 0.2, 0.1, 0, 0, 0, 0.5, 0.05, 0.1)

  let rapierZ = null
  try {
    const RAPIER = await import('@dimforge/rapier3d-compat/rapier.es.js')
    try {
      await RAPIER.init({})
    } catch {
      try { await RAPIER.init() } catch { /* WASM already ready in some runners */ }
    }
    const rw = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    rw.integrationParameters.dt = dt
    rw.createCollider(
      RAPIER.ColliderDesc.trimesh(vertices, indices).setFriction(0.05).setRestitution(0.1)
    )
    const rb = rw.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(0, 3.35, -4)
        .setLinearDamping(0)
        .setAngularDamping(0.1)
    )
    rw.createCollider(
      RAPIER.ColliderDesc.ball(0.2).setFriction(0.05).setRestitution(0.1).setMass(1),
      rb
    )
    for (let i = 0; i < steps; i++) {
      wasm.step(dt)
      rw.step()
    }
    rapierZ = rb.translation().z
  } catch (err) {
    for (let i = 0; i < steps; i++) wasm.step(dt)
    console.log(`SKIP wasm/rapier mesh ramp (rapier unavailable: ${err?.message ?? err})`)
  }

  const wasmZ = wasm.getPosZ(0)
  const wasmY = wasm.getPosY(0)
  const onSurface = wasmY > 2 - wasmZ * Math.tan((15 * Math.PI) / 180) - 0.15
  if (rapierZ === null) {
    const ok = wasmZ > -3 && onSurface
    console.log(`${ok ? 'PASS' : 'FAIL'} wasm mesh ramp (no rapier) (z=${wasmZ.toFixed(3)})`)
    if (!ok) failed = true
  } else {
    const bothDownhill = wasmZ > -4 && rapierZ > -4
    const ok = bothDownhill && onSurface && Math.abs(wasmZ - rapierZ) < 2.0
    console.log(
      `${ok ? 'PASS' : 'FAIL'} wasm/rapier mesh ramp downhill ` +
      `(wasmZ=${wasmZ.toFixed(3)} rapierZ=${rapierZ.toFixed(3)})`
    )
    if (!ok) failed = true
  }
  wasm.delete()
}

// #420 — runtime body type: Dynamic → Kinematic → Dynamic keeps mass, ignores
// gravity while held, and releases with the last kinematic velocity
// (native reference: native/tests/kinematic_body_test.cpp).
{
  const world = new Module.PhysicsWorld()
  world.setGravity(0, -9.81, 0)
  const id = world.createRigidBody(0, 1, 0, 0, 0, 0, 2, 0.25, 0.5, 0, 0, 0, 0.5, 0.2, 0)
  world.setBodyType(id, 2)
  const heldType = world.getBodyType(id)
  world.applyImpulse(id, 5, 0, 0)
  for (let i = 0; i < 30; i++) world.step(1 / 60)
  const heldY = world.getPosY(id)
  const heldVx = world.getVelX(id)

  const delta = 0.02
  for (let i = 1; i <= 6; i++) {
    world.setNextKinematicTransform(id, delta * i, 1, 0, 0, 0, 0, 1)
    world.step(1 / 60)
  }
  const followedX = world.getPosX(id)
  world.setBodyType(id, 0)
  const releaseVx = world.getVelX(id)
  world.applyImpulse(id, 2, 0, 0)
  const massVx = world.getVelX(id) - releaseVx

  const ok = heldType === 2 && Math.abs(heldY - 1) < 1e-6 && heldVx === 0
    && Math.abs(followedX - delta * 6) < 1e-5
    && Math.abs(releaseVx - delta * 60) < 1e-3
    && Math.abs(massVx - 1) < 1e-5
    && world.getBodyType(id) === 0 && world.getBodyType(999) === -1
  console.log(
    `${ok ? 'PASS' : 'FAIL'} wasm runtime body type capture/release ` +
    `(heldY=${heldY.toFixed(4)} followedX=${followedX.toFixed(4)} releaseVx=${releaseVx.toFixed(3)} dv=${massVx.toFixed(3)})`
  )
  if (!ok) failed = true
  world.delete()
}

// #420 — a captured (kinematic) ball is a wall to a rolling ball, and never
// collides with static geometry itself.
{
  const world = new Module.PhysicsWorld()
  world.setGravity(0, -9.81, 0)
  world.addStaticPlane(0, 1, 0, 0, 0.3, 1)
  const held = world.createRigidBody(0, 0.25, 0, 0, 0, 0, 1, 0.25, 0.5, 0, 0, 0, 0.5, 0.2, 0)
  const roller = world.createRigidBody(-1.2, 0.25, 0, 8, 0, 0, 1, 0.25, 0.5, 0, 0, 0, 0.5, 0.2, 0)
  world.setBodyType(held, 2)
  let hit = false
  let planeHitByHeld = false
  for (let i = 0; i < 30; i++) {
    world.setNextKinematicTransform(held, 0, 0.25, 0, 0, 0, 0, 1)
    world.step(1 / 60)
    for (const c of readContacts(Module, world)) {
      if ((c.id1 === held && c.id2 === roller) || (c.id1 === roller && c.id2 === held)) hit = true
      if (c.id1 === held && c.id2 === -1) planeHitByHeld = true
    }
  }
  const ok = hit && !planeHitByHeld && world.getVelX(roller) < 0
    && Math.abs(world.getPosX(held)) < 1e-6 && world.getPosX(roller) < 0
  console.log(`${ok ? 'PASS' : 'FAIL'} wasm captured ball deflects a roller (rollerVx=${world.getVelX(roller).toFixed(3)})`)
  if (!ok) failed = true
  world.delete()
}

// #420 — static cone (ball-trap funnel) vs Rapier's own cone: a ball fired at
// the slant deflects out and up along the slant normal (2h, R)/L.
{
  const dt = 1 / 60
  const wasm = new Module.PhysicsWorld()
  wasm.setGravity(0, 0, 0)
  const coneId = wasm.addStaticCone(0, 0, 0, 1, 1, 0, 0, 0, 1, 0.5, 0)
  wasm.createRigidBody(2, 0, 0, -4, 0, 0, 1, 0.1, 0.5, 0, 0, 0, 0.5, 0, 0)
  let n = null
  for (let i = 0; i < 60; i++) {
    wasm.step(dt)
    for (const c of readContacts(Module, wasm)) {
      if (c.id2 === coneId && n === null) n = { x: c.nx, y: c.ny, z: c.nz }
    }
  }
  const wasmV = { x: wasm.getVelX(0), y: wasm.getVelY(0) }
  wasm.delete()
  const inv = 1 / Math.sqrt(5)
  let ok = coneId === -9000 && n !== null
    && Math.abs(n.x - 2 * inv) < 2e-2 && Math.abs(n.y - inv) < 2e-2 && Math.abs(n.z) < 1e-3
    && wasmV.x > 0 && wasmV.y > 0

  let rapierV = null
  try {
    const RAPIER = await import('@dimforge/rapier3d-compat/rapier.es.js')
    try { await RAPIER.init({}) } catch { try { await RAPIER.init() } catch { /* already ready */ } }
    const rw = new RAPIER.World({ x: 0, y: 0, z: 0 })
    rw.integrationParameters.dt = dt
    rw.createCollider(RAPIER.ColliderDesc.cone(1, 1).setRestitution(0.5).setFriction(0))
    const rb = rw.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setTranslation(2, 0, 0).setLinvel(-4, 0, 0).setLinearDamping(0),
    )
    rw.createCollider(RAPIER.ColliderDesc.ball(0.1).setRestitution(0.5).setFriction(0).setMass(1), rb)
    for (let i = 0; i < 60; i++) rw.step()
    rapierV = { x: rb.linvel().x, y: rb.linvel().y }
    rw.free()
  } catch (err) {
    console.log(`SKIP wasm/rapier cone compare (rapier unavailable: ${err?.message ?? err})`)
  }
  if (rapierV) {
    // Same deflection quadrant and direction within 20°; restitution models differ.
    const angle = (v) => Math.atan2(v.y, v.x)
    ok = ok && rapierV.x > 0 && rapierV.y > 0 && Math.abs(angle(wasmV) - angle(rapierV)) < (20 * Math.PI) / 180
  }
  console.log(
    `${ok ? 'PASS' : 'FAIL'} wasm static cone slant deflect (id=${coneId} n=${JSON.stringify(n)} ` +
    `v wasm=${JSON.stringify(wasmV)} rapier=${JSON.stringify(rapierV)})`
  )
  if (!ok) failed = true
}
// #421 — pin field vs the equivalent loop of addStaticCylinder. The field
// resolves every pin with the same sphere-vs-cylinder code, so balls dropped
// through both must end in the same place having touched the same pins.
/** Upload keep-outs + occupancy through the heap, as physics-module-adventure.ts does. */
function addPinField(world, d) {
  const keepOuts = d.keepOuts ?? []
  const mask = d.occupancy ?? new Uint8Array(0)
  const kPtr = keepOuts.length ? Module._malloc(keepOuts.length * 16) : 0
  const mPtr = mask.length ? Module._malloc(mask.length) : 0
  keepOuts.forEach((k, i) => Module.HEAPF32.set([k.minX, k.maxX, k.minZ, k.maxZ], (kPtr >> 2) + i * 4))
  if (mPtr) new Uint8Array(Module.HEAPF32.buffer).set(mask, mPtr)
  const q = d.rotation ?? { x: 0, y: 0, z: 0, w: 1 }
  const id = world.addPinField(
    d.origin.x, d.origin.y, d.origin.z, d.rows, d.cols, d.spacingX, d.spacingZ, d.rowOffsetX,
    d.radius, d.halfHeight, q.x, q.y, q.z, q.w, d.restitution, d.friction,
    kPtr, keepOuts.length, mPtr, mask.length, d.dropoutSeed ?? 0, d.dropout ?? 0,
  )
  if (kPtr) Module._free(kPtr)
  if (mPtr) Module._free(mPtr)
  return id
}

/** The 12×12 field native/tests/pin_field_test.cpp builds. */
const DENSE_FIELD = {
  origin: { x: -3.3, y: 0, z: 0 }, rows: 12, cols: 12, spacingX: 0.6, spacingZ: 0.6, rowOffsetX: 0.3,
  radius: 0.09, halfHeight: 0.75, restitution: 0.65, friction: 0.1,
}

{
  const f32 = Math.fround
  const dropXs = [-2.1, -0.95, 0.05, 1.3, 2.45]
  const run = (useField) => {
    const world = new Module.PhysicsWorld()
    world.setGravity(0, 0, -9.81)
    let fieldId = null
    if (useField) {
      fieldId = addPinField(world, DENSE_FIELD)
    } else {
      const d = DENSE_FIELD
      for (let r = 0; r < d.rows; r++) {
        for (let c = 0; c < d.cols; c++) {
          // float32 lattice maths, as PinField::worldPin does it
          const lx = f32(f32(c * f32(d.spacingX)) + (r & 1 ? f32(d.rowOffsetX) : 0))
          const lz = f32(r * f32(d.spacingZ))
          world.addStaticCylinder(f32(f32(d.origin.x) + lx), d.origin.y, f32(f32(d.origin.z) + lz),
            d.radius, d.halfHeight, 0, 0, 0, 1, d.restitution, d.friction)
        }
      }
    }
    const balls = dropXs.map((x) => world.createRigidBody(x, 0, 8, 0, 0, 0, 0.08, 0.2, 0.5, 0, 0, 0, 0.5, 0.2, 0))
    const touched = balls.map(() => new Set())
    for (let i = 0; i < 240; i++) {
      world.step(1 / 60)
      for (const c of readContacts(Module, world)) {
        const b = balls.indexOf(c.id1)
        if (b < 0) continue
        if (useField && c.id2 === fieldId) touched[b].add(c.sub)
        if (!useField && c.id2 <= -5000 && c.id2 > -6000) touched[b].add(-5000 - c.id2)
      }
    }
    const pos = balls.map((id) => ({ x: world.getPosX(id), z: world.getPosZ(id) }))
    const extra = useField
      ? { fieldId, pins: world.getPinFieldPinCount(fieldId), dropped: world.getDroppedStaticCount() }
      : { dropped: world.getDroppedStaticCount() }
    world.delete()
    return { pos, touched, ...extra }
  }

  const field = run(true)
  const loop = run(false)
  let maxErr = 0
  let sameTouches = true
  field.pos.forEach((p, i) => {
    maxErr = Math.max(maxErr, Math.abs(p.x - loop.pos[i].x), Math.abs(p.z - loop.pos[i].z))
    const a = [...field.touched[i]].sort((m, n) => m - n).join(',')
    const b = [...loop.touched[i]].sort((m, n) => m - n).join(',')
    if (a !== b) sameTouches = false
  })
  const anyTouch = field.touched.some((t) => t.size >= 2)
  const ok = field.fieldId === -10000 && field.pins === 144 && field.dropped === 0
    && maxErr < 1e-3 && sameTouches && anyTouch
  console.log(
    `${ok ? 'PASS' : 'FAIL'} wasm pin field == ${DENSE_FIELD.rows * DENSE_FIELD.cols} addStaticCylinder loop ` +
    `(id=${field.fieldId} pins=${field.pins} maxPosErr=${maxErr.toExponential(2)} sameTouches=${sameTouches} ` +
    `touched=${field.touched.map((t) => t.size).join('/')})`
  )
  if (!ok) failed = true
}

// #421 — keep-outs, occupancy mask and seeded dropout cross the heap intact
// (counts match native/tests/pin_field_test.cpp and tests/pin-field.test.ts),
// and four dense fields cost four handles, not 1600.
{
  const world = new Module.PhysicsWorld()
  const keepOut = addPinField(world, { ...DENSE_FIELD, keepOuts: [{ minX: -3.5, maxX: -2.5, minZ: -0.1, maxZ: 0.7 }] })
  const mask = new Uint8Array(18).fill(0xff)
  mask[(5 * 12 + 6) >> 3] &= ~(1 << ((5 * 12 + 6) & 7))
  const masked = addPinField(world, { ...DENSE_FIELD, occupancy: mask })
  const dropped = addPinField(world, { ...DENSE_FIELD, dropoutSeed: 12345, dropout: 0.25 })
  const counts = [keepOut, masked, dropped].map((id) => world.getPinFieldPinCount(id))
  world.delete()

  const dense = new Module.PhysicsWorld()
  let pins = 0
  for (let f = 0; f < 4; f++) {
    const id = addPinField(dense, { ...DENSE_FIELD, rows: 20, cols: 20, origin: { x: f * 20, y: 0, z: 0 } })
    pins += dense.getPinFieldPinCount(id)
  }
  const droppedStatics = dense.getDroppedStaticCount()
  dense.delete()

  const ok = counts[0] === 141 && counts[1] === 143 && counts[2] === 116 && pins === 1600 && droppedStatics === 0
  console.log(
    `${ok ? 'PASS' : 'FAIL'} wasm pin field keep-out/mask/dropout + handle cap ` +
    `(counts=${counts.join('/')} densePins=${pins} droppedStatics=${droppedStatics})`
  )
  if (!ok) failed = true
}

// #422 — world snapshots. The same scene native/tests/snapshot_test.cpp builds
// (buildParityScene / driveParityScene — keep the two in step), stepped 90
// frames on the bundle, must serialize to the SAME BYTES as the native build,
// then round-trip: restore → re-serialize is identical, restore → step
// replays the run bit-for-bit, and a differently built table is refused.
{
  const SNAPSHOT_AT = 90
  const RUN_FRAMES = 180
  const buildStatics = (w, extraBox = false) => {
    w.setGravity(0, -9.81, -4)
    w.addStaticBox(0, -0.5, 0, 6, 0.5, 8, 0, 0, 0, 1, 0.4, 0.2)
    w.addStaticBox(0, 0.5, -6.5, 6, 1, 0.5, 0, 0, 0, 1, 0.4, 0.2)
    for (let ix = -1; ix <= 1; ix++) {
      for (let iz = 1; iz <= 2; iz++) w.addStaticCylinder(ix, 0.4, iz, 0.1, 0.4, 0, 0, 0, 1, 0.6, 0.1)
    }
    addPinField(w, {
      origin: { x: -2, y: 0.4, z: 3 }, rows: 4, cols: 3, spacingX: 0.6, spacingZ: 0.6, rowOffsetX: 0.3,
      radius: 0.08, halfHeight: 0.4, restitution: 0.6, friction: 0.1, dropoutSeed: 7, dropout: 0.2,
    })
    const piston = w.addKinematicMover(0.75, 0.25, -1.5, 0.5, 0.2, 0.5, 0, 0, 0, 1, 0.4, 0.2)
    w.addSensorVolume(0, 0.5, -5, 6, 0.5, 0.4, 0, 0, 0, 1)
    w.addForceField(-3, 0.5, 0, 1, 1, 1, 0, 0, 0, 1, 0, 0, -3, 0, true)
    w.setCollisionGroups(w.addPointPullField(-1.5, 0.2, 3.5, 2, 120, 40, 6, true), 0, 0)
    if (extraBox) w.addStaticBox(4, 0.5, 4, 0.2, 0.2, 0.2, 0, 0, 0, 1, 0.4, 0.2)
    return piston
  }
  const buildScene = (w) => {
    const piston = buildStatics(w)
    const balls = []
    for (let i = 0; i < 5; i++) {
      balls.push(w.createRigidBody(-1.5 + 0.75 * i, 0.5, 5.5, 0, 0, -2, 0.08, 0.2, 0.5, 0.02, 0, 0, 0.5, 0.2, 0.1))
    }
    const flipper = w.createRigidBody(1.5, 0.3, -4.5, 0, 0, 0, 1, 0.12, 0.4, 0.02, 0, 1, 0.6, 0.2, 0.1)
    w.setBodyRotation(flipper, 0, 0, 0.70710677, 0.70710677)
    const hinge = w.createHinge(flipper, 0.9, 0.3, -4.5, 0, 1, 0, -0.5, 0.5)
    return { piston, balls, flipper, hinge }
  }
  const drive = (w, s, frame) => {
    const t = frame % 60
    w.setNextKinematicTransform(s.piston, 0.75, (t < 30 ? t : 60 - t) / 64 + 0.25, -1.5, 0, 0, 0, 1)
    w.setHingeMotor(s.hinge, frame % 40 < 20 ? 8 : -8, 50)
    const ball = s.balls[0]
    if (frame === 50) w.setBodyType(ball, 2)
    if (frame >= 50 && frame < 110) w.setNextKinematicTransform(ball, -1.5, 1, 2 - (frame - 50) / 32, 0, 0, 0, 1)
    if (frame === 110) w.setBodyType(ball, 0)
    // The magnet (second force field): on for [40, 130), so the snapshot lands in the middle of a hold.
    if (frame === 40) w.setCollisionGroups(-7001, 0xffffffff, 0xffffffff)
    if (frame === 130) w.setCollisionGroups(-7001, 0, 0)
  }
  const trace = (w, s, from, to) => {
    const out = []
    for (let f = from; f < to; f++) {
      drive(w, s, f)
      w.step(1 / 60)
      for (const id of [...s.balls, s.flipper]) {
        out.push(w.getPosX(id), w.getPosY(id), w.getPosZ(id), w.getRotX(id), w.getRotY(id), w.getRotZ(id), w.getRotW(id))
      }
      out.push(w.getContactCount())
    }
    return out
  }
  const sameBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i])
  const firstDiffWord = (a, b) => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return i >> 2
    return a.length === b.length ? -1 : Math.min(a.length, b.length) >> 2
  }

  const world = new Module.PhysicsWorld()
  const scene = buildScene(world)
  trace(world, scene, 0, SNAPSHOT_AT)
  const blob = world.serializeSnapshot()
  const native = existsSync(snapshotFixture) ? new Uint8Array(readFileSync(snapshotFixture)) : null
  const nativeMatch = native !== null && sameBytes(blob, native)
  // Same frame, whole stepped world: the native build's stateHash sidecar (#444, #459 Slice A).
  // getStateHash() crosses Embind as a BigInt (7ed4419); the sidecar is 16 hex digits.
  const rawStateHash = world.getStateHash()
  const stateHash = typeof rawStateHash === 'bigint'
    ? rawStateHash.toString(16).padStart(16, '0')
    : `LOSSY(${typeof rawStateHash}:${rawStateHash})`
  const stateHashFile = `${snapshotFixture}.statehash`
  const nativeStateHash = existsSync(stateHashFile) ? readFileSync(stateHashFile, 'utf8').trim() : null
  const stateHashMatch = nativeStateHash !== null && nativeStateHash === stateHash

  const original = trace(world, scene, SNAPSHOT_AT, RUN_FRAMES)
  const rewound = world.restoreSnapshot(blob)
  const reserialized = sameBytes(world.serializeSnapshot(), blob)
  const replayed = trace(world, scene, SNAPSHOT_AT, RUN_FRAMES)
  const replayMatch = replayed.length === original.length && replayed.every((v, i) => Object.is(v, original[i]))

  const fresh = new Module.PhysicsWorld()
  buildStatics(fresh)
  const freshStatus = fresh.restoreSnapshot(blob)
  const freshMatch = freshStatus === 0 && (() => {
    const t = trace(fresh, scene, SNAPSHOT_AT, RUN_FRAMES)
    return t.length === original.length && t.every((v, i) => Object.is(v, original[i]))
  })()

  const other = new Module.PhysicsWorld()
  buildStatics(other, true)
  const mismatch = other.restoreSnapshot(blob)
  const hashDiffers = other.getStaticContentHash() !== world.getStaticContentHash()
  // -sWASM_BIGINT: the u64 crosses as a BigInt equal to the blob's header words
  // [3] lo / [4] hi (Snapshot.h), not a rounded double or a hex string.
  const words = new DataView(blob.buffer, blob.byteOffset, blob.byteLength)
  const headerHash = (BigInt(words.getUint32(16, true)) << 32n) | BigInt(words.getUint32(12, true))
  const liveHash = world.getStaticContentHash()
  const hashLossless = typeof liveHash === 'bigint' && liveHash === headerHash &&
    typeof world.getStepCount() === 'bigint'
  world.delete()
  fresh.delete()
  other.delete()

  const ok = nativeMatch && stateHashMatch && rewound === 0 && reserialized && replayMatch && freshMatch && mismatch === 4 &&
    hashDiffers && hashLossless
  console.log(
    `${ok ? 'PASS' : 'FAIL'} wasm snapshot native bytes + round trip ` +
    `(bytes=${blob.length} native=${native ? (nativeMatch ? 'identical' : `differs@word${firstDiffWord(blob, native)}`) : 'missing'} ` +
    `stateHash=${stateHash}/${nativeStateHash === null ? 'native missing' : stateHashMatch ? 'native identical' : `native ${nativeStateHash}`} ` +
    `rewind=${rewound}/${reserialized ? 'same' : 'diff'}/${replayMatch ? 'bit-exact' : 'DIVERGED'} ` +
    `fresh=${freshStatus}/${freshMatch ? 'bit-exact' : 'DIVERGED'} mismatchStatus=${mismatch} ` +
    `u64=${hashLossless ? 'bigint' : `LOSSY(${typeof liveHash})`})`
  )
  if (!ok) failed = true
}

// getStateHash is a uint64_t binding: a BigInt from the pinned SDK
// (-sWASM_BIGINT). The native fixtures are 16 hex chars, the form
// WasmPhysicsEngine hands out; anything else fails as LOSSY.
const stateHex = (w) => {
  const hash = w.getStateHash()
  return typeof hash === 'bigint' ? hash.toString(16).padStart(16, '0') : `LOSSY(${typeof hash}:${hash})`
}

// #459 Slice A — getStateHash(). The plunge scene native/tests/state_hash_test.cpp
// builds (buildPlungeScene / drivePlunge — keep the two in step): a radius
// 0.25, mass 1 ball plunged at impulse 36 into a 0.09-radius pin field. The
// bundle's hash after PLUNGE_FRAMES must equal the native build's, and a
// restore must give back the hash the world had when it was serialized.
{
  const PLUNGE_AT = 10
  const SNAPSHOT_AT = 40
  const PLUNGE_FRAMES = 120
  const build = (w) => {
    w.addStaticBox(0, -0.5, 0, 4, 0.5, 10, 0, 0, 0, 1, 0.4, 0.2)
    w.addStaticBox(-4.5, 1, 0, 0.5, 1, 10, 0, 0, 0, 1, 0.6, 0.1)
    w.addStaticBox(4.5, 1, 0, 0.5, 1, 10, 0, 0, 0, 1, 0.6, 0.1)
    w.addStaticBox(0, 1, 10.5, 4, 1, 0.5, 0, 0, 0, 1, 0.6, 0.1)
    addPinField(w, {
      origin: { x: -2.7, y: 0.75, z: 2 }, rows: 8, cols: 10, spacingX: 0.6, spacingZ: 0.6, rowOffsetX: 0.3,
      radius: 0.09, halfHeight: 0.75, restitution: 0.65, friction: 0.1,
    })
    const ball = w.createRigidBody(0.1, 0.25, -8, 0, 0, 0, 1, 0.25, 0.5, 0.02, 0, 0, 0.5, 0.2, 0.1)
    const flipper = w.createRigidBody(1.5, 0.3, -6, 0, 0, 0, 1, 0.12, 0.4, 0.02, 0, 1, 0.6, 0.2, 0.1)
    w.setBodyRotation(flipper, 0, 0, 0.70710677, 0.70710677)
    const hinge = w.createHinge(flipper, 0.9, 0.3, -6, 0, 1, 0, -0.5, 0.5)
    return { ball, hinge }
  }
  const run = (w, s, from, to) => {
    for (let f = from; f < to; f++) {
      if (f === PLUNGE_AT) w.applyImpulse(s.ball, 0, 0, 36)
      w.setHingeMotor(s.hinge, f % 40 < 20 ? 8 : -8, 50)
      w.step(1 / 60)
    }
  }

  const world = new Module.PhysicsWorld()
  if (typeof world.getStateHash !== 'function') {
    world.delete()
    console.log('FAIL wasm state hash (bundle has no getStateHash — rebuild with npm run build:wasm)')
    failed = true
  } else {
    const scene = build(world)
    run(world, scene, 0, SNAPSHOT_AT)
    const atSnapshot = stateHex(world)
    const blob = world.serializeSnapshot()
    run(world, scene, SNAPSHOT_AT, PLUNGE_FRAMES)
    const final = stateHex(world)
    const native = existsSync(stateHashFixture) ? readFileSync(stateHashFixture, 'utf8').trim() : null

    const restored = world.restoreSnapshot(blob)
    const rewound = stateHex(world)
    run(world, scene, SNAPSHOT_AT, PLUNGE_FRAMES)
    const replayed = stateHex(world)
    world.delete()

    const ok = native === final && restored === 0 && rewound === atSnapshot && replayed === final && final !== atSnapshot
    console.log(
      `${ok ? 'PASS' : 'FAIL'} wasm state hash native match + restore ` +
      `(wasm=${final} native=${native ?? 'missing'} restore=${restored} ` +
      `rewound=${rewound === atSnapshot ? 'same' : 'diff'} replay=${replayed === final ? 'same' : 'DIVERGED'})`
    )
    if (!ok) failed = true
  }
}
// #487 slice 1a — NaN quarantine. native/tests/state_hash_test.cpp ("writes
// the NaN quarantine parity fixture") builds this scene — keep the two in
// step. Its NaN carries payload 0xffffffff; this one is whatever JS hands
// Embind (0x7fc00000). Equal hashes with the NaN live mean both builds
// canonicalised it; equal hashes 50 frames later mean both froze the ball
// where its substep began and the roller woke it the same way.
{
  const world = new Module.PhysicsWorld()
  if (typeof world.getNaNQuarantineCount !== 'function') {
    world.delete()
    console.log('FAIL wasm NaN quarantine (bundle has no getNaNQuarantineCount — rebuild with npm run build:wasm)')
    failed = true
  } else {
    world.setGravity(0, -9.81, 0)
    world.addStaticBox(0, -0.5, 0, 4, 0.5, 4, 0, 0, 0, 1, 0.4, 0.2)
    // px,py,pz, vx,vy,vz, mass,radius,restitution,damping, bodyType, shape, capsuleHalfHeight, friction, angularDamping
    world.createRigidBody(-1, 0.25, 0, 4, 0, 0, 1, 0.25, 0.5, 0.02, 0, 0, 0.5, 0.2, 0.1)
    const lost = world.createRigidBody(0.5, 0.25, 0, 0, 0, 0, 1, 0.25, 0.5, 0.02, 0, 0, 0.5, 0.2, 0.1)
    for (let f = 0; f < 10; f++) world.step(1 / 60)
    world.setVelocity(lost, Number.NaN, 0, 0)
    const withNaN = stateHex(world)
    world.step(1 / 60)
    const frozen = world.getNaNQuarantineCount()
    const frozenId = world.getNaNQuarantineBodyId(0)
    for (let f = 0; f < 49; f++) world.step(1 / 60)
    const after = stateHex(world)
    const finite = Number.isFinite(world.getPosX(lost)) && Number.isFinite(world.getVelX(lost))
    world.delete()

    const native = existsSync(nanQuarantineFixture)
      ? readFileSync(nanQuarantineFixture, 'utf8').trim().split(/\s+/)
      : null
    const ok = native !== null && native[0] === withNaN && native[1] === after &&
      frozen === 1 && frozenId === lost && finite
    console.log(
      `${ok ? 'PASS' : 'FAIL'} wasm NaN quarantine native match ` +
      `(withNaN=${withNaN} native=${native?.[0] ?? 'missing'} after=${after} native=${native?.[1] ?? 'missing'} ` +
      `frozen=${frozen}/${frozenId === lost ? 'ball' : frozenId} finite=${finite})`
    )
    if (!ok) failed = true
  }
}

// WorldParams enters whole through Embind (#520): new PhysicsWorld(params)
// over defaultWorldParams(); a non-finite field falls back to its default.
{
  const fallTime = (params) => {
    const world = new Module.PhysicsWorld(params)
    // px,py,pz, vx,vy,vz, mass,radius,restitution,damping, bodyType, shape, capsuleHalfHeight, friction, angularDamping
    const id = world.createRigidBody(0, 0, 0, 0, 0, 0, 1, 0.25, 0.5, 0, 0, 0, 0.5, 0.2, 0)
    for (let f = 0; f < 60; f++) world.step(1 / 60)
    const vy = world.getVelY(id)
    world.delete()
    return vy
  }
  const defaults = Module.defaultWorldParams()
  const weak = fallTime({ ...defaults, gravity: { x: 0, y: -3, z: 0 }, solverIterations: 8 })
  const sanitised = fallTime({ ...defaults, gravity: { x: Number.NaN, y: 0, z: 0 }, fixedTimestep: -1 })
  const ok = Math.abs(weak + 3) < 0.01 && Math.abs(sanitised - defaults.gravity.y) < 0.02 &&
    defaults.solverIterations === 4 && defaults.sleepFramesRequired === 60
  console.log(`${ok ? 'PASS' : 'FAIL'} wasm PhysicsWorld(WorldParams) (vy=${weak.toFixed(3)} sanitised vy=${sanitised.toFixed(3)})`)
  if (!ok) failed = true
}

// RigidBodyDesc through Embind's value_object path (nested Vec3s, enums, floats): the same body as the
// 15 positional arguments of createRigidBody, so a field that lands in the wrong slot moves the hash.
{
  const run = (create) => {
    const world = new Module.PhysicsWorld()
    world.addStaticPlane(0, 1, 0, 0, 0.6, 0.35)
    const id = create(world)
    const hashes = [world.getStateHash()]
    for (let f = 0; f < 120; f++) world.step(1 / 60)
    hashes.push(world.getStateHash())
    const y = world.getPosY(id)
    world.delete()
    return { hashes, y }
  }
  const positional = run((w) => w.createRigidBody(0.3, 1.1, -0.7, 1.5, -0.25, 0.75, 2.5, 0.22, 0.55, 0.03, 0, 1, 0.41, 0.37, 0.13))
  const described = run((w) => w.createRigidBodyDesc({
    position: { x: 0.3, y: 1.1, z: -0.7 },
    velocity: { x: 1.5, y: -0.25, z: 0.75 },
    mass: 2.5,
    radius: 0.22,
    restitution: 0.55,
    linearDamping: 0.03,
    type: Module.BodyType.Dynamic,
    shape: Module.Shape.Capsule,
    capsuleHalfHeight: 0.41,
    friction: 0.37,
    angularDamping: 0.13,
  }))
  const ok = positional.hashes.every((h, i) => h === described.hashes[i]) && positional.hashes[0] !== positional.hashes[1]
  console.log(
    `${ok ? 'PASS' : 'FAIL'} wasm createRigidBodyDesc(RigidBodyDesc) == createRigidBody ` +
    `(hash=${described.hashes[1].toString(16)}/${positional.hashes[1].toString(16)} y=${described.y.toFixed(3)})`
  )
  if (!ok) failed = true
}
process.exit(failed ? 1 : 0)
