import { getNavDestinationById, type NavDestination } from '../navigation';
import type { MapId } from '../types';
import {
  getMotorwayRampCenterX,
  MOTORWAY_ACCESS_HALF_W,
  MOTORWAY_ACCESS_X,
  MOTORWAY_LANES_NORTH,
  MOTORWAY_LANES_SOUTH,
  MOTORWAY_RAMPS,
} from '../world';
import type { Fsd4Diagnostics } from './diagnostics';
import {
  clamp,
  type EgoState,
  type NavigationPlan,
  type RoadState,
  type TrackedTraffic,
} from './types';

// Perimeter-safe patrol loop for Desert and Grid Lab arenas when no Sat-Nav destination is set
const ARENA_ROUTE: Array<[number, number]> = [
  [0, 68],
  [58, 62],
  [78, 12],
  [72, -52],
  [26, -78],
  [-28, -78],
  [-74, -46],
  [-78, 18],
  [-52, 66],
];

/**
 * Navigation subsystem:
 * - Follows real Sat-Nav destinations on all 3 maps (including curved Motorway ramps!)
 * - Locks strictly onto REAL marked lane centers on Motorway (zero lane straddling)
 * - Executes decisive, blind-spot-checked lane changes for driver blinkers & auto-overtaking
 * - Falls back cleanly to arena loop / motorway corridor cruise when no destination is set
 */
export class Fsd4Navigation {
  public readonly plan: NavigationPlan = {
    goalX: 0,
    goalZ: -50,
    targetLaneX: MOTORWAY_LANES_NORTH[1],
    laneChangeRequested: false,
    laneChangeDir: null,
    routeIdx: 0,
    intersectionCaution: 0,
    recommendedMaxSpeedFactor: 1.0,
    routeMode: 'arena-loop',
    laneReason: 'Following route',
    navActive: false,
    navArrived: false,
    navDistanceM: 0,
    navTargetSpeedCapMs: 999,
    isFollowingRamp: false,
    laneChangeActive: false,
  };

  private routeIdx = 0;
  private currentLaneIdx = 1;
  private currentLaneTargetX: number = MOTORWAY_LANES_NORTH[1];
  private laneHoldTimer = 0;
  private requestedLaneTargetX: number | null = null;
  private requestedLaneDir: 'left' | 'right' | null = null;
  private laneChangeCompleted = false;
  private initializedForMap: MapId | null = null;
  private lastLaneCount = 0;
  private navDestId: string | null = null;
  private autoOverrideTimer = 0;
  private autoOverrideLaneX: number | null = null;

  public reset() {
    this.laneHoldTimer = 0;
    this.requestedLaneTargetX = null;
    this.requestedLaneDir = null;
    this.laneChangeCompleted = false;
    this.initializedForMap = null;
    this.lastLaneCount = 0;
    this.autoOverrideTimer = 0;
    this.autoOverrideLaneX = null;
  }

  public setNavDestination(destId: string | null) {
    this.navDestId = destId;
    if (destId) {
      this.autoOverrideTimer = 0;
      this.autoOverrideLaneX = null;
    }
  }

