import type { MapId, NavManeuver, NavSnapshot } from './types';
import {
  ARENA_HALF,
  getMotorwayRampCenterX,
  MOTORWAY_ACCESS_HALF_W,
  MOTORWAY_ACCESS_X,
  MOTORWAY_LANES_NORTH,
  MOTORWAY_LANES_SOUTH,
  MOTORWAY_RAMPS,
} from './world';

export interface NavDestination {
  id: string;
  name: string;
  shortName: string;
  x: number;
  z: number;
  category: 'road' | 'ramp' | 'pad' | 'jump' | 'zone';
  arrivalRadius: number;
}

export const NAV_DESTINATIONS: Record<MapId, readonly NavDestination[]> = {
  desert: [
    { id: 'desert_skidpad', name: 'Skidpad Circle', shortName: 'Skidpad', x: -46, z: 24, category: 'pad', arrivalRadius: 20 },
    { id: 'desert_gravel', name: 'Gravel Drift Bowl', shortName: 'Gravel Bowl', x: 54, z: 34, category: 'pad', arrivalRadius: 22 },
    { id: 'desert_ice', name: 'Ice Test Pad', shortName: 'Ice Pad', x: -56, z: -26, category: 'pad', arrivalRadius: 19 },
    { id: 'desert_jump', name: 'Main Jump Straight', shortName: 'Main Jump', x: 0, z: -12, category: 'jump', arrivalRadius: 15 },
    { id: 'desert_washboard', name: 'Washboard Row', shortName: 'Washboard', x: -22, z: 8, category: 'zone', arrivalRadius: 13 },
    { id: 'desert_east_kicker', name: 'East Kicker Lane', shortName: 'East Kicker', x: 42, z: -4, category: 'jump', arrivalRadius: 14 },
    { id: 'desert_south_loop', name: 'South Paddock Loop', shortName: 'South Loop', x: 0, z: 72, category: 'road', arrivalRadius: 16 },
    { id: 'desert_north_back', name: 'North Backstretch', shortName: 'North Str.', x: 0, z: -84, category: 'road', arrivalRadius: 16 },
  ],
  grid: [
    { id: 'grid_mega', name: 'Mega-Jump Straight', shortName: 'Mega-Jump', x: 0, z: -4, category: 'jump', arrivalRadius: 16 },
    { id: 'grid_ice', name: 'Ice Traction Strip', shortName: 'Ice Strip', x: -74, z: -34, category: 'pad', arrivalRadius: 21 },
    { id: 'grid_wet', name: 'Wet Skidpad Strip', shortName: 'Wet Pad', x: 74, z: -34, category: 'pad', arrivalRadius: 21 },
    { id: 'grid_rollers', name: 'Suspension Rollers', shortName: 'Rollers', x: -44, z: 32, category: 'zone', arrivalRadius: 14 },
    { id: 'grid_bumps', name: 'Speed Bump Strip', shortName: 'Bumps', x: 46, z: 30, category: 'zone', arrivalRadius: 14 },
    { id: 'grid_cork_l', name: 'West Corkscrew Lane', shortName: 'W Corkscrew', x: -26, z: -10, category: 'jump', arrivalRadius: 13 },
    { id: 'grid_cork_r', name: 'East Corkscrew Lane', shortName: 'E Corkscrew', x: 26, z: -10, category: 'jump', arrivalRadius: 13 },
    { id: 'grid_north', name: 'North Runoff', shortName: 'N Runoff', x: 0, z: -90, category: 'road', arrivalRadius: 18 },
  ],
  motorway: [
    { id: 'mw_east_access', name: 'East Access Rd', shortName: 'East Access', x: MOTORWAY_ACCESS_X, z: -185, category: 'road', arrivalRadius: 18 },
    { id: 'mw_exit_1a', name: 'Exit 1A Slip Rd', shortName: 'Exit 1A', x: 24, z: -115, category: 'ramp', arrivalRadius: 16 },
    { id: 'mw_north_thru', name: 'M1 North Thru', shortName: 'M1 North', x: MOTORWAY_LANES_NORTH[1], z: -260, category: 'road', arrivalRadius: 22 },
    { id: 'mw_east_merge', name: 'East Merge Ramp', shortName: 'E Merge', x: 24, z: 158, category: 'ramp', arrivalRadius: 16 },
    { id: 'mw_west_access', name: 'West Access Rd', shortName: 'West Access', x: -MOTORWAY_ACCESS_X, z: 185, category: 'road', arrivalRadius: 18 },
    { id: 'mw_exit_1b', name: 'Exit 1B Slip Rd', shortName: 'Exit 1B', x: -24, z: 115, category: 'ramp', arrivalRadius: 16 },
    { id: 'mw_south_thru', name: 'M1 South Thru', shortName: 'M1 South', x: MOTORWAY_LANES_SOUTH[1], z: 260, category: 'road', arrivalRadius: 22 },
    { id: 'mw_west_merge', name: 'West Merge Ramp', shortName: 'W Merge', x: -24, z: -158, category: 'ramp', arrivalRadius: 16 },
  ],
  gauntlet: [
    { id: 'g_ice_chicane', name: 'Ice Chicane', shortName: 'Ice Chicane', x: 0, z: -90, category: 'hazard', arrivalRadius: 16 },
    { id: 'g_blind_merge', name: 'Blind Merge', shortName: 'Blind Merge', x: 18, z: -150, category: 'ramp', arrivalRadius: 16 },
    { id: 'g_brake_alley', name: 'Brake-Check Alley', shortName: 'Brake Alley', x: 0, z: 90, category: 'hazard', arrivalRadius: 16 },
    { id: 'g_pinch_zone', name: 'Construction Pinch', shortName: 'Pinch Zone', x: -16, z: 160, category: 'hazard', arrivalRadius: 16 },
  ],
};

