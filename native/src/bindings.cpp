/**
 * Emscripten bindings for the Pachinball C++ physics engine.
 *
 * Build via: npm run build:wasm (see scripts/build-wasm.sh + native/CMakeLists.txt)
 *
 * Contact callbacks use embind val (setContactCallbackJS), not addFunction.
 * JS reads contact/transform buffers via Module.HEAPF32.
 *
 * Every int → enum conversion goes through Boundary.h (#520 row 10): a bare
 * static_cast to a uint8_t-backed enum truncates (258 → Box) and keeps any
 * unnamed value, which the snapshot decoder then refuses.
 */

#include <emscripten/bind.h>
#include "Boundary.h"
#include "PhysicsWorld.h"
#include <cstdint>
#include <vector>

using namespace emscripten;
using namespace pachinball;

// ---------------------------------------------------------------------------
// Thin contact-event shim (legacy per-event path — prefer the packed buffer)
// ---------------------------------------------------------------------------
// From JavaScript the callback will be:
//   world.setContactCallbackJS(function(id1, id2, nx, ny, nz, px, py, pz, impulse, phase) { … })
//
static void setContactCallbackJS(PhysicsWorld& world, emscripten::val jsCallback) {
  world.setContactCallback([jsCallback](const ContactEvent& evt) {
    jsCallback.call<void>(
        "call",
        emscripten::val::undefined(),
        evt.bodyId1, evt.bodyId2,
        evt.normal.x, evt.normal.y, evt.normal.z,
        evt.point.x,  evt.point.y,  evt.point.z,
        evt.impulse,
        static_cast<int>(evt.phase)
    );
  });
}

// ---------------------------------------------------------------------------
// Bind RigidBodyDesc
// ---------------------------------------------------------------------------
EMSCRIPTEN_BINDINGS(rigid_body_desc) {
  // Expose BodyType enum so JS can pass typed constants
  enum_<BodyType>("BodyType")
    .value("Dynamic",   BodyType::Dynamic)
    .value("Static",    BodyType::Static)
    .value("Kinematic", BodyType::Kinematic);

  // Expose Shape enum so JS can pass typed constants
  enum_<Shape>("Shape")
    .value("Sphere",  Shape::Sphere)
    .value("Capsule", Shape::Capsule)
    .value("Box",     Shape::Box);

  // Shape tag for the volume colliders (kinematic movers, sensor volumes)
  enum_<VolumeShape>("VolumeShape")
    .value("Box",      VolumeShape::Box)
    .value("Cylinder", VolumeShape::Cylinder)
    .value("Sphere",   VolumeShape::Sphere);

  enum_<ForceSpace>("ForceSpace")
    .value("World", ForceSpace::World)
    .value("Local", ForceSpace::Local);

  // Expose Vec3 so JS can construct positions/velocities conveniently
  value_object<Vec3>("Vec3")
    .field("x", &Vec3::x)
    .field("y", &Vec3::y)
    .field("z", &Vec3::z);

  // Every WorldParams field, for `new PhysicsWorld(params)` (#520). A value
  // object needs every field; start from defaultWorldParams() and override.
  value_object<WorldParams>("WorldParams")
    .field("gravity",               &WorldParams::gravity)
    .field("fixedTimestep",         &WorldParams::fixedTimestep)
    .field("maxSubsteps",           &WorldParams::maxSubsteps)
    .field("solverIterations",      &WorldParams::solverIterations)
    .field("rollingResistance",     &WorldParams::rollingResistance)
    .field("sleepLinearThreshold",  &WorldParams::sleepLinearThreshold)
    .field("sleepAngularThreshold", &WorldParams::sleepAngularThreshold)
    .field("sleepFramesRequired",   &WorldParams::sleepFramesRequired);

  function("defaultWorldParams", optional_override([]() { return WorldParams{}; }));

  // Bound descriptor so JS can pass a single object instead of 15 positionals.
  value_object<RigidBodyDesc>("RigidBodyDesc")
    .field("position",          &RigidBodyDesc::position)
    .field("velocity",          &RigidBodyDesc::velocity)
    .field("mass",              &RigidBodyDesc::mass)
    .field("radius",            &RigidBodyDesc::radius)
    .field("restitution",       &RigidBodyDesc::restitution)
    .field("linearDamping",     &RigidBodyDesc::linearDamping)
    .field("type",              &RigidBodyDesc::type)
    .field("shape",             &RigidBodyDesc::shape)
    .field("capsuleHalfHeight", &RigidBodyDesc::capsuleHalfHeight)
    .field("friction",          &RigidBodyDesc::friction)
    .field("angularDamping",    &RigidBodyDesc::angularDamping);

  value_object<HingeDesc>("HingeDesc")
    .field("worldAnchor",    &HingeDesc::worldAnchor)
    .field("worldAxis",      &HingeDesc::worldAxis)
    .field("minAngle",       &HingeDesc::minAngle)
    .field("maxAngle",       &HingeDesc::maxAngle)
    .field("motorTargetVel", &HingeDesc::motorTargetVel)
    .field("motorMaxTorque", &HingeDesc::motorMaxTorque)
    .field("baumgarte",      &HingeDesc::baumgarte);
}

