import * as THREE from 'three';
import { ProceduralTextures } from './textures';
import { MapId, StaticBoxCollider, SurfaceInfo, SurfaceType } from './types';

export interface RampDef {
  id: string;
  cx: number;
  cz: number;
  width: number;
  length: number;
  height: number;
  dir: 'N' | 'S' | 'E' | 'W';
  type: 'ramp' | 'bridge' | 'bump';
}

export type SignalPhase = 'green' | 'amber' | 'red';

export interface IntersectionDef {
  id: string;
  name: string;
  cx: number;
  cz: number;
  halfSize: number;
  stopOffset: number;
  cycleOffsetSec: number;
}

export const DESERT_INTERSECTIONS: readonly IntersectionDef[] = [
  { id: 'desert_south_jct', name: 'South Junction', cx: 0, cz: 22, halfSize: 9.0, stopOffset: 11.4, cycleOffsetSec: 0 },
  { id: 'desert_north_jct', name: 'North Junction', cx: 0, cz: -86, halfSize: 9.0, stopOffset: 11.4, cycleOffsetSec: 11.5 },
];

export const GRID_INTERSECTIONS: readonly IntersectionDef[] = [
  { id: 'grid_south_jct', name: 'South Junction', cx: 0, cz: 22, halfSize: 9.0, stopOffset: 11.4, cycleOffsetSec: 0 },
  { id: 'grid_north_jct', name: 'North Junction', cx: 0, cz: -86, halfSize: 9.0, stopOffset: 11.4, cycleOffsetSec: 11.5 },
];

export function getWorldIntersections(mapId: MapId): readonly IntersectionDef[] {
  if (mapId === 'desert') return DESERT_INTERSECTIONS;
  if (mapId === 'grid') return GRID_INTERSECTIONS;
  return [];
}

export function getSignalPhase(inter: IntersectionDef, axis: 'ns' | 'ew', timeSec: number): SignalPhase {
  const cycle = 23.0;
  const t = ((timeSec + inter.cycleOffsetSec) % cycle + cycle) % cycle;
  if (axis === 'ns') {
    if (t < 9.0) return 'green';
    if (t < 11.5) return 'amber';
    return 'red';
  }
  if (t < 11.5) return 'red';
  if (t < 20.5) return 'green';
  return 'amber';
}

export interface WorldData {
  mapId: MapId;
  colliders: StaticBoxCollider[];
  ramps: RampDef[];
  propSpawns: Array<{
    kind: 'barrel' | 'cone' | 'crate';
    x: number;
    y: number;
    z: number;
    color: number;
  }>;
  getSurfaceInfo: (x: number, z: number) => SurfaceInfo;
  updateSignals?: (timeSec: number) => void;
  group: THREE.Group;
  dispose: () => void;
}

export const ARENA_HALF = 118;
export const WORLD_BOUND = 155;
export const MOTORWAY_HALF_LEN = 460;
export const MOTORWAY_WRAP_Z = 340;
export const MOTORWAY_LANES_NORTH = [4.2, 8.4, 12.6] as const;
export const MOTORWAY_LANES_SOUTH = [-12.6, -8.4, -4.2] as const;
export const MOTORWAY_MEDIAN_GAPS = [] as const;
export const MOTORWAY_ACCESS_X = 34.0;
export const MOTORWAY_ACCESS_HALF_W = 4.6;
export const MOTORWAY_OUTER_EMBANK_X = 41.0;

export interface MotorwayRampDef {
  id: string;
  side: 1 | -1; // +1 = East (Northbound right side), -1 = West (Southbound right side)
  kind: 'on' | 'off';
  zStart: number; // smaller z
  zEnd: number;   // larger z
  // Smoothstep goes from xAtStart (at zStart) to xAtEnd (at zEnd)
  xAtStart: number;
  xAtEnd: number;
  halfWidth: number;
  // Opening range in the main highway outer guardrail at x = ±18.25
  railGapStart: number;
  railGapEnd: number;
}

export const MOTORWAY_RAMPS: readonly MotorwayRampDef[] = [
  // East (+X): Northbound traffic drives -Z (zEnd -> zStart)
  {
    id: 'east_on',
    side: 1,
    kind: 'on',
    zStart: 108,
    zEnd: 208,
    xAtStart: 15.2,
    xAtEnd: MOTORWAY_ACCESS_X,
    halfWidth: 4.3,
    railGapStart: 92,
    railGapEnd: 186,
  },
  {
    id: 'east_off',
    side: 1,
    kind: 'off',
    zStart: -172,
    zEnd: -72,
    xAtStart: MOTORWAY_ACCESS_X,
    xAtEnd: 15.2,
    halfWidth: 4.3,
    railGapStart: -148,
    railGapEnd: -54,
  },
  // West (-X): Southbound traffic drives +Z (zStart -> zEnd)
  {
    id: 'west_on',
    side: -1,
    kind: 'on',
    zStart: -208,
    zEnd: -108,
    xAtStart: -MOTORWAY_ACCESS_X,
    xAtEnd: -15.2,
    halfWidth: 4.3,
    railGapStart: -186,
    railGapEnd: -92,
  },
  {
    id: 'west_off',
    side: -1,
    kind: 'off',
    zStart: 72,
    zEnd: 172,
    xAtStart: -15.2,
    xAtEnd: -MOTORWAY_ACCESS_X,
    halfWidth: 4.3,
    railGapStart: 54,
    railGapEnd: 148,
  },
] as const;

export function getMotorwayRampCenterX(ramp: MotorwayRampDef, z: number): number {
  const t = Math.max(0, Math.min(1, (z - ramp.zStart) / (ramp.zEnd - ramp.zStart)));
  const s = t * t * (3 - 2 * t);
  return ramp.xAtStart + (ramp.xAtEnd - ramp.xAtStart) * s;
}

function isOnMotorwayRampOrAccess(x: number, z: number): 'tarmac' | 'shoulder' | null {
  const ax = Math.abs(x);
  // Parallel access roads on both sides
  if (Math.abs(ax - MOTORWAY_ACCESS_X) <= MOTORWAY_ACCESS_HALF_W) return 'tarmac';
  if (Math.abs(ax - MOTORWAY_ACCESS_X) <= MOTORWAY_ACCESS_HALF_W + 1.8) return 'shoulder';
  // Curved exit/merge ramps
  for (let i = 0; i < MOTORWAY_RAMPS.length; i++) {
    const r = MOTORWAY_RAMPS[i];
    if ((r.side === 1 && x < 12) || (r.side === -1 && x > -12)) continue;
    if (z >= r.zStart - 16 && z <= r.zEnd + 16) {
      const cx = getMotorwayRampCenterX(r, z);
      const dx = Math.abs(x - cx);
      if (dx <= r.halfWidth + 0.6) return 'tarmac';
      if (dx <= r.halfWidth + 2.2) return 'shoulder';
    }
  }
  return null;
}

let activeMap: MapId = 'desert';

const WET_PAD_X = -46;
const WET_PAD_Z = 24;
const WET_PAD_R = 26;

const GRAVEL_PAD_X = 54;
const GRAVEL_PAD_Z = 34;
const GRAVEL_PAD_RX = 34;
const GRAVEL_PAD_RZ = 26;

const ICE_PAD_X = -56;
const ICE_PAD_Z = -26;
const ICE_PAD_R = 24;

export const DESERT_RAMPS: RampDef[] = [
  { id: 'ramp_main', cx: 0, cz: -28, width: 10, length: 14, height: 3.1, dir: 'N', type: 'ramp' },
  { id: 'ramp_land', cx: 0, cz: -58, width: 10, length: 12, height: 2.3, dir: 'S', type: 'ramp' },
  { id: 'ramp_east', cx: 42, cz: -20, width: 7, length: 11, height: 2.4, dir: 'N', type: 'ramp' },
  { id: 'ramp_west', cx: -32, cz: -34, width: 4.5, length: 10, height: 2.2, dir: 'N', type: 'ramp' },
  { id: 'bump_1', cx: -22, cz: 0, width: 11, length: 2.4, height: 0.34, dir: 'N', type: 'bump' },
  { id: 'bump_2', cx: -22, cz: -4.2, width: 11, length: 2.4, height: 0.34, dir: 'N', type: 'bump' },
  { id: 'bump_3', cx: -22, cz: -8.4, width: 11, length: 2.4, height: 0.34, dir: 'N', type: 'bump' },
  { id: 'bump_4', cx: -22, cz: -12.6, width: 11, length: 2.4, height: 0.34, dir: 'N', type: 'bump' },
  { id: 'bump_5', cx: -22, cz: -16.8, width: 11, length: 2.4, height: 0.34, dir: 'N', type: 'bump' },
];