  public requestLaneChange(dir: 'left' | 'right' | null, mapId: MapId, playerX: number) {
    if (!dir || mapId !== 'motorway') {
      this.requestedLaneTargetX = null;
      this.requestedLaneDir = null;
      this.laneChangeCompleted = false;
      return;
    }

    const mwSouth = playerX < -0.5;
    const onAccess = Math.abs(playerX) > 23.5;
    // Driver-perspective lateral sign: northbound (-Z) left = -X, southbound (+Z) left = +X
    const stepSign = mwSouth ? (dir === 'left' ? 1 : -1) : (dir === 'left' ? -1 : 1);

    if (onAccess) {
      const lanes = mwSouth
        ? [-MOTORWAY_ACCESS_X - 1.9, -MOTORWAY_ACCESS_X + 1.9]
        : [MOTORWAY_ACCESS_X - 1.9, MOTORWAY_ACCESS_X + 1.9];
      const nearestIdx = Math.abs(playerX - lanes[0]) <= Math.abs(playerX - lanes[1]) ? 0 : 1;
      const targetIdx = clamp(nearestIdx + (stepSign > 0 ? 1 : -1), 0, 1);
      this.requestedLaneTargetX = lanes[targetIdx];
      this.requestedLaneDir = dir;
      this.currentLaneIdx = targetIdx;
      this.currentLaneTargetX = lanes[targetIdx];
      this.laneHoldTimer = 2.8;
      this.laneChangeCompleted = false;
      return;
    }

    const lanes = mwSouth ? MOTORWAY_LANES_SOUTH : MOTORWAY_LANES_NORTH;
    let nearestIdx = 0;
    let bestD = Infinity;
    for (let i = 0; i < lanes.length; i++) {
      const d = Math.abs(playerX - lanes[i]);
      if (d < bestD) {
        bestD = d;
        nearestIdx = i;
      }
    }
    const targetIdx = clamp(nearestIdx + (stepSign > 0 ? 1 : -1), 0, lanes.length - 1);
    const targetX = lanes[targetIdx];
    this.requestedLaneTargetX = targetX;
    this.requestedLaneDir = dir;
    this.currentLaneIdx = targetIdx;
    this.currentLaneTargetX = targetX;
    this.laneHoldTimer = 3.2;
    this.laneChangeCompleted = false;
    this.autoOverrideLaneX = null;
    this.autoOverrideTimer = 0;
  }

  public consumeLaneChangeCompleted(): boolean {
    if (!this.laneChangeCompleted) return false;
    this.laneChangeCompleted = false;
    return true;
  }

  public advanceArenaWaypointOnStuck() {
    this.routeIdx = (this.routeIdx + 1) % ARENA_ROUTE.length;
  }

  public setTargetLaneOverride(targetX: number, holdSec: number, reason: string) {
    this.autoOverrideLaneX = targetX;
    this.autoOverrideTimer = Math.max(this.autoOverrideTimer, holdSec);
    this.currentLaneTargetX = targetX;
    this.laneHoldTimer = Math.max(this.laneHoldTimer, holdSec);
    this.plan.targetLaneX = targetX;
    this.plan.laneReason = reason;
  }

