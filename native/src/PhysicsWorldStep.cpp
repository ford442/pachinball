/**
 * The per-tick half of PhysicsWorld: `step()` (accumulator + fixed substeps),
 * `substep()` (force fields, integration, sleep, broadphase, the contact /
 * hinge solver loop) and the packed transform-buffer scatter that follows.
 *
 * Split out of PhysicsWorld.cpp (#420) so the body/collider API file
 * stays under the house 500-line limit as runtime body types and cones land.
 * All functions here are PhysicsWorld methods — declared in PhysicsWorld.h.
 */
#include "PhysicsWorld.h"
#include "Boundary.h"
#include "KinematicMover.h"

#include <cmath>
#include <cstdlib>
#include <cstring>

namespace pachinball {

void PhysicsWorld::freeTransformBuffer() {
  if (transformBuffer_) {
    std::free(transformBuffer_);
    transformBuffer_ = nullptr;
    transformCapSlots_ = 0;
  }
}

void PhysicsWorld::ensureTransformCapacity(int slotCount) {
  if (slotCount <= static_cast<int>(transformCapSlots_)) return;
  std::size_t bytes = static_cast<std::size_t>(slotCount) *
                      static_cast<std::size_t>(TRANSFORM_STRIDE) * sizeof(float);
  bytes = (bytes + 15u) & ~std::size_t(15);
  void* p = std::aligned_alloc(16, bytes);
  if (!p) std::abort();
  if (transformBuffer_) std::free(transformBuffer_);
  transformBuffer_ = static_cast<float*>(p);
  transformCapSlots_ = bytes / (sizeof(float) * static_cast<std::size_t>(TRANSFORM_STRIDE));
}

void PhysicsWorld::scatterTransforms() {
  const int slots = handles_.nextId();
  if (slots <= 0) return;
  ensureTransformCapacity(slots);
  const std::size_t floats = static_cast<std::size_t>(slots) * static_cast<std::size_t>(TRANSFORM_STRIDE);
  std::memset(transformBuffer_, 0, floats * sizeof(float));

  for (int i = 0; i < bodies_.denseCount(); ++i) {
    const int publicId = bodies_.publicIdAt(i);
    float* slot = transformBuffer_ + static_cast<std::size_t>(publicId) * TRANSFORM_STRIDE;
    slot[0]  = static_cast<float>(publicId);
    slot[1]  = bodies_.posX(i);
    slot[2]  = bodies_.posY(i);
    slot[3]  = bodies_.posZ(i);
    slot[4]  = bodies_.view(i).getRotation().x;
    slot[5]  = bodies_.view(i).getRotation().y;
    slot[6]  = bodies_.view(i).getRotation().z;
    slot[7]  = bodies_.view(i).getRotation().w;
    slot[8]  = bodies_.velX(i);
    slot[9]  = bodies_.velY(i);
    slot[10] = bodies_.velZ(i);
    const Vec3 w = bodies_.view(i).getAngularVelocity();
    slot[11] = w.x;
    slot[12] = w.y;
    slot[13] = w.z;
    slot[14] = bodies_.isActive(i) ? 1.f : 0.f;
  }
}

float PhysicsWorld::step(float rawDt) {
  constexpr float MAX_DT = 1.f / 30.f;
  // Negative, NaN and -inf are a zero-length tick (#520 row 9): a negative dt
  // used to drive the accumulator below zero for good, and NaN — which fails
  // every comparison — read as a full MAX_DT tick.
  const float dt = !(rawDt > 0.f) ? 0.f : (rawDt < MAX_DT ? rawDt : MAX_DT);

  accumulator_ += dt;
  quarantines_.clear();

  capturePreviousPositions();

  // Sanitised again here: restore() keeps a snapshot's params bit for bit.
  const int maxSubsteps = static_cast<int>(sanitizedMaxSubsteps(params_.maxSubsteps));

  // The loop below, dry-run on a copy: the same float subtraction, so the
  // same count.
  int substepCount = 0;
  for (float a = accumulator_; a >= params_.fixedTimestep && substepCount < maxSubsteps; ++substepCount) {
    a -= params_.fixedTimestep;
  }

  // Movers and kinematic bodies (a captured ball) get one pose push per
  // world tick (setNextKinematicTransform). The push spans every substep
  // this tick runs (#520 row 6): velocity is the delta over all of them and
  // the pose advances substep by substep — it used to jump to the target
  // before the first one, at the speed of one fixed step. A tick that runs
  // no substep leaves its targets pending for the next one that does.
  if (substepCount > 0) {
    const float tickDt = static_cast<float>(substepCount) * params_.fixedTimestep;
    for (KinematicMover& mover : movers_) beginKinematicMoverSweep(mover, tickDt);
    advanceKinematicBodies(tickDt);
  }

  int substepsDone = 0;
  while (accumulator_ >= params_.fixedTimestep && substepsDone < maxSubsteps) {
    placeKinematicPoses(substepsDone, substepCount);
    substep(params_.fixedTimestep, substepsDone);
    capturePreviousPositions();
    accumulator_ -= params_.fixedTimestep;
    ++substepsDone;
    ++stepCount_;
  }
  // Keep the debt within one capped tick (maxAccumulator). Only a world whose
  // cap is below the MAX_DT a call can add (maxSubsteps · fixedTimestep < 1/30)
  // ever reaches it — never the defaults (8 · 1/60) — so a healthy world steps
  // exactly as before, and restore() can refuse anything past it.
  const float debtCap = maxAccumulator(params_);
  if (accumulator_ > debtCap) accumulator_ = debtCap;

  if (substepsDone > 0) {
    carrySleepingContacts();
    contactListener_.flushEvents();
    scatterTransforms();
  }

  return accumulator_ / params_.fixedTimestep;
}

int PhysicsWorld::getActiveBodyCount() const {
  return bodies_.activeCount();
}

void PhysicsWorld::wakeOnContact(BodyView& a, BodyView* b) {
  // An awake dynamic body always wakes a sleeper it touches (their island
  // then sleeps as one); a kinematic one only while it moves, or a ball at
  // rest against a parked toy would be woken by it every substep.
  auto wakesSleepers = [](BodyView* partner) -> bool {
    if (!partner || !partner->valid() || !partner->isActive()) return false;
    const BodyType t = partner->getType();
    if (t == BodyType::Dynamic) return true;
    if (t != BodyType::Kinematic) return false;
    return partner->getVelocity().lengthSq() > 0.f || partner->getAngularVelocity().lengthSq() > 0.f;
  };
  if (!a.isActive() && wakesSleepers(b)) a.wake();
  if (b && b->valid() && !b->isActive() && wakesSleepers(&a)) b->wake();

  // Two dynamic bodies that touch share an island for this substep's sleep test.
  if (b && b->valid() && a.getType() == BodyType::Dynamic && b->getType() == BodyType::Dynamic) {
    uniteSleepIslands(a.denseIndex(), b->denseIndex());
  }
}

void PhysicsWorld::uniteSleepIslands(int a, int b) {
  auto root = [this](int i) {
    while (sleepIsland_[static_cast<std::size_t>(i)] != i) {
      // Path halving: deterministic, and keeps the forest shallow.
      int& parent = sleepIsland_[static_cast<std::size_t>(i)];
      parent = sleepIsland_[static_cast<std::size_t>(parent)];
      i = parent;
    }
    return i;
  };
  const int ra = root(a);
  const int rb = root(b);
  if (ra != rb) sleepIsland_[static_cast<std::size_t>(std::max(ra, rb))] = std::min(ra, rb);
}

void PhysicsWorld::wakeAllBodies() {
  for (int i = 0; i < bodies_.denseCount(); ++i) {
    BodyView body = bodies_.view(i);
    if (!body.isActive()) body.wake();
  }
}

namespace {

bool moverMoves(const KinematicMover& mover) {
  return mover.linearVelocity.lengthSq() > 0.f || mover.angularVelocity.lengthSq() > 0.f;
}

} // namespace

void PhysicsWorld::carrySleepingContacts() {
  // A sleeper is not re-solved, so its contacts would read as Exit — a ball
  // asleep in a zone sensor would leave it, then enter again on waking. It
  // keeps them (as Stay, impulse 0) while what it touches cannot have moved
  // away: a static, a parked mover, another sleeper. A contact with an awake
  // body or a moving mover that was not observed again has ended: the sleeper
  // wakes, and the Exit stands.
  contactListener_.forEachPrevious([this](const ContactEvent& e) {
    if (contactListener_.observed(e)) return;
    BodyView a = findViewMut(e.bodyId1);
    if (!a.valid()) return;
    BodyView b = e.bodyId2 >= 0 ? findViewMut(e.bodyId2) : BodyView{};
    if (e.bodyId2 >= 0 && !b.valid()) return;
    const bool aSleeps = !a.isActive();
    const bool bSleeps = b.valid() && !b.isActive();
    if (!aSleeps && !bSleeps) return;

    bool ended = false;
    if (b.valid()) {
      ended = !(aSleeps && bSleeps);
    } else if (e.bodyId2 <= KINEMATIC_MOVER_ID_BASE && e.bodyId2 > SENSOR_VOLUME_ID_BASE) {
      const std::size_t idx = static_cast<std::size_t>(KINEMATIC_MOVER_ID_BASE - e.bodyId2);
      ended = idx >= movers_.size() || moverMoves(movers_[idx]);
    }
    if (ended) {
      if (aSleeps) a.wake();
      if (bSleeps) b.wake();
      return;
    }
    ContactEvent kept = e;
    kept.impulse = 0.f;
    contactListener_.pushContact(kept);
  });
}

// ---- Non-finite quarantine ------------------------------------------------
//
// One NaN body poisons everything it touches, and not the same way on every
// build: WASM and x86 produce different NaN payloads, and std::min / f32.min
// disagree on a NaN operand. So a body whose state stops being finite is
// frozen before anything reads it. The hash canonicalises NaN as well
// (SnapshotHasher::f32), so two worlds frozen from different payloads match.

void PhysicsWorld::quarantineNonFinite(int substepIndex) {
  for (int i = 0; i < bodies_.denseCount(); ++i) {
    BodyView body = bodies_.view(i);
    if (body.getType() != BodyType::Dynamic) continue;
    // A rotation that is finite but no longer unit is as broken as a NaN one:
    // a quaternion that overflowed in integrate() normalises to (0, 0, 0, 0).
    if (isFiniteVec3(body.getPosition()) && isUnitQuat(body.getRotation()) && isFiniteVec3(body.getVelocity()) &&
        isFiniteVec3(body.getAngularVelocity()))
      continue;

    const std::size_t si = static_cast<std::size_t>(i);
    Vec3 position = si < prevPositions_.size() ? prevPositions_[si] : Vec3::zero();
    Quat rotation = si < substepStartRotations_.size() ? substepStartRotations_[si] : Quat::identity();
    // A pose that was already non-finite when the substep began (created or
    // set that way between steps) has nowhere to go back to.
    if (!isFiniteVec3(position)) position = Vec3::zero();
    if (!isUnitQuat(rotation)) rotation = Quat::identity();

    body.setPosition(position);
    body.setRotation(rotation);
    body.setVelocity(Vec3::zero());
    body.setAngularVelocity(Vec3::zero());
    body.clearForces();
    // The sleep flag the hash already covers (the setters above woke it).
    body.setActive(false);
    quarantines_.push_back({body.getId(), stepCount_, substepIndex});
  }
}

void PhysicsWorld::substep(float dt, int substepIndex) {
  substepStartRotations_.resize(static_cast<std::size_t>(bodies_.denseCount()));
  for (int i = 0; i < bodies_.denseCount(); ++i) {
    substepStartRotations_[static_cast<std::size_t>(i)] = bodies_.view(i).getRotation();
  }

  applyForceFields(dt);

  bodies_.integrateAll(dt, params_.gravity);
  quarantineNonFinite(substepIndex);

  // Every body its own island until a contact unites it with another (wakeOnContact).
  sleepIsland_.resize(static_cast<std::size_t>(bodies_.denseCount()));
  for (std::size_t i = 0; i < sleepIsland_.size(); ++i) sleepIsland_[i] = static_cast<int>(i);

  broadphase_.buildPairs(bodies_, boxes_, capsules_, cylinders_, spheres_, cones_,
                         sensors_, movers_, triangles_, meshes_, prevPositions_, pairs_);
  appendPinFieldPairs();

  // Only dynamic bodies meet static geometry and movers: a kinematic body is
  // as immovable as they are, so no impulse can pass (Rapier reports no
  // kinematic-vs-fixed contact either). Sensors still see kinematic bodies.
  auto meetsStatics = [](const BodyView& body) {
    return body.isActive() && body.getType() == BodyType::Dynamic;
  };

  for (HingeJoint& h : hinges_) beginHingeSubstep(h);

  for (int iter = 0; iter < params_.solverIterations; ++iter) {
    for (const auto& pair : pairs_) {
      if (pair.type == BroadphaseGrid::Pair::BodyBody) {
        BodyView a = bodies_.view(pair.bodyA);
        BodyView b = bodies_.view(pair.bodyB);
        // Two sleepers never meet. One awake side may meet a sleeper: the contact
        // path (`applyContactImpulse` → `wakeOnContact`) wakes it when they truly touch.
        if (!a.isActive() && !b.isActive()) continue;
        if (a.getType() == BodyType::Static && b.getType() == BodyType::Static) continue;

        const Shape aShape = a.getShape();
        const Shape bShape = b.getShape();
        // Capsule-capsule and box-box/box-capsule stay unimplemented on
        // purpose — nothing in the game presents those pairs.
        if (aShape == bShape && aShape != Shape::Sphere) continue;
        if (aShape == Shape::Box && bShape == Shape::Sphere) {
          resolveSphereVsBoxBody(b, a);
        } else if (bShape == Shape::Box && aShape == Shape::Sphere) {
          resolveSphereVsBoxBody(a, b);
        } else if (aShape == Shape::Box || bShape == Shape::Box) {
          continue;
        } else if (aShape == Shape::Capsule) {
          resolveSphereVsCapsuleBody(b, a);
        } else if (bShape == Shape::Capsule) {
          resolveSphereVsCapsuleBody(a, b);
        } else {
          resolveSphereVsSphere(a, b);
        }
      } else if (pair.type == BroadphaseGrid::Pair::BodyBox) {
        BodyView body = bodies_.view(pair.bodyA);
        if (!meetsStatics(body)) continue;
        const int boxId = STATIC_BOX_ID_BASE - pair.bodyB;
        const BoxDesc& box = boxes_[static_cast<std::size_t>(pair.bodyB)];
        if (body.getShape() == Shape::Box) {
          resolveBoxBodyVsBox(body, box, boxId);
        } else if (body.getShape() == Shape::Capsule) {
          resolveShapeVsStatic(body, pair);
        } else {
          resolveSphereVsBox(body, box, boxId);
        }
      } else if (pair.type == BroadphaseGrid::Pair::BodyCapsule) {
        BodyView body = bodies_.view(pair.bodyA);
        if (!meetsStatics(body)) continue;
        if (body.getShape() != Shape::Sphere) {
          resolveShapeVsStatic(body, pair);
          continue;
        }
        const int capId = STATIC_CAPSULE_ID_BASE - pair.bodyB;
        resolveSphereVsCapsule(body, capsules_[static_cast<std::size_t>(pair.bodyB)], capId);
      } else if (pair.type == BroadphaseGrid::Pair::BodyCylinder) {
        BodyView body = bodies_.view(pair.bodyA);
        if (!meetsStatics(body)) continue;
        if (body.getShape() != Shape::Sphere) {
          resolveShapeVsStatic(body, pair);
          continue;
        }
        const int cylId = STATIC_CYLINDER_ID_BASE - pair.bodyB;
        resolveSphereVsCylinder(body, cylinders_[static_cast<std::size_t>(pair.bodyB)], cylId);
      } else if (pair.type == BroadphaseGrid::Pair::BodySphere) {
        BodyView body = bodies_.view(pair.bodyA);
        if (!meetsStatics(body)) continue;
        if (body.getShape() != Shape::Sphere) {
          resolveShapeVsStatic(body, pair);
          continue;
        }
        const int sphId = STATIC_SPHERE_ID_BASE - pair.bodyB;
        resolveSphereVsStaticSphere(body, spheres_[static_cast<std::size_t>(pair.bodyB)], sphId);
      } else if (pair.type == BroadphaseGrid::Pair::BodyCone) {
        BodyView body = bodies_.view(pair.bodyA);
        if (!meetsStatics(body)) continue;
        if (body.getShape() != Shape::Sphere) {
          resolveShapeVsStatic(body, pair);
          continue;
        }
        const int coneId = STATIC_CONE_ID_BASE - pair.bodyB;
        resolveSphereVsCone(body, cones_[static_cast<std::size_t>(pair.bodyB)], coneId);
      } else if (pair.type == BroadphaseGrid::Pair::BodyPinField) {
        BodyView body = bodies_.view(pair.bodyA);
        if (!meetsStatics(body)) continue;
        if (body.getShape() == Shape::Sphere) {
          resolveSphereVsPinField(body, pair.bodyB);
        } else {
          resolveShapeVsPinField(body, pair.bodyB);
        }
      } else if (pair.type == BroadphaseGrid::Pair::BodyTriangle) {
        BodyView body = bodies_.view(pair.bodyA);
        if (!meetsStatics(body)) continue;
        if (body.getShape() == Shape::Box) {
          resolveBoxBodyVsTriangle(body, pair.bodyB);
        } else if (body.getShape() == Shape::Capsule) {
          resolveShapeVsStatic(body, pair);
        } else {
          resolveSphereVsTriangle(body, pair.bodyB);
        }
      } else if (pair.type == BroadphaseGrid::Pair::BodySensor) {
        BodyView body = bodies_.view(pair.bodyA);
        if (!body.isActive() || body.getType() == BodyType::Static) continue;
        if (body.getShape() == Shape::Capsule) {
          resolveCapsuleVsSensor(body, pair.bodyB);
        } else {
          resolveSphereVsSensor(body, pair.bodyB);
        }
      } else if (pair.type == BroadphaseGrid::Pair::BodyMover) {
        BodyView body = bodies_.view(pair.bodyA);
        if (body.getType() != BodyType::Dynamic) continue;
        // The broadphase pairs sleepers with movers as well: a moving one
        // nearby wakes them (a piston rising under a parked ball).
        if (!body.isActive()) {
          if (!moverMoves(movers_[static_cast<std::size_t>(pair.bodyB)])) continue;
          body.wake();
        }
        if (body.getShape() == Shape::Capsule) {
          resolveCapsuleVsMover(body, pair.bodyB);
        } else if (body.getShape() == Shape::Box) {
          resolveBoxBodyVsMover(body, pair.bodyB);
        } else {
          resolveSphereVsMover(body, pair.bodyB);
        }
      }
    }

    for (int i = 0; i < bodies_.denseCount(); ++i) {
      BodyView body = bodies_.view(i);
      if (!meetsStatics(body)) continue;
      const Shape shape = body.getShape();
      for (const auto& plane : planes_) {
        if (shape == Shape::Box) {
          resolveBoxBodyVsPlane(body, plane);
        } else if (shape == Shape::Capsule) {
          resolveCapsuleVsPlane(body, plane);
        } else {
          resolveSphereVsPlane(body, plane);
        }
      }
    }

    solveHinges(dt);
  }

  quarantineNonFinite(substepIndex);

  // On the velocities the solve left (#520 row 3): tested after integration,
  // a body resting under gravity always carried a full substep of it and
  // could never sleep.
  bodies_.updateSleep(params_.sleepLinearThreshold,
                      params_.sleepAngularThreshold,
                      params_.sleepFramesRequired,
                      sleepIsland_);
}

} // namespace pachinball