// ---------------------------------------------------------------------------
// Bind PhysicsWorld
// ---------------------------------------------------------------------------
EMSCRIPTEN_BINDINGS(physics_world) {
  class_<PhysicsWorld>("PhysicsWorld")
    .constructor<>()
    // Sanitised field by field in the constructor (sanitizedWorldParams).
    .constructor<const WorldParams&>()

    // Body management
    .function("createRigidBody",  optional_override([](PhysicsWorld& self,
        float px, float py, float pz,
        float vx, float vy, float vz,
        float mass, float radius, float restitution, float linearDamping,
        int bodyType, int shape, float capsuleHalfHeight,
        float friction, float angularDamping) -> int {
          RigidBodyDesc desc;
          desc.position      = {px, py, pz};
          desc.velocity      = {vx, vy, vz};
          desc.mass          = mass;
          desc.radius        = radius;
          desc.restitution   = restitution;
          desc.linearDamping = linearDamping;
          desc.type = bodyTypeFromInt(bodyType);
          desc.shape = shapeFromInt(shape);
          desc.capsuleHalfHeight = capsuleHalfHeight;
          desc.friction          = friction;
          desc.angularDamping    = angularDamping;
          return self.createRigidBody(desc);
        }))
    // Dynamic oriented boxes (crates) need three half-extents rather than a
    // radius, so they get their own entry point instead of widening the
    // 15-argument signature above that every existing caller passes.
    .function("createBoxBody", optional_override([](PhysicsWorld& self,
        float px, float py, float pz,
        float vx, float vy, float vz,
        float mass, float hx, float hy, float hz,
        float restitution, float linearDamping,
        int bodyType, float friction, float angularDamping) -> int {
          RigidBodyDesc desc;
          desc.position       = {px, py, pz};
          desc.velocity       = {vx, vy, vz};
          desc.mass           = mass;
          desc.shape          = Shape::Box;
          desc.boxHalfExtents = {hx, hy, hz};
          // Bounding radius keeps the broadphase and the sleep heuristics
          // sane for a shape whose `radius` field is otherwise unused.
          desc.radius         = Vec3{hx, hy, hz}.length();
          desc.restitution    = restitution;
          desc.linearDamping  = linearDamping;
          desc.type = bodyTypeFromInt(bodyType);
          desc.friction       = friction;
          desc.angularDamping = angularDamping;
          return self.createRigidBody(desc);
        }))
    .function("createRigidBodyDesc", &PhysicsWorld::createRigidBody)
    .function("removeRigidBody",  &PhysicsWorld::removeRigidBody)

    // Force / velocity control
    .function("applyForce",   &PhysicsWorld::applyForce)
    .function("applyImpulse", &PhysicsWorld::applyImpulse)
    .function("setVelocity",  &PhysicsWorld::setVelocity)
    .function("setAngularVelocity", &PhysicsWorld::setAngularVelocity)
    .function("setBodyPosition", &PhysicsWorld::setBodyPosition)
    .function("setBodyRotation", &PhysicsWorld::setBodyRotation)

    // Runtime body type (a toy capturing a live ball): 0 Dynamic, 1 Static,
    // 2 Kinematic. Out-of-range values are ignored rather than cast blindly.
    .function("setBodyType", optional_override([](PhysicsWorld& self, int id, int type) {
        if (type < 0 || type > static_cast<int>(BodyType::Kinematic)) return;
        self.setBodyType(id, bodyTypeFromInt(type));
      }))
    .function("getBodyType", &PhysicsWorld::getBodyType)

    .function("createHinge", optional_override([](PhysicsWorld& self,
        int bodyId,
        float ax, float ay, float az,
        float nx, float ny, float nz,
        float minAngle, float maxAngle) -> int {
          HingeDesc desc;
          desc.worldAnchor = {ax, ay, az};
          desc.worldAxis = {nx, ny, nz};
          desc.minAngle = minAngle;
          desc.maxAngle = maxAngle;
          return self.createHinge(bodyId, desc);
        }))
    .function("setHingeMotor", &PhysicsWorld::setHingeMotor)
    .function("getHingeAngle", &PhysicsWorld::getHingeAngle)
    .function("removeHinge", &PhysicsWorld::removeHinge)

    // Static geometry
    .function("addStaticPlane", &PhysicsWorld::addStaticPlane)  // (nx, ny, nz, d, friction, restitution)
    .function("addStaticBox",    &PhysicsWorld::addStaticBox)
    .function("addStaticCapsule", &PhysicsWorld::addStaticCapsule)
    .function("addStaticCylinder", &PhysicsWorld::addStaticCylinder)
    .function("addStaticSphere", &PhysicsWorld::addStaticSphere)
    .function("addStaticCone", &PhysicsWorld::addStaticCone)
    .function("clearStaticGeometry", &PhysicsWorld::clearStaticGeometry)
    .function("getDroppedStaticCount", &PhysicsWorld::getDroppedStaticCount)

    // Static triangle soup. JS passes heap offsets (Module._malloc) rather
    // than typed arrays so a whole adventure track uploads in one copy; see
    // the wrapper in src/wasm/PhysicsModule.ts.
    .function("addStaticTriangleMesh", optional_override([](PhysicsWorld& self,
        uintptr_t verticesPtr, int vertexCount,
        uintptr_t indicesPtr, int indexCount,
        float restitution, float friction, bool doubleSided) -> int {
          return self.addStaticTriangleMesh(
            reinterpret_cast<const float*>(verticesPtr), vertexCount,
            reinterpret_cast<const uint32_t*>(indicesPtr), indexCount,
            restitution, friction, doubleSided);
        }))

    // Pin fields (#421): a whole pachinko lattice as ONE static handle. The
    // keep-out rectangles (4 floats each: minX, maxX, minZ, maxZ) and the
    // bit-packed occupancy mask arrive as heap offsets, like the triangle soup;
    // C++ copies both, so the caller frees them straight after.
    .function("addPinField", optional_override([](PhysicsWorld& self,
        float px, float py, float pz,
        int rows, int cols,
        float spacingX, float spacingZ, float rowOffsetX,
        float radius, float halfHeight,
        float qx, float qy, float qz, float qw,
        float restitution, float friction,
        uintptr_t keepOutPtr, int keepOutCount,
        uintptr_t maskPtr, int maskBytes,
        unsigned dropoutSeed, float dropout) -> int {
          PinFieldDesc desc;
          desc.origin = {px, py, pz};
          desc.rows = rows;
          desc.cols = cols;
          desc.spacingX = spacingX;
          desc.spacingZ = spacingZ;
          desc.rowOffsetX = rowOffsetX;
          desc.radius = radius;
          desc.halfHeight = halfHeight;
          desc.rotation = {qx, qy, qz, qw};
          desc.restitution = restitution;
          desc.friction = friction;
          const float* k = reinterpret_cast<const float*>(keepOutPtr);
          for (int i = 0; k && i < keepOutCount; ++i) {
            desc.keepOuts.push_back({k[i * 4], k[i * 4 + 1], k[i * 4 + 2], k[i * 4 + 3]});
          }
          const uint8_t* m = reinterpret_cast<const uint8_t*>(maskPtr);
          if (m && maskBytes > 0) desc.occupancy.assign(m, m + maskBytes);
          desc.dropoutSeed = static_cast<uint32_t>(dropoutSeed);
          desc.dropout = dropout;
          return self.addPinField(desc);
        }))
    .function("getPinFieldPinCount", &PhysicsWorld::getPinFieldPinCount)

    // Force fields (updraft, conveyor, solar wind)
    .function("addForceField", optional_override([](PhysicsWorld& self,
        float px, float py, float pz,
        float hx, float hy, float hz,
        float qx, float qy, float qz, float qw,
        float fx, float fy, float fz,
        int space, bool acceleration) -> int {
          ForceFieldDesc desc;
          desc.center = {px, py, pz};
          desc.halfExtents = {hx, hy, hz};
          desc.rotation = {qx, qy, qz, qw};
          desc.force = {fx, fy, fz};
          desc.space = forceSpaceFromInt(space);
          desc.acceleration = acceleration;
          return self.addForceField(desc);
        }))
    // A vertical well that pulls bodies toward its axis (MagSpin). Separate from
    // addForceField so that function's Embind arity stays fixed for older callers.
    .function("addAxisPullField", optional_override([](PhysicsWorld& self,
        float px, float py, float pz,
        float radius, float halfHeight,
        float strength, bool acceleration) -> int {
          ForceFieldDesc desc;
          desc.center = {px, py, pz};
          desc.halfExtents = {radius, halfHeight, radius};
          desc.mode = ForceMode::AxisPull;
          desc.strength = strength;
          desc.acceleration = acceleration;
          return self.addForceField(desc);
        }))
    // A magnet: a sphere that pulls bodies toward its centre and brakes them.
    .function("addPointPullField", optional_override([](PhysicsWorld& self,
        float px, float py, float pz,
        float radius, float strength, float maxPull, float damping,
        bool acceleration) -> int {
          ForceFieldDesc desc;
          desc.center = {px, py, pz};
          desc.halfExtents = {radius, radius, radius};
          desc.mode = ForceMode::Point;
          desc.strength = strength;
          desc.maxPull = maxPull;
          desc.damping = damping;
          desc.acceleration = acceleration;
          return self.addForceField(desc);
        }))
    .function("setForceFieldEnabled", &PhysicsWorld::setForceFieldEnabled)
    .function("setForceFieldVector", &PhysicsWorld::setForceFieldVector)

    // Kinematic OBB movers (pistons, platters, gates). setNextKinematicTransform
    // also takes a kinematic rigid-body id (≥ 0) — see setBodyType above.
    .function("addKinematicMover", optional_override([](PhysicsWorld& self,
        float px, float py, float pz,
        float hx, float hy, float hz,
        float qx, float qy, float qz, float qw,
        float restitution, float friction) -> int {
          KinematicMoverDesc desc;
          desc.position = {px, py, pz};
          desc.halfExtents = {hx, hy, hz};
          desc.rotation = {qx, qy, qz, qw};
          desc.restitution = restitution;
          desc.friction = friction;
          return self.addKinematicMover(desc);
        }))
    // Shaped variant — a cylinder mover drives rotating platforms and mills,
    // keeping their round profile instead of a faceted OBB approximation.
    .function("addKinematicMoverShaped", optional_override([](PhysicsWorld& self,
        int shape,
        float px, float py, float pz,
        float hx, float hy, float hz,
        float qx, float qy, float qz, float qw,
        float restitution, float friction) -> int {
          KinematicMoverDesc desc;
          desc.shape = volumeShapeFromInt(shape);
          desc.position = {px, py, pz};
          desc.halfExtents = {hx, hy, hz};
          desc.rotation = {qx, qy, qz, qw};
          desc.restitution = restitution;
          desc.friction = friction;
          return self.addKinematicMover(desc);
        }))
    .function("setNextKinematicTransform", &PhysicsWorld::setNextKinematicTransform)

    // Sensor volumes (Enter/Stay/Exit, zero impulse)
    .function("addSensorVolume", optional_override([](PhysicsWorld& self,
        float px, float py, float pz,
        float hx, float hy, float hz,
        float qx, float qy, float qz, float qw) -> int {
          SensorVolumeDesc desc;
          desc.center = {px, py, pz};
          desc.halfExtents = {hx, hy, hz};
          desc.rotation = {qx, qy, qz, qw};
          return self.addSensorVolume(desc);
        }))
    .function("addSensorVolumeShaped", optional_override([](PhysicsWorld& self,
        int shape,
        float px, float py, float pz,
        float hx, float hy, float hz,
        float qx, float qy, float qz, float qw) -> int {
          SensorVolumeDesc desc;
          desc.shape = volumeShapeFromInt(shape);
          desc.center = {px, py, pz};
          desc.halfExtents = {hx, hy, hz};
          desc.rotation = {qx, qy, qz, qw};
          return self.addSensorVolume(desc);
        }))

    // Collision-group membership/filter (any handle: body id ≥ 0, or a
    // negative static/mover/sensor id as returned by its add*() call).
    .function("setCollisionGroups", optional_override([](PhysicsWorld& self,
        int id, unsigned membership, unsigned filter) {
          self.setCollisionGroups(id, static_cast<uint32_t>(membership), static_cast<uint32_t>(filter));
        }))

    // Queries — JS side uses simple return-value helpers
    .function("getPosX", optional_override([](PhysicsWorld& self, int id) -> float {
        float x=0,y=0,z=0; self.getPosition(id,&x,&y,&z); return x; }))
    .function("getPosY", optional_override([](PhysicsWorld& self, int id) -> float {
        float x=0,y=0,z=0; self.getPosition(id,&x,&y,&z); return y; }))
    .function("getPosZ", optional_override([](PhysicsWorld& self, int id) -> float {
        float x=0,y=0,z=0; self.getPosition(id,&x,&y,&z); return z; }))

    .function("getVelX", optional_override([](PhysicsWorld& self, int id) -> float {
        float x=0,y=0,z=0; self.getVelocity(id,&x,&y,&z); return x; }))
    .function("getVelY", optional_override([](PhysicsWorld& self, int id) -> float {
        float x=0,y=0,z=0; self.getVelocity(id,&x,&y,&z); return y; }))
    .function("getVelZ", optional_override([](PhysicsWorld& self, int id) -> float {
        float x=0,y=0,z=0; self.getVelocity(id,&x,&y,&z); return z; }))

    .function("getAngVelX", optional_override([](PhysicsWorld& self, int id) -> float {
        float x=0,y=0,z=0; self.getAngularVelocity(id,&x,&y,&z); return x; }))
    .function("getAngVelY", optional_override([](PhysicsWorld& self, int id) -> float {
        float x=0,y=0,z=0; self.getAngularVelocity(id,&x,&y,&z); return y; }))
    .function("getAngVelZ", optional_override([](PhysicsWorld& self, int id) -> float {
        float x=0,y=0,z=0; self.getAngularVelocity(id,&x,&y,&z); return z; }))

    .function("getRotX", optional_override([](PhysicsWorld& self, int id) -> float {
        float x=0,y=0,z=0,w=1; self.getRotation(id,&x,&y,&z,&w); return x; }))
    .function("getRotY", optional_override([](PhysicsWorld& self, int id) -> float {
        float x=0,y=0,z=0,w=1; self.getRotation(id,&x,&y,&z,&w); return y; }))
    .function("getRotZ", optional_override([](PhysicsWorld& self, int id) -> float {
        float x=0,y=0,z=0,w=1; self.getRotation(id,&x,&y,&z,&w); return z; }))
    .function("getRotW", optional_override([](PhysicsWorld& self, int id) -> float {
        float x=0,y=0,z=0,w=1; self.getRotation(id,&x,&y,&z,&w); return w; }))

    // Simulation
    .function("step",               &PhysicsWorld::step)
    .function("getStepCount",       &PhysicsWorld::getStepCount)
    .function("getActiveBodyCount", &PhysicsWorld::getActiveBodyCount)

    // World config
    .function("setGravity", &PhysicsWorld::setGravity)
    .function("setRollingResistance", &PhysicsWorld::setRollingResistance)
    .function("getRollingResistance", &PhysicsWorld::getRollingResistance)

    // Packed contact buffer (one JS boundary crossing per step)
    .function("getContactBufferPtr", optional_override([](PhysicsWorld& self) -> uintptr_t {
        return reinterpret_cast<uintptr_t>(self.getContactBufferPtr());
      }))
    .function("getContactCount", &PhysicsWorld::getContactCount)
    .function("getDroppedContactCount", &PhysicsWorld::getDroppedContactCount)
    .function("setMaxContacts", &PhysicsWorld::setMaxContacts)
    .function("getMaxContacts", &PhysicsWorld::getMaxContacts)

    // Packed transform buffer (zero-copy body state reads)
    .function("getTransformBufferPtr", optional_override([](PhysicsWorld& self) -> uintptr_t {
        return reinterpret_cast<uintptr_t>(self.getTransformBufferPtr());
      }))
    .function("getTransformStride", &PhysicsWorld::getTransformStride)
    .function("getTransformSlotCount", &PhysicsWorld::getTransformSlotCount)

    // Legacy per-event callback (tests / debug). Production uses the packed buffer.
    .function("setContactCallbackJS", &setContactCallbackJS)

    // World snapshots (Snapshot.h). serializeSnapshot hands back a fresh
    // Uint8Array copy (the native vector dies with the call); restoreSnapshot
    // copies the JS bytes in and returns a SnapshotStatus (0 = Ok).
    .function("serializeSnapshot", optional_override([](const PhysicsWorld& self) -> emscripten::val {
        const std::vector<uint8_t> blob = self.serialize();
        return emscripten::val::global("Uint8Array").new_(
            emscripten::typed_memory_view(blob.size(), blob.data()));
      }))
    .function("restoreSnapshot", optional_override([](PhysicsWorld& self, emscripten::val bytes) -> int {
        const std::vector<uint8_t> blob = emscripten::convertJSArrayToNumberVector<uint8_t>(bytes);
        return static_cast<int>(self.restore(blob.data(), blob.size()));
      }))
    // uint64_t crosses losslessly as a JS BigInt (-sWASM_BIGINT); the
    // WasmPhysicsEngine wrapper turns it back into a number / hex string.
    .function("getStaticContentHash", &PhysicsWorld::staticContentHash)
    .function("getStateHash", &PhysicsWorld::getStateHash)
    .function("getContactGeneration", &PhysicsWorld::getContactGeneration)

    // Bodies the last step() froze for a non-finite state (NaNQuarantine,
    // #487): how many, then each one's id in the order they were caught
    // (-1 past the end). The game decides what a frozen ball means.
    .function("getNaNQuarantineCount", optional_override([](const PhysicsWorld& self) -> int {
        return static_cast<int>(self.lastNaNQuarantines().size());
      }))
    .function("getNaNQuarantineBodyId", optional_override([](const PhysicsWorld& self, int index) -> int {
        const std::vector<NaNQuarantine>& frozen = self.lastNaNQuarantines();
        if (index < 0 || static_cast<std::size_t>(index) >= frozen.size()) return -1;
        return frozen[static_cast<std::size_t>(index)].bodyId;
      }));
}