export interface RoadLabelPoint {
  label: string;
  x: number;
  z: number;
  vertical?: boolean;
}

export const MAP_ROAD_LABELS: Record<MapId, readonly RoadLabelPoint[]> = {
  desert: [
    { label: 'North Backstretch', x: 0, z: -92 },
    { label: 'South Paddock Loop', x: 0, z: 84 },
    { label: 'Main Jump', x: 0, z: -42 },
    { label: 'Skidpad', x: -46, z: 24 },
    { label: 'Gravel Bowl', x: 54, z: 34 },
    { label: 'Ice Pad', x: -56, z: -26 },
    { label: 'Washboard', x: -22, z: -22 },
    { label: 'East Kicker', x: 42, z: -20 },
  ],
  grid: [
    { label: 'North Runoff', x: 0, z: -94 },
    { label: 'South Grid Apron', x: 0, z: 72 },
    { label: 'Mega-Jump', x: 0, z: -42 },
    { label: 'Ice Strip', x: -74, z: -34 },
    { label: 'Wet Pad', x: 74, z: -34 },
    { label: 'Rollers', x: -44, z: 8 },
    { label: 'Bumps', x: 46, z: 8 },
  ],
  motorway: [
    { label: 'M1 South', x: -8.4, z: 0, vertical: true },
    { label: 'M1 North', x: 8.4, z: 0, vertical: true },
    { label: 'West Access', x: -MOTORWAY_ACCESS_X, z: -35, vertical: true },
    { label: 'East Access', x: MOTORWAY_ACCESS_X, z: 35, vertical: true },
    { label: 'Exit 1A', x: 25, z: -120 },
    { label: 'Exit 1B', x: -25, z: 120 },
  ],
};

function wrapAngleRad(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function getCompassHeading(yaw: number): string {
  // CrashLab forward: fwdX = -sin(yaw), fwdZ = -cos(yaw)
  // North = -Z (yaw = 0), East = +X (yaw = -PI/2), South = +Z (yaw = PI), West = -X (yaw = +PI/2)
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const deg = (Math.atan2(fx, -fz) * 180) / Math.PI;
  const norm = ((deg % 360) + 360) % 360;
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(norm / 45) % 8];
}

