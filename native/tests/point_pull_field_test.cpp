/**
 * ForceMode::Point — a table magnet: a sphere that pulls a ball toward its
 * centre, no harder than `maxPull`, and brakes it, so that a ball crossing it
 * is caught and held. Contrast with AxisPull (axis_pull_field_test.cpp), which
 * only pulls.
 */

#include "PhysicsWorld.h"
#include "test_helpers.hpp"

#include <catch2/catch_test_macros.hpp>

#include <limits>
#include <vector>

using namespace pachinball;
using namespace pachinball::test;

namespace {

constexpr float RADIUS = 2.5f;
/** Between the core and the distance where the pull drops below `maxPull`. */
constexpr float PLATEAU = 1.f;

ForceFieldDesc magnet(float strength, float maxPull, float damping, bool acceleration = true) {
  ForceFieldDesc desc;
  desc.center = {0.f, 0.5f, 0.f};
  desc.halfExtents = {RADIUS, RADIUS, RADIUS};
  desc.mode = ForceMode::Point;
  desc.strength = strength;
  desc.maxPull = maxPull;
  desc.damping = damping;
  desc.acceleration = acceleration;
  return desc;
}

int makeBall(PhysicsWorld& world, Vec3 pos, Vec3 velocity = Vec3::zero(), float mass = 1.f) {
  RigidBodyDesc desc;
  desc.position = pos;
  desc.velocity = velocity;
  desc.mass = mass;
  desc.radius = 0.25f;
  desc.linearDamping = 0.f;
  desc.angularDamping = 0.f;
  return world.createRigidBody(desc);
}

PhysicsWorld& weightless(PhysicsWorld& world) {
  world.setGravity(0.f, 0.f, 0.f);
  return world;
}

/** The table's pull toward the drain, on a deck whose top is at y = 0. */
void tiltedDeck(PhysicsWorld& world) {
  world.setGravity(0.f, -9.81f, -5.7f);
  world.addStaticBox(0.f, -0.5f, 0.f, 20.f, 0.5f, 20.f, 0.f, 0.f, 0.f, 1.f, 0.4f, 0.14f);
}

} // namespace

TEST_CASE("point pull draws a ball straight at the centre, from any side", "[physics][force-field][point-pull]") {
  for (const Vec3& from : {Vec3{1.f, 0.f, 0.f}, Vec3{0.f, 1.f, 0.f}, Vec3{0.f, 0.f, -1.f}, Vec3{0.6f, -0.5f, 0.7f}}) {
    PhysicsWorld world;
    weightless(world).addForceField(magnet(20.f, 8.f, 0.f));
    const Vec3 center{0.f, 0.5f, 0.f};
    const int ball = makeBall(world, center + from);

    stepFixed(world, 5);

    const Vec3 v = readVel(world, ball);
    CHECK(v.dot(from) < -0.1f);
    CHECK(near(v.cross(from).length(), 0.f, 1e-4f));
    CHECK((readPos(world, ball) - center).length() < from.length());
  }
}

TEST_CASE("point pull fades to the rim and never exceeds its maximum", "[physics][force-field][point-pull]") {
  const float strength = 20.f, maxPull = 8.f;
  PhysicsWorld world;
  weightless(world).addForceField(magnet(strength, maxPull, 0.f));
  const int clamped = makeBall(world, {PLATEAU, 0.5f, 0.f}); // 20 · (1 − 1/2.5) = 12, held to 8
  const int fading = makeBall(world, {0.f, 0.5f, -2.f});     // 20 · (1 − 2/2.5) = 4
  const int rim = makeBall(world, {0.f, 0.5f + RADIUS, 0.f});
  const int outside = makeBall(world, {-RADIUS - 0.1f, 0.5f, 0.f});

  world.step(FIXED_DT);

  CHECK(near(readVel(world, clamped).x, -maxPull * FIXED_DT, 1e-4f));
  CHECK(near(readVel(world, fading).z, strength * (1.f - 2.f / RADIUS) * FIXED_DT, 1e-4f));
  CHECK(readVel(world, rim).y == 0.f);
  CHECK(readVel(world, outside).x == 0.f);
}

TEST_CASE("point pull shrinks to nothing at the centre itself", "[physics][force-field][point-pull]") {
  PhysicsWorld world;
  weightless(world).addForceField(magnet(20.f, 8.f, 0.f));
  const int center = makeBall(world, {0.f, 0.5f, 0.f});
  stepFixed(world, 10);
  CHECK(readVel(world, center).length() == 0.f);

  PhysicsWorld other;
  weightless(other).addForceField(magnet(20.f, 8.f, 0.f));
  const int half = makeBall(other, {POINT_PULL_CORE / 2.f, 0.5f, 0.f});
  other.step(FIXED_DT);
  CHECK(near(readVel(other, half).x, -8.f * 0.5f * FIXED_DT, 1e-4f));
}