export const GRID_RAMPS: RampDef[] = [
  // Giant central mega-jump!
  { id: 'grid_mega', cx: 0, cz: -24, width: 14, length: 18, height: 5.6, dir: 'N', type: 'ramp' },
  { id: 'grid_land', cx: 0, cz: -64, width: 14, length: 16, height: 4.2, dir: 'S', type: 'ramp' },
  // Corkscrew side kicker ramps
  { id: 'grid_cork_l', cx: -26, cz: -28, width: 6, length: 14, height: 3.4, dir: 'N', type: 'ramp' },
  { id: 'grid_cork_r', cx: 26, cz: -28, width: 6, length: 14, height: 3.4, dir: 'N', type: 'ramp' },
  // Alternating left/right suspension articulation rollers
  { id: 'art_1', cx: -46, cz: 20, width: 4.2, length: 3.0, height: 0.52, dir: 'N', type: 'bump' },
  { id: 'art_2', cx: -42, cz: 14, width: 4.2, length: 3.0, height: 0.52, dir: 'N', type: 'bump' },
  { id: 'art_3', cx: -46, cz: 8, width: 4.2, length: 3.0, height: 0.52, dir: 'N', type: 'bump' },
  { id: 'art_4', cx: -42, cz: 2, width: 4.2, length: 3.0, height: 0.52, dir: 'N', type: 'bump' },
  { id: 'art_5', cx: -46, cz: -4, width: 4.2, length: 3.0, height: 0.52, dir: 'N', type: 'bump' },
  // High-speed speed bumps east side
  { id: 'gbump_1', cx: 46, cz: 18, width: 12, length: 2.2, height: 0.42, dir: 'N', type: 'bump' },
  { id: 'gbump_2', cx: 46, cz: 12, width: 12, length: 2.2, height: 0.42, dir: 'N', type: 'bump' },
  { id: 'gbump_3', cx: 46, cz: 6, width: 12, length: 2.2, height: 0.42, dir: 'N', type: 'bump' },
  { id: 'gbump_4', cx: 46, cz: 0, width: 12, length: 2.2, height: 0.42, dir: 'N', type: 'bump' },
];

export function setActiveWorldMap(mapId: MapId) {
  activeMap = mapId;
}

export function querySurfaceInfo(x: number, z: number, mapId: MapId = activeMap): SurfaceInfo {
  let height = 0;
  let nx = 0;
  let ny = 1;
  let nz = 0;
  let surface: SurfaceType = 'tarmac';
  let friction = 1.18;
  let rollingDrag = 0.012;

  const distAbs = Math.max(Math.abs(x), Math.abs(z));
  if (mapId === 'desert') {
    if (distAbs > ARENA_HALF) {
      surface = 'sand';
      friction = 0.62;
      rollingDrag = 0.048;
      const d = distAbs - ARENA_HALF;
      if (d > 22) {
        height = Math.pow((d - 22) * 0.14, 1.45) * 1.4;
        const slope = 0.25 * Math.min(1, (d - 22) / 30);
        if (Math.abs(x) >= Math.abs(z)) nx = x > 0 ? -slope : slope;
        else nz = z > 0 ? -slope : slope;
        const len = Math.hypot(nx, ny, nz);
        nx /= len;
        ny /= len;
        nz /= len;
      }
    } else {
      const dwx = x - WET_PAD_X;
      const dwz = z - WET_PAD_Z;
      if (dwx * dwx + dwz * dwz < WET_PAD_R * WET_PAD_R) {
        surface = 'wet';
        friction = 0.56;
        rollingDrag = 0.018;
      }
      const dgx = (x - GRAVEL_PAD_X) / GRAVEL_PAD_RX;
      const dgz = (z - GRAVEL_PAD_Z) / GRAVEL_PAD_RZ;
      if (dgx * dgx + dgz * dgz < 1.0) {
        surface = 'gravel';
        friction = 0.62;
        rollingDrag = 0.038;
      }
      const dix = x - ICE_PAD_X;
      const diz = z - ICE_PAD_Z;
      if (dix * dix + diz * diz < ICE_PAD_R * ICE_PAD_R) {
        surface = 'ice';
        friction = 0.24;
        rollingDrag = 0.008;
      }
    }
  } else if (mapId === 'motorway' || mapId === 'gauntlet') {
    if (mapId === 'gauntlet' && Math.abs(z + 90) < 35 && Math.abs(x) < 12) {
      surface = 'ice';
      friction = 0.34;
      rollingDrag = 0.008;
      return { surface, friction, rollingDrag };
    }
    if (mapId === 'gauntlet' && Math.abs(z - 90) < 30 && Math.abs(x) < 12) {
      surface = 'wet';
      friction = 0.65;
      rollingDrag = 0.012;
      return { surface, friction, rollingDrag };
    }
    const ax = Math.abs(x);
    if (ax <= 14.8) {
      surface = 'tarmac';
      friction = 1.22;
      rollingDrag = 0.010;
    } else if (isOnMotorwayRampOrAccess(x, z) === 'tarmac') {
      surface = 'tarmac';
      friction = 1.22;
      rollingDrag = 0.010;
    } else if (ax <= 18.2 || isOnMotorwayRampOrAccess(x, z) === 'shoulder') {
      surface = 'gravel';
      friction = 0.88;
      rollingDrag = 0.022;
    } else if (ax <= MOTORWAY_OUTER_EMBANK_X) {
      // Flat grassy verge between main highway and parallel access roads
      surface = 'sand';
      friction = 0.72;
      rollingDrag = 0.036;
    } else {
      surface = 'sand';
      friction = 0.62;
      rollingDrag = 0.044;
      const d = ax - MOTORWAY_OUTER_EMBANK_X;
      height = Math.min(18, Math.pow(d * 0.11, 1.35) * 1.1);
      const slope = 0.18 * Math.min(1, d / 26);
      nx = x > 0 ? -slope : slope;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
    }
    return { height, nx, ny, nz, surface, friction, rollingDrag };
  } else {
    // Grid Lab traction strips
    const dix = x - (-74);
    const diz = z - (-34);
    if (dix * dix + diz * diz < 26 * 26) {
      surface = 'ice';
      friction = 0.24;
      rollingDrag = 0.008;
    }
    const dwx = x - 74;
    const dwz = z - (-34);
    if (dwx * dwx + dwz * dwz < 26 * 26) {
      surface = 'wet';
      friction = 0.54;
      rollingDrag = 0.016;
    }
  }

  const ramps = mapId === 'grid' ? GRID_RAMPS : DESERT_RAMPS;
  for (let i = 0; i < ramps.length; i++) {
    const r = ramps[i];
    const dx = x - r.cx;
    const dz = z - r.cz;
    if (Math.abs(dx) <= r.width * 0.5 && Math.abs(dz) <= r.length * 0.5) {
      if (r.type === 'bump') {
        const t = (dz + r.length * 0.5) / r.length;
        const bh = Math.sin(t * Math.PI) * r.height;
        if (bh > height) {
          height = bh;
          const dhdz = (Math.cos(t * Math.PI) * Math.PI * r.height) / r.length;
          const inv = 1 / Math.hypot(0, 1, -dhdz);
          nx = 0;
          ny = inv;
          nz = -dhdz * inv;
          surface = 'steel';
          friction = 0.90;
        }
      } else {
        let t = 0;
        let sx = 0;
        let sz = 0;
        const slopeMag = r.height / r.length;
        if (r.dir === 'N') {
          t = (r.length * 0.5 - dz) / r.length;
          sz = slopeMag;
        } else if (r.dir === 'S') {
          t = (dz + r.length * 0.5) / r.length;
          sz = -slopeMag;
        } else if (r.dir === 'E') {
          t = (dx + r.width * 0.5) / r.width;
          sx = -slopeMag;
        } else {
          t = (r.width * 0.5 - dx) / r.width;
          sx = slopeMag;
        }
        const rh = Math.max(0, Math.min(1, t)) * r.height;
        if (rh > height) {
          height = rh;
          const inv = 1 / Math.hypot(sx, 1, sz);
          nx = sx * inv;
          ny = inv;
          nz = sz * inv;
          surface = 'steel';
          friction = 0.88;
          rollingDrag = 0.014;
        }
      }
    }
  }

  return { height, nx, ny, nz, surface, friction, rollingDrag };
}

function createGridLabTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#333840';
  ctx.fillRect(0, 0, 512, 512);
  ctx.strokeStyle = '#4d5460';
  ctx.lineWidth = 4;
  for (let i = 0; i <= 512; i += 64) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 512);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(512, i);
    ctx.stroke();
  }
  ctx.strokeStyle = '#e58a24';
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, 506, 506);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(26, 26);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createMotorwaySignTexture(title: string, subtitle: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#0e5a3a';
  ctx.fillRect(0, 0, 512, 128);
  ctx.strokeStyle = '#eef4f0';
  ctx.lineWidth = 8;
  ctx.strokeRect(8, 8, 496, 112);
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 40px "Barlow Condensed", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(title, 256, 48);
  ctx.fillStyle = '#facc15';
  ctx.font = 'bold 26px "JetBrains Mono", monospace';
  ctx.fillText(subtitle, 256, 90);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function buildProvingGround(textures: ProceduralTextures, mapId: MapId = 'desert'): WorldData {
  activeMap = mapId;
  const group = new THREE.Group();
  const colliders: StaticBoxCollider[] = [];
  const propSpawns: WorldData['propSpawns'] = [];
  const disposables: Array<{ dispose: () => void }> = [];

  const track = <T extends { dispose: () => void }>(obj: T): T => {
    disposables.push(obj);
    return obj;
  };

  const asphaltMat = track(
    new THREE.MeshStandardMaterial({
      map: textures.asphaltMap,
      roughnessMap: textures.asphaltRoughness,
      bumpMap: textures.asphaltBump,
      bumpScale: 0.035,
      roughness: 0.90,
      metalness: 0.04,
    })
  );
  const sandMat = track(
    new THREE.MeshStandardMaterial({
      map: textures.sandMap,
      bumpMap: textures.sandBump,
      bumpScale: 0.06,
      roughness: 0.96,
      metalness: 0,
    })
  );
  const gridTex = mapId === 'grid' ? track(createGridLabTexture()) : null;
  const gridMat = gridTex
    ? track(new THREE.MeshStandardMaterial({ map: gridTex, roughness: 0.72, metalness: 0.08 }))
    : asphaltMat;

  const wetPadMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0x202730,
      roughness: 0.14,
      metalness: 0.15,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    })
  );
  const gravelMat = track(
    new THREE.MeshStandardMaterial({
      map: textures.gravelMap,
      roughness: 0.96,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    })
  );
  const iceMat = track(
    new THREE.MeshPhysicalMaterial({
      map: textures.iceMap,
      color: 0xd9eef9,
      roughness: 0.12,
      metalness: 0.08,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    })
  );
  const concreteMat = track(
    new THREE.MeshStandardMaterial({
      map: textures.concreteMap,
      bumpMap: textures.concreteBump,
      bumpScale: 0.04,
      roughness: 0.86,
      metalness: 0.02,
    })
  );
  const hazardMat = track(new THREE.MeshStandardMaterial({ map: textures.hazardMap, roughness: 0.62, metalness: 0.15 }));
  const checkerMat = track(new THREE.MeshStandardMaterial({ map: textures.checkerBoardMap, roughness: 0.55, metalness: 0.05 }));
  const orangeMat = track(new THREE.MeshStandardMaterial({ color: 0xeb7f1a, roughness: 0.42, metalness: 0.12 }));
  const steelMat = track(new THREE.MeshStandardMaterial({ color: 0x4b535e, roughness: 0.36, metalness: 0.82 }));
  const yellowSteelMat = track(new THREE.MeshStandardMaterial({ color: 0xdca01c, roughness: 0.42, metalness: 0.35 }));
  const lineWhiteMat = track(
    new THREE.MeshStandardMaterial({ color: 0xdbe0e5, roughness: 0.78, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
  );
  const lineYellowMat = track(
    new THREE.MeshStandardMaterial({ color: 0xe3b127, roughness: 0.78, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
  );
  const lineCyanMat = track(
    new THREE.MeshStandardMaterial({ color: 0x62a9d4, roughness: 0.68, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
  );

  const addBoxObstacle = (
    id: string,
    cx: number,
    cz: number,
    w: number,
    h: number,
    d: number,
    mat: THREE.Material,
    kind: StaticBoxCollider['kind'] = 'barrier',
    rotY = 0
  ) => {
    const geo = track(new THREE.BoxGeometry(w, h, d));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(cx, h * 0.5, cz);
    mesh.rotation.y = rotY;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    colliders.push({
      id, cx, cy: h * 0.5, cz, hx: w * 0.5, hy: h * 0.5, hz: d * 0.5, rotY, friction: 0.65, restitution: 0.14, kind,
    });
    return mesh;
  };

  const addPole = (id: string, px: number, pz: number, rad = 0.52, h = 4.6, mat: THREE.Material = yellowSteelMat) => {
    const geo = track(new THREE.CylinderGeometry(rad, rad * 1.08, h, 16));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(px, h * 0.5, pz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    const baseGeo = track(new THREE.CylinderGeometry(rad * 1.45, rad * 1.6, 0.24, 16));
    const base = new THREE.Mesh(baseGeo, steelMat);
    base.position.set(px, 0.12, pz);
    group.add(base);
    colliders.push({
      id, cx: px, cy: h * 0.5, cz: pz, hx: rad, hy: h * 0.5, hz: rad, rotY: 0, friction: 0.45, restitution: 0.08, kind: 'pillar',
    });
  };

  // ===== Dedicated High-Speed 6-Lane Motorway Map (Texas-style City + Elevated Overpass) =====
  if (mapId === 'motorway' || mapId === 'gauntlet') {
    // Texas-style city skyline along frontage roads
    const cityGlassMat = track(
      new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.65, roughness: 0.25 })
    );
    const cityConcreteMat = track(
      new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.85 })
    );
    for (let i = 0; i < 16; i++) {
      const side = i % 2 === 0 ? 1 : -1;
      const bx = side * (66 + (i % 3) * 18);
      const bz = -210 + i * 28;
      const bw = 14 + (i % 4) * 4;
      const bd = 14 + ((i + 1) % 3) * 5;
      const bh = 26 + ((i * 13) % 52);
      const bMesh = new THREE.Mesh(
        track(new THREE.BoxGeometry(bw, bh, bd)),
        i % 2 === 0 ? cityGlassMat : cityConcreteMat
      );
      bMesh.position.set(bx, bh * 0.5, bz);
      bMesh.castShadow = true;
      bMesh.receiveShadow = true;
      group.add(bMesh);
    }

    // Elevated Texas-style flyover overpass at z = 0
    const flyoverDeck = new THREE.Mesh(
      track(new THREE.BoxGeometry(140, 1.2, 11)),
      cityConcreteMat
    );
    flyoverDeck.position.set(0, 7.8, 0);
    flyoverDeck.castShadow = true;
    flyoverDeck.receiveShadow = true;
    group.add(flyoverDeck);
    for (const px of [-48, -20, 20, 48]) {
      const pier = new THREE.Mesh(track(new THREE.BoxGeometry(2.4, 7.8, 3.2)), cityConcreteMat);
      pier.position.set(px, 3.9, 0);
      pier.castShadow = true;
      group.add(pier);
      colliders.push({
        id: `tx_pier_${px}`,
        cx: px,
        cy: 3.9,
        cz: 0,
        hx: 1.2,
        hy: 3.9,
        hz: 1.6,
        rotY: 0,
        friction: 0.5,
        restitution: 0.1,
        kind: 'pillar',
      });
    }

    // Frontage-road traffic light gantries at access intersections
    const poleMat = track(new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.6, roughness: 0.4 }));
    const greenLightMat = track(new THREE.MeshBasicMaterial({ color: 0x22c55e }));
    for (const sx of [-36, 36]) {
      for (const sz of [-115, 115]) {
        const post = new THREE.Mesh(track(new THREE.CylinderGeometry(0.18, 0.22, 6.2, 8)), poleMat);
        post.position.set(sx + (sx > 0 ? 5.5 : -5.5), 3.1, sz);
        group.add(post);
        const arm = new THREE.Mesh(track(new THREE.BoxGeometry(8, 0.22, 0.22)), poleMat);
        arm.position.set(sx, 6.0, sz);
        group.add(arm);
        const head = new THREE.Mesh(track(new THREE.BoxGeometry(0.5, 1.2, 0.4)), poleMat);
        head.position.set(sx, 5.5, sz);
        group.add(head);
        const bulb = new THREE.Mesh(track(new THREE.SphereGeometry(0.16, 8, 8)), greenLightMat);
        bulb.position.set(sx, 5.2, sz + 0.22);
        group.add(bulb);
      }
    }
    const grassMat = track(
      new THREE.MeshStandardMaterial({
        color: 0x4c683d,
        bumpMap: textures.sandBump,
        bumpScale: 0.08,
        roughness: 0.96,
        metalness: 0,
      })
    );
    const mwAsphaltTex = track(textures.asphaltMap.clone());
    mwAsphaltTex.needsUpdate = true;
    mwAsphaltTex.wrapS = THREE.RepeatWrapping;
    mwAsphaltTex.wrapT = THREE.RepeatWrapping;
    mwAsphaltTex.repeat.set(6, 120);
    const mwAsphaltBump = track(textures.asphaltBump.clone());
    mwAsphaltBump.needsUpdate = true;
    mwAsphaltBump.wrapS = THREE.RepeatWrapping;
    mwAsphaltBump.wrapT = THREE.RepeatWrapping;
    mwAsphaltBump.repeat.set(6, 120);
    const mwRoadMat = track(
      new THREE.MeshStandardMaterial({
        map: mwAsphaltTex,
        bumpMap: mwAsphaltBump,
        bumpScale: 0.032,
        roughness: 0.86,
        metalness: 0.04,
      })
    );
    const shoulderMat = track(
      new THREE.MeshStandardMaterial({
        color: 0x3b3f45,
        bumpMap: textures.asphaltBump,
        bumpScale: 0.05,
        roughness: 0.92,
        metalness: 0.02,
      })
    );
    const railMat = track(
      new THREE.MeshStandardMaterial({
        color: 0xaab2bc,
        roughness: 0.36,
        metalness: 0.78,
      })
    );
    const darkFoliageMat = track(new THREE.MeshStandardMaterial({ color: 0x2d4e2a, roughness: 0.92 }));
    const brightFoliageMat = track(new THREE.MeshStandardMaterial({ color: 0x3f6b35, roughness: 0.90 }));
    const trunkMat = track(new THREE.MeshStandardMaterial({ color: 0x5c422c, roughness: 0.95 }));
    const catEyeWhiteMat = track(new THREE.MeshBasicMaterial({ color: 0xf4f8ff }));
    const catEyeAmberMat = track(new THREE.MeshBasicMaterial({ color: 0xfbbf24 }));
    const lampBulbMat = track(new THREE.MeshBasicMaterial({ color: 0xfff2c6 }));

    // Endless green countryside ground staying completely flat across highway, ramps, and parallel access roads
    const terrainGeo = track(new THREE.PlaneGeometry(360, MOTORWAY_HALF_LEN * 2 + 240, 64, 48));
    terrainGeo.rotateX(-Math.PI / 2);
    const tPos = terrainGeo.attributes.position;
    for (let i = 0; i < tPos.count; i++) {
      const x = tPos.getX(i);
      const z = tPos.getZ(i);
      const ax = Math.abs(x);
      if (ax > MOTORWAY_OUTER_EMBANK_X) {
        const d = ax - MOTORWAY_OUTER_EMBANK_X;
        const baseRise = Math.min(18, Math.pow(d * 0.11, 1.35) * 1.1);
        const undulation = d > 22 ? Math.sin(z * 0.025 + x * 0.04) * Math.min(5, (d - 22) * 0.15) : 0;
        tPos.setY(i, baseRise + undulation - 0.05);
      } else {
        tPos.setY(i, -0.08);
      }
    }
    terrainGeo.computeVertexNormals();
    const terrain = new THREE.Mesh(terrainGeo, grassMat);
    terrain.receiveShadow = true;
    group.add(terrain);

    // Main 6-lane carriageway asphalt deck
    const roadGeo = track(new THREE.PlaneGeometry(29.8, MOTORWAY_HALF_LEN * 2));
    roadGeo.rotateX(-Math.PI / 2);
    const road = new THREE.Mesh(roadGeo, mwRoadMat);
    road.position.set(0, 0.0, 0);
    road.receiveShadow = true;
    group.add(road);

    // Hard shoulders (left & right)
    const shGeo = track(new THREE.PlaneGeometry(3.6, MOTORWAY_HALF_LEN * 2));
    shGeo.rotateX(-Math.PI / 2);
    for (const s of [-1, 1]) {
      const sh = new THREE.Mesh(shGeo, shoulderMat);
      sh.position.set(s * 16.6, 0.005, 0);
      sh.receiveShadow = true;
      group.add(sh);
    }

    // Solid white shoulder edge lines & solid amber median lines
    const edgeGeo = track(new THREE.PlaneGeometry(0.28, MOTORWAY_HALF_LEN * 2));
    edgeGeo.rotateX(-Math.PI / 2);
    for (const x of [-14.7, 14.7]) {
      const ln = new THREE.Mesh(edgeGeo, lineWhiteMat);
      ln.position.set(x, 0.018, 0);
      group.add(ln);
    }
    for (const x of [-2.1, 2.1]) {
      const ln = new THREE.Mesh(edgeGeo, lineYellowMat);
      ln.position.set(x, 0.018, 0);
      group.add(ln);
    }

    // Dashed white lane dividers (InstancedMesh for crisp 60fps!)
    const laneXs = [-10.5, -6.3, 6.3, 10.5];
    const dashCountPerLane = Math.floor((MOTORWAY_HALF_LEN * 2) / 11);
    const dashGeo = track(new THREE.PlaneGeometry(0.22, 4.4));
    dashGeo.rotateX(-Math.PI / 2);
    const dashInst = new THREE.InstancedMesh(dashGeo, lineWhiteMat, laneXs.length * dashCountPerLane);
    const studGeo = track(new THREE.BoxGeometry(0.18, 0.04, 0.18));
    const studInst = new THREE.InstancedMesh(studGeo, catEyeWhiteMat, laneXs.length * dashCountPerLane);
    const dDummy = new THREE.Object3D();
    let dIdx = 0;
    for (const lx of laneXs) {
      for (let i = 0; i < dashCountPerLane; i++) {
        const z = -MOTORWAY_HALF_LEN + i * 11 + 4;
        dDummy.position.set(lx, 0.02, z);
        dDummy.rotation.set(0, 0, 0);
        dDummy.updateMatrix();
        dashInst.setMatrixAt(dIdx, dDummy.matrix);
        dDummy.position.set(lx, 0.02, z + 5.5);
        dDummy.updateMatrix();
        studInst.setMatrixAt(dIdx, dDummy.matrix);
        dIdx++;
      }
    }
    dashInst.instanceMatrix.needsUpdate = true;
    studInst.instanceMatrix.needsUpdate = true;
    group.add(dashInst, studInst);

    // Amber cat's-eye studs along median edges
    const medStudCount = Math.floor((MOTORWAY_HALF_LEN * 2) / 14);
    const medStudInst = new THREE.InstancedMesh(studGeo, catEyeAmberMat, medStudCount * 2);
    let mIdx = 0;
    for (const mx of [-2.1, 2.1]) {
      for (let i = 0; i < medStudCount; i++) {
        dDummy.position.set(mx, 0.02, -MOTORWAY_HALF_LEN + i * 14 + 3);
        dDummy.rotation.set(0, 0, 0);
        dDummy.updateMatrix();
        medStudInst.setMatrixAt(mIdx++, dDummy.matrix);
      }
    }
    medStudInst.instanceMatrix.needsUpdate = true;
    group.add(medStudInst);

    // Parallel Access / Service Roads on both sides (x = ±34) with outer guardrails & lane markings
    const accGeo = track(new THREE.PlaneGeometry(MOTORWAY_ACCESS_HALF_W * 2, MOTORWAY_HALF_LEN * 2));
    accGeo.rotateX(-Math.PI / 2);
    const accDashGeo = track(new THREE.PlaneGeometry(0.18, 3.8));
    accDashGeo.rotateX(-Math.PI / 2);
    const accDashCount = Math.floor((MOTORWAY_HALF_LEN * 2) / 10);
    const accDashInst = new THREE.InstancedMesh(accDashGeo, lineYellowMat, accDashCount * 2);
    let adIdx = 0;
    for (const s of [-1, 1]) {
      const ax = s * MOTORWAY_ACCESS_X;
      const accMesh = new THREE.Mesh(accGeo, mwRoadMat);
      accMesh.position.set(ax, 0.004, 0);
      accMesh.receiveShadow = true;
      group.add(accMesh);

      // Solid white edge lines along both sides of access road
      for (const edgeOff of [-MOTORWAY_ACCESS_HALF_W + 0.28, MOTORWAY_ACCESS_HALF_W - 0.28]) {
        const ln = new THREE.Mesh(edgeGeo, lineWhiteMat);
        ln.position.set(ax + edgeOff, 0.017, 0);
        group.add(ln);
      }
      // Dashed yellow center divider on access road
      for (let i = 0; i < accDashCount; i++) {
        dDummy.position.set(ax, 0.019, -MOTORWAY_HALF_LEN + i * 10 + 4);
        dDummy.rotation.set(0, 0, 0);
        dDummy.updateMatrix();
        accDashInst.setMatrixAt(adIdx++, dDummy.matrix);
      }
      // Outer guardrail along outside edge of each access road
      const outRx = s * (MOTORWAY_ACCESS_X + MOTORWAY_ACCESS_HALF_W + 0.85);
      const outBeam = new THREE.Mesh(track(new THREE.BoxGeometry(0.32, 0.44, MOTORWAY_HALF_LEN * 2)), railMat);
      outBeam.position.set(outRx, 0.68, 0);
      outBeam.castShadow = true;
      outBeam.receiveShadow = true;
      group.add(outBeam);
      colliders.push({
        id: `mw_acc_rail_${s < 0 ? 'w' : 'e'}`,
        cx: outRx, cy: 0.65, cz: 0, hx: 0.25, hy: 0.65, hz: MOTORWAY_HALF_LEN,
        rotY: 0, friction: 0.42, restitution: 0.16, kind: 'barrier',
      });
    }
    accDashInst.instanceMatrix.needsUpdate = true;
    group.add(accDashInst);

    // Helper to build a curved flat asphalt slip road (on-ramp or off-ramp) with white edge lines & center dashes
    const buildRampStrip = (ramp: MotorwayRampDef) => {
      const segs = 28;
      const hw = ramp.halfWidth;
      const verts: number[] = [];
      const uvs: number[] = [];
      const indices: number[] = [];
      for (let i = 0; i <= segs; i++) {
        const f = i / segs;
        const z = ramp.zStart + (ramp.zEnd - ramp.zStart) * f;
        const cx = getMotorwayRampCenterX(ramp, z);
        verts.push(cx - hw, 0.012, z, cx + hw, 0.012, z);
        uvs.push(0, f * 12, 1.8, f * 12);
        if (i < segs) {
          const b = i * 2;
          indices.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
        }
      }
      const rGeo = track(new THREE.BufferGeometry());
      rGeo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
      rGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      rGeo.setIndex(indices);
      rGeo.computeVertexNormals();
      const rMesh = new THREE.Mesh(rGeo, mwRoadMat);
      rMesh.receiveShadow = true;
      group.add(rMesh);

      // Edge lines following the exact ramp curve
      for (const edgeSign of [-1, 1]) {
        const ev: number[] = [];
        const ei: number[] = [];
        const ew = 0.22;
        for (let i = 0; i <= segs; i++) {
          const f = i / segs;
          const z = ramp.zStart + (ramp.zEnd - ramp.zStart) * f;
          const cx = getMotorwayRampCenterX(ramp, z) + edgeSign * (hw - 0.25);
          ev.push(cx - ew * 0.5, 0.022, z, cx + ew * 0.5, 0.022, z);
          if (i < segs) {
            const b = i * 2;
            ei.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
          }
        }
        const eGeo = track(new THREE.BufferGeometry());
        eGeo.setAttribute('position', new THREE.Float32BufferAttribute(ev, 3));
        eGeo.setIndex(ei);
        eGeo.computeVertexNormals();
        group.add(new THREE.Mesh(eGeo, edgeSign === ramp.side ? lineWhiteMat : lineYellowMat));
      }

      // Gore chevron stripes right in the triangular split/merge zone between highway & ramp
      const chevGeo = track(new THREE.PlaneGeometry(0.45, 2.8));
      chevGeo.rotateX(-Math.PI / 2);
      const isNorthMerge = ramp.side === 1 && ramp.kind === 'on';
      const isNorthExit = ramp.side === 1 && ramp.kind === 'off';
      const goreZ0 = isNorthMerge || (ramp.side === -1 && ramp.kind === 'off') ? ramp.zStart + 18 : ramp.zEnd - 40;
      for (let k = 0; k < 6; k++) {
        const gz = goreZ0 + k * 3.8;
        const rcx = getMotorwayRampCenterX(ramp, gz);
        const midX = (ramp.side * 16.5 + rcx) * 0.5;
        const ch = new THREE.Mesh(chevGeo, lineWhiteMat);
        ch.position.set(midX, 0.023, gz);
        ch.rotation.y = (isNorthExit || (ramp.side === -1 && ramp.kind === 'on') ? -0.58 : 0.58) * ramp.side;
        group.add(ch);
      }

      // Realistic roadside Exit / Merge signpost + crash-cushion barrels right at the gore nose
      const signZ = isNorthExit ? ramp.zEnd + 4 : isNorthMerge ? ramp.zEnd - 6 : ramp.side === -1 && ramp.kind === 'off' ? ramp.zStart - 4 : ramp.zStart + 6;
      const signTitle = ramp.kind === 'off' ? (ramp.side === 1 ? 'EXIT 1A' : 'EXIT 1B') : 'MERGE';
      const signSub = ramp.kind === 'off' ? 'ACCESS ROAD' : 'YIELD · RIGHT LANE';
      const pSignTex = track(createMotorwaySignTexture(signTitle, signSub));
      const pSignMat = track(new THREE.MeshStandardMaterial({ map: pSignTex, roughness: 0.44, metalness: 0.08 }));
      const signX = ramp.side * 20.6;
      const signPost = new THREE.Mesh(track(new THREE.CylinderGeometry(0.11, 0.14, 3.6, 8)), steelMat);
      signPost.position.set(signX, 1.8, signZ);
      group.add(signPost);
      const signPanel = new THREE.Mesh(track(new THREE.BoxGeometry(3.8, 1.45, 0.14)), pSignMat);
      signPanel.position.set(signX, 3.3, signZ);
      if (ramp.side === -1) signPanel.rotation.y = Math.PI;
      group.add(signPanel);

      // Yellow/amber impact-attenuator barrels right at the exit gore tip (real highway detail!)
      if (ramp.kind === 'off') {
        const goreTipZ = ramp.side === 1 ? ramp.zStart + 44 : ramp.zEnd - 44;
        const goreTipX = ramp.side * 18.8;
        propSpawns.push({ kind: 'barrel', x: goreTipX, y: 0.48, z: goreTipZ, color: 0xf59e0b });
        propSpawns.push({ kind: 'barrel', x: goreTipX + ramp.side * 0.95, y: 0.48, z: goreTipZ - ramp.side * 1.1, color: 0xf59e0b });
        propSpawns.push({ kind: 'cone', x: goreTipX - ramp.side * 0.8, y: 0.34, z: goreTipZ + ramp.side * 1.6, color: 0xff5a1f });
      }
    };
    for (const r of MOTORWAY_RAMPS) buildRampStrip(r);

    // Outer Steel W-Beam Guardrails split cleanly around every exit & merge opening!
    const postGeo = track(new THREE.BoxGeometry(0.16, 1.0, 0.16));
    const postSpacing = 6;
    const postCoords: Array<[number, number]> = [];
    for (const s of [-1, 1]) {
      const rx = s * 18.25;
      const sideGaps = MOTORWAY_RAMPS
        .filter((r) => r.side === s)
        .sort((a, b) => a.railGapStart - b.railGapStart);
      const ranges: Array<[number, number]> = [];
      let cur = -MOTORWAY_HALF_LEN;
      for (const g of sideGaps) {
        if (g.railGapStart > cur) ranges.push([cur, g.railGapStart]);
        cur = Math.max(cur, g.railGapEnd);
      }
      if (MOTORWAY_HALF_LEN > cur) ranges.push([cur, MOTORWAY_HALF_LEN]);

      ranges.forEach(([z0, z1], idx) => {
        const len = z1 - z0;
        const cz = (z0 + z1) * 0.5;
        const segGeo = track(new THREE.BoxGeometry(0.32, 0.44, len));
        const beam = new THREE.Mesh(segGeo, railMat);
        beam.position.set(rx, 0.68, cz);
        beam.castShadow = true;
        beam.receiveShadow = true;
        group.add(beam);
        const lowBeam = new THREE.Mesh(segGeo, steelMat);
        lowBeam.position.set(rx + s * 0.05, 0.34, cz);
        lowBeam.scale.set(0.65, 0.55, 1);
        group.add(lowBeam);
        colliders.push({
          id: `mw_rail_${s < 0 ? 'w' : 'e'}_${idx}`,
          cx: rx, cy: 0.65, cz, hx: 0.25, hy: 0.65, hz: len * 0.5,
          rotY: 0, friction: 0.42, restitution: 0.16, kind: 'barrier',
        });
        for (let z = z0 + 2; z <= z1 - 2; z += postSpacing) {
          postCoords.push([rx + s * 0.18, z]);
        }
      });
    }
    const postsInst = new THREE.InstancedMesh(postGeo, steelMat, Math.max(1, postCoords.length));
    postCoords.forEach(([px, pz], idx) => {
      dDummy.position.set(px, 0.5, pz);
      dDummy.rotation.set(0, 0, 0);
      dDummy.updateMatrix();
      postsInst.setMatrixAt(idx, dDummy.matrix);
    });
    postsInst.instanceMatrix.needsUpdate = true;
    group.add(postsInst);

    // Continuous Concrete Center Median Jersey Barrier (normal divided highway!)
    addBoxObstacle('mw_median_full', 0, 0, 0.92, 1.05, MOTORWAY_HALF_LEN * 2, concreteMat, 'barrier');

    // Overhead Green Standard Motorway Sign Gantries (positioned strictly clear of all ramp openings!)
    const gantrySigns = [
      { z: -260, title: 'M1 NORTH · THRU TRAFFIC', sub: 'NEXT EXIT 2 KM' },
      { z: -34, title: 'EXIT 1A · ACCESS ROAD', sub: 'KEEP RIGHT TO EXIT' },
      { z: 68, title: 'M1 NORTH · 3 LANES', sub: '110 KM/H · MERGE AHEAD' },
      { z: 260, title: 'M1 MOTORWAY · MERGE', sub: 'EAST ACCESS ON-RAMP' },
    ];
    for (const gs of gantrySigns) {
      const gz = gs.z;
      addBoxObstacle(`mw_gp_l_${gz}`, -19.2, gz, 0.85, 8.6, 0.85, steelMat, 'pillar');
      addBoxObstacle(`mw_gp_r_${gz}`, 19.2, gz, 0.85, 8.6, 0.85, steelMat, 'pillar');
      const truss = new THREE.Mesh(track(new THREE.BoxGeometry(39.4, 0.85, 0.95)), steelMat);
      truss.position.set(0, 8.3, gz);
      truss.castShadow = true;
      group.add(truss);
      const signTex = track(createMotorwaySignTexture(gs.title, gs.sub));
      const signMat = track(new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.42, metalness: 0.1 }));
      const signBoard = new THREE.Mesh(track(new THREE.BoxGeometry(11.6, 2.8, 0.25)), signMat);
      signBoard.position.set(8.2, 8.3, gz + 0.65);
      group.add(signBoard);
      const signBoardRev = new THREE.Mesh(track(new THREE.BoxGeometry(11.6, 2.8, 0.25)), signMat);
      signBoardRev.position.set(-8.2, 8.3, gz - 0.65);
      signBoardRev.rotation.y = Math.PI;
      group.add(signBoardRev);
    }

    // Center Median Double-Arm Streetlight Masts
    const lampZs: number[] = [];
    for (let z = -MOTORWAY_HALF_LEN + 20; z <= MOTORWAY_HALF_LEN - 20; z += 44) {
      lampZs.push(z);
    }
    const lpPoleGeo = track(new THREE.CylinderGeometry(0.14, 0.22, 9.2, 8));
    const lpArmGeo = track(new THREE.BoxGeometry(5.6, 0.14, 0.16));
    const lpBulbGeo = track(new THREE.BoxGeometry(1.1, 0.18, 0.42));
    const lpPoleInst = new THREE.InstancedMesh(lpPoleGeo, steelMat, lampZs.length);
    const lpArmInst = new THREE.InstancedMesh(lpArmGeo, steelMat, lampZs.length);
    const lpBulbInst = new THREE.InstancedMesh(lpBulbGeo, lampBulbMat, lampZs.length * 2);
    lampZs.forEach((lz, i) => {
      dDummy.position.set(0, 4.6, lz);
      dDummy.rotation.set(0, 0, 0);
      dDummy.updateMatrix();
      lpPoleInst.setMatrixAt(i, dDummy.matrix);
      dDummy.position.set(0, 9.15, lz);
      dDummy.updateMatrix();
      lpArmInst.setMatrixAt(i, dDummy.matrix);
      dDummy.position.set(-2.5, 9.0, lz);
      dDummy.updateMatrix();
      lpBulbInst.setMatrixAt(i * 2, dDummy.matrix);
      dDummy.position.set(2.5, 9.0, lz);
      dDummy.updateMatrix();
      lpBulbInst.setMatrixAt(i * 2 + 1, dDummy.matrix);
    });
    lpPoleInst.instanceMatrix.needsUpdate = true;
    lpArmInst.instanceMatrix.needsUpdate = true;
    lpBulbInst.instanceMatrix.needsUpdate = true;
    group.add(lpPoleInst, lpArmInst, lpBulbInst);

    // Roadside Evergreen Trees strictly outside the access roads & embankments (|x| > 46)
    const treeCount = 130;
    const trunkGeo = track(new THREE.CylinderGeometry(0.28, 0.42, 3.2, 6));
    const crownGeo = track(new THREE.ConeGeometry(2.6, 7.2, 7));
    const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCount);
    const crownAInst = new THREE.InstancedMesh(crownGeo, darkFoliageMat, treeCount);
    const crownBInst = new THREE.InstancedMesh(crownGeo, brightFoliageMat, treeCount);
    for (let i = 0; i < treeCount; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const d = 46 + ((i * 37) % 64);
      const tx = side * d;
      const tz = -MOTORWAY_HALF_LEN + ((i * 83) % (MOTORWAY_HALF_LEN * 2));
      const baseH = Math.min(18, Math.pow((d - MOTORWAY_OUTER_EMBANK_X) * 0.11, 1.35) * 1.1) - 0.1;
      const s = 0.8 + ((i * 19) % 10) * 0.08;
      dDummy.position.set(tx, baseH + 1.4 * s, tz);
      dDummy.rotation.set(0, i * 0.7, 0);
      dDummy.scale.setScalar(s);
      dDummy.updateMatrix();
      trunkInst.setMatrixAt(i, dDummy.matrix);

      dDummy.position.set(tx, baseH + 5.2 * s, tz);
      dDummy.scale.setScalar(s);
      dDummy.updateMatrix();
      crownAInst.setMatrixAt(i, dDummy.matrix);

      dDummy.position.set(tx, baseH + 7.4 * s, tz);
      dDummy.scale.setScalar(s * 0.72);
      dDummy.updateMatrix();
      crownBInst.setMatrixAt(i, dDummy.matrix);
    }
    trunkInst.instanceMatrix.needsUpdate = true;
    crownAInst.instanceMatrix.needsUpdate = true;
    crownBInst.instanceMatrix.needsUpdate = true;
    group.add(trunkInst, crownAInst, crownBInst);

    return {
      mapId,
      colliders,
      ramps: [],
      propSpawns,
      getSurfaceInfo: (x: number, z: number) => querySurfaceInfo(x, z, mapId),
      group,
      dispose() {
        disposables.forEach((d) => d.dispose());
      },
    };
  }

  // Floor & Surroundings
  if (mapId === 'desert') {
    const desertGeo = track(new THREE.PlaneGeometry(760, 760, 88, 88));
    desertGeo.rotateX(-Math.PI / 2);
    const dPos = desertGeo.attributes.position;
    for (let i = 0; i < dPos.count; i++) {
      const x = dPos.getX(i);
      const z = dPos.getZ(i);
      const dist = Math.max(Math.abs(x), Math.abs(z));
      let y = -0.06;
      if (dist > ARENA_HALF + 20) {
        const dd = dist - (ARENA_HALF + 20);
        y += Math.pow(dd * 0.14, 1.45) * 1.4;
        y += Math.sin(x * 0.032) * Math.cos(z * 0.028) * Math.min(8, dd * 0.12);
      }
      dPos.setY(i, y);
    }
    desertGeo.computeVertexNormals();
    const desert = new THREE.Mesh(desertGeo, sandMat);
    desert.receiveShadow = true;
    group.add(desert);

    const mesaMat = track(new THREE.MeshStandardMaterial({ color: 0xb79976, roughness: 0.96 }));
    for (const [mx, mz, mw, mh, md] of [
      [-210, -240, 120, 42, 75],
      [160, -260, 150, 56, 90],
      [250, -30, 80, 34, 140],
      [-255, 110, 95, 38, 125],
      [40, 265, 175, 48, 85],
      [-190, 220, 120, 32, 95],
    ]) {
      const geo = track(new THREE.CylinderGeometry(mw * 0.36, mw * 0.56, mh, 7));
      const mesh = new THREE.Mesh(geo, mesaMat);
      mesh.position.set(mx, mh * 0.45 - 2, mz);
      mesh.scale.set(1, 1, md / mw);
      group.add(mesh);
    }

    // Distant horizon mountain ridge ring for natural photographic depth
    const ridgeGeo = track(new THREE.CylinderGeometry(350, 390, 68, 48, 2, true));
    const rPos = ridgeGeo.attributes.position;
    for (let i = 0; i < rPos.count; i++) {
      if (rPos.getY(i) > 0) {
        const ang = Math.atan2(rPos.getZ(i), rPos.getX(i));
        const h = 22 + Math.sin(ang * 7) * 14 + Math.cos(ang * 13 + 1.2) * 9 + Math.sin(ang * 23) * 5;
        rPos.setY(i, h);
      } else {
        rPos.setY(i, -12);
      }
    }
    ridgeGeo.computeVertexNormals();
    const ridgeMat = track(
      new THREE.MeshStandardMaterial({ color: 0xa2886f, roughness: 1.0, metalness: 0, side: THREE.BackSide })
    );
    const ridge = new THREE.Mesh(ridgeGeo, ridgeMat);
    group.add(ridge);

    const apronGeo = track(new THREE.PlaneGeometry(ARENA_HALF * 2, ARENA_HALF * 2));
    apronGeo.rotateX(-Math.PI / 2);
    const apron = new THREE.Mesh(apronGeo, asphaltMat);
    apron.receiveShadow = true;
    group.add(apron);

    // Wet, Gravel, Ice zones
    const wetGeo = track(new THREE.CircleGeometry(WET_PAD_R, 48));
    wetGeo.rotateX(-Math.PI / 2);
    const wetMesh = new THREE.Mesh(wetGeo, wetPadMat);
    wetMesh.position.set(WET_PAD_X, 0.018, WET_PAD_Z);
    wetMesh.receiveShadow = true;
    group.add(wetMesh);
    for (const rad of [14, 21, 26]) {
      const rGeo = track(new THREE.RingGeometry(rad - 0.25, rad + 0.15, 48));
      rGeo.rotateX(-Math.PI / 2);
      const ring = new THREE.Mesh(rGeo, lineCyanMat);
      ring.position.set(WET_PAD_X, 0.025, WET_PAD_Z);
      group.add(ring);
    }

    const gravelGeo = track(new THREE.CircleGeometry(1, 40));
    gravelGeo.rotateX(-Math.PI / 2);
    gravelGeo.scale(GRAVEL_PAD_RX, 1, GRAVEL_PAD_RZ);
    const gravelMesh = new THREE.Mesh(gravelGeo, gravelMat);
    gravelMesh.position.set(GRAVEL_PAD_X, 0.015, GRAVEL_PAD_Z);
    gravelMesh.receiveShadow = true;
    group.add(gravelMesh);

    const iceGeo = track(new THREE.CircleGeometry(ICE_PAD_R, 48));
    iceGeo.rotateX(-Math.PI / 2);
    const iceMesh = new THREE.Mesh(iceGeo, iceMat);
    iceMesh.position.set(ICE_PAD_X, 0.019, ICE_PAD_Z);
    iceMesh.receiveShadow = true;
    group.add(iceMesh);
    const iceRimGeo = track(new THREE.RingGeometry(ICE_PAD_R - 0.35, ICE_PAD_R + 0.15, 48));
    iceRimGeo.rotateX(-Math.PI / 2);
    const iceRim = new THREE.Mesh(iceRimGeo, lineWhiteMat);
    iceRim.position.set(ICE_PAD_X, 0.025, ICE_PAD_Z);
    group.add(iceRim);
  } else {
    // Grid Lab expansive orange/charcoal engineering grid!
    const gridFloorGeo = track(new THREE.PlaneGeometry(WORLD_BOUND * 2.6, WORLD_BOUND * 2.6));
    gridFloorGeo.rotateX(-Math.PI / 2);
    const gridFloor = new THREE.Mesh(gridFloorGeo, gridMat);
    gridFloor.receiveShadow = true;
    group.add(gridFloor);

    const iceGeo = track(new THREE.CircleGeometry(26, 48));
    iceGeo.rotateX(-Math.PI / 2);
    const iceMesh = new THREE.Mesh(iceGeo, iceMat);
    iceMesh.position.set(-74, 0.02, -34);
    iceMesh.receiveShadow = true;
    group.add(iceMesh);

    const wetGeo = track(new THREE.CircleGeometry(26, 48));
    wetGeo.rotateX(-Math.PI / 2);
    const wetMesh = new THREE.Mesh(wetGeo, wetPadMat);
    wetMesh.position.set(74, 0.02, -34);
    wetMesh.receiveShadow = true;
    group.add(wetMesh);
  }

  // Runway lane lines
  const stripGeo = track(new THREE.PlaneGeometry(0.32, 180));
  stripGeo.rotateX(-Math.PI / 2);
  for (const ox of [-6, 6]) {
    const lane = new THREE.Mesh(stripGeo, lineWhiteMat);
    lane.position.set(ox, 0.022, -5);
    lane.receiveShadow = true;
    group.add(lane);
  }
  const dashGeo = track(new THREE.PlaneGeometry(0.26, 4.2));
  dashGeo.rotateX(-Math.PI / 2);
  for (let z = -85; z <= 80; z += 10) {
    const d = new THREE.Mesh(dashGeo, lineYellowMat);
    d.position.set(0, 0.024, z);
    group.add(d);
  }

  // Painted Red/White Proving Ground Curbs framing main crash runway
  const curbRedMat = track(new THREE.MeshStandardMaterial({ color: 0xb92222, roughness: 0.72 }));
  const curbWhtMat = track(new THREE.MeshStandardMaterial({ color: 0xdce1e6, roughness: 0.74 }));
  const curbGeo = track(new THREE.BoxGeometry(0.62, 0.08, 2.2));
  for (let z = -76; z <= 56; z += 2.2) {
    const mat = Math.floor((z + 100) / 2.2) % 2 === 0 ? curbRedMat : curbWhtMat;
    for (const side of [-1, 1]) {
      const curb = new THREE.Mesh(curbGeo, mat);
      curb.position.set(side * 12.2, 0.03, z);
      curb.receiveShadow = true;
      group.add(curb);
    }
  }

  // Ramps & Articulation Bumps
  const ramps = mapId === 'grid' ? GRID_RAMPS : DESERT_RAMPS;
  for (const r of ramps) {
    if (r.type === 'bump') {
      const shape = new THREE.Shape();
      shape.moveTo(-r.length * 0.5, 0);
      for (let s = 0; s <= 12; s++) {
        const t = s / 12;
        shape.lineTo(-r.length * 0.5 + t * r.length, Math.sin(t * Math.PI) * r.height);
      }
      shape.lineTo(r.length * 0.5, 0);
      shape.closePath();
      const geo = track(new THREE.ExtrudeGeometry(shape, { depth: r.width, bevelEnabled: false }));
      geo.rotateY(Math.PI / 2);
      geo.translate(-r.width * 0.5, 0, 0);
      const mesh = new THREE.Mesh(geo, mapId === 'grid' ? orangeMat : hazardMat);
      mesh.position.set(r.cx, 0, r.cz);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    } else {
      const shape = new THREE.Shape();
      if (r.dir === 'N') {
        shape.moveTo(0, 0);
        shape.lineTo(r.length, 0);
        shape.lineTo(r.length, r.height);
        shape.closePath();
        const geo = track(new THREE.ExtrudeGeometry(shape, { depth: r.width, bevelEnabled: false }));
        geo.rotateY(Math.PI / 2);
        geo.translate(-r.width * 0.5, 0, r.length * 0.5);
        const mesh = new THREE.Mesh(geo, mapId === 'grid' ? orangeMat : steelMat);
        mesh.position.set(r.cx, 0, r.cz);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        group.add(mesh);
        const lip = new THREE.Mesh(track(new THREE.BoxGeometry(r.width + 0.1, 0.22, 0.35)), hazardMat);
        lip.position.set(r.cx, r.height - 0.11, r.cz - r.length * 0.5);
        group.add(lip);
      } else if (r.dir === 'S') {
        shape.moveTo(0, 0);
        shape.lineTo(r.length, 0);
        shape.lineTo(0, r.height);
        shape.closePath();
        const geo = track(new THREE.ExtrudeGeometry(shape, { depth: r.width, bevelEnabled: false }));
        geo.rotateY(Math.PI / 2);
        geo.translate(-r.width * 0.5, 0, r.length * 0.5);
        const mesh = new THREE.Mesh(geo, mapId === 'grid' ? orangeMat : steelMat);
        mesh.position.set(r.cx, 0, r.cz);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        group.add(mesh);
        const lip = new THREE.Mesh(track(new THREE.BoxGeometry(r.width + 0.1, 0.22, 0.35)), hazardMat);
        lip.position.set(r.cx, r.height - 0.11, r.cz + r.length * 0.5);
        group.add(lip);
      }
    }
  }

  // Main Crash Test Smash Walls
  addBoxObstacle('smash_wall_north', 0, -90, 22, 5.6, 4.4, checkerMat, 'wall');
  addBoxObstacle('buttress_l', -12.5, -90, 3.0, 5.6, 5.8, concreteMat, 'wall');
  addBoxObstacle('buttress_r', 12.5, -90, 3.0, 5.6, 5.8, concreteMat, 'wall');
  addBoxObstacle('offset_wall_1', 34, -68, 12, 3.4, 2.6, hazardMat, 'wall', 0.42);
  addBoxObstacle('offset_wall_2', -38, -68, 12, 3.4, 2.6, hazardMat, 'wall', -0.45);

  // Heavy Bollard / Pole Slicer Rig (iconic wrap-around pole crash test!)
  if (mapId === 'grid') {
    for (let i = 0; i < 6; i++) {
      addPole(`grid_bollard_${i}`, -18 + i * 7.2, 6, 0.50, 4.2, orangeMat);
    }
    addPole('grid_pole_center', 0, -48, 0.62, 6.2, yellowSteelMat);
  } else {
    addPole('pole_test_1', 16, -24, 0.55, 5.0);
    addPole('pole_test_2', 16, -42, 0.55, 5.0);
    addPole('pole_test_3', 28, -32, 0.55, 5.0);
    addPole('pole_wet_center', WET_PAD_X, WET_PAD_Z, 0.65, 4.4);
    // Bollard trio east approach
    addPole('bollard_1', 24, -12, 0.36, 2.2, orangeMat);
    addPole('bollard_2', 29, -12, 0.36, 2.2, orangeMat);
    addPole('bollard_3', 34, -12, 0.36, 2.2, orangeMat);
  }

  // Overhead Proving Ground Gantry Arch
  const gantryZ = -10;
  addBoxObstacle('gantry_col_l', -15.5, gantryZ, 1.4, 9.0, 1.4, steelMat, 'pillar');
  addBoxObstacle('gantry_col_r', 15.5, gantryZ, 1.4, 9.0, 1.4, steelMat, 'pillar');
  const beam = new THREE.Mesh(track(new THREE.BoxGeometry(33, 1.1, 1.6)), steelMat);
  beam.position.set(0, 8.8, gantryZ);
  beam.castShadow = true;
  group.add(beam);
  const sign = new THREE.Mesh(track(new THREE.BoxGeometry(12, 1.6, 0.3)), mapId === 'grid' ? orangeMat : hazardMat);
  sign.position.set(0, 8.8, gantryZ + 0.9);
  group.add(sign);

  // Jersey Perimeter Barriers
  const bLen = 12;
  for (let x = -ARENA_HALF + 8; x <= ARENA_HALF - 8; x += 18) {
    if (Math.abs(x) > 22) addBoxObstacle(`bar_n_${x}`, x, -ARENA_HALF + 2, bLen, 1.35, 1.1, concreteMat, 'barrier');
    addBoxObstacle(`bar_s_${x}`, x, ARENA_HALF - 2, bLen, 1.35, 1.1, concreteMat, 'barrier');
  }
  for (let z = -ARENA_HALF + 14; z <= ARENA_HALF - 14; z += 18) {
    addBoxObstacle(`bar_w_${z}`, -ARENA_HALF + 2, z, 1.1, 1.35, bLen, concreteMat, 'barrier');
    addBoxObstacle(`bar_e_${z}`, ARENA_HALF - 2, z, 1.1, 1.35, bLen, concreteMat, 'barrier');
  }

  // Tire Barrier Stacks flanking the North Smash Wall (InstancedMesh)
  const tireWallGeo = track(new THREE.TorusGeometry(0.42, 0.17, 10, 18));
  tireWallGeo.rotateX(Math.PI / 2);
  const tireWallMat = track(new THREE.MeshStandardMaterial({ color: 0x16181c, roughness: 0.90 }));
  const tireCoords: Array<[number, number, number]> = [];
  for (const baseX of [-18, -16.8, -15.6, 15.6, 16.8, 18]) {
    for (let layer = 0; layer < 4; layer++) {
      tireCoords.push([baseX, 0.18 + layer * 0.34, -86.2]);
    }
  }
  const tireInst = new THREE.InstancedMesh(tireWallGeo, tireWallMat, tireCoords.length);
  tireInst.castShadow = true;
  tireInst.receiveShadow = true;
  const td = new THREE.Object3D();
  tireCoords.forEach(([tx, ty, tz], idx) => {
    td.position.set(tx, ty, tz);
    td.rotation.set(0, idx * 0.5, 0);
    td.updateMatrix();
    tireInst.setMatrixAt(idx, td.matrix);
  });
  tireInst.instanceMatrix.needsUpdate = true;
  group.add(tireInst);

  // Control Tower & Light Towers
  addBoxObstacle('tower_base', 88, -56, 12, 11, 16, concreteMat, 'building');
  const glassBand = new THREE.Mesh(
    track(new THREE.BoxGeometry(12.2, 3.0, 16.2)),
    track(new THREE.MeshPhysicalMaterial({ color: 0x2a3b4c, roughness: 0.12, metalness: 0.75, clearcoat: 1.0 }))
  );
  glassBand.position.set(88, 9.0, -56);
  group.add(glassBand);
  const roofCap = new THREE.Mesh(track(new THREE.BoxGeometry(13.8, 0.8, 17.8)), steelMat);
  roofCap.position.set(88, 11.4, -56);
  group.add(roofCap);

  // Light Towers
  const ltCoords: Array<[number, number]> = [
    [-95, -95], [0, -104], [95, -95], [-95, 0], [95, 0], [-95, 95], [0, 104], [95, 95],
  ];
  const ltGeo = track(new THREE.CylinderGeometry(0.28, 0.42, 18, 8));
  const ltMesh = new THREE.InstancedMesh(ltGeo, steelMat, ltCoords.length);
  const lampGeo = track(new THREE.BoxGeometry(2.8, 0.6, 0.8));
  const lampMat = track(new THREE.MeshBasicMaterial({ color: 0xfff3d4 }));
  const lampMesh = new THREE.InstancedMesh(lampGeo, lampMat, ltCoords.length);
  const dummy = new THREE.Object3D();
  ltCoords.forEach(([lx, lz], i) => {
    dummy.position.set(lx, 9, lz);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    ltMesh.setMatrixAt(i, dummy.matrix);
    dummy.position.set(lx, 18.1, lz);
    dummy.lookAt(0, 0, 0);
    dummy.updateMatrix();
    lampMesh.setMatrixAt(i, dummy.matrix);
  });
  ltMesh.instanceMatrix.needsUpdate = true;
  lampMesh.instanceMatrix.needsUpdate = true;
  group.add(ltMesh, lampMesh);

  // Dynamic Crashable Props (Barrels, Cones, Crates)
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3 - row; col++) {
      propSpawns.push({ kind: 'barrel', x: -11 + col * 1.05 + row * 0.52, y: 0.48 + row * 0.96, z: -42, color: row % 2 === 0 ? 0xd94b1e : 0xe3e6ea });
    }
  }
  for (let i = 0; i < 6; i++) {
    propSpawns.push({ kind: 'barrel', x: 38 + i * 1.15, y: 0.48, z: -42, color: i % 2 === 0 ? 0xe08e1b : 0x20252c });
  }
  for (let i = 0; i < 8; i++) {
    propSpawns.push({ kind: 'cone', x: -2 + (i % 2 === 0 ? -5.5 : 5.5), y: 0.34, z: 36 - i * 8, color: 0xff5a1f });
  }
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3 - row; col++) {
      propSpawns.push({ kind: 'crate', x: 11 + col * 1.25 + row * 0.62, y: 0.56 + row * 1.12, z: -52, color: 0xa87d4b });
    }
  }

  // Signalized 4-Way Intersections (Desert & Grid Lab) with zebra crosswalks, stop lines & live cycling lights
  const intersections = getWorldIntersections(mapId);
  const signalAnimators: Array<{
    inter: IntersectionDef;
    nsRed: THREE.MeshBasicMaterial;
    nsAmb: THREE.MeshBasicMaterial;
    nsGrn: THREE.MeshBasicMaterial;
    ewRed: THREE.MeshBasicMaterial;
    ewAmb: THREE.MeshBasicMaterial;
    ewGrn: THREE.MeshBasicMaterial;
  }> = [];

  if (intersections.length > 0) {
    const paintMat = track(new THREE.MeshBasicMaterial({
      color: 0xf1f5f9,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }));
    const boxDarkMat = track(new THREE.MeshStandardMaterial({ color: 0x16191e, roughness: 0.6, metalness: 0.35 }));
    const poleGeo = track(new THREE.CylinderGeometry(0.14, 0.2, 6.2, 8));
    const armGeo = track(new THREE.BoxGeometry(4.2, 0.18, 0.18));
    const housingGeo = track(new THREE.BoxGeometry(0.62, 1.65, 0.42));
    const bulbGeo = track(new THREE.CircleGeometry(0.19, 12));
    const stopBarGeoNS = track(new THREE.PlaneGeometry(7.2, 0.62));
    stopBarGeoNS.rotateX(-Math.PI / 2);
    const stopBarGeoEW = track(new THREE.PlaneGeometry(0.62, 7.2));
    stopBarGeoEW.rotateX(-Math.PI / 2);
    const stripeNS = track(new THREE.PlaneGeometry(0.55, 2.2));
    stripeNS.rotateX(-Math.PI / 2);
    const stripeEW = track(new THREE.PlaneGeometry(2.2, 0.55));
    stripeEW.rotateX(-Math.PI / 2);

    for (const inter of intersections) {
      const nsRed = track(new THREE.MeshBasicMaterial({ color: 0xef4444 }));
      const nsAmb = track(new THREE.MeshBasicMaterial({ color: 0x3b2a08 }));
      const nsGrn = track(new THREE.MeshBasicMaterial({ color: 0x0b3a24 }));
      const ewRed = track(new THREE.MeshBasicMaterial({ color: 0x3f0d0d }));
      const ewAmb = track(new THREE.MeshBasicMaterial({ color: 0x3b2a08 }));
      const ewGrn = track(new THREE.MeshBasicMaterial({ color: 0x22c55e }));
      signalAnimators.push({ inter, nsRed, nsAmb, nsGrn, ewRed, ewAmb, ewGrn });

      const hs = inter.halfSize;
      const so = inter.stopOffset;

      // White stop lines on all 4 right-hand approaches
      const stopS = new THREE.Mesh(stopBarGeoNS, paintMat);
      stopS.position.set(inter.cx + 3.6, 0.024, inter.cz + so);
      const stopN = new THREE.Mesh(stopBarGeoNS, paintMat);
      stopN.position.set(inter.cx - 3.6, 0.024, inter.cz - so);
      const stopE = new THREE.Mesh(stopBarGeoEW, paintMat);
      stopE.position.set(inter.cx + so, 0.024, inter.cz - 3.6);
      const stopW = new THREE.Mesh(stopBarGeoEW, paintMat);
      stopW.position.set(inter.cx - so, 0.024, inter.cz + 3.6);
      group.add(stopS, stopN, stopE, stopW);

      // Zebra crosswalks on all 4 sides
      for (let k = -6; k <= 6; k += 2.0) {
        const s1 = new THREE.Mesh(stripeNS, paintMat);
        s1.position.set(inter.cx + k, 0.022, inter.cz + hs);
        const s2 = new THREE.Mesh(stripeNS, paintMat);
        s2.position.set(inter.cx + k, 0.022, inter.cz - hs);
        const e1 = new THREE.Mesh(stripeEW, paintMat);
        e1.position.set(inter.cx + hs, 0.022, inter.cz + k);
        const e2 = new THREE.Mesh(stripeEW, paintMat);
        e2.position.set(inter.cx - hs, 0.022, inter.cz + k);
        group.add(s1, s2, e1, e2);
      }

      // 2 diagonal overhead signal masts placed safely OUTSIDE driving lanes
      const masts: Array<{ x: number; z: number; armDirX: number; armDirZ: number; nsFaceYaw: number; ewFaceYaw: number }> = [
        { x: inter.cx + 12.2, z: inter.cz - 11.8, armDirX: -1, armDirZ: 0, nsFaceYaw: 0, ewFaceYaw: -Math.PI / 2 },
        { x: inter.cx - 12.2, z: inter.cz + 11.8, armDirX: 1, armDirZ: 0, nsFaceYaw: Math.PI, ewFaceYaw: Math.PI / 2 },
      ];

      for (const m of masts) {
        const pole = new THREE.Mesh(poleGeo, steelMat);
        pole.position.set(m.x, 3.1, m.z);
        group.add(pole);

        const arm = new THREE.Mesh(armGeo, steelMat);
        arm.position.set(m.x + m.armDirX * 2.0, 5.8, m.z + m.armDirZ * 2.0);
        group.add(arm);

        // N/S facing signal head (visible from approaching North/South cars)
        const nsHead = new THREE.Group();
        nsHead.position.set(m.x + m.armDirX * 3.8, 5.7, m.z);
        nsHead.rotation.y = m.nsFaceYaw;
        nsHead.add(new THREE.Mesh(housingGeo, boxDarkMat));
        const nr = new THREE.Mesh(bulbGeo, nsRed); nr.position.set(0, 0.48, 0.22);
        const na = new THREE.Mesh(bulbGeo, nsAmb); na.position.set(0, 0, 0.22);
        const ng = new THREE.Mesh(bulbGeo, nsGrn); ng.position.set(0, -0.48, 0.22);
        nsHead.add(nr, na, ng);
        group.add(nsHead);

        // E/W facing signal head
        const ewHead = new THREE.Group();
        ewHead.position.set(m.x + m.armDirX * 1.4, 5.3, m.z);
        ewHead.rotation.y = m.ewFaceYaw;
        ewHead.add(new THREE.Mesh(housingGeo, boxDarkMat));
        const er = new THREE.Mesh(bulbGeo, ewRed); er.position.set(0, 0.48, 0.22);
        const ea = new THREE.Mesh(bulbGeo, ewAmb); ea.position.set(0, 0, 0.22);
        const eg = new THREE.Mesh(bulbGeo, ewGrn); eg.position.set(0, -0.48, 0.22);
        ewHead.add(er, ea, eg);
        group.add(ewHead);

        colliders.push({
          id: `${inter.id}_pole_${m.x > 0 ? 'e' : 'w'}`,
          cx: m.x, cy: 3.1, cz: m.z, hx: 0.3, hy: 3.1, hz: 0.3,
          rotY: 0, friction: 0.5, restitution: 0.3, kind: 'pillar',
        });
      }
    }
  }

  const updateSignals = (timeSec: number) => {
    for (let i = 0; i < signalAnimators.length; i++) {
      const a = signalAnimators[i];
      const ns = getSignalPhase(a.inter, 'ns', timeSec);
      const ew = getSignalPhase(a.inter, 'ew', timeSec);
      a.nsRed.color.setHex(ns === 'red' ? 0xff2d2d : 0x3a0f0f);
      a.nsAmb.color.setHex(ns === 'amber' ? 0xffbf24 : 0x3a2b0a);
      a.nsGrn.color.setHex(ns === 'green' ? 0x22e568 : 0x0b3a20);
      a.ewRed.color.setHex(ew === 'red' ? 0xff2d2d : 0x3a0f0f);
      a.ewAmb.color.setHex(ew === 'amber' ? 0xffbf24 : 0x3a2b0a);
      a.ewGrn.color.setHex(ew === 'green' ? 0x22e568 : 0x0b3a20);
    }
  };
  updateSignals(0);

  return {
    mapId,
    colliders,
    ramps,
    propSpawns,
    getSurfaceInfo: (x: number, z: number) => querySurfaceInfo(x, z, mapId),
    updateSignals: signalAnimators.length > 0 ? updateSignals : undefined,
    group,
    dispose() {
      disposables.forEach((d) => d.dispose());
    },
  };
}