export function getCurrentRoadInfo(
  mapId: MapId,
  x: number,
  z: number
): { roadName: string; zoneDetail: string } {
  if ((mapId === 'motorway' || mapId === 'gauntlet')) {
    const ax = Math.abs(x);
    // Check curved exit/merge ramps first
    for (let i = 0; i < MOTORWAY_RAMPS.length; i++) {
      const r = MOTORWAY_RAMPS[i];
      if ((r.side === 1 && x < 14) || (r.side === -1 && x > -14)) continue;
      if (z >= r.zStart - 8 && z <= r.zEnd + 8) {
        const rcx = getMotorwayRampCenterX(r, z);
        if (Math.abs(x - rcx) <= r.halfWidth + 1.4 && ax > 14.2 && ax < MOTORWAY_ACCESS_X - 4.0) {
          if (r.id === 'east_off') return { roadName: 'Exit 1A Slip Rd', zoneDetail: 'To East Access Rd' };
          if (r.id === 'east_on') return { roadName: 'East Merge Ramp', zoneDetail: 'To M1 North' };
          if (r.id === 'west_off') return { roadName: 'Exit 1B Slip Rd', zoneDetail: 'To West Access Rd' };
          return { roadName: 'West Merge Ramp', zoneDetail: 'To M1 South' };
        }
      }
    }

    if (Math.abs(x - MOTORWAY_ACCESS_X) <= MOTORWAY_ACCESS_HALF_W + 2.2) {
      return { roadName: 'East Access Rd', zoneDetail: 'Service Frontage · 65 km/h' };
    }
    if (Math.abs(x + MOTORWAY_ACCESS_X) <= MOTORWAY_ACCESS_HALF_W + 2.2) {
      return { roadName: 'West Access Rd', zoneDetail: 'Service Frontage · 65 km/h' };
    }
    if (x >= 0 && x <= 14.8) {
      const laneIdx = Math.max(0, Math.min(2, Math.round((x - 4.2) / 4.2)));
      const laneName = laneIdx === 0 ? 'Fast Lane' : laneIdx === 1 ? 'Center Lane' : 'Exit Lane';
      return { roadName: 'M1 North', zoneDetail: `${laneName} · 110 km/h` };
    }
    if (x < 0 && x >= -14.8) {
      const laneIdx = Math.max(0, Math.min(2, Math.round((x + 12.6) / 4.2)));
      const laneName = laneIdx === 0 ? 'Exit Lane' : laneIdx === 1 ? 'Center Lane' : 'Fast Lane';
      return { roadName: 'M1 South', zoneDetail: `${laneName} · 110 km/h` };
    }
    if (ax <= 18.4) {
      return { roadName: x >= 0 ? 'M1 North Shoulder' : 'M1 South Shoulder', zoneDetail: 'Emergency Lane' };
    }
    return { roadName: 'M1 Verge', zoneDetail: 'Off-Road Embankment' };
  }

  if (mapId === 'desert') {
    if (Math.abs(x) > ARENA_HALF || Math.abs(z) > ARENA_HALF) {
      return { roadName: 'Outer Desert Dunes', zoneDetail: 'Outside Proving Ground' };
    }
    const dwx = x - -46;
    const dwz = z - 24;
    if (dwx * dwx + dwz * dwz < 26 * 26) {
      return { roadName: 'Skidpad Circle', zoneDetail: 'Wet Asphalt · Low Grip' };
    }
    const dgx = (x - 54) / 34;
    const dgz = (z - 34) / 26;
    if (dgx * dgx + dgz * dgz < 1) {
      return { roadName: 'Gravel Drift Bowl', zoneDetail: 'Loose Gravel Surface' };
    }
    const dix = x - -56;
    const diz = z - -26;
    if (dix * dix + diz * diz < 24 * 24) {
      return { roadName: 'Ice Test Pad', zoneDetail: 'Packed Ice · Caution' };
    }
    if (x >= -13 && x <= 13 && z >= -74 && z <= 12) {
      return { roadName: 'Main Jump Straight', zoneDetail: 'Twin Launch & Landing' };
    }
    if (x >= -30 && x <= -14 && z >= -22 && z <= 8) {
      return { roadName: 'Washboard Row', zoneDetail: 'Suspension Test' };
    }
    if (x >= 30 && x <= 56 && z >= -36 && z <= 2) {
      return { roadName: 'East Kicker Lane', zoneDetail: 'Side Jump Strip' };
    }
    if (x >= -42 && x <= -22 && z >= -48 && z <= -18) {
      return { roadName: 'West Kicker Lane', zoneDetail: 'Narrow Kicker' };
    }
    if (z < -68) return { roadName: 'North Backstretch', zoneDetail: 'Desert Perimeter' };
    if (z > 58) return { roadName: 'South Paddock Loop', zoneDetail: 'Desert Perimeter' };
    if (x > 64) return { roadName: 'East Perimeter Rd', zoneDetail: 'Desert Perimeter' };
    if (x < -64) return { roadName: 'West Perimeter Rd', zoneDetail: 'Desert Perimeter' };
    return { roadName: 'Proving Ground Apron', zoneDetail: 'Dry Tarmac' };
  }

  // Grid Lab
  if (Math.abs(x) > ARENA_HALF || Math.abs(z) > ARENA_HALF) {
    return { roadName: 'Outer Grid Runoff', zoneDetail: 'Beyond Perimeter' };
  }
  const gix = x - -74;
  const giz = z - -34;
  if (gix * gix + giz * giz < 26 * 26) {
    return { roadName: 'Ice Traction Strip', zoneDetail: 'Packed Ice · West' };
  }
  const gwx = x - 74;
  const gwz = z - -34;
  if (gwx * gwx + gwz * gwz < 26 * 26) {
    return { roadName: 'Wet Skidpad Strip', zoneDetail: 'Wet Asphalt · East' };
  }
  if (x >= -15 && x <= 15 && z >= -82 && z <= 14) {
    return { roadName: 'Mega-Jump Straight', zoneDetail: 'Central High-Speed Run' };
  }
  if (x >= -36 && x <= -16 && z >= -44 && z <= -8) {
    return { roadName: 'West Corkscrew Lane', zoneDetail: 'Kicker Ramp' };
  }
  if (x >= 16 && x <= 36 && z >= -44 && z <= -8) {
    return { roadName: 'East Corkscrew Lane', zoneDetail: 'Kicker Ramp' };
  }
  if (x >= -56 && x <= -34 && z >= -10 && z <= 28) {
    return { roadName: 'Suspension Rollers', zoneDetail: 'Articulation Test' };
  }
  if (x >= 36 && x <= 56 && z >= -6 && z <= 26) {
    return { roadName: 'Speed Bump Strip', zoneDetail: 'High-Speed Impact' };
  }
  if (z < -72) return { roadName: 'North Runoff', zoneDetail: 'Grid Lab Perimeter' };
  if (z > 48) return { roadName: 'South Grid Apron', zoneDetail: 'Staging Area' };
  if (x > 58) return { roadName: 'East Grid Lane', zoneDetail: 'Grid Lab Perimeter' };
  if (x < -58) return { roadName: 'West Grid Lane', zoneDetail: 'Grid Lab Perimeter' };
  return { roadName: 'Center Test Pad', zoneDetail: 'Grid Lab Asphalt' };
}

