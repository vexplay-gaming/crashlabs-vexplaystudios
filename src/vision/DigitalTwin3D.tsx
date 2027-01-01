import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import {
  CLASS_DIMENSIONS,
  LaneEstimate,
  ShadowPlanOutput,
  TrackedObject,
  TwinCameraPreset,
} from './types';

interface DigitalTwin3DProps {
  tracksRef: { current: TrackedObject[] };
  lanesRef: { current: LaneEstimate };
  planRef: { current: ShadowPlanOutput | null };
  cameraPreset: TwinCameraPreset;
  roadCondition?: string;
}

const MAX_ACTORS = 20;
const MAX_CANDIDATES = 7;
const CAND_POINTS = 15;
const TRAIL_POINTS = 7;

export function DigitalTwin3D({
  tracksRef,
  lanesRef,
  planRef,
  cameraPreset,
  roadCondition = 'dry',
}: DigitalTwin3DProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const presetRef = useRef<TwinCameraPreset>(cameraPreset);
  const roadCondRef = useRef<string>(roadCondition);

  useEffect(() => {
    presetRef.current = cameraPreset;
  }, [cameraPreset]);

  useEffect(() => {
    roadCondRef.current = roadCondition;
  }, [roadCondition]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0f17);
    scene.fog = new THREE.FogExp2(0x0b0f17, 0.012);

    const camera = new THREE.PerspectiveCamera(52, Math.max(1, el.clientWidth) / Math.max(1, el.clientHeight), 0.2, 200);
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(Math.max(1, el.clientWidth), Math.max(1, el.clientHeight));
    el.appendChild(renderer.domElement);

    // Lighting
    scene.add(new THREE.HemisphereLight(0x94a3b8, 0x0f172a, 0.95));
    const dirLight = new THREE.DirectionalLight(0xe0e7ff, 1.35);
    dirLight.position.set(14, 28, 12);
    scene.add(dirLight);

    // Ground grid
    const grid = new THREE.GridHelper(160, 40, 0x1e293b, 0x131b2b);
    grid.position.set(0, -0.04, -30);
    scene.add(grid);

    // Curving road surface + lane markings (updated dynamically to follow video lane curvature)
    const roadSegs = 22;
    const roadW = 14;
    const roadVerts = new Float32Array((roadSegs + 1) * 2 * 3);
    const roadIdx: number[] = [];
    for (let i = 0; i < roadSegs; i++) {
      const a = i * 2;
      roadIdx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const roadGeo = new THREE.BufferGeometry();
    roadGeo.setAttribute('position', new THREE.BufferAttribute(roadVerts, 3));
    roadGeo.setIndex(roadIdx);
    const roadMat = new THREE.MeshStandardMaterial({
      color: 0x161b26,
      roughness: 0.92,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });
    scene.add(new THREE.Mesh(roadGeo, roadMat));

    const makeLaneLine = (color: number, opacity: number) => {
      const arr = new Float32Array((roadSegs + 1) * 3);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
      const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity });
      const line = new THREE.Line(geo, mat);
      scene.add(line);
      return { line, arr, geo, mat };
    };
    const leftEdgeLine = makeLaneLine(0x64748b, 0.55);
    const rightEdgeLine = makeLaneLine(0x64748b, 0.55);
    const leftLaneLine = makeLaneLine(0xe2e8f0, 0.72);
    const rightLaneLine = makeLaneLine(0xe2e8f0, 0.72);

    // Ego vehicle (sleek low-poly dark metallic sedan)
    const egoGroup = new THREE.Group();
    const bodyGeo = new THREE.BoxGeometry(1.9, 0.78, 4.4);
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.32, metalness: 0.55 });
    const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
    bodyMesh.position.y = 0.62;
    egoGroup.add(bodyMesh);
    const cabinGeo = new THREE.BoxGeometry(1.62, 0.58, 2.25);
    const cabinMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.15, metalness: 0.85 });
    const cabinMesh = new THREE.Mesh(cabinGeo, cabinMat);
    cabinMesh.position.set(0, 1.24, 0.18);
    egoGroup.add(cabinMesh);
    const lightBarGeo = new THREE.BoxGeometry(1.5, 0.08, 0.08);
    const lightBarMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
    const lightBar = new THREE.Mesh(lightBarGeo, lightBarMat);
    lightBar.position.set(0, 0.74, -2.21);
    egoGroup.add(lightBar);
    scene.add(egoGroup);

    // Virtual stop bar
    const stopBarGeo = new THREE.PlaneGeometry(6.8, 0.55);
    const stopBarMat = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
    });
    const stopBar = new THREE.Mesh(stopBarGeo, stopBarMat);
    stopBar.rotation.x = -Math.PI / 2;
    stopBar.visible = false;
    scene.add(stopBar);

    // Pooled 3D actors + wireframe threat boxes + predicted motion trail vectors
    const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
    const unitEdgesGeo = new THREE.EdgesGeometry(unitBoxGeo);
    const actorPool: Array<{
      group: THREE.Group;
      mesh: THREE.Mesh;
      mat: THREE.MeshStandardMaterial;
      wire: THREE.LineSegments;
      wireMat: THREE.LineBasicMaterial;
      trail: THREE.Line;
      trailArr: Float32Array;
      trailGeo: THREE.BufferGeometry;
      trailMat: THREE.LineBasicMaterial;
    }> = [];
    for (let i = 0; i < MAX_ACTORS; i++) {
      const group = new THREE.Group();
      group.visible = false;
      const mat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.45, metalness: 0.35, transparent: true, opacity: 0.88 });
      const mesh = new THREE.Mesh(unitBoxGeo, mat);
      const wireMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.9 });
      const wire = new THREE.LineSegments(unitEdgesGeo, wireMat);
      group.add(mesh);
      group.add(wire);
      scene.add(group);

      const trailArr = new Float32Array(TRAIL_POINTS * 3);
      const trailGeo = new THREE.BufferGeometry();
      trailGeo.setAttribute('position', new THREE.BufferAttribute(trailArr, 3));
      const trailMat = new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.75 });
      const trail = new THREE.Line(trailGeo, trailMat);
      trail.visible = false;
      scene.add(trail);

      actorPool.push({ group, mesh, mat, wire, wireMat, trail, trailArr, trailGeo, trailMat });
    }

    // FSD 5.0 Quintic Candidate Ghost Lines
    const candPool: Array<{ line: THREE.Line; arr: Float32Array; geo: THREE.BufferGeometry; mat: THREE.LineBasicMaterial }> = [];
    for (let i = 0; i < MAX_CANDIDATES; i++) {
      const arr = new Float32Array(CAND_POINTS * 3);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
      const mat = new THREE.LineBasicMaterial({ color: 0x818cf8, transparent: true, opacity: 0.25 });
      const line = new THREE.Line(geo, mat);
      line.visible = false;
      scene.add(line);
      candPool.push({ line, arr, geo, mat });
    }

    // FSD 5.0 Glowing Selected Quintic Ribbon + Cyan Spine
    const ribbonVerts = new Float32Array(CAND_POINTS * 2 * 3);
    const ribbonIdx: number[] = [];
    for (let i = 0; i < CAND_POINTS - 1; i++) {
      const a = i * 2;
      ribbonIdx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const ribbonGeo = new THREE.BufferGeometry();
    ribbonGeo.setAttribute('position', new THREE.BufferAttribute(ribbonVerts, 3));
    ribbonGeo.setIndex(ribbonIdx);
    const ribbonMat = new THREE.MeshBasicMaterial({
      color: 0x6366f1,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ribbonMesh = new THREE.Mesh(ribbonGeo, ribbonMat);
    scene.add(ribbonMesh);

    const spineArr = new Float32Array(CAND_POINTS * 3);
    const spineGeo = new THREE.BufferGeometry();
    spineGeo.setAttribute('position', new THREE.BufferAttribute(spineArr, 3));
    const spineMat = new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.95 });
    const spineLine = new THREE.Line(spineGeo, spineMat);
    scene.add(spineLine);

    // Interactive orbit drag state
    let orbitYaw = 0;
    let orbitPitch = 0;
    let isDragging = false;
    let lastX = 0;
    let lastY = 0;
    const onDown = (e: PointerEvent) => {
      isDragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
    };
    const onMove = (e: PointerEvent) => {
      if (!isDragging) return;
      orbitYaw -= (e.clientX - lastX) * 0.008;
      orbitPitch = Math.max(-0.35, Math.min(0.6, orbitPitch + (e.clientY - lastY) * 0.006));
      lastX = e.clientX;
      lastY = e.clientY;
    };
    const onUp = () => {
      isDragging = false;
    };
    renderer.domElement.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);

    const ro = new ResizeObserver(() => {
      const w = Math.max(1, el.clientWidth);
      const h = Math.max(1, el.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(el);

    let rafId = 0;
    const animate = () => {
      rafId = requestAnimationFrame(animate);
      const tracks = tracksRef.current;
      const lanes = lanesRef.current;
      const plan = planRef.current;

      // Update road curvature geometry
      const curv = lanes.curvature;
      const laneW = 3.5;
      for (let i = 0; i <= roadSegs; i++) {
        const zFwd = (i / roadSegs) * 76 - 6;
        const zWorld = -zFwd;
        const cx = 0.5 * curv * Math.max(0, zFwd) * Math.max(0, zFwd) + lanes.laneOffsetM * 0.15;
        const vi = i * 6;
        roadVerts[vi] = cx - roadW * 0.5;
        roadVerts[vi + 1] = 0;
        roadVerts[vi + 2] = zWorld;
        roadVerts[vi + 3] = cx + roadW * 0.5;
        roadVerts[vi + 4] = 0;
        roadVerts[vi + 5] = zWorld;

        const li = i * 3;
        leftEdgeLine.arr[li] = cx - roadW * 0.5;
        leftEdgeLine.arr[li + 1] = 0.03;
        leftEdgeLine.arr[li + 2] = zWorld;
        rightEdgeLine.arr[li] = cx + roadW * 0.5;
        rightEdgeLine.arr[li + 1] = 0.03;
        rightEdgeLine.arr[li + 2] = zWorld;
        leftLaneLine.arr[li] = cx - laneW * 0.5;
        leftLaneLine.arr[li + 1] = 0.04;
        leftLaneLine.arr[li + 2] = zWorld;
        rightLaneLine.arr[li] = cx + laneW * 0.5;
        rightLaneLine.arr[li + 1] = 0.04;
        rightLaneLine.arr[li + 2] = zWorld;
      }
      roadGeo.attributes.position.needsUpdate = true;
      leftEdgeLine.geo.attributes.position.needsUpdate = true;
      rightEdgeLine.geo.attributes.position.needsUpdate = true;
      leftLaneLine.geo.attributes.position.needsUpdate = true;
      rightLaneLine.geo.attributes.position.needsUpdate = true;

      roadMat.color.setHex(roadCondRef.current === 'wet' ? 0x101828 : roadCondRef.current === 'snow_ice' ? 0x334155 : 0x161b26);

      // Update tracked 3D actors & trails
      for (let i = 0; i < MAX_ACTORS; i++) {
        const slot = actorPool[i];
        const tr = tracks[i];
        if (!tr || tr.label === 'traffic_light') {
          slot.group.visible = false;
          slot.trail.visible = false;
          continue;
        }
        const dims = CLASS_DIMENSIONS[tr.label];
        slot.group.visible = true;
        slot.group.position.set(tr.xM, dims.h * 0.5, -tr.zM);
        slot.mesh.scale.set(dims.w, dims.h, dims.l);
        slot.wire.scale.set(dims.w + 0.14, dims.h + 0.12, dims.l + 0.16);

        const col =
          tr.threatLevel === 'high' || tr.brakeLights
            ? 0xef4444
            : tr.cutInRisk || tr.threatLevel === 'medium'
              ? 0xf59e0b
              : dims.hex;
        slot.mat.color.setHex(col);
        slot.wireMat.color.setHex(col);

        if (tr.predicted.length > 0 && tr.label !== 'stop_sign' && tr.label !== 'cone') {
          slot.trail.visible = true;
          slot.trailArr[0] = tr.xM;
          slot.trailArr[1] = 0.25;
          slot.trailArr[2] = -tr.zM;
          for (let k = 0; k < TRAIL_POINTS - 1; k++) {
            const p = tr.predicted[Math.min(k, tr.predicted.length - 1)];
            const idx = (k + 1) * 3;
            slot.trailArr[idx] = p.xM;
            slot.trailArr[idx + 1] = 0.25;
            slot.trailArr[idx + 2] = -p.zM;
          }
          slot.trailGeo.attributes.position.needsUpdate = true;
          slot.trailMat.color.setHex(tr.cutInRisk ? 0xf59e0b : 0x22d3ee);
        } else {
          slot.trail.visible = false;
        }
      }

      // Update FSD 5.0 candidates & glowing chosen quintic ribbon
      if (plan && plan.candidates.length > 0) {
        stopBar.visible = plan.stopBarDistM !== null;
        if (plan.stopBarDistM !== null) {
          const z = plan.stopBarDistM;
          stopBar.position.set(0.5 * curv * z * z, 0.06, -z);
          stopBarMat.color.setHex(plan.signalPhase === 'amber' ? 0xf59e0b : 0xef4444);
        }

        for (let ci = 0; ci < MAX_CANDIDATES; ci++) {
          const cand = plan.candidates[ci];
          const pool = candPool[ci];
          if (!cand) {
            pool.line.visible = false;
            continue;
          }
          pool.line.visible = !cand.selected;
          pool.mat.color.setHex(cand.blocked ? 0xef4444 : 0x818cf8);
          pool.mat.opacity = cand.blocked ? 0.24 : 0.3;

          const count = Math.min(CAND_POINTS, cand.points.length);
          for (let s = 0; s < count; s++) {
            const p = cand.points[s];
            const li = s * 3;
            pool.arr[li] = p.xM;
            pool.arr[li + 1] = 0.14;
            pool.arr[li + 2] = -p.zM;
          }
          pool.geo.setDrawRange(0, count);
          pool.geo.attributes.position.needsUpdate = true;

          if (cand.selected) {
            for (let s = 0; s < count; s++) {
              const p = cand.points[s];
              const halfW = (1 - s / Math.max(1, count - 1) * 0.45) * 0.92;
              const vi = s * 6;
              ribbonVerts[vi] = p.xM - halfW;
              ribbonVerts[vi + 1] = 0.09;
              ribbonVerts[vi + 2] = -p.zM;
              ribbonVerts[vi + 3] = p.xM + halfW;
              ribbonVerts[vi + 4] = 0.09;
              ribbonVerts[vi + 5] = -p.zM;

              const li = s * 3;
              spineArr[li] = p.xM;
              spineArr[li + 1] = 0.16;
              spineArr[li + 2] = -p.zM;
            }
            ribbonGeo.attributes.position.needsUpdate = true;
            spineGeo.attributes.position.needsUpdate = true;
            ribbonMat.color.setHex(plan.plannerMode === 'quintic-stop' ? 0xef4444 : plan.cutInRisk ? 0xf59e0b : 0x6366f1);
            spineMat.color.setHex(plan.plannerMode === 'quintic-stop' ? 0xfca5a5 : plan.cutInRisk ? 0xfde68a : 0x22d3ee);
          }
        }
      } else {
        stopBar.visible = false;
      }

      // Camera preset positioning with user drag offset
      const p = presetRef.current;
      let targetPos = new THREE.Vector3(0, 6.2, 11.5);
      let lookTarget = new THREE.Vector3(0, 0.8, -18);
      if (p === 'elevated') {
        targetPos.set(0, 14.5, 16);
        lookTarget.set(0, 0.2, -22);
      } else if (p === 'top') {
        targetPos.set(0, 42, 4);
        lookTarget.set(0, 0, -20);
      } else if (p === 'side') {
        targetPos.set(18, 6.5, -10);
        lookTarget.set(0, 1, -18);
      }
      if (Math.abs(orbitYaw) > 0.001 || Math.abs(orbitPitch) > 0.001) {
        const rel = targetPos.clone().sub(lookTarget);
        const radius = rel.length();
        const yaw = Math.atan2(rel.x, rel.z) + orbitYaw;
        const pitch = Math.max(0.08, Math.min(1.42, Math.asin(Math.max(-1, Math.min(1, rel.y / radius))) + orbitPitch));
        targetPos.set(
          lookTarget.x + Math.sin(yaw) * Math.cos(pitch) * radius,
          lookTarget.y + Math.sin(pitch) * radius,
          lookTarget.z + Math.cos(yaw) * Math.cos(pitch) * radius
        );
      }
      camera.position.lerp(targetPos, 0.14);
      camera.lookAt(lookTarget);

      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      roadGeo.dispose();
      roadMat.dispose();
      leftEdgeLine.geo.dispose();
      leftEdgeLine.mat.dispose();
      rightEdgeLine.geo.dispose();
      rightEdgeLine.mat.dispose();
      leftLaneLine.geo.dispose();
      leftLaneLine.mat.dispose();
      rightLaneLine.geo.dispose();
      rightLaneLine.mat.dispose();
      bodyGeo.dispose();
      bodyMat.dispose();
      cabinGeo.dispose();
      cabinMat.dispose();
      lightBarGeo.dispose();
      lightBarMat.dispose();
      stopBarGeo.dispose();
      stopBarMat.dispose();
      unitBoxGeo.dispose();
      unitEdgesGeo.dispose();
      for (const a of actorPool) {
        a.mat.dispose();
        a.wireMat.dispose();
        a.trailGeo.dispose();
        a.trailMat.dispose();
      }
      for (const c of candPool) {
        c.geo.dispose();
        c.mat.dispose();
      }
      ribbonGeo.dispose();
      ribbonMat.dispose();
      spineGeo.dispose();
      spineMat.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === el) el.removeChild(renderer.domElement);
    };
  }, [tracksRef, lanesRef, planRef]);

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full cursor-grab active:cursor-grabbing overflow-hidden bg-[#0b0f17]"
      title="Drag to orbit the 3D digital twin"
    />
  );
}