TEST_CASE("point pull and braking honour the acceleration flag", "[physics][force-field][point-pull]") {
  const auto after = [](bool acceleration, float mass) {
    PhysicsWorld world;
    weightless(world).addForceField(magnet(100.f, 6.f, 3.f, acceleration));
    const int ball = makeBall(world, {PLATEAU, 0.5f, 0.f}, {0.f, 2.f, 0.f}, mass);
    world.step(FIXED_DT);
    return readVel(world, ball);
  };
  const float brake = 3.f * (1.f - PLATEAU / RADIUS);
  const Vec3 light = after(true, 1.f), heavy = after(true, 2.f);
  CHECK(near(light.x, -6.f * FIXED_DT, 1e-4f));
  CHECK(near(light.y, 2.f - 2.f * brake * FIXED_DT, 1e-4f));
  CHECK(near(heavy.x, light.x, 1e-6f));
  CHECK(near(heavy.y, light.y, 1e-6f));
  // In newtons a 2 kg ball gets half of both.
  const Vec3 newtons = after(false, 2.f);
  CHECK(near(newtons.x, -3.f * FIXED_DT, 1e-4f));
  CHECK(near(newtons.y, 2.f - brake * FIXED_DT, 1e-4f));
}

TEST_CASE("braking is what lets a magnet hold the ball it catches", "[physics][force-field][point-pull]") {
  const auto cross = [](float damping) {
    PhysicsWorld world;
    tiltedDeck(world);
    ForceFieldDesc field = magnet(120.f, 40.f, damping);
    field.center.y = 0.25f; // a resting ball's centre
    world.addForceField(field);
    const int ball = makeBall(world, {0.8f, 0.25f, 4.f}, {0.f, 0.f, -9.f});
    int inside = 0;
    for (int i = 0; i < 180; ++i) {
      world.step(FIXED_DT);
      inside += (readPos(world, ball) - field.center).length() < 0.6f ? 1 : 0;
    }
    return inside;
  };
  CHECK(cross(0.f) < 30);  // in and out again
  CHECK(cross(6.f) > 120); // caught, and still there
}

TEST_CASE("braking never turns a body around, however hard", "[physics][force-field][point-pull]") {
  for (const bool acceleration : {true, false}) {
    PhysicsWorld world;
    weightless(world).addForceField(magnet(0.f, 0.f, 1e6f, acceleration));
    const int ball = makeBall(world, {0.3f, 0.5f, 0.f}, {0.f, 5.f, 0.f}, 0.5f);
    world.step(FIXED_DT);
    CHECK(near(readVel(world, ball).y, 0.f, 1e-4f));
    stepFixed(world, 30);
    CHECK(near(readVel(world, ball).length(), 0.f, 1e-3f));
  }
}

TEST_CASE("a magnet's numbers are taken as magnitudes", "[physics][force-field][point-pull]") {
  const float nan = std::numeric_limits<float>::quiet_NaN();
  const float inf = std::numeric_limits<float>::infinity();
  // A negative or non-finite strength, maximum or damping does nothing rather than throw the ball out.
  for (const ForceFieldDesc& desc : {magnet(-20.f, 8.f, 0.f), magnet(20.f, -8.f, 0.f), magnet(0.f, 0.f, -5.f),
                                     magnet(nan, 8.f, 0.f), magnet(20.f, inf, 0.f), magnet(0.f, 0.f, nan)}) {
    PhysicsWorld world;
    weightless(world).addForceField(desc);
    const int ball = makeBall(world, {PLATEAU, 0.5f, 0.f}, {0.f, 1.f, 0.f});
    stepFixed(world, 5);
    const Vec3 v = readVel(world, ball);
    CHECK(v.x == 0.f);
    CHECK(near(v.y, 1.f, 1e-5f));
  }
  // No radius, no magnet.
  for (const float radius : {0.f, -1.f, nan}) {
    PhysicsWorld world;
    ForceFieldDesc desc = magnet(20.f, 8.f, 5.f);
    desc.halfExtents.x = radius;
    weightless(world).addForceField(desc);
    const int ball = makeBall(world, {0.01f, 0.5f, 0.f}, {0.f, 1.f, 0.f});
    stepFixed(world, 5);
    CHECK(near(readVel(world, ball).y, 1.f, 1e-5f));
  }
}

