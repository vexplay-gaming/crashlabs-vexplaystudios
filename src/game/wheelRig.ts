import * as THREE from 'three';

/**
 * Car-aligned independent wheel assembly (lives in CarVisual.root space:
 * +X right, +Y up, -Z forward).
 * - steerPivot sits at the exact mathematical tire center (cx, cy, cz).
 *   Setting rotation.y steers cleanly; rotation.z bends camber; position.y moves suspension.
 * - spinPivot sits at (0, 0, 0) inside steerPivot.
 *   Setting rotation.x = -wheelSpin rolls forward on EVERY single vehicle with zero wobble!
 */
export interface CarAlignedWheel {
  steerPivot: THREE.Group;
  spinPivot: THREE.Group;
  restX: number;
  restY: number;
  restZ: number;
  isFront: boolean;
}

/**
 * Builds a car-aligned wheel pivot centered at the exact bounding-box center
 * of `spinObjects` in `container` space, attaching spinning objects to `spinPivot`
 * and stationary objects (calipers/hubs) to `steerPivot`.
 */
export function buildCarAlignedWheelFromObjects(
  spinObjects: THREE.Object3D[],
  staticObjects: THREE.Object3D[],
  container: THREE.Group,
  wheelsRoot: THREE.Group,
  isFront: boolean,
  name: string
): CarAlignedWheel | null {
  if (spinObjects.length === 0) return null;
  container.updateMatrixWorld(true);
  wheelsRoot.updateMatrixWorld(true);

  const worldBox = new THREE.Box3();
  for (const obj of spinObjects) {
    worldBox.expandByObject(obj);
  }
  if (worldBox.isEmpty()) return null;

  const worldCenter = new THREE.Vector3();
  worldBox.getCenter(worldCenter);
  const localCenter = wheelsRoot.worldToLocal(worldCenter.clone());

  const steerPivot = new THREE.Group();
  steerPivot.name = `${name}_Steer`;
  steerPivot.position.copy(localCenter);
  wheelsRoot.add(steerPivot);

  const spinPivot = new THREE.Group();
  spinPivot.name = `${name}_Spin`;
  steerPivot.add(spinPivot);

  steerPivot.updateMatrixWorld(true);
  spinPivot.updateMatrixWorld(true);

  for (const obj of staticObjects) {
    steerPivot.attach(obj);
  }
  for (const obj of spinObjects) {
    spinPivot.attach(obj);
  }

  return {
    steerPivot,
    spinPivot,
    restX: localCenter.x,
    restY: localCenter.y,
    restZ: localCenter.z,
    isFront,
  };
}

/**
 * Reads a mesh's triangles in `targetSpace` (e.g. `container`), classifies each triangle
 * via `classify(cx, cy, cz)`, rebuilds one compact BufferGeometry per bucket (preserving
 * position, normal, uv), and optionally replaces the source mesh's geometry with all
 * triangles that returned `-1` (so grilles/chassis/bumpers stay firmly on the body!).
 */