export interface RouteWaypoint {
  x: number;
  z: number;
}

/**
 * Builds a realistic polyline route using actual map geometry (including
 * smooth curved Exit/Merge ramps when crossing between M1 and Access Roads).
 */
export function buildNavRoutePoints(
  mapId: MapId,
  px: number,
  pz: number,
  dest: NavDestination,
  out: RouteWaypoint[]
): RouteWaypoint[] {
  out.length = 0;
  out.push({ x: px, z: pz });

  if ((mapId === 'motorway' || mapId === 'gauntlet')) {
    const pOnEast = px > 23.5;
    const pOnWest = px < -23.5;
    const dOnEast = dest.x > 23.5;
    const dOnWest = dest.x < -23.5;
    const pMainNorth = px >= 0 && px <= 23.5;
    const pMainSouth = px < 0 && px >= -23.5;

    // Route M1 North -> East Access via Exit 1A ramp
    if (pMainNorth && (dOnEast || dest.id === 'mw_exit_1a') && pz > MOTORWAY_RAMPS[1].zStart + 2) {
      const ramp = MOTORWAY_RAMPS[1]; // east_off: zStart -172, zEnd -72
      if (pz > ramp.zEnd - 4) {
        out.push({ x: MOTORWAY_LANES_NORTH[2], z: Math.min(pz - 12, ramp.zEnd + 18) });
      }
      const startZ = Math.min(ramp.zEnd, Math.max(ramp.zStart, pz));
      for (let i = 0; i <= 8; i++) {
        const z = startZ + ((ramp.zStart - startZ) * i) / 8;
        out.push({ x: getMotorwayRampCenterX(ramp, z), z });
      }
    }
    // Route East Access -> M1 North via East Merge ramp
    else if (pOnEast && !dOnEast && !dOnWest && dest.x >= 0 && pz > MOTORWAY_RAMPS[0].zStart + 2) {
      const ramp = MOTORWAY_RAMPS[0]; // east_on: zStart 108, zEnd 208
      if (pz > ramp.zEnd) {
        out.push({ x: MOTORWAY_ACCESS_X, z: ramp.zEnd + 10 });
      }
      const startZ = Math.min(ramp.zEnd, Math.max(ramp.zStart, pz));
      for (let i = 0; i <= 8; i++) {
        const z = startZ + ((ramp.zStart - startZ) * i) / 8;
        out.push({ x: getMotorwayRampCenterX(ramp, z), z });
      }
    }
    // Route M1 South -> West Access via Exit 1B ramp
    else if (pMainSouth && (dOnWest || dest.id === 'mw_exit_1b') && pz < MOTORWAY_RAMPS[3].zEnd - 2) {
      const ramp = MOTORWAY_RAMPS[3]; // west_off: zStart 72, zEnd 172
      if (pz < ramp.zStart + 4) {
        out.push({ x: MOTORWAY_LANES_SOUTH[0], z: Math.max(pz + 12, ramp.zStart - 18) });
      }
      const startZ = Math.max(ramp.zStart, Math.min(ramp.zEnd, pz));
      for (let i = 0; i <= 8; i++) {
        const z = startZ + ((ramp.zEnd - startZ) * i) / 8;
        out.push({ x: getMotorwayRampCenterX(ramp, z), z });
      }
    }
    // Route West Access -> M1 South via West Merge ramp
    else if (pOnWest && !dOnWest && !dOnEast && dest.x < 0 && pz < MOTORWAY_RAMPS[2].zEnd - 2) {
      const ramp = MOTORWAY_RAMPS[2]; // west_on: zStart -208, zEnd -108
      if (pz < ramp.zStart) {
        out.push({ x: -MOTORWAY_ACCESS_X, z: ramp.zStart - 10 });
      }
      const startZ = Math.max(ramp.zStart, Math.min(ramp.zEnd, pz));
      for (let i = 0; i <= 8; i++) {
        const z = startZ + ((ramp.zEnd - startZ) * i) / 8;
        out.push({ x: getMotorwayRampCenterX(ramp, z), z });
      }
    } else if (Math.abs(dest.x - px) > 6 && Math.abs(dest.z - pz) > 30) {
      // Gentle lane curve midpoint on highway
      out.push({ x: (px + dest.x) * 0.5, z: (pz + dest.z) * 0.5 });
    }
  } else {
    // On Desert / Grid Lab, add subtle midpoints for longer routes to avoid cutting across center ramps unnecessarily
    const dist = Math.hypot(dest.x - px, dest.z - pz);
    if (dist > 65) {
      out.push({ x: px + (dest.x - px) * 0.5, z: pz + (dest.z - pz) * 0.5 });
    }
  }

  out.push({ x: dest.x, z: dest.z });
  return out;
}