TEST_CASE("point pull leaves a captured ball alone and obeys its switches", "[physics][force-field][point-pull]") {
  PhysicsWorld world;
  const int field = weightless(world).addForceField(magnet(20.f, 8.f, 5.f));
  const int captured = makeBall(world, {-1.f, 0.5f, 0.f});
  world.setBodyType(captured, BodyType::Kinematic);
  const int ball = makeBall(world, {1.f, 0.5f, 0.f});

  // The owner switches a field off through its groups.
  world.setCollisionGroups(field, 0u, 0u);
  stepFixed(world, 5);
  CHECK(readVel(world, ball).x == 0.f);

  world.setCollisionGroups(field, COLLISION_GROUPS_ALL, COLLISION_GROUPS_ALL);
  world.setForceFieldEnabled(field, false);
  stepFixed(world, 5);
  CHECK(readVel(world, ball).x == 0.f);

  world.setForceFieldEnabled(field, true);
  stepFixed(world, 5);
  CHECK(readVel(world, ball).x < -0.05f);
  CHECK(readPos(world, captured).x == -1.f);
}

TEST_CASE("point pull wakes a ball asleep on it", "[physics][force-field][point-pull]") {
  WorldParams params;
  params.sleepFramesRequired = 8;
  params.sleepLinearThreshold = 0.1f;
  params.sleepAngularThreshold = 0.2f;
  PhysicsWorld world(params);
  const int field = weightless(world).addForceField(magnet(20.f, 8.f, 5.f));
  world.setForceFieldEnabled(field, false);
  const int ball = makeBall(world, {1.f, 0.5f, 0.f});
  stepFixed(world, 30);
  REQUIRE(world.getActiveBodyCount() == 0);

  world.setForceFieldEnabled(field, true);
  stepFixed(world, 5);

  CHECK(world.getActiveBodyCount() == 1);
  CHECK(readVel(world, ball).x < -0.05f);
}

TEST_CASE("a snapshot taken mid-hold plays on bit for bit", "[physics][force-field][point-pull][snapshot]") {
  const auto table = [](PhysicsWorld& world) {
    tiltedDeck(world);
    ForceFieldDesc field = magnet(120.f, 40.f, 6.f);
    field.center.y = 0.25f;
    const int id = world.addForceField(field);
    world.setCollisionGroups(id, 0u, 0u); // off, as a run starts
    return id;
  };
  PhysicsWorld live;
  const int field = table(live);
  const int ball = makeBall(live, {0.8f, 0.25f, 4.f}, {0.f, 0.f, -9.f});
  live.setCollisionGroups(field, COLLISION_GROUPS_ALL, COLLISION_GROUPS_ALL);
  stepFixed(live, 90);
  const Vec3 held = readPos(live, ball);
  REQUIRE((held - Vec3{0.f, 0.25f, 0.f}).length() < 0.6f);
  const std::vector<uint8_t> mid = live.serialize();
  stepFixed(live, 30);
  const std::vector<uint8_t> later = live.serialize();
  live.setCollisionGroups(field, 0u, 0u);
  stepFixed(live, 60);
  CHECK(readPos(live, ball).z < held.z - 1.f); // let go, it rolls on

  // A fresh table, its magnet off: the blob switches it back on, ball in hold.
  PhysicsWorld fresh;
  table(fresh);
  REQUIRE(fresh.restore(mid.data(), mid.size()) == SnapshotStatus::Ok);
  CHECK(fresh.serialize() == mid);
  stepFixed(fresh, 30);
  CHECK(fresh.serialize() == later);
}

TEST_CASE("a snapshot refuses a table whose magnet was built differently", "[physics][force-field][point-pull][snapshot]") {
  const auto hashOf = [](const ForceFieldDesc& desc) {
    PhysicsWorld world;
    world.addForceField(desc);
    return world.staticContentHash();
  };
  const ForceFieldDesc base = magnet(20.f, 8.f, 5.f);
  CHECK(hashOf(base) == hashOf(magnet(20.f, 8.f, 5.f)));
  CHECK(hashOf(base) != hashOf(magnet(21.f, 8.f, 5.f)));
  CHECK(hashOf(base) != hashOf(magnet(20.f, 9.f, 5.f)));
  CHECK(hashOf(base) != hashOf(magnet(20.f, 8.f, 6.f)));

  PhysicsWorld a;
  a.addForceField(base);
  const std::vector<uint8_t> blob = a.serialize();
  PhysicsWorld b;
  b.addForceField(magnet(20.f, 9.f, 5.f));
  CHECK(b.restore(blob.data(), blob.size()) == SnapshotStatus::StaticMismatch);

  // Nothing new in the older modes' hash, or no tape's frame-0 snapshot would fit its table any more.
  ForceFieldDesc well = base;
  well.mode = ForceMode::AxisPull;
  ForceFieldDesc plain = well;
  plain.maxPull = 99.f;
  plain.damping = 99.f;
  CHECK(hashOf(well) == hashOf(plain));
}