function partitionMeshTriangles(
  mesh: THREE.Mesh,
  targetSpace: THREE.Object3D,
  bucketCount: number,
  classify: (cx: number, cy: number, cz: number) => number,
  disposables: Array<{ dispose: () => void }>
): {
  bucketGeos: Array<THREE.BufferGeometry | null>;
  remainderCount: number;
} {
  targetSpace.updateMatrixWorld(true);
  const geo = mesh.geometry;
  const posAttr = geo.attributes.position as THREE.BufferAttribute | undefined;
  if (!posAttr) {
    return { bucketGeos: new Array(bucketCount).fill(null), remainderCount: 0 };
  }
  const normAttr = geo.attributes.normal as THREE.BufferAttribute | undefined;
  const uvAttr = geo.attributes.uv as THREE.BufferAttribute | undefined;
  const indexAttr = geo.index;

  const meshToTarget = new THREE.Matrix4().multiplyMatrices(
    new THREE.Matrix4().copy(targetSpace.matrixWorld).invert(),
    mesh.matrixWorld
  );
  const normalMat = new THREE.Matrix3().getNormalMatrix(meshToTarget);

  const invToMesh = new THREE.Matrix4().copy(meshToTarget).invert();
  const invNormMat = new THREE.Matrix3().getNormalMatrix(invToMesh);

  const triCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(posAttr.count / 3);
  const bucketPos: number[][] = Array.from({ length: bucketCount }, () => []);
  const bucketNorm: number[][] = Array.from({ length: bucketCount }, () => []);
  const bucketUv: number[][] = Array.from({ length: bucketCount }, () => []);

  const remPos: number[] = [];
  const remNorm: number[] = [];
  const remUv: number[] = [];

  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const nTmp = new THREE.Vector3();

  const getIdx = (tri: number, corner: number) =>
    indexAttr ? indexAttr.getX(tri * 3 + corner) : tri * 3 + corner;

  for (let t = 0; t < triCount; t++) {
    const i0 = getIdx(t, 0);
    const i1 = getIdx(t, 1);
    const i2 = getIdx(t, 2);

    v0.fromBufferAttribute(posAttr, i0).applyMatrix4(meshToTarget);
    v1.fromBufferAttribute(posAttr, i1).applyMatrix4(meshToTarget);
    v2.fromBufferAttribute(posAttr, i2).applyMatrix4(meshToTarget);

    const cx = (v0.x + v1.x + v2.x) / 3;
    const cy = (v0.y + v1.y + v2.y) / 3;
    const cz = (v0.z + v1.z + v2.z) / 3;
    const b = classify(cx, cy, cz);

    const corners = [i0, i1, i2];
    const verts = [v0, v1, v2];

    if (b >= 0 && b < bucketCount) {
      const bp = bucketPos[b];
      const bn = bucketNorm[b];
      const bu = bucketUv[b];
      for (let c = 0; c < 3; c++) {
        bp.push(verts[c].x, verts[c].y, verts[c].z);
        if (normAttr) {
          nTmp.fromBufferAttribute(normAttr, corners[c]).applyMatrix3(normalMat).normalize();
          bn.push(nTmp.x, nTmp.y, nTmp.z);
        }
        if (uvAttr) {
          bu.push(uvAttr.getX(corners[c]), uvAttr.getY(corners[c]));
        }
      }
    } else {
      for (let c = 0; c < 3; c++) {
        verts[c].applyMatrix4(invToMesh);
        remPos.push(verts[c].x, verts[c].y, verts[c].z);
        if (normAttr) {
          nTmp.fromBufferAttribute(normAttr, corners[c]).normalize();
          // Keep original mesh-local normal
          remNorm.push(nTmp.x, nTmp.y, nTmp.z);
        }
        if (uvAttr) {
          remUv.push(uvAttr.getX(corners[c]), uvAttr.getY(corners[c]));
        }
      }
    }
  }

  // Only replace source mesh if at least one triangle moved to a bucket
  const totalMoved = bucketPos.reduce((acc, arr) => acc + arr.length, 0);
  if (totalMoved === 0) {
    return { bucketGeos: new Array(bucketCount).fill(null), remainderCount: triCount };
  }

  const bucketGeos: Array<THREE.BufferGeometry | null> = bucketPos.map((bp, bi) => {
    if (bp.length === 0) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(bp, 3));
    if (normAttr && bucketNorm[bi].length === bp.length) {
      g.setAttribute('normal', new THREE.Float32BufferAttribute(bucketNorm[bi], 3));
    } else {
      g.computeVertexNormals();
    }
    if (uvAttr && bucketUv[bi].length === (bp.length / 3) * 2) {
      g.setAttribute('uv', new THREE.Float32BufferAttribute(bucketUv[bi], 2));
    }
    disposables.push(g);
    return g;
  });

  // Update original mesh with remaining non-wheel triangles (or hide if empty)
  const remainderCount = Math.floor(remPos.length / 9);
  if (remainderCount === 0) {
    mesh.visible = false;
  } else {
    void invNormMat;
    const remGeo = new THREE.BufferGeometry();
    remGeo.setAttribute('position', new THREE.Float32BufferAttribute(remPos, 3));
    if (normAttr && remNorm.length === remPos.length) {
      remGeo.setAttribute('normal', new THREE.Float32BufferAttribute(remNorm, 3));
    } else {
      remGeo.computeVertexNormals();
    }
    if (uvAttr && remUv.length === (remPos.length / 3) * 2) {
      remGeo.setAttribute('uv', new THREE.Float32BufferAttribute(remUv, 2));
    }
    mesh.geometry = remGeo;
    disposables.push(remGeo);
  }

  return { bucketGeos, remainderCount };
}

/**
 * Helper to create 4 (FL, FR, RL, RR) independent car-aligned wheels from merged
 * wheel meshes (used for London Bus, Cargo Van, Heavy Truck, Porsche rear axle, Jeep Off-Road).
 */