export function getNavDestinationById(mapId: MapId, id: string | null): NavDestination | null {
  if (!id) return null;
  const list = NAV_DESTINATIONS[mapId];
  for (let i = 0; i < list.length; i++) {
    if (list[i].id === id) return list[i];
  }
  return null;
}

function classifyManeuver(relAngleRad: number): NavManeuver {
  const abs = Math.abs(relAngleRad);
  if (abs < 0.28) return 'straight';
  if (abs < 0.85) return relAngleRad > 0 ? 'slight-right' : 'slight-left';
  if (abs < 2.2) return relAngleRad > 0 ? 'right' : 'left';
  return 'uturn';
}

export function computeNavSnapshot(
  mapId: MapId,
  px: number,
  pz: number,
  yaw: number,
  speedMs: number,
  destId: string | null,
  routeBuf: RouteWaypoint[]
): NavSnapshot {
  const road = getCurrentRoadInfo(mapId, px, pz);
  const heading = getCompassHeading(yaw);
  const dest = getNavDestinationById(mapId, destId);

  if (!dest) {
    return {
      active: false,
      currentRoad: road.roadName,
      zoneDetail: road.zoneDetail,
      heading,
      playerX: px,
      playerZ: pz,
      playerYaw: yaw,
      destinationId: null,
      destinationName: '',
      distanceM: 0,
      etaSec: 0,
      maneuver: 'none',
      instruction: '',
      nextRoad: '',
      targetX: px,
      targetZ: pz,
      arrived: false,
    };
  }

  const pts = buildNavRoutePoints(mapId, px, pz, dest, routeBuf);
  let totalDist = 0;
  for (let i = 1; i < pts.length; i++) {
    totalDist += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  }
  const directDist = Math.hypot(dest.x - px, dest.z - pz);
  const distM = Math.round(Math.max(directDist, totalDist));
  const arrived = directDist <= dest.arrivalRadius;

  // Next guide point ~18-45m ahead along the route
  let guidePt = pts[pts.length - 1];
  for (let i = 1; i < pts.length; i++) {
    if (Math.hypot(pts[i].x - px, pts[i].z - pz) > 14) {
      guidePt = pts[i];
      break;
    }
  }

  // Forward vector: (-sin(yaw), -cos(yaw)), right vector: (cos(yaw), -sin(yaw))
  const fwdX = -Math.sin(yaw);
  const fwdZ = -Math.cos(yaw);
  const rightX = Math.cos(yaw);
  const rightZ = -Math.sin(yaw);
  const dx = guidePt.x - px;
  const dz = guidePt.z - pz;
  const targetFwd = dx * fwdX + dz * fwdZ;
  const targetRight = dx * rightX + dz * rightZ;
  const relAngle = Math.atan2(targetRight, targetFwd);

  let maneuver: NavManeuver = arrived ? 'arrived' : classifyManeuver(relAngle);
  let nextRoad = dest.name;
  let instruction = '';

  if (arrived) {
    instruction = `Arrived at ${dest.name}`;
  } else if ((mapId === 'motorway' || mapId === 'gauntlet')) {
    const pMainNorth = px >= 0 && px <= 23.5;
    const pMainSouth = px < 0 && px >= -23.5;
    const pOnEast = px > 23.5;
    const pOnWest = px < -23.5;
    const dOnEast = dest.x > 23.5;
    const dOnWest = dest.x < -23.5;

    if (pMainNorth && (dOnEast || dest.id === 'mw_exit_1a')) {
      const distToExit = Math.max(0, Math.round(pz - -72));
      maneuver = 'exit-right';
      nextRoad = 'Exit 1A · East Access Rd';
      instruction = distToExit > 25 ? `Exit 1A right in ${distToExit} m` : 'Take Exit 1A onto East Access Rd';
    } else if (pMainSouth && (dOnWest || dest.id === 'mw_exit_1b')) {
      const distToExit = Math.max(0, Math.round(72 - pz));
      maneuver = 'exit-right';
      nextRoad = 'Exit 1B · West Access Rd';
      instruction = distToExit > 25 ? `Exit 1B right in ${distToExit} m` : 'Take Exit 1B onto West Access Rd';
    } else if (pOnEast && !dOnEast && !dOnWest && dest.x >= 0) {
      maneuver = 'merge';
      nextRoad = 'M1 North';
      instruction = 'Merge left onto M1 North';
    } else if (pOnWest && !dOnEast && !dOnWest && dest.x < 0) {
      maneuver = 'merge';
      nextRoad = 'M1 South';
      instruction = 'Merge left onto M1 South';
    } else if (Math.abs(wrapAngleRad(relAngle)) < 0.35) {
      instruction = `Continue on ${road.roadName}`;
    } else {
      instruction = `Head ${maneuver.replace('-', ' ')} to ${dest.name}`;
    }
  } else {
    if (maneuver === 'straight') instruction = `Continue straight to ${dest.name}`;
    else if (maneuver === 'slight-left') instruction = `Bear left toward ${dest.name}`;
    else if (maneuver === 'slight-right') instruction = `Bear right toward ${dest.name}`;
    else if (maneuver === 'left') instruction = `Turn left toward ${dest.name}`;
    else if (maneuver === 'right') instruction = `Turn right toward ${dest.name}`;
    else instruction = `U-turn toward ${dest.name}`;
  }

  const etaSpeed = Math.max(12, speedMs > 4 ? speedMs * 0.85 : (mapId === 'motorway' || mapId === 'gauntlet') ? 28 : 16);
  const etaSec = arrived ? 0 : Math.max(1, Math.round(distM / etaSpeed));

  return {
    active: true,
    currentRoad: road.roadName,
    zoneDetail: road.zoneDetail,
    heading,
    playerX: px,
    playerZ: pz,
    playerYaw: yaw,
    destinationId: dest.id,
    destinationName: dest.name,
    distanceM: distM,
    etaSec,
    maneuver,
    instruction,
    nextRoad,
    targetX: dest.x,
    targetZ: dest.z,
    arrived,
  };
}
