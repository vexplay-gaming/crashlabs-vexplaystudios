import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { ProceduralTextures } from './textures';
import { VehicleSpec, VehicleType } from './types';

import {
  buildCarAlignedWheelFromObjects,
  CarAlignedWheel,
  detectCornerWheelCylinders,
  extractQuadrantWheels,
} from './wheelRig';

/**
 * All 10 CrashLab vehicles use real, locally bundled GLB 3D models (/public/models/).
 * Zero external CDN dependencies at runtime: Draco decoders live in /public/draco/gltf/
 * and Meshopt is bundled via Three.js.
 *
 * Key attributions:
 * - porsche_911_gt3_rs.glb: Porsche 911 GT3 RS (992 Weissach), Black Snow (Sketchfab, CC-BY-4.0)
 * - mercedes_amg_g63.glb: Mercedes-AMG G 63 SUV
 * - audi_s4_b85.glb: Audi S4 B8.5 quattro (manczakw/s4-b85-3d-model)
 * - bmw_m3_e30.glb: BMW M3 E30 (Meshopt-compressed, Sketchfab via auto-atlas)
 * - tata_altroz.glb: Tata Altroz hatchback (anjalafghan/tata-altroz-3d)
 * - ford_mustang.glb: Ford Mustang GT (manashwebdev/mustang)
 * - jeep_offroad.glb: Jeep Off-Road (vinayanand3/jeep-threejs-3d)
 * - cargo_van.glb & heavy_truck.glb: 3dcity-assets (mvb78/3dcity-assets)
 * - london_bus.glb: Red London double-decker bus (vasyl-pavlyuchok/london-bus-3d)
 */

export const MODEL_URLS: Record<VehicleType, string> = {
  hatch: '/models/tata_altroz.glb',
  sedan: '/models/audi_s4_b85.glb',
  coupe: '/models/porsche_911_gt3_rs.glb',
  muscle: '/models/ford_mustang.glb',
  rally: '/models/bmw_m3_e30.glb',
  suv: '/models/mercedes_amg_g63.glb',
  truck: '/models/jeep_offroad.glb',
  van: '/models/cargo_van.glb',
  bus: '/models/london_bus.glb',
  semi: '/models/heavy_truck.glb',
};

/** Exact verified Y-rotation so each GLB model faces -Z (CrashLab forward). */
const MODEL_ROT_Y: Record<VehicleType, number | 'auto-g63'> = {
  hatch: -Math.PI / 2, // Tata Altroz: headlights at -X -> -Z
  sedan: Math.PI, // Audi S4 B8.5: headlights at +Z -> -Z
  coupe: Math.PI, // Porsche 911 GT3 RS: hood at +Z, wing at -Z -> -Z
  muscle: Math.PI / 2, // Ford Mustang: headlights at +X -> -Z
  rally: Math.PI, // BMW M3 E30: front steered wheels at +Z (1.350), rear at -Z (-1.241) -> -Z
  suv: 'auto-g63', // Mercedes-AMG G 63: detect from FL vs RL wheels
  truck: Math.PI, // Jeep Off-Road: headlights (mat2) at +Z -> -Z
  van: Math.PI / 2, // Cargo Van: headlights at +X -> -Z
  bus: Math.PI, // London Bus: headlights at +Z -> -Z
  semi: Math.PI / 2, // Heavy Truck: headlights at +X -> -Z
};

export interface DeformableGlbMesh {
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  basePos: Float32Array | null;
  deform: Float32Array | null;
  cloned: boolean;
  localToMesh: THREE.Matrix4;
  meshToLocal: THREE.Matrix4;
  dirToMesh: THREE.Matrix3;
}

export interface ArticulatedGlbPart {
  obj: THREE.Object3D;
  restPos: THREE.Vector3;
  restRot: THREE.Euler;
}

export type LoadedGlbWheel = CarAlignedWheel;

export interface LoadedCarModel {
  container: THREE.Group;
  wheelsRoot: THREE.Group;
  bodyAttach: THREE.Group;
  deformMeshes: DeformableGlbMesh[];
  headlightMats: THREE.MeshStandardMaterial[];
  taillightMats: THREE.MeshStandardMaterial[];
  blinkerMats: THREE.MeshStandardMaterial[];
  glassMeshes: Array<{ mesh: THREE.Mesh; origMat: THREE.Material | THREE.Material[] }>;
  hoodPart: ArticulatedGlbPart | null;
  doorLPart: ArticulatedGlbPart | null;
  doorRPart: ArticulatedGlbPart | null;
  wingPart: ArticulatedGlbPart | null;
  steeringWheel: { obj: THREE.Object3D; restRot: THREE.Euler } | null;
  wheels: Array<LoadedGlbWheel | null>; // FL, FR, RL, RR
  paintMats: THREE.MeshPhysicalMaterial[];
  disposables: Array<{ dispose: () => void }>;
}

let sharedLoader: GLTFLoader | null = null;
const sceneCache = new Map<string, Promise<THREE.Group>>();

function getLoader(): GLTFLoader {
  if (!sharedLoader) {
    const draco = new DRACOLoader();
    draco.setDecoderPath('/draco/gltf/');
    sharedLoader = new GLTFLoader();
    sharedLoader.setDRACOLoader(draco);
    sharedLoader.setMeshoptDecoder(MeshoptDecoder);
  }
  return sharedLoader;
}

function loadRawGlbScene(url: string): Promise<THREE.Group> {
  let cached = sceneCache.get(url);
  if (!cached) {
    cached = new Promise<THREE.Group>((resolve, reject) => {
      getLoader().load(
        url,
        (gltf) => resolve(gltf.scene),
        undefined,
        (err) => {
          sceneCache.delete(url);
          reject(err);
        }
      );
    });
    sceneCache.set(url, cached);
  }
  return cached;
}

function cloneMaterialForInstance(
  mat: THREE.Material,
  disposables: Array<{ dispose: () => void }>
): THREE.Material {
  const cloned = mat.clone();
  disposables.push(cloned);
  return cloned;
}

function applyClearcoatPaint(mat: THREE.Material, hex: number, metalness = 0.68, roughness = 0.18) {
  if ('color' in mat && mat.color instanceof THREE.Color) {
    mat.color.setHex(hex);
  }
  if ('metalness' in mat) (mat as THREE.MeshStandardMaterial).metalness = metalness;
  if ('roughness' in mat) (mat as THREE.MeshStandardMaterial).roughness = roughness;
  if ('clearcoat' in mat) {
    (mat as THREE.MeshPhysicalMaterial).clearcoat = 1.0;
    (mat as THREE.MeshPhysicalMaterial).clearcoatRoughness = 0.06;
  }
  if ('envMapIntensity' in mat) {
    (mat as THREE.MeshStandardMaterial).envMapIntensity = 1.45;
  }
}