export function extractQuadrantWheels(
  container: THREE.Group,
  wheelsRoot: THREE.Group,
  sources: Array<{
    mesh: THREE.Mesh;
    isCaliper?: boolean;
    excludeFromPivot?: boolean;
    classify: (cx: number, cy: number, cz: number) => number;
  }>,
  disposables: Array<{ dispose: () => void }>,
  prefix: string,
  bucketIndices: number[] = [0, 1, 2, 3]
): Array<CarAlignedWheel | null> {
  const result: Array<CarAlignedWheel | null> = [null, null, null, null];
  const spinMeshesByBucket: THREE.Mesh[][] = [[], [], [], []];
  const staticMeshesByBucket: THREE.Mesh[][] = [[], [], [], []];

  // Collect exact spinning-part bounding box per bucket so hub center comes strictly from tires/rims
  const hubBoxes: THREE.Box3[] = [
    new THREE.Box3(),
    new THREE.Box3(),
    new THREE.Box3(),
    new THREE.Box3(),
  ];

  for (const src of sources) {
    const { bucketGeos } = partitionMeshTriangles(src.mesh, container, 4, src.classify, disposables);
    for (const bi of bucketIndices) {
      const g = bucketGeos[bi];
      if (!g) continue;
      g.computeBoundingBox();
      if (!src.isCaliper && !src.excludeFromPivot && g.boundingBox) {
        hubBoxes[bi].union(g.boundingBox);
      }
      const partMesh = new THREE.Mesh(g, src.mesh.material);
      partMesh.castShadow = true;
      partMesh.receiveShadow = true;
      if (src.isCaliper) {
        staticMeshesByBucket[bi].push(partMesh);
      } else {
        spinMeshesByBucket[bi].push(partMesh);
      }
    }
  }

  for (const bi of bucketIndices) {
    if (spinMeshesByBucket[bi].length === 0 || hubBoxes[bi].isEmpty()) continue;
    const center = new THREE.Vector3();
    hubBoxes[bi].getCenter(center);

    const steerPivot = new THREE.Group();
    steerPivot.name = `${prefix}_W${bi}_Steer`;
    steerPivot.position.copy(center);
    wheelsRoot.add(steerPivot);

    const spinPivot = new THREE.Group();
    spinPivot.name = `${prefix}_W${bi}_Spin`;
    steerPivot.add(spinPivot);

    for (const m of staticMeshesByBucket[bi]) {
      const g = m.geometry;
      g.translate(-center.x, -center.y, -center.z);
      steerPivot.add(m);
    }
    for (const m of spinMeshesByBucket[bi]) {
      const g = m.geometry;
      g.translate(-center.x, -center.y, -center.z);
      spinPivot.add(m);
    }

    result[bi] = {
      steerPivot,
      spinPivot,
      restX: center.x,
      restY: center.y,
      restZ: center.z,
      isFront: bi < 2,
    };
  }

  return result;
}

/**
 * Computes the bounding box of a set of meshes in `targetSpace`.
 */
export function computeBoundsInSpace(
  meshes: THREE.Mesh[],
  targetSpace: THREE.Object3D
): THREE.Box3 {
  targetSpace.updateMatrixWorld(true);
  const invTarget = new THREE.Matrix4().copy(targetSpace.matrixWorld).invert();
  const out = new THREE.Box3();
  const v = new THREE.Vector3();
  for (const mesh of meshes) {
    const pos = mesh.geometry.attributes.position as THREE.BufferAttribute | undefined;
    if (!pos) continue;
    const mat = new THREE.Matrix4().multiplyMatrices(invTarget, mesh.matrixWorld);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mat);
      out.expandByPoint(v);
    }
  }
  return out;
}

/**
 * Finds the 4 outer wheel corner cylinders from a combined chassis/tire mesh
 * (used for Jeep Off-Road where tires share `mat1` with frame/bumpers).
 */
export function detectCornerWheelCylinders(
  meshes: THREE.Mesh[],
  targetSpace: THREE.Object3D
): Array<{ cx: number; cy: number; cz: number; radius: number; minAbsX: number } | null> {
  const fullBox = computeBoundsInSpace(meshes, targetSpace);
  if (fullBox.isEmpty()) return [null, null, null, null];

  const size = new THREE.Vector3();
  fullBox.getSize(size);
  const maxAbsX = Math.max(Math.abs(fullBox.min.x), Math.abs(fullBox.max.x));
  const lowYCut = fullBox.min.y + size.y * 0.42;
  const outerXCut = maxAbsX * 0.56;

  targetSpace.updateMatrixWorld(true);
  const invTarget = new THREE.Matrix4().copy(targetSpace.matrixWorld).invert();
  const v = new THREE.Vector3();

  const qBoxes = [new THREE.Box3(), new THREE.Box3(), new THREE.Box3(), new THREE.Box3()];
  for (const mesh of meshes) {
    const pos = mesh.geometry.attributes.position as THREE.BufferAttribute | undefined;
    if (!pos) continue;
    const mat = new THREE.Matrix4().multiplyMatrices(invTarget, mesh.matrixWorld);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mat);
      if (v.y > lowYCut || Math.abs(v.x) < outerXCut) continue;
      const bi = (v.x >= 0 ? 1 : 0) + (v.z >= 0 ? 2 : 0);
      qBoxes[bi].expandByPoint(v);
    }
  }

  return qBoxes.map((b) => {
    if (b.isEmpty()) return null;
    const c = new THREE.Vector3();
    const s = new THREE.Vector3();
    b.getCenter(c);
    b.getSize(s);
    const radius = Math.max(0.2, Math.min(s.z, Math.max(s.y, 0.35)) * 0.52);
    // Keep inner cutoff right inside tire inner sidewall so chassis axles stay put
    const minAbsX = Math.max(outerXCut * 0.96, Math.abs(c.x) - s.x * 0.54);
    return { cx: c.x, cy: fullBox.min.y + radius, cz: c.z, radius, minAbsX };
  });
}
