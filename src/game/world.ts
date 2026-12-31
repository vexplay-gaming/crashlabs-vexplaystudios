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
  group: THREE.Group;
  dispose: () => void;
}

export const ARENA_HALF = 118;
export const WORLD_BOUND = 155;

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
      roughness: 0.92,
      metalness: 0.04,
    })
  );
  const sandMat = track(new THREE.MeshStandardMaterial({ map: textures.sandMap, roughness: 0.96, metalness: 0 }));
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
  const concreteMat = track(new THREE.MeshStandardMaterial({ map: textures.concreteMap, roughness: 0.86, metalness: 0.02 }));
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

  return {
    mapId,
    colliders,
    ramps,
    propSpawns,
    getSurfaceInfo: (x: number, z: number) => querySurfaceInfo(x, z, mapId),
    group,
    dispose() {
      disposables.forEach((d) => d.dispose());
    },
  };
}