export function hasRealCarModel(type: VehicleType): boolean {
  return Boolean(MODEL_URLS[type]);
}

function detectOrientationByObjects(
  instance: THREE.Object3D,
  frontMatch: (name: string) => boolean,
  rearMatch: (name: string) => boolean
): number {
  let frontObj: THREE.Object3D | null = null;
  let rearObj: THREE.Object3D | null = null;
  instance.traverse((obj) => {
    if (!frontObj && frontMatch(obj.name)) frontObj = obj;
    if (!rearObj && rearMatch(obj.name)) rearObj = obj;
  });
  if (!frontObj || !rearObj) return Math.PI;
  const fC = new THREE.Box3().setFromObject(frontObj).getCenter(new THREE.Vector3());
  const rC = new THREE.Box3().setFromObject(rearObj).getCenter(new THREE.Vector3());
  const dx = fC.x - rC.x;
  const dz = fC.z - rC.z;
  if (Math.abs(dz) >= Math.abs(dx)) {
    return dz > 0 ? Math.PI : 0;
  }
  return dx > 0 ? Math.PI / 2 : -Math.PI / 2;
}

export async function loadCarModel(
  spec: VehicleSpec,
  textures: ProceduralTextures,
  paintColor: number
): Promise<LoadedCarModel | null> {
  const url = MODEL_URLS[spec.id];
  if (!url) return null;

  const template = await loadRawGlbScene(url);
  const instance = template.clone(true);
  const disposables: Array<{ dispose: () => void }> = [];

  const container = new THREE.Group();
  container.name = `RealCar_${spec.id}`;
  const bodyAttach = new THREE.Group();
  container.add(bodyAttach);
  bodyAttach.add(instance);

  // Hide lower-detail LOD mesh on London Bus before measuring bounds
  if (spec.id === 'bus') {
    instance.traverse((obj) => {
      if (obj.name === 'BUS_LOD1') obj.visible = false;
    });
  }

  // Orient every model so its front faces -Z (CrashLab forward)
  instance.updateMatrixWorld(true);
  const rotSpec = MODEL_ROT_Y[spec.id];
  if (rotSpec === 'auto-g63') {
    instance.rotation.y = detectOrientationByObjects(
      instance,
      (n) => n === '3DWheel Front L',
      (n) => n === '3DWheel Rear L'
    );
  } else {
    instance.rotation.y = rotSpec;
  }

  // Ford Mustang GT: strip two giant duplicate black wheel blobs baked directly into BODY/matte
  // on the right side (z=+0.58..+1.32, y=-0.19..+0.75) BEFORE measuring bounds/scaling/grounding!
  if (spec.id === 'muscle') {
    instance.traverse((obj) => {
      if (!(obj as THREE.Mesh).isMesh) return;
      const m = obj as THREE.Mesh;
      const matName = Array.isArray(m.material) ? m.material[0]?.name || '' : m.material?.name || '';
      if (matName !== 'matte') return;
      let pNode = obj.parent;
      let inWheel = false;
      while (pNode) {
        if (/^wheel/i.test(pNode.name)) { inWheel = true; break; }
        pNode = pNode.parent;
      }
      if (inWheel) return;

      const geo = m.geometry;
      const pos = geo.attributes.position as THREE.BufferAttribute | undefined;
      const idx = geo.index;
      if (!pos || !idx) return;
      const kept: number[] = [];
      for (let t = 0; t < idx.count; t += 3) {
        const i0 = idx.getX(t);
        const i1 = idx.getX(t + 1);
        const i2 = idx.getX(t + 2);
        const x0 = pos.getX(i0), y0 = pos.getY(i0), z0 = pos.getZ(i0);
        const x1 = pos.getX(i1), y1 = pos.getY(i1), z1 = pos.getZ(i1);
        const x2 = pos.getX(i2), y2 = pos.getY(i2), z2 = pos.getZ(i2);
        // Outer face/barrel of right-side ghost discs (z > 1.14 or y < 0.14)
        if (z0 > 1.14 || z1 > 1.14 || z2 > 1.14 || y0 < 0.14 || y1 < 0.14 || y2 < 0.14) continue;
        // Inner circular cap of the two ghost discs (z ~ 0.58..0.63 around x=+1.505 or x=-1.345)
        const allInnerZ = z0 > 0.56 && z0 < 0.64 && z1 > 0.56 && z1 < 0.64 && z2 > 0.56 && z2 < 0.64;
        if (allInnerZ) {
          const cx = (x0 + x1 + x2) / 3;
          const cy = (y0 + y1 + y2) / 3;
          const dFront = Math.hypot(cx - 1.505, cy - 0.275);
          const dRear = Math.hypot(cx + 1.345, cy - 0.275);
          if (dFront < 0.50 || dRear < 0.50) continue;
        }
        kept.push(i0, i1, i2);
      }
      if (kept.length < idx.count) {
        const cleanGeo = geo.clone();
        cleanGeo.setIndex(kept);
        cleanGeo.computeBoundingBox();
        cleanGeo.computeBoundingSphere();
        m.geometry = cleanGeo;
        disposables.push(cleanGeo);
      }
    });
  }

  // Uniformly scale to match CrashLab physics length & ground tires flush
  instance.updateMatrixWorld(true);
  const rawBox = new THREE.Box3().setFromObject(instance);
  const rawSize = new THREE.Vector3();
  rawBox.getSize(rawSize);
  const scale = spec.length / Math.max(rawSize.z, 0.001);
  instance.scale.setScalar(scale);

  instance.updateMatrixWorld(true);
  const scaledBox = new THREE.Box3().setFromObject(instance);
  const scaledCenter = new THREE.Vector3();
  scaledBox.getCenter(scaledCenter);

  instance.position.x -= scaledCenter.x;
  instance.position.z -= scaledCenter.z;
  instance.position.y -= scaledBox.min.y + spec.cgHeight;
  container.updateMatrixWorld(true);

  const headlightMats: THREE.MeshStandardMaterial[] = [];
  const taillightMats: THREE.MeshStandardMaterial[] = [];
  const blinkerMats: THREE.MeshStandardMaterial[] = [];
  const paintMats: THREE.MeshPhysicalMaterial[] = [];
  const glassMeshes: Array<{ mesh: THREE.Mesh; origMat: THREE.Material | THREE.Material[] }> = [];
  const deformMeshes: DeformableGlbMesh[] = [];

  let hoodObj: THREE.Object3D | null = null;
  let doorLObj: THREE.Object3D | null = null;
  let doorRObj: THREE.Object3D | null = null;
  let wingObj: THREE.Object3D | null = null;
  let steeringObj: THREE.Object3D | null = null;

  const wheelsRoot = new THREE.Group();
  wheelsRoot.name = `RealWheels_${spec.id}`;

  const porscheFrontWheelNodes: THREE.Object3D[] = [];
  let rearAxleObj: THREE.Object3D | null = null;
  const separateWheelNodes: THREE.Object3D[] = [];
  const bmwWheelNodes: Array<{ obj: THREE.Object3D; isCaliper: boolean; isFront: boolean }> = [];
  const tireMeshes: THREE.Mesh[] = [];
  const rimMeshes: THREE.Mesh[] = [];
  const jeepMat1Meshes: THREE.Mesh[] = [];

  const isPorsche = spec.id === 'coupe';
  const matCache = new Map<THREE.Material, THREE.Material>();
  const getClonedMat = (orig: THREE.Material): THREE.Material => {
    let m = matCache.get(orig);
    if (!m) {
      m = cloneMaterialForInstance(orig, disposables);
      matCache.set(orig, m);
    }
    return m;
  };

  // Dedicated Porsche 911 GT3 RS Oak Green Metallic / Weissach overrides (matches user photo)
  const porschePaintMat = isPorsche
    ? new THREE.MeshPhysicalMaterial({
        color: paintColor,
        metalness: 0.72,
        roughness: 0.16,
        clearcoat: 1.0,
        clearcoatRoughness: 0.05,
        envMapIntensity: 1.5,
      })
    : null;
  const porscheCarbonMat = isPorsche
    ? new THREE.MeshPhysicalMaterial({
        map: textures.carbonFiberMap,
        color: 0xffffff,
        metalness: 0.28,
        roughness: 0.24,
        clearcoat: 0.92,
        clearcoatRoughness: 0.09,
        envMapIntensity: 1.25,
      })
    : null;
  const porscheCaliperMat = isPorsche
    ? new THREE.MeshPhysicalMaterial({
        color: 0xf4c300,
        metalness: 0.22,
        roughness: 0.22,
        clearcoat: 0.9,
        clearcoatRoughness: 0.08,
        envMapIntensity: 1.2,
      })
    : null;
  const porscheRimMat = isPorsche
    ? new THREE.MeshStandardMaterial({
        color: 0x5c626a,
        metalness: 0.88,
        roughness: 0.26,
        envMapIntensity: 1.4,
      })
    : null;
  const porscheCenterlockMat = isPorsche
    ? new THREE.MeshStandardMaterial({ color: 0x353a42, metalness: 0.85, roughness: 0.30 })
    : null;
  const porschePlateMat = isPorsche
    ? new THREE.MeshStandardMaterial({ color: 0xe6b800, metalness: 0.15, roughness: 0.42 })
    : null;

  if (porschePaintMat) {
    disposables.push(porschePaintMat);
    paintMats.push(porschePaintMat);
  }
  if (porscheCarbonMat) disposables.push(porscheCarbonMat);
  if (porscheCaliperMat) disposables.push(porscheCaliperMat);
  if (porscheRimMat) disposables.push(porscheRimMat);
  if (porscheCenterlockMat) disposables.push(porscheCenterlockMat);
  if (porschePlateMat) disposables.push(porschePlateMat);

  const seenHL = new Set<THREE.Material>();
  const seenTL = new Set<THREE.Material>();
  const seenBL = new Set<THREE.Material>();

  const registerHL = (m: THREE.MeshStandardMaterial, intensity = 1.3) => {
    m.emissive = new THREE.Color(0xfff0d4);
    m.emissiveIntensity = intensity;
    if (!seenHL.has(m)) {
      seenHL.add(m);
      headlightMats.push(m);
    }
  };
  const registerTL = (m: THREE.MeshStandardMaterial, intensity = 0.85) => {
    m.emissive = new THREE.Color(0xe61c1c);
    m.emissiveIntensity = intensity;
    if (!seenTL.has(m)) {
      seenTL.add(m);
      taillightMats.push(m);
    }
  };
  const registerBL = (m: THREE.MeshStandardMaterial) => {
    m.emissive = new THREE.Color(0xffa619);
    m.emissiveIntensity = 0;
    if (!seenBL.has(m)) {
      seenBL.add(m);
      blinkerMats.push(m);
    }
  };

  container.updateMatrixWorld(true);
  const bodyAttachInv = new THREE.Matrix4().copy(bodyAttach.matrixWorld).invert();

  instance.traverse((obj) => {
    const n = obj.name;

    // Collect semantic articulated nodes & wheel nodes per vehicle
    if (isPorsche) {
      if (n === 'Node_Hood') hoodObj = obj;
      else if (n === 'Node_Door_L') doorLObj = obj;
      else if (n === 'Node_Door_R') doorRObj = obj;
      else if (n === 'Node_Wind_DRS') wingObj = obj;
      else if (n === 'Node_SteeringWheel') steeringObj = obj;
      else if (n === 'Wheel_Node_FL' || n === 'Wheel_Node_FR') porscheFrontWheelNodes.push(obj);
      else if (n === 'Wheel_R') rearAxleObj = obj;
    } else if (spec.id === 'suv') {
      if (
        n === '3DWheel Front L' ||
        n === '3DWheel Front R' ||
        n === '3DWheel Rear L' ||
        n === '3DWheel Rear R'
      ) {
        separateWheelNodes.push(obj);
      }
    } else if (spec.id === 'hatch') {
      if (
        n === 'Wheel front left' ||
        n === 'Wheel front right' ||
        n === 'Wheel rear left' ||
        n === 'Wheel rear right'
      ) {
        separateWheelNodes.push(obj);
      }
    } else if (spec.id === 'sedan') {
      if (n === 'Wheel_FL' || n === 'Wheel_FR' || n === 'Wheel_RL' || n === 'Wheel_RR') {
        separateWheelNodes.push(obj);
      }
    } else if (spec.id === 'muscle') {
      if (n === 'wheel0' || n === 'wheel1' || n === 'wheel2' || n === 'wheel3') {
        separateWheelNodes.push(obj);
      }
    } else if (spec.id === 'rally') {
      const mBmwFront = /^(BMW_E30_M3_RIM|BMW_E30_M3_TIRE|Brake_disc|Brembo_Calipers|Logo_Plane)(_|\.(002)_)/i.exec(n);
      const mBmwRear = /^(BMW_E30_M3_RIM|BMW_E30_M3_TIRE|Brake_disc|Brembo_Calipers|Logo_Plane)\.(001|003)_/i.exec(n);
      if (mBmwFront) {
        bmwWheelNodes.push({ obj, isCaliper: /Caliper/i.test(n), isFront: true });
      } else if (mBmwRear) {
        bmwWheelNodes.push({ obj, isCaliper: /Caliper/i.test(n), isFront: false });
      }
    }

    if (!(obj as THREE.Mesh).isMesh || !obj.visible) return;
    if (spec.id === 'bus' && n === 'BUS_LOD1') return;

    const mesh = obj as THREE.Mesh;
    const isShadowWorthy = !/Glass|Lens|Light|Lamp|Signal|Emblem|Badge|Logo|Dash|Gauge|Dial|Cluster|Screen|Mirror_Glass|Bolt|Screw|Nut|Vent|Grille|Radiator|Interior|Seat|Steering|Caliper|Brake|Disc/i.test(n);
    mesh.castShadow = isShadowWorthy;
    mesh.receiveShadow = isShadowWorthy;

    const rawMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    let hasDeformableMat = false;
    let isGlassMesh = false;

    const newMats = rawMats.map((rawMat) => {
      const mName = rawMat.name || '';

      if (isPorsche) {
        if (mName === 'Material_Chassis_Paint') {
          hasDeformableMat = true;
          return porschePaintMat!;
        }
        if (
          mName === 'Material_Exterior_Weissach_Dynamic' ||
          mName === 'Material_Carbon_Trim_Static' ||
          n === 'Hood_Carbon_Center' ||
          n === 'Aero_Roof_Panel'
        ) {
          hasDeformableMat = true;
          return porscheCarbonMat!;
        }
        if (mName === 'Material_Caliper_Dynamic') return porscheCaliperMat!;
        if (mName === 'Material_Rim_Primary') return porscheRimMat!;
        if (mName === 'Material_Rim_Centerlock') return porscheCenterlockMat!;
        if (mName === 'Material_LicensePlateLight_Emissive' || n === 'Licence_Plate_Emissive') {
          return porschePlateMat!;
        }
        if (mName === 'Material_Exterior_LowerAero_Dynamic') {
          hasDeformableMat = true;
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.color.setHex(0x181b20);
          m.roughness = 0.42;
          m.metalness = 0.25;
          return m;
        }
        if (mName === 'Material_Tire_Static') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.color.setHex(0x1a1c20);
          m.roughness = 0.86;
          m.metalness = 0.04;
          return m;
        }
        if (mName === 'Material_Disc_Static') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.color.setHex(0x7c828a);
          m.roughness = 0.34;
          m.metalness = 0.85;
          return m;
        }
        if (mName === 'Material_Headlight_Emissive') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.color.setHex(0xffffff);
          registerHL(m, 1.35);
          return m;
        }
        if (mName === 'Material_Taillight_Brake_Emissive' || mName === 'Material_Taillight_Emissive') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.color.setHex(0xa81111);
          registerTL(m, 0.9);
          return m;
        }
        if (mName === 'Material_Signal_Emissive') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.color.setHex(0x9a5906);
          registerBL(m);
          return m;
        }
        if (
          mName === 'Material_Glass_Cabin_Static' ||
          mName === 'Material_Glass_Lights_Static' ||
          mName === 'Material_Taillight_Housing_Static'
        ) {
          isGlassMesh = true;
          const m = getClonedMat(rawMat) as THREE.MeshPhysicalMaterial;
          m.transparent = true;
          m.opacity = mName === 'Material_Glass_Cabin_Static' ? 0.56 : 0.34;
          m.roughness = 0.05;
          m.metalness = 0.14;
          m.depthWrite = false;
          if ('clearcoat' in m) {
            m.clearcoat = 1.0;
            m.clearcoatRoughness = 0.03;
          }
          mesh.renderOrder = 2;
          return m;
        }
        if (mName === 'Material_Glass_Black_Static') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.color.setHex(0x0c0e12);
          m.roughness = 0.08;
          m.metalness = 0.3;
          return m;
        }
        if (mName === 'Material_Interior_Stitching_Dynamic' || mName === 'Material_SeatBelt_Dynamic') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.color.setHex(0xd4b200);
          m.metalness = 0.05;
          m.roughness = 0.72;
          return m;
        }
      } else if (spec.id === 'hatch') {
        // Tata Altroz
        if (mName === 'Paint') {
          hasDeformableMat = true;
          const m = getClonedMat(rawMat) as THREE.MeshPhysicalMaterial;
          applyClearcoatPaint(m, paintColor, 0.65, 0.18);
          paintMats.push(m);
          return m;
        }
        if (/^Glass|Dark glass|Lamp cover/i.test(mName)) {
          isGlassMesh = true;
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.transparent = true;
          m.opacity = /Dark/i.test(mName) ? 0.65 : 0.42;
          m.roughness = 0.06;
          m.depthWrite = false;
          mesh.renderOrder = 2;
          return m;
        }
        if (/Headlight bulb|Running light|Projector lens/i.test(mName)) {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          registerHL(m, 1.3);
          return m;
        }
        if (/Tail lamp red|Third brake/i.test(mName)) {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          registerTL(m, 0.85);
          return m;
        }
        if (/Turn signal|Side repeater/i.test(mName)) {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          registerBL(m);
          return m;
        }
        if (mName === 'Tyre') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.color.setHex(0x1a1c20);
          m.roughness = 0.88;
          return m;
        }
      } else if (spec.id === 'sedan') {
        // Audi S4 B8.5
        if (/Midnight.*metallic/i.test(mName)) {
          hasDeformableMat = true;
          const m = getClonedMat(rawMat) as THREE.MeshPhysicalMaterial;
          applyClearcoatPaint(m, paintColor, 0.72, 0.16);
          paintMats.push(m);
          return m;
        }
        if (/Privacy glass|Optical clearcoat/i.test(mName)) {
          isGlassMesh = true;
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.transparent = true;
          m.opacity = /Privacy/i.test(mName) ? 0.64 : 0.34;
          m.roughness = 0.05;
          m.depthWrite = false;
          mesh.renderOrder = 2;
          return m;
        }
        if (/Daylight guide/i.test(mName)) {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          registerHL(m, 1.35);
          return m;
        }
        if (/Ruby light guides/i.test(mName)) {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          registerTL(m, 0.9);
          return m;
        }
        if (/Low profile/i.test(mName)) {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.color.setHex(0x1a1c20);
          m.roughness = 0.86;
          return m;
        }
      } else if (spec.id === 'muscle') {
        // Ford Mustang GT
        if (mName === 'paint') {
          hasDeformableMat = true;
          const m = getClonedMat(rawMat) as THREE.MeshPhysicalMaterial;
          applyClearcoatPaint(m, paintColor, 0.68, 0.17);
          paintMats.push(m);
          return m;
        }
        if (mName === 'glass') {
          isGlassMesh = true;
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.transparent = true;
          m.opacity = 0.62;
          m.roughness = 0.05;
          m.depthWrite = false;
          mesh.renderOrder = 2;
          return m;
        }
        if (mName === 'lamp') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          registerHL(m, 1.35);
          return m;
        }
        if (mName === 'caliper') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.color.setHex(0xd62828);
          m.roughness = 0.25;
          return m;
        }
        if (mName === 'matte') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.roughness = 0.84;
          return m;
        }
      } else if (spec.id === 'rally') {
        // BMW M3 E30 (Meshopt, Sketchfab)
        if (/PAINT/i.test(mName)) {
          hasDeformableMat = true;
          const m = getClonedMat(rawMat) as THREE.MeshPhysicalMaterial;
          applyClearcoatPaint(m, paintColor, 0.62, 0.20);
          paintMats.push(m);
          return m;
        }
        if (/TAILLIGHT/i.test(mName)) {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          registerTL(m, 0.9);
          return m;
        }
        if (/LENS/i.test(mName)) {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          registerHL(m, 1.1);
          return m;
        }
        if (/TIRE/i.test(mName)) {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.roughness = 0.86;
          return m;
        }
      } else if (spec.id === 'suv') {
        // Mercedes-AMG G 63
        if (/CarPaint/i.test(mName)) {
          hasDeformableMat = true;
          const m = getClonedMat(rawMat) as THREE.MeshPhysicalMaterial;
          applyClearcoatPaint(m, paintColor, 0.65, 0.22);
          if (!paintMats.includes(m)) paintMats.push(m);
          return m;
        }
        if (/Carbon/i.test(mName)) {
          hasDeformableMat = true;
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.map = textures.carbonFiberMap;
          m.roughness = 0.28;
          m.metalness = 0.3;
          return m;
        }
        if (/Glass/i.test(mName)) {
          isGlassMesh = true;
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.transparent = true;
          m.opacity = 0.58;
          m.roughness = 0.06;
          m.depthWrite = false;
          mesh.renderOrder = 2;
          return m;
        }
        if (/Lights/i.test(mName)) {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          registerHL(m, 1.1);
          return m;
        }
        if (/Tire_Brake/i.test(mName)) {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.color.setHex(0xc92a2a);
          m.roughness = 0.25;
          return m;
        }
        if (/Details_EXT/i.test(mName)) {
          hasDeformableMat = true;
        }
      } else if (spec.id === 'truck') {
        // Jeep Off-Road
        if (mName === 'mat0') {
          hasDeformableMat = true;
          const m = getClonedMat(rawMat) as THREE.MeshPhysicalMaterial;
          applyClearcoatPaint(m, paintColor, 0.48, 0.28);
          paintMats.push(m);
          return m;
        }
        if (mName === 'mat2') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          registerHL(m, 1.35);
          return m;
        }
        if (mName === 'mat3') {
          // mat3 in jeep_offroad.glb is opaque black chassis/underside/trim (y=[-19.9, +2.3]), NOT glass!
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.color.setHex(0x16181c);
          m.roughness = 0.84;
          m.metalness = 0.08;
          m.transparent = false;
          m.opacity = 1.0;
          return m;
        }
      } else if (spec.id === 'van' || spec.id === 'semi') {
        // Sprinter Cargo Van & Heavy Cargo Truck (3dcity-assets)
        if (mName === 'paint') {
          hasDeformableMat = true;
          const m = getClonedMat(rawMat) as THREE.MeshPhysicalMaterial;
          applyClearcoatPaint(m, paintColor, 0.35, 0.32);
          paintMats.push(m);
          return m;
        }
        if (mName === 'white' || mName === 'gloss') {
          hasDeformableMat = true;
          return getClonedMat(rawMat);
        }
        if (mName === 'glass') {
          isGlassMesh = true;
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.transparent = true;
          m.opacity = 0.66;
          m.roughness = 0.06;
          m.depthWrite = false;
          mesh.renderOrder = 2;
          return m;
        }
        if (mName === 'lamp') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          registerHL(m, 1.3);
          return m;
        }
        if (mName === 'red') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          registerTL(m, 0.85);
          return m;
        }
        if (mName === 'amber') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          registerBL(m);
          return m;
        }
        if (mName === 'tyre') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.color.setHex(0x1b1d22);
          m.roughness = 0.88;
          return m;
        }
      } else if (spec.id === 'bus') {
        // London Double-Decker Bus
        if (mName === 'BUS_pintura' || mName === 'BUS_rojo_marca') {
          hasDeformableMat = true;
          const m = getClonedMat(rawMat) as THREE.MeshPhysicalMaterial;
          applyClearcoatPaint(m, paintColor, 0.38, 0.28);
          paintMats.push(m);
          return m;
        }
        if (/BUS_vidrio/i.test(mName)) {
          isGlassMesh = true;
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.transparent = true;
          m.opacity = 0.56;
          m.roughness = 0.06;
          m.depthWrite = false;
          mesh.renderOrder = 2;
          return m;
        }
        if (mName === 'BUS_faros') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          registerHL(m, 1.35);
          return m;
        }
        if (mName === 'BUS_pilotos') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          registerTL(m, 0.9);
          return m;
        }
        if (mName === 'BUS_ambar') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          registerBL(m);
          return m;
        }
        if (mName === 'BUS_goma') {
          const m = getClonedMat(rawMat) as THREE.MeshStandardMaterial;
          m.color.setHex(0x1a1c20);
          m.roughness = 0.88;
          return m;
        }
      }

      return getClonedMat(rawMat);
    });

    mesh.material = Array.isArray(mesh.material) ? newMats : newMats[0];
    if (isGlassMesh) {
      glassMeshes.push({ mesh, origMat: mesh.material });
    }

    // Track merged-wheel source meshes for triangle splitting
    const primaryMatName = (Array.isArray(mesh.material) ? mesh.material[0]?.name : mesh.material?.name) || '';
    if (spec.id === 'bus') {
      if (primaryMatName === 'BUS_goma') tireMeshes.push(mesh);
      else if (primaryMatName === 'BUS_llanta') rimMeshes.push(mesh);
    } else if (spec.id === 'van' || spec.id === 'semi') {
      if (primaryMatName === 'tyre') tireMeshes.push(mesh);
      else if (primaryMatName === 'rim') rimMeshes.push(mesh);
    } else if (spec.id === 'truck' && primaryMatName === 'mat1') {
      jeepMat1Meshes.push(mesh);
    }

    const shouldDeform =
      hasDeformableMat &&
      !/Wheel|Tire|Tyre|Rim|Disc|Brake|Caliper|Interior|Seat|Steering|Glass|Light|Signal|Lamp/i.test(n);

    if (shouldDeform && mesh.geometry.attributes.position) {
      const vertCount = mesh.geometry.attributes.position.count;
      if (vertCount > 0 && vertCount < 160000) {
        // Defer expensive geometry cloning & Float32Array allocation until the first impact actually touches this mesh!
        const meshToLocal = new THREE.Matrix4().multiplyMatrices(bodyAttachInv, mesh.matrixWorld);
        const localToMesh = new THREE.Matrix4().copy(meshToLocal).invert();
        const dirToMesh = new THREE.Matrix3().setFromMatrix4(localToMesh);

        deformMeshes.push({
          mesh,
          geo: mesh.geometry,
          basePos: null,
          deform: null,
          cloned: false,
          localToMesh,
          meshToLocal,
          dirToMesh,
        });
      }
    }
  });

  // Porsche carbon fiber mirror trim matching user's reference photo
  if (isPorsche && porscheCarbonMat) {
    instance.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && /Door_Painted_Trim_[LR]_Dynamic/i.test(obj.name)) {
        (obj as THREE.Mesh).material = porscheCarbonMat;
      }
    });
  }

  // Helper: place a built wheel into FL(0), FR(1), RL(2), RR(3) strictly by its true car-space (x, z)
  const wheels: Array<LoadedGlbWheel | null> = [null, null, null, null];
  const assignWheelByQuadrant = (w: LoadedGlbWheel | null) => {
    if (!w) return;
    const bi = (w.restX >= 0 ? 1 : 0) + (w.restZ >= 0 ? 2 : 0);
    w.isFront = bi < 2;
    wheels[bi] = w;
  };

  container.updateMatrixWorld(true);

  if (isPorsche) {
    // 1. Front wheels: compute pivot STRICTLY from Tire_FL/FR (Hub_FL/FR is offset 0.78m toward car centerline!),
    //    keep Brake_Static/Caliper_Paint static on steerPivot, and leave Hub_FL/FR untouched so wheels never swing off-axis.
    for (const node of porscheFrontWheelNodes) {
      const tireObjs: THREE.Object3D[] = [];
      const extraSpinObjs: THREE.Object3D[] = [];
      const staticObjs: THREE.Object3D[] = [];
      node.traverse((child) => {
        if (!(child as THREE.Mesh).isMesh) return;
        if (/Brake_Static|Caliper_Paint/i.test(child.name)) staticObjs.push(child);
        else if (/Hub_/i.test(child.name)) return; // Leave offset hub/upright static on body
        else if (/Tire_/i.test(child.name)) tireObjs.push(child);
        else extraSpinObjs.push(child);
      });
      const pivotSrc = tireObjs.length > 0 ? tireObjs : extraSpinObjs;
      const built = buildCarAlignedWheelFromObjects(pivotSrc, staticObjs, container, wheelsRoot, true, `GT3_${node.name}`);
      if (built) {
        if (tireObjs.length > 0) {
          for (const obj of extraSpinObjs) built.spinPivot.attach(obj);
        }
        assignWheelByQuadrant(built);
      }
    }

    // 2. Rear merged axle (Wheel_R): split left/right into 2 independent wheels with stationary yellow calipers!
    //    Exclude structure/bolts from pivot box so center comes strictly from rear tires/rims.
    if (rearAxleObj) {
      const rearSources: Array<{
        mesh: THREE.Mesh;
        isCaliper?: boolean;
        excludeFromPivot?: boolean;
        classify: (cx: number, cy: number, cz: number) => number;
      }> = [];
      (rearAxleObj as THREE.Object3D).traverse((child) => {
        if (!(child as THREE.Mesh).isMesh) return;
        const m = child as THREE.Mesh;
        const mName = Array.isArray(m.material) ? '' : m.material?.name || '';
        if (/Radiator|Structure_Lucid/i.test(mName)) return; // keep rear radiator & axle housing static on car
        rearSources.push({
          mesh: m,
          isCaliper: mName === 'Material_Caliper_Dynamic' || mName === 'Material_Wheels_Bolts_Static',
          excludeFromPivot: mName !== 'Material_Tire_Static' && mName !== 'Material_Rim_Primary',
          classify: (cx) => (cx < 0 ? 2 : 3),
        });
      });
      const rearSplit = extractQuadrantWheels(container, wheelsRoot, rearSources, disposables, 'GT3_R', [2, 3]);
      if (rearSplit[2]) wheels[2] = rearSplit[2];
      if (rearSplit[3]) wheels[3] = rearSplit[3];
    }
  } else if (spec.id === 'suv') {
    // Mercedes-AMG G 63: split stationary SM_Brake calipers from spinning tires/rims/hubs/discs
    for (const node of separateWheelNodes) {
      const spinObjs: THREE.Object3D[] = [];
      const staticObjs: THREE.Object3D[] = [];
      node.traverse((child) => {
        if (!(child as THREE.Mesh).isMesh) return;
        if (/SM_Brake/i.test(child.name)) staticObjs.push(child);
        else spinObjs.push(child);
      });
      assignWheelByQuadrant(
        buildCarAlignedWheelFromObjects(spinObjs, staticObjs, container, wheelsRoot, true, `G63_${node.name}`)
      );
    }
  } else if (spec.id === 'muscle') {
    // Ford Mustang GT: fix wheel geometry & materials before building spin pivots!
    // - `wheel*/metal` is a solid closed 3D cylinder (capPos=158, capNeg=158) that completely
    //   covers the real spokes/rim when rendered -> hide it!
    // - `wheel*/gloss` is the real 5-spoke rim & center cap (raw material is near-black [0.02])
    //   -> give it a crisp metallic alloy finish so spokes are clearly visible!
    // - `wheel0/2` (front) `matte` tires are slightly oval (0.740 x 0.702) and oversized in width
    //   (0.402m vs rear 0.289m) -> round them & narrow to match rear width flush with spokes.
    const mustangRimMat = new THREE.MeshStandardMaterial({
      color: 0x8e96a2,
      roughness: 0.22,
      metalness: 0.88,
      envMapIntensity: 1.45,
    });
    const mustangTireMat = new THREE.MeshStandardMaterial({
      color: 0x181a1f,
      roughness: 0.88,
      metalness: 0.05,
    });
    disposables.push(mustangRimMat, mustangTireMat);

    const mCenter = new THREE.Vector3();
    const tCenter = new THREE.Vector3();
    const tSize = new THREE.Vector3();

    for (const node of separateWheelNodes) {
      let matteMesh: THREE.Mesh | null = null;
      let glossMesh: THREE.Mesh | null = null;
      let metalMesh: THREE.Mesh | null = null;

      node.traverse((child) => {
        if (!(child as THREE.Mesh).isMesh) return;
        const m = child as THREE.Mesh;
        const matName = Array.isArray(m.material) ? m.material[0]?.name || '' : m.material?.name || '';
        const key = `${m.name} ${matName}`.toLowerCase();
        if (key.includes('matte')) matteMesh = m;
        else if (key.includes('gloss')) glossMesh = m;
        else if (key.includes('metal')) metalMesh = m;
      });
      if (!matteMesh && !glossMesh) continue;

      // Hide solid capped cylinder that blocks the wheel face
      if (metalMesh) {
        (metalMesh as THREE.Mesh).visible = false;
      }

      const isWideFront = node.name === 'wheel0' || node.name === 'wheel2';
      const isRightSide = node.name === 'wheel2' || node.name === 'wheel3';

      if (matteMesh) {
        const mm = matteMesh as THREE.Mesh;
        mm.material = mustangTireMat;
        mm.geometry.computeBoundingBox();
        if (mm.geometry.boundingBox) {
          mm.geometry.boundingBox.getCenter(tCenter);
          mm.geometry.boundingBox.getSize(tSize);

          const g = mm.geometry.clone();
          g.translate(-tCenter.x, -tCenter.y, -tCenter.z);
          const roundScaleX = tSize.x > tSize.y * 1.02 && tSize.y > 0.2 ? tSize.y / tSize.x : 1;
          // Narrow oversized front tires (0.402m) to match rear width (~0.295m)
          const widthScaleZ = isWideFront && tSize.z > 0.34 ? 0.295 / tSize.z : 1;
          if (roundScaleX !== 1 || widthScaleZ !== 1) {
            g.scale(roundScaleX, 1, widthScaleZ);
          }
          g.translate(tCenter.x, tCenter.y, tCenter.z);
          g.computeBoundingBox();
          mm.geometry = g;
          disposables.push(g);

          // Re-center spokes (`gloss`) on tire center, align Z flush with narrowed front sidewall,
          // and apply bright metallic alloy finish so spokes stand out crisply!
          if (glossMesh) {
            const gm = glossMesh as THREE.Mesh;
            gm.material = mustangRimMat;
            gm.geometry.computeBoundingBox();
            if (gm.geometry.boundingBox) {
              gm.geometry.boundingBox.getCenter(mCenter);
              const shiftZ = isWideFront && widthScaleZ !== 1 ? (isRightSide ? -0.042 : 0.042) : 0;
              const gg = gm.geometry.clone();
              gg.translate(tCenter.x - mCenter.x, tCenter.y - mCenter.y, shiftZ);
              gg.computeBoundingBox();
              gm.geometry = gg;
              disposables.push(gg);
            }
          }
        }
      }

      // Build spin pivot strictly from the true circular tire (`matte`) so zero wobble occurs
      const pivotSource: THREE.Object3D[] = matteMesh ? [matteMesh] : [glossMesh!];
      const built = buildCarAlignedWheelFromObjects(pivotSource, [], container, wheelsRoot, true, `muscle_${node.name}`);
      if (built) {
        if (glossMesh && matteMesh) built.spinPivot.attach(glossMesh);
        assignWheelByQuadrant(built);
      }
    }
  } else if (spec.id === 'hatch' || spec.id === 'sedan') {
    // Separate wheel nodes -> car-aligned pivots centered on true tire bounding box!
    // On Audi S4 B8.5 (`sedan`), keep brake calipers (`Caliper` / `Anthracite`) stationary on steerPivot.
    for (const node of separateWheelNodes) {
      const tireObjs: THREE.Object3D[] = [];
      const extraSpinObjs: THREE.Object3D[] = [];
      const staticObjs: THREE.Object3D[] = [];
      node.traverse((child) => {
        if (!(child as THREE.Mesh).isMesh) return;
        const m = child as THREE.Mesh;
        const matName = Array.isArray(m.material) ? m.material[0]?.name || '' : m.material?.name || '';
        if (spec.id === 'sedan' && /Caliper|^Anthracite$/i.test(matName)) {
          staticObjs.push(m);
        } else if (/Tyre|Low profile/i.test(matName)) {
          tireObjs.push(m);
        } else {
          extraSpinObjs.push(m);
        }
      });
      if (tireObjs.length === 0 && extraSpinObjs.length === 0) continue;
      const pivotSrc = tireObjs.length > 0 ? tireObjs : extraSpinObjs;
      const built = buildCarAlignedWheelFromObjects(pivotSrc, staticObjs, container, wheelsRoot, true, `${spec.id}_${node.name}`);
      if (built) {
        if (tireObjs.length > 0) {
          for (const obj of extraSpinObjs) built.spinPivot.attach(obj);
        }
        assignWheelByQuadrant(built);
      }
    }
  } else if (spec.id === 'rally') {
    // BMW M3 E30: straighten the baked -28.7° front wheel turn from Sketchfab first (including Logo_Plane caps)!
    for (const item of bmwWheelNodes) {
      if (item.isFront) {
        item.obj.quaternion.identity();
      }
    }
    container.updateMatrixWorld(true);

    // Group each wheel corner's (RIM + TIRE + Brake_disc + Logo_Plane) + stationary Brembo_Calipers by (x, z)
    const buckets: Array<{ tire: THREE.Object3D[]; spin: THREE.Object3D[]; stat: THREE.Object3D[] }> = [
      { tire: [], spin: [], stat: [] },
      { tire: [], spin: [], stat: [] },
      { tire: [], spin: [], stat: [] },
      { tire: [], spin: [], stat: [] },
    ];
    for (const item of bmwWheelNodes) {
      const box = new THREE.Box3().setFromObject(item.obj);
      if (box.isEmpty()) continue;
      const c = new THREE.Vector3();
      box.getCenter(c);
      const localC = container.worldToLocal(c.clone());
      const bi = (localC.x >= 0 ? 1 : 0) + (localC.z >= 0 ? 2 : 0);
      const isTire = /TIRE/i.test(item.obj.name);
      item.obj.traverse((child) => {
        if (!(child as THREE.Mesh).isMesh) return;
        if (item.isCaliper) buckets[bi].stat.push(child);
        else if (isTire) buckets[bi].tire.push(child);
        else buckets[bi].spin.push(child);
      });
    }
    for (let bi = 0; bi < 4; bi++) {
      const pivotSrc = buckets[bi].tire.length > 0 ? buckets[bi].tire : buckets[bi].spin;
      const built = buildCarAlignedWheelFromObjects(
        pivotSrc,
        buckets[bi].stat,
        container,
        wheelsRoot,
        bi < 2,
        `E30_W${bi}`
      );
      if (built && buckets[bi].tire.length > 0) {
        for (const obj of buckets[bi].spin) built.spinPivot.attach(obj);
      }
      wheels[bi] = built;
    }
  } else if (spec.id === 'bus' || spec.id === 'van' || spec.id === 'semi') {
    // London Bus, Sprinter Cargo Van, Heavy Cargo Truck: compute exact corner tire cylinders
    // in `container` space so ONLY true wheel-hub rim triangles spin (never front/rear bumpers,
    // fuel tanks, side steps, exhausts, or mirrors that share the `rim` material!).
    if (tireMeshes.length > 0) {
      const invContainer = new THREE.Matrix4().copy(container.matrixWorld).invert();
      const qBoxes = [new THREE.Box3(), new THREE.Box3(), new THREE.Box3(), new THREE.Box3()];
      const vTmp = new THREE.Vector3();
      for (const m of tireMeshes) {
        const pos = m.geometry.attributes.position as THREE.BufferAttribute | undefined;
        if (!pos) continue;
        const mat = new THREE.Matrix4().multiplyMatrices(invContainer, m.matrixWorld);
        for (let i = 0; i < pos.count; i++) {
          vTmp.fromBufferAttribute(pos, i).applyMatrix4(mat);
          const bi = (vTmp.x >= 0 ? 1 : 0) + (vTmp.z >= 0 ? 2 : 0);
          qBoxes[bi].expandByPoint(vTmp);
        }
      }
      const tireCyls = qBoxes.map((b) => {
        if (b.isEmpty()) return null;
        const c = new THREE.Vector3();
        const s = new THREE.Vector3();
        b.getCenter(c);
        b.getSize(s);
        const radius = Math.max(0.2, Math.max(s.y, s.z) * 0.5);
        return {
          cy: c.y,
          cz: c.z,
          radius,
          minAbsX: Math.max(0.25, Math.abs(c.x) - s.x * 0.58),
          maxAbsX: Math.abs(c.x) + s.x * 0.62,
        };
      });

      const sources: Array<{
        mesh: THREE.Mesh;
        excludeFromPivot?: boolean;
        classify: (cx: number, cy: number, cz: number) => number;
      }> = [];
      for (const m of tireMeshes) {
        sources.push({
          mesh: m,
          classify: (cx, _cy, cz) => (cx >= 0 ? 1 : 0) + (cz >= 0 ? 2 : 0),
        });
      }
      for (const m of rimMeshes) {
        sources.push({
          mesh: m,
          excludeFromPivot: true,
          classify: (cx, cy, cz) => {
            const bi = (cx >= 0 ? 1 : 0) + (cz >= 0 ? 2 : 0);
            const cyl = tireCyls[bi];
            if (!cyl) return -1;
            const ax = Math.abs(cx);
            if (ax < cyl.minAbsX || ax > cyl.maxAbsX) return -1;
            return Math.hypot(cy - cyl.cy, cz - cyl.cz) <= cyl.radius * 0.90 ? bi : -1;
          },
        });
      }
      const split = extractQuadrantWheels(container, wheelsRoot, sources, disposables, spec.id);
      for (let bi = 0; bi < 4; bi++) wheels[bi] = split[bi];
    }
  } else if (spec.id === 'truck' && jeepMat1Meshes.length > 0) {
    // Jeep Off-Road: detect outer corner tire cylinders inside mat1 and split only tire triangles!
    const cyls = detectCornerWheelCylinders(jeepMat1Meshes, container);
    if (cyls.some(Boolean)) {
      const sources = jeepMat1Meshes.map((mesh) => ({
        mesh,
        classify: (cx: number, cy: number, cz: number) => {
          const bi = (cx >= 0 ? 1 : 0) + (cz >= 0 ? 2 : 0);
          const c = cyls[bi];
          if (!c) return -1;
          if (Math.abs(cx) < c.minAbsX) return -1;
          const dr = Math.hypot(cy - c.cy, cz - c.cz);
          return dr <= c.radius * 1.12 ? bi : -1;
        },
      }));
      const split = extractQuadrantWheels(container, wheelsRoot, sources, disposables, 'Jeep');
      for (let bi = 0; bi < 4; bi++) wheels[bi] = split[bi];
    }
  }

  const makePart = (obj: THREE.Object3D | null): ArticulatedGlbPart | null =>
    obj ? { obj, restPos: obj.position.clone(), restRot: obj.rotation.clone() } : null;

  return {
    container,
    wheelsRoot,
    bodyAttach,
    deformMeshes,
    headlightMats,
    taillightMats,
    blinkerMats,
    glassMeshes,
    hoodPart: makePart(hoodObj),
    doorLPart: makePart(doorLObj),
    doorRPart: makePart(doorRObj),
    wingPart: makePart(wingObj),
    steeringWheel: steeringObj
      ? { obj: steeringObj, restRot: (steeringObj as THREE.Object3D).rotation.clone() }
      : null,
    wheels,
    paintMats,
    disposables,
  };
}