  private pickNearestArenaIdx(x: number, z: number): number {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < ARENA_ROUTE.length; i++) {
      const [rx, rz] = ARENA_ROUTE[i];
      const d = (rx - x) ** 2 + (rz - z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return (best + 1) % ARENA_ROUTE.length;
  }

  private nearestLaneIndex(lanes: readonly number[], x: number): number {
    let bestIdx = 0;
    let bestD = Infinity;
    for (let i = 0; i < lanes.length; i++) {
      const d = Math.abs(x - lanes[i]);
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  public update(
    dt: number,
    ego: EgoState,
    road: RoadState,
    trafficPool: TrackedTraffic[],
    diagnostics: Fsd4Diagnostics
  ): NavigationPlan {
    this.laneHoldTimer = Math.max(0, this.laneHoldTimer - dt);
    if (this.autoOverrideTimer > 0) {
      this.autoOverrideTimer = Math.max(0, this.autoOverrideTimer - dt);
      if (this.autoOverrideTimer <= 0) this.autoOverrideLaneX = null;
    }

    if (this.initializedForMap !== road.mapId) {
      this.initializedForMap = road.mapId;
      if (!road.isMotorway) {
        this.routeIdx = this.pickNearestArenaIdx(ego.x, ego.z);
        this.lastLaneCount = 0;
      } else {
        this.currentLaneIdx = this.nearestLaneIndex(road.laneCenters, ego.x);
        this.currentLaneTargetX = road.laneCenters[this.currentLaneIdx] ?? ego.x;
        this.lastLaneCount = road.laneCenters.length;
      }
    } else if (road.isMotorway && road.laneCenters.length > 0 && road.laneCenters.length !== this.lastLaneCount) {
      // Re-sync lane index when transitioning between ramp (1), access (2), and main motorway (3) lanes
      this.currentLaneIdx = this.nearestLaneIndex(road.laneCenters, ego.x);
      this.currentLaneTargetX = road.laneCenters[this.currentLaneIdx] ?? ego.x;
      this.lastLaneCount = road.laneCenters.length;
    }

    const p = this.plan;
    p.laneChangeRequested = this.requestedLaneTargetX !== null;
    p.laneChangeDir = this.requestedLaneDir;
    p.intersectionCaution = 0;
    p.recommendedMaxSpeedFactor = 1.0;
    p.navActive = false;
    p.navArrived = false;
    p.navDistanceM = 0;
    p.navTargetSpeedCapMs = 999;
    p.isFollowingRamp = false;
    p.laneChangeActive = false;

    const navDest: NavDestination | null = getNavDestinationById(road.mapId, this.navDestId);

    // ==================== ARENA MAPS (DESERT / GRID LAB) ====================
    if (!road.isMotorway) {
      if (navDest) {
        const dist = Math.hypot(navDest.x - ego.x, navDest.z - ego.z);
        p.navActive = true;
        p.navDistanceM = dist;
        p.routeMode = 'satnav-route';
        p.goalX = navDest.x;
        p.goalZ = navDest.z;
        p.targetLaneX = navDest.x;
        p.routeIdx = 0;

        if (dist <= navDest.arrivalRadius) {
          p.navArrived = true;
          p.navTargetSpeedCapMs = 0;
          p.laneReason = `Arrived at ${navDest.shortName}`;
        } else {
          // Smooth real braking curve down to 0 as we approach the destination pin
          if (dist < 42) {
            p.navTargetSpeedCapMs = clamp(Math.sqrt(Math.max(0, dist - navDest.arrivalRadius * 0.65) * 4.2), 2.5, 24);
          }
          p.laneReason = `Sat-Nav: ${navDest.shortName} (${Math.round(dist)}m)`;
        }
        return p;
      }

      p.routeMode = 'arena-loop';
      const [gx, gz] = ARENA_ROUTE[this.routeIdx];
      if (Math.hypot(gx - ego.x, gz - ego.z) < 22) {
        this.routeIdx = (this.routeIdx + 1) % ARENA_ROUTE.length;
      }
      const [tx, tz] = ARENA_ROUTE[this.routeIdx];
      p.goalX = tx;
      p.goalZ = tz;
      p.targetLaneX = tx;
      p.routeIdx = this.routeIdx;
      p.laneReason = `Arena patrol wp ${this.routeIdx + 1}/${ARENA_ROUTE.length}`;
      return p;
    }

    // ==================== MOTORWAY ====================
    const dirZ = road.headingSouth ? 1 : -1;
    const lookAheadZ = clamp(ego.speed * 0.85, 24, 52);
    p.goalZ = ego.z + dirZ * lookAheadZ;
    p.routeIdx = 0;

    // 1. Sat-Nav ramp exit / merge guidance on Motorway
    if (navDest) {
      p.navActive = true;
      const directDist = Math.hypot(navDest.x - ego.x, navDest.z - ego.z);
      p.navDistanceM = directDist;

      const dOnEast = navDest.x > 23.5;
      const dOnWest = navDest.x < -23.5;
      const sameSide = (dOnEast && !road.headingSouth) || (dOnWest && road.headingSouth) || (!dOnEast && !dOnWest && ((navDest.x >= 0) === !road.headingSouth));

      if (directDist <= navDest.arrivalRadius) {
        p.navArrived = true;
        p.navTargetSpeedCapMs = 0;
        p.goalX = clamp(navDest.x, road.roadMinX + 0.8, road.roadMaxX - 0.8);
        p.targetLaneX = p.goalX;
        p.routeMode = 'satnav-route';
        p.laneReason = `Arrived at ${navDest.shortName}`;
        return p;
      }

      // Check if we must take an Exit or Merge ramp to reach the Sat-Nav destination
      let rampToTake: (typeof MOTORWAY_RAMPS)[number] | null = null;
      if (sameSide) {
        if (!road.headingSouth && !road.onAccessRoad && (dOnEast || navDest.id === 'mw_exit_1a')) {
          rampToTake = MOTORWAY_RAMPS[1]; // east_off (Exit 1A): zEnd -72 -> zStart -172
        } else if (!road.headingSouth && road.onAccessRoad && !dOnEast && !dOnWest && navDest.x >= 0) {
          rampToTake = MOTORWAY_RAMPS[0]; // east_on: zEnd 208 -> zStart 108
        } else if (road.headingSouth && !road.onAccessRoad && (dOnWest || navDest.id === 'mw_exit_1b')) {
          rampToTake = MOTORWAY_RAMPS[3]; // west_off (Exit 1B): zStart 72 -> zEnd 172
        } else if (road.headingSouth && road.onAccessRoad && !dOnWest && !dOnEast && navDest.x < 0) {
          rampToTake = MOTORWAY_RAMPS[2]; // west_on: zStart -208 -> zEnd -108
        }
      }

      if (rampToTake) {
        const entryZ = rampToTake.side === 1 ? rampToTake.zEnd : rampToTake.zStart;
        const exitZ = rampToTake.side === 1 ? rampToTake.zStart : rampToTake.zEnd;
        const distToEntry = (entryZ - ego.z) * dirZ;
        const distToExit = (exitZ - ego.z) * dirZ;
        const stillBeforeExitEnd = distToExit > 3.0;
        const inRampZone = stillBeforeExitEnd && ego.z >= rampToTake.zStart - 16 && ego.z <= rampToTake.zEnd + 16;

        if (inRampZone || (road.onRampTransition && stillBeforeExitEnd)) {
          const lookDist = clamp(ego.speed * 0.55, 12, 26);
          const targetZ = clamp(ego.z + dirZ * lookDist, rampToTake.zStart, rampToTake.zEnd);
          const rampX = getMotorwayRampCenterX(rampToTake, targetZ);
          p.routeMode = 'satnav-ramp';
          p.isFollowingRamp = true;
          p.goalX = rampX;
          p.goalZ = targetZ;
          p.targetLaneX = rampX;
          p.recommendedMaxSpeedFactor = 0.62;
          p.navTargetSpeedCapMs = 17.5; // ~63 km/h smoothly through curved slip road
          p.laneChangeActive = true;
          p.laneReason = rampToTake.id === 'east_off'
            ? 'Sat-Nav: Taking Exit 1A'
            : rampToTake.id === 'west_off'
              ? 'Sat-Nav: Taking Exit 1B'
              : 'Sat-Nav: Merging onto M1';
          this.currentLaneTargetX = rampX;
          return p;
        }

        if (distToEntry > 0 && distToEntry < 220) {
          // Move cleanly into the exact exit/merge lane ahead of the ramp!
          const outerLaneX = rampToTake.kind === 'off'
            ? (road.headingSouth ? MOTORWAY_LANES_SOUTH[0] : MOTORWAY_LANES_NORTH[2])
            : (road.headingSouth ? -MOTORWAY_ACCESS_X + 1.9 : MOTORWAY_ACCESS_X - 1.9);
          p.routeMode = 'satnav-route';
          p.goalX = outerLaneX;
          p.targetLaneX = outerLaneX;
          p.laneChangeActive = Math.abs(ego.x - outerLaneX) > 0.7;
          p.recommendedMaxSpeedFactor = distToEntry < 70 ? 0.72 : 0.88;
          p.navTargetSpeedCapMs = distToEntry < 60 ? 19.5 : 999;
          p.laneReason = `Sat-Nav: Prepare ${rampToTake.kind === 'off' ? 'exit' : 'merge'} (${Math.round(distToEntry)}m)`;
          this.currentLaneTargetX = outerLaneX;
          return p;
        }
      }

      // Same-carriageway Sat-Nav destination: approach and stop smoothly in the target lane
      const sameZDir = (navDest.z - ego.z) * dirZ;
      if (sameZDir > -10 && sameZDir < 75 && Math.abs(navDest.x - ego.x) < 12) {
        const snapLane = road.laneCenters[this.nearestLaneIndex(road.laneCenters, navDest.x)] ?? navDest.x;
        p.routeMode = 'satnav-route';
        p.goalX = clamp(snapLane, road.roadMinX + 1.0, road.roadMaxX - 1.0);
        p.targetLaneX = p.goalX;
        p.laneChangeActive = Math.abs(ego.x - p.goalX) > 0.6;
        p.navTargetSpeedCapMs = clamp(Math.sqrt(Math.max(0, sameZDir - navDest.arrivalRadius * 0.5) * 6.0), 3.0, 30);
        p.laneReason = `Sat-Nav: Approaching ${navDest.shortName} (${Math.round(Math.max(0, sameZDir))}m)`;
        this.currentLaneTargetX = p.goalX;
        return p;
      }
    }

    // 2. Active driver blinker lane change (Q/E or LB/RB) — always snaps to exact lane center
    if (this.requestedLaneTargetX !== null) {
      const desiredX = clamp(this.requestedLaneTargetX, road.roadMinX + 1.0, road.roadMaxX - 1.0);
      const blockedSide = this.isTargetXSideBlocked(ego, desiredX, trafficPool);
      if (!blockedSide) {
        this.currentLaneTargetX = desiredX;
        p.goalX = desiredX;
        p.targetLaneX = desiredX;
        p.laneChangeActive = true;
        p.routeMode = 'motorway-corridor';
        p.laneReason = `Changing lane ${this.requestedLaneDir || ''}`.trim();
        if (Math.abs(ego.x - desiredX) < 0.52) {
          this.requestedLaneTargetX = null;
          this.requestedLaneDir = null;
          this.laneChangeCompleted = true;
          p.laneChangeRequested = false;
          p.laneChangeDir = null;
          p.laneChangeActive = false;
          p.laneReason = 'Centered in new lane';
        }
        return p;
      }
      // Wait cleanly centered in current lane while adjacent car passes
      const holdX = road.laneCenters[this.nearestLaneIndex(road.laneCenters, ego.x)] ?? ego.x;
      p.goalX = holdX;
      p.targetLaneX = holdX;
      p.laneReason = 'Waiting for safe blind-spot gap';
      return p;
    }

    // 3. Active auto-overtake lane override — lock onto exact lane center until completed!
    if (this.autoOverrideLaneX !== null && this.autoOverrideTimer > 0) {
      const targetX = clamp(this.autoOverrideLaneX, road.roadMinX + 1.0, road.roadMaxX - 1.0);
      if (!this.isTargetXSideBlocked(ego, targetX, trafficPool) || Math.abs(ego.x - targetX) < 1.6) {
        this.currentLaneTargetX = targetX;
        p.goalX = targetX;
        p.targetLaneX = targetX;
        p.laneChangeActive = Math.abs(ego.x - targetX) > 0.55;
        p.routeMode = 'motorway-corridor';
        return p;
      }
    }

    // 4. Ramp caution if cruising near a merge
    if (road.nearRampMerge) {
      p.routeMode = 'ramp-yield';
      p.intersectionCaution = road.activeRampKind === 'on' ? 0.55 : 0.30;
      p.recommendedMaxSpeedFactor = road.activeRampKind === 'on' ? 0.88 : 0.96;
    } else {
      p.routeMode = 'motorway-corridor';
    }

    // 5. Strict MARKED-LANE scoring — ONLY picks real lane centers (NEVER straddles!)
    const lanes = road.laneCenters;
    if (lanes.length === 0) {
      p.goalX = ego.x;
      p.targetLaneX = ego.x;
      p.laneReason = 'Holding course';
      return p;
    }

    // Keep current lane index valid
    this.currentLaneIdx = clamp(this.currentLaneIdx, 0, lanes.length - 1);
    const curLaneX = lanes[this.currentLaneIdx];

    // Evaluate ONLY exact marked lane centers
    let bestIdx = this.currentLaneIdx;
    let bestCost = Infinity;
    let currentCost = Infinity;
    let bestReason = `Centered in lane ${this.currentLaneIdx + 1}`;

    for (let li = 0; li < lanes.length; li++) {
      const lx = lanes[li];
      const isCurrent = li === this.currentLaneIdx;
      const laneDiff = Math.abs(li - this.currentLaneIdx);
      // Strong lane-retention hysteresis so FSD never ping-pongs or weaves between lanes
      let cost = laneDiff * (this.laneHoldTimer > 0 ? 95 : 32);

      // Avoid jumping into an occupied blind spot
      if (!isCurrent && this.isTargetXSideBlocked(ego, lx, trafficPool)) {
        cost += 260;
      }

      // On ramp merge, gently prefer moving off the outer merge lane if clear
      if (road.nearRampMerge && road.activeRampKind === 'on') {
        const mergeSideX = road.headingSouth ? -12.6 : 12.6;
        if (Math.abs(lx - mergeSideX) < 1.5) cost += 26;
      }

      // Check forward traffic inside THAT EXACT lane
      for (let i = 0; i < trafficPool.length; i++) {
        const other = trafficPool[i];
        if (!other.active || !other.onSameRoadSide) continue;
        const dzAhead = (other.z - ego.z) * dirZ;
        if (dzAhead < -10 || dzAhead > 115) continue;
        const lat = Math.abs(other.x - lx);
        const roleMult = diagnostics.memory.roleCaution[other.aiRole] ?? 1.15;
        const inThisLane = lat < (ego.width + other.width) * 0.5 + 0.65;
        if (inThisLane) {
          const nearness = 1 - clamp(Math.max(0, dzAhead) / 115, 0, 1);
          const slowBoost = other.speed < Math.max(8, ego.speed - 1.5) ? 1.55 : 0.85;
          cost += (42 + nearness * 125) * roleMult * slowBoost;
        }
      }

      cost += diagnostics.queryHazardRisk('motorway', lx, ego.z + dirZ * 32) * 24;

      if (isCurrent) currentCost = cost;
      if (cost < bestCost) {
        bestCost = cost;
        bestIdx = li;
        if (li !== this.currentLaneIdx) {
          bestReason = road.nearRampMerge && road.activeRampKind === 'on'
            ? 'Yielding for ramp merge'
            : `Changing to clear lane ${li + 1}`;
        }
      }
    }

    // Only commit to a new lane if it is decisively clearer than staying put
    if (bestIdx !== this.currentLaneIdx && bestCost + 35 < currentCost) {
      this.currentLaneIdx = bestIdx;
      this.laneHoldTimer = 4.8;
    } else if (bestIdx !== this.currentLaneIdx) {
      bestReason = `Centered in lane ${this.currentLaneIdx + 1}`;
    }

    const finalX = lanes[this.currentLaneIdx] ?? curLaneX;
    this.currentLaneTargetX = finalX;
    p.goalX = finalX;
    p.targetLaneX = finalX;
    p.laneChangeActive = Math.abs(ego.x - finalX) > 0.7;
    p.laneReason = bestReason;
    return p;
  }

  private isTargetXSideBlocked(
    ego: EgoState,
    targetX: number,
    trafficPool: TrackedTraffic[]
  ): boolean {
    const dirSign = Math.sign(targetX - ego.x);
    if (dirSign === 0) return false;
    for (let i = 0; i < trafficPool.length; i++) {
      const o = trafficPool[i];
      if (!o.active || !o.onSameRoadSide) continue;
      // Check vehicles currently occupying or entering the target lane corridor
      const inTargetBand = Math.abs(o.x - targetX) < (ego.width + o.width) * 0.5 + 0.55;
      if (!inTargetBand) continue;
      const longGap = Math.abs(o.z - ego.z);
      const safeLong = (ego.length + o.length) * 0.5 + 1.8;
      if (longGap < safeLong) return true;
      // Also guard against a fast vehicle approaching from just behind in the target lane
      const relZ = (o.z - ego.z) * (ego.fwdZ < 0 ? -1 : 1);
      if (relZ < -safeLong && relZ > -safeLong - 10 && o.speed > ego.speed + 4) return true;
    }
    return false;
  }
}
