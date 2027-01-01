#pragma once

#include "CollisionFilter.h"
#include "MathTypes.h"

#include <cstdint>

namespace pachinball {

/** How a force field's vector is interpreted. */
enum class ForceSpace : uint8_t {
  World = 0, ///< The vector is already in world space.
  Local = 1, ///< The vector is in the field's own frame, rotated by its orientation.
};

/** What a field does to a body inside its region. */
enum class ForceMode : uint8_t {
  Directional = 0, ///< Pushes along the constant `force` vector (updraft, conveyor).
  AxisPull    = 1, ///< Pulls toward the field's own Y axis (a magnetic well); see below.
  Point       = 2, ///< Pulls toward the field's centre and brakes (a table magnet); see below.
};

/**
 * An oriented box region that pushes on every body inside it — updraft
 * shafts, solar wind, conveyor belts. Replaces the ad-hoc per-tick impulse
 * loops the TS side ran against Rapier bodies, so the behaviour moves into
 * the deterministic fixed-step integration alongside gravity.
 *
 * `acceleration` selects the mass-independent form: when true the vector is
 * an acceleration in m/s² (a light ball and a heavy one drift alike, which is
 * what an updraft should do), when false it is a force in newtons.
 *
 * `mode == AxisPull` turns the region into a vertical cylinder instead:
 * `halfExtents.x` is its radius and `halfExtents.y` its half-height (z is
 * unused), along the field's local Y axis. A body inside is pulled
 * horizontally toward that axis with magnitude `strength * (1 - d / radius)`
 * — full at the axis, nothing at the rim — so a ball is drawn into a well
 * without any vertical push. `force` and `space` are ignored in this mode.
 *
 * `mode == Point` is a sphere of radius `halfExtents.x` (y and z, `rotation`,
 * `force` and `space` are ignored) that pulls a body inside toward `center`:
 *
 *     pull = min(strength * (1 - d / radius), maxPull)
 *
 * so it fades in from the rim and stays at `maxPull` from where it reaches it.
 * Within POINT_PULL_CORE of the centre it shrinks linearly to nothing instead
 * of flipping direction across a point. A pull alone gives back at the far rim
 * the speed it added on the way in, so it would only ever bend a passing
 * ball's path: `damping` (1/s, or N·s/m without `acceleration`) brakes the
 * body by the same falloff, which is what lets a magnet catch and hold one.
 *
 * Only Dynamic bodies feel any mode: a captured (kinematic) ball is steered,
 * not pulled.
 */
struct ForceFieldDesc {
  Vec3       center      = Vec3::zero();
  Vec3       halfExtents = {1.f, 1.f, 1.f};
  Quat       rotation    = Quat::identity();
  Vec3       force       = Vec3::zero();
  ForceSpace space       = ForceSpace::World;
  bool       acceleration = false;
  bool       enabled      = true;
  ForceMode  mode         = ForceMode::Directional;
  float      strength     = 0.f; ///< AxisPull: pull at the axis; Point: slope of the falloff, before the clamp (m/s² or N, per `acceleration`).
  float      maxPull      = 0.f; ///< Point: the most it pulls with.
  float      damping      = 0.f; ///< Point: braking at the centre.
  uint32_t   membership  = COLLISION_GROUPS_ALL;
  uint32_t   filter      = COLLISION_GROUPS_ALL;
};

/** Point: within this distance of the centre the pull scales down to zero. About a ball's radius. */
inline constexpr float POINT_PULL_CORE = 0.25f;

/** Negative-id base for force fields in setCollisionGroups / setForceFieldEnabled. */
static constexpr int FORCE_FIELD_ID_BASE = -7000;

} // namespace pachinball
