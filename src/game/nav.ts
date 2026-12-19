// Pure navigation math shared by the minimap, HUD compass chip and tests.
// World convention: north is -Z, east is +X. A character/vehicle yaw points
// along (sin(yaw), cos(yaw)) in XZ, so yaw=PI faces north and yaw=PI/2 east.

/** Canvas rotation for the player arrow, which is drawn pointing up (north). */
export function navArrowRotation(yaw: number): number {
  return Math.PI - yaw;
}

/** Compass bearing in degrees: 0 = north, 90 = east, 180 = south. */
export function compassBearingDeg(dx: number, dz: number): number {
  return Math.atan2(dx, -dz) * 180 / Math.PI;
}

export type NavClamp = { x: number; z: number; dist: number; clamped: boolean };

/**
 * Clamp a target to the minimap's visible radius (minus a rim margin) so an
 * off-range objective/partner still reads as a direction on the rim instead
 * of vanishing. `clamped` lets the UI draw an edge indicator rather than
 * pretending the marker is at its true position.
 */
export function clampNavPoint(
  px: number, pz: number, tx: number, tz: number,
  viewR: number, margin: number,
): NavClamp {
  const dx = tx - px, dz = tz - pz;
  const dist = Math.hypot(dx, dz);
  const limit = Math.max(0, viewR - margin);
  if (dist <= limit || dist === 0) return { x: tx, z: tz, dist, clamped: false };
  const k = limit / dist;
  return { x: px + dx * k, z: pz + dz * k, dist, clamped: true };
}
