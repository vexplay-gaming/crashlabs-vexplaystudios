import * as THREE from 'three';
import { ProceduralTextures } from './textures';

interface Particle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  size: number;
  grow: number;
  kind: 'spark' | 'smoke' | 'dust' | 'fire' | 'steam' | 'glass';
  color: THREE.Color;
}

interface DebrisBody {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  wx: number;
  wy: number;
  wz: number;
  life: number;
  radius: number;
  metallic: boolean;
}

export class CrashVfxSystem {
  public readonly group = new THREE.Group();
  private getGroundY: (x: number, z: number) => number;

  // Dynamic impact flash light (lights up crumpled steel & asphalt on collision!)
  private flashLight: THREE.PointLight;
  private flashIntensity = 0;

  // High-count sparks & embers (stretched along velocity, color gradient white-hot -> orange!)
  private sparkMax = 520;
  private sparkMesh: THREE.InstancedMesh;
  private sparks: Particle[] = [];

  // Glass shards
  private glassMax = 200;
  private glassMesh: THREE.InstancedMesh;
  private glasses: Particle[] = [];

  // Smoke / dust / steam / fire sprite pool
  private puffMax = 260;
  private puffSprites: Array<{ sprite: THREE.Sprite; p: Particle }> = [];

  // Persistent skid marks (ring buffer)
  private skidMax = 520;
  private skidMesh: THREE.InstancedMesh;
  private skidCursor = 0;

  // Tumbling detached debris bodies
  private debris: DebrisBody[] = [];

  // Reusable scratch objects (zero GC)
  private dummy = new THREE.Object3D();
  private tmpColor = new THREE.Color();
  private tmpQuat = new THREE.Quaternion();
  private tmpAxis = new THREE.Vector3(0, 1, 0);
  private tmpDir = new THREE.Vector3();
  private tmpFwd = new THREE.Vector3(0, 0, 1);
  private sparkHot = new THREE.Color(0xfff4c2);
  private sparkMid = new THREE.Color(0xffa429);
  private sparkCool = new THREE.Color(0xd9380f);

  private disposables: Array<{ dispose: () => void }> = [];

  constructor(textures: ProceduralTextures, getGroundY: (x: number, z: number) => number) {
    this.getGroundY = getGroundY;

    // 0. Impact Flash PointLight
    this.flashLight = new THREE.PointLight(0xffb85c, 0, 26, 1.6);
    this.flashLight.position.set(0, -100, 0);
    this.group.add(this.flashLight);

    // 1. Sparks InstancedMesh (per-instance color for white-hot -> ember glow!)
    const sparkGeo = new THREE.BoxGeometry(0.055, 0.055, 0.68);
    const sparkMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
    });
    this.sparkMesh = new THREE.InstancedMesh(sparkGeo, sparkMat, this.sparkMax);
    this.sparkMesh.frustumCulled = false;
    this.sparkMesh.instanceColor = new THREE.InstancedBufferAttribute(
      new Float32Array(this.sparkMax * 3),
      3
    );
    this.group.add(this.sparkMesh);
    this.disposables.push(sparkGeo, sparkMat);
    this.dummy.scale.set(0, 0, 0);
    this.dummy.updateMatrix();
    for (let i = 0; i < this.sparkMax; i++) {
      this.sparkMesh.setMatrixAt(i, this.dummy.matrix);
      this.sparkMesh.setColorAt(i, this.sparkHot);
      this.sparks.push({
        active: false, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0,
        life: 0, maxLife: 1, size: 1, grow: 0, kind: 'spark', color: new THREE.Color(0xffaa33),
      });
    }
    this.sparkMesh.instanceMatrix.needsUpdate = true;

    // 2. Glass shards InstancedMesh
    const glassGeo = new THREE.TetrahedronGeometry(0.095, 0);
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0xdff3ff,
      roughness: 0.06,
      metalness: 0.4,
      transparent: true,
      opacity: 0.88,
    });
    this.glassMesh = new THREE.InstancedMesh(glassGeo, glassMat, this.glassMax);
    this.glassMesh.frustumCulled = false;
    this.group.add(this.glassMesh);
    this.disposables.push(glassGeo, glassMat);
    for (let i = 0; i < this.glassMax; i++) {
      this.glassMesh.setMatrixAt(i, this.dummy.matrix);
      this.glasses.push({
        active: false, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0,
        life: 0, maxLife: 1, size: 1, grow: 0, kind: 'glass', color: new THREE.Color(0xe8f6ff),
      });
    }
    this.glassMesh.instanceMatrix.needsUpdate = true;

    // 3. Smoke / Dust / Steam / Fire Sprite Pool
    for (let i = 0; i < this.puffMax; i++) {
      const mat = new THREE.SpriteMaterial({
        map: textures.smokePuffMap,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      this.group.add(sprite);
      this.disposables.push(mat);
      this.puffSprites.push({
        sprite,
        p: {
          active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
          life: 0, maxLife: 1, size: 0.5, grow: 1, kind: 'smoke', color: new THREE.Color(0xffffff),
        },
      });
    }

    // 4. Tire Skid Marks Ring Buffer
    const skidGeo = new THREE.PlaneGeometry(0.32, 0.96);
    skidGeo.rotateX(-Math.PI / 2);
    const skidMat = new THREE.MeshBasicMaterial({
      color: 0x131518,
      transparent: true,
      opacity: 0.54,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    this.skidMesh = new THREE.InstancedMesh(skidGeo, skidMat, this.skidMax);
    this.skidMesh.frustumCulled = false;
    this.skidMesh.instanceColor = new THREE.InstancedBufferAttribute(
      new Float32Array(this.skidMax * 3),
      3
    );
    this.group.add(this.skidMesh);
    this.disposables.push(skidGeo, skidMat);
    for (let i = 0; i < this.skidMax; i++) {
      this.skidMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.skidMesh.instanceMatrix.needsUpdate = true;
  }

  public triggerFlash(x: number, y: number, z: number, intensity = 18) {
    this.flashLight.position.set(x, y + 0.4, z);
    this.flashIntensity = Math.max(this.flashIntensity, intensity);
    this.flashLight.intensity = this.flashIntensity;
  }

  public emitSparks(
    x: number,
    y: number,
    z: number,
    count: number,
    baseVx = 0,
    baseVy = 2.5,
    baseVz = 0,
    speed = 16
  ) {
    let spawned = 0;
    for (let i = 0; i < this.sparks.length && spawned < count; i++) {
      const p = this.sparks[i];
      if (!p.active) {
        p.active = true;
        p.x = x + (Math.random() - 0.5) * 0.35;
        p.y = y + (Math.random() - 0.5) * 0.25;
        p.z = z + (Math.random() - 0.5) * 0.35;
        // Fan out sparks dramatically in cone/burst
        const spread = speed * (0.45 + Math.random() * 0.9);
        const theta = Math.random() * Math.PI * 2;
        p.vx = baseVx + Math.cos(theta) * spread;
        p.vy = baseVy + (0.2 + Math.random() * 0.95) * speed * 0.58;
        p.vz = baseVz + Math.sin(theta) * spread;
        p.life = 0;
        p.maxLife = 0.32 + Math.random() * 0.65;
        p.size = 0.75 + Math.random() * 1.25;
        spawned++;
      }
    }
  }

  public emitGlass(x: number, y: number, z: number, count: number, baseVx = 0, baseVy = 3.5, baseVz = 0) {
    let spawned = 0;
    for (let i = 0; i < this.glasses.length && spawned < count; i++) {
      const p = this.glasses[i];
      if (!p.active) {
        p.active = true;
        p.x = x + (Math.random() - 0.5) * 0.7;
        p.y = y + (Math.random() - 0.5) * 0.3;
        p.z = z + (Math.random() - 0.5) * 0.7;
        p.vx = baseVx + (Math.random() - 0.5) * 12;
        p.vy = baseVy + Math.random() * 6.5;
        p.vz = baseVz + (Math.random() - 0.5) * 12;
        p.life = 0;
        p.maxLife = 1.6 + Math.random() * 1.8;
        p.size = 0.65 + Math.random() * 1.2;
        spawned++;
      }
    }
  }

  public emitPuff(
    kind: 'smoke' | 'dust' | 'fire' | 'steam',
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    size: number,
    grow: number,
    maxLife: number,
    colorHex: number
  ) {
    for (let i = 0; i < this.puffSprites.length; i++) {
      const entry = this.puffSprites[i];
      if (!entry.p.active) {
        entry.p.active = true;
        entry.p.kind = kind;
        entry.p.x = x;
        entry.p.y = y;
        entry.p.z = z;
        entry.p.vx = vx;
        entry.p.vy = vy;
        entry.p.vz = vz;
        entry.p.size = size;
        entry.p.grow = grow;
        entry.p.life = 0;
        entry.p.maxLife = maxLife;
        entry.p.color.setHex(colorHex);
        entry.sprite.material.color.copy(entry.p.color);
        entry.sprite.material.blending = kind === 'fire' ? THREE.AdditiveBlending : THREE.NormalBlending;
        entry.sprite.visible = true;
        return;
      }
    }
  }

  /** Dramatic impact fireball puff + debris dust burst on hard crashes */
  public emitCrashBlast(x: number, y: number, z: number, severity: number) {
    this.triggerFlash(x, y + 0.5, z, 12 + severity * 24);
    const s = Math.min(1.5, Math.max(0.3, severity));
    // Flash dust cloud
    for (let i = 0; i < 6; i++) {
      this.emitPuff(
        'dust',
        x + (Math.random() - 0.5) * 1.2,
        y + 0.1 + Math.random() * 0.6,
        z + (Math.random() - 0.5) * 1.2,
        (Math.random() - 0.5) * 6 * s,
        1.2 + Math.random() * 2.5,
        (Math.random() - 0.5) * 6 * s,
        0.95 * s,
        2.6 * s,
        1.2 + Math.random() * 0.5,
        0x8a8378
      );
    }
    if (severity > 0.65) {
      // Quick orange fireball bloom for massive high-speed impacts
      for (let i = 0; i < 5; i++) {
        this.emitPuff(
          'fire',
          x + (Math.random() - 0.5) * 0.7,
          y + 0.25 + Math.random() * 0.5,
          z + (Math.random() - 0.5) * 0.7,
          (Math.random() - 0.5) * 3.5,
          1.8 + Math.random() * 2.4,
          (Math.random() - 0.5) * 3.5,
          0.95 * s,
          1.45 * s,
          0.32 + Math.random() * 0.18,
          Math.random() < 0.4 ? 0xffe27a : 0xff6e19
        );
      }
    }
  }

  public addSkidMark(x: number, y: number, z: number, headingY: number, isWet: boolean, isGravel: boolean) {
    this.dummy.position.set(x, y + 0.032, z);
    this.dummy.rotation.set(0, headingY, 0);
    this.dummy.scale.set(isGravel ? 1.35 : 1.0, 1, 1.05);
    this.dummy.updateMatrix();
    this.skidMesh.setMatrixAt(this.skidCursor, this.dummy.matrix);
    if (isGravel) {
      this.tmpColor.setHex(0x6c5e4b);
    } else if (isWet) {
      this.tmpColor.setHex(0x0b0e12);
    } else {
      this.tmpColor.setHex(0x14161a);
    }
    this.skidMesh.setColorAt(this.skidCursor, this.tmpColor);
    this.skidCursor = (this.skidCursor + 1) % this.skidMax;
    this.skidMesh.instanceMatrix.needsUpdate = true;
    if (this.skidMesh.instanceColor) this.skidMesh.instanceColor.needsUpdate = true;
  }

  public spawnDetachedDebris(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    wx: number,
    wy: number,
    wz: number,
    quat: THREE.Quaternion,
    vx: number,
    vy: number,
    vz: number,
    radius = 0.35,
    metallic = true
  ) {
    if (this.debris.length > 42) {
      const oldest = this.debris.shift()!;
      this.group.remove(oldest.mesh);
      oldest.mesh.geometry.dispose();
    }
    const mesh = new THREE.Mesh(geometry.clone(), material);
    mesh.position.set(wx, wy, wz);
    mesh.quaternion.copy(quat);
    mesh.castShadow = true;
    this.group.add(mesh);
    this.debris.push({
      mesh,
      vx,
      vy,
      vz,
      wx: (Math.random() - 0.5) * 12,
      wy: (Math.random() - 0.5) * 12,
      wz: (Math.random() - 0.5) * 12,
      life: 20,
      radius,
      metallic,
    });
  }

  public spawnPaintScrapBurst(
    x: number,
    y: number,
    z: number,
    colorHex: number,
    count: number,
    vx: number,
    vy: number,
    vz: number
  ) {
    const mat = new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.35, metalness: 0.58 });
    this.disposables.push(mat);
    for (let i = 0; i < count; i++) {
      const geo = new THREE.BoxGeometry(0.14 + Math.random() * 0.24, 0.045, 0.14 + Math.random() * 0.26);
      this.spawnDetachedDebris(
        geo,
        mat,
        x + (Math.random() - 0.5) * 0.7,
        y + (Math.random() - 0.5) * 0.35,
        z + (Math.random() - 0.5) * 0.7,
        this.tmpQuat.setFromEuler(new THREE.Euler(Math.random(), Math.random(), Math.random())),
        vx + (Math.random() - 0.5) * 12,
        vy + 2.5 + Math.random() * 6.5,
        vz + (Math.random() - 0.5) * 12,
        0.12,
        true
      );
      geo.dispose();
    }
  }

  public clearDynamic() {
    for (const d of this.debris) {
      this.group.remove(d.mesh);
      d.mesh.geometry.dispose();
    }
    this.debris = [];
    this.dummy.scale.set(0, 0, 0);
    this.dummy.updateMatrix();
    for (let i = 0; i < this.skidMax; i++) {
      this.skidMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.skidMesh.instanceMatrix.needsUpdate = true;
    this.skidCursor = 0;
  }

  public update(dt: number) {
    // 0. Decay dynamic impact flash light
    if (this.flashIntensity > 0.05) {
      this.flashIntensity *= Math.exp(-14 * dt);
      this.flashLight.intensity = this.flashIntensity;
    } else if (this.flashIntensity > 0) {
      this.flashIntensity = 0;
      this.flashLight.intensity = 0;
    }

    // 1. Update glowing bouncing sparks
    for (let i = 0; i < this.sparks.length; i++) {
      const p = this.sparks[i];
      if (!p.active) {
        this.dummy.scale.set(0, 0, 0);
        this.dummy.updateMatrix();
        this.sparkMesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        this.dummy.scale.set(0, 0, 0);
        this.dummy.updateMatrix();
        this.sparkMesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }
      p.vy -= 19.5 * dt;
      // Slight air drag on sparks
      const drag = Math.exp(-0.9 * dt);
      p.vx *= drag;
      p.vz *= drag;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const gy = this.getGroundY(p.x, p.z) + 0.04;
      if (p.y < gy) {
        p.y = gy;
        p.vy = -p.vy * 0.48;
        p.vx *= 0.80;
        p.vz *= 0.80;
      }
      const t = p.life / p.maxLife;
      const alpha = 1 - t;
      const speedLen = Math.hypot(p.vx, p.vy, p.vz);
      this.dummy.position.set(p.x, p.y, p.z);
      if (speedLen > 0.2) {
        this.tmpDir.set(p.vx / speedLen, p.vy / speedLen, p.vz / speedLen);
        this.tmpQuat.setFromUnitVectors(this.tmpFwd, this.tmpDir);
        this.dummy.quaternion.copy(this.tmpQuat);
      }
      this.dummy.scale.set(
        p.size * alpha,
        p.size * alpha,
        Math.min(3.4, speedLen * 0.11) * p.size
      );
      this.dummy.updateMatrix();
      this.sparkMesh.setMatrixAt(i, this.dummy.matrix);

      // Cool from white-hot -> amber -> deep ember red
      if (t < 0.35) {
        this.tmpColor.copy(this.sparkHot).lerp(this.sparkMid, t / 0.35);
      } else {
        this.tmpColor.copy(this.sparkMid).lerp(this.sparkCool, (t - 0.35) / 0.65);
      }
      this.sparkMesh.setColorAt(i, this.tmpColor);
    }
    this.sparkMesh.instanceMatrix.needsUpdate = true;
    if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;

    // 2. Update glass shards
    for (let i = 0; i < this.glasses.length; i++) {
      const p = this.glasses[i];
      if (!p.active) {
        this.dummy.scale.set(0, 0, 0);
        this.dummy.updateMatrix();
        this.glassMesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        this.dummy.scale.set(0, 0, 0);
        this.dummy.updateMatrix();
        this.glassMesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }
      p.vy -= 17 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const gy = this.getGroundY(p.x, p.z) + 0.05;
      if (p.y < gy) {
        p.y = gy;
        p.vy = -p.vy * 0.38;
        p.vx *= 0.62;
        p.vz *= 0.62;
      }
      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(p.life * 8.5 + i, p.life * 6.5, i);
      const s = p.size * (p.life > p.maxLife - 0.3 ? (p.maxLife - p.life) / 0.3 : 1);
      this.dummy.scale.setScalar(s);
      this.dummy.updateMatrix();
      this.glassMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.glassMesh.instanceMatrix.needsUpdate = true;

    // 3. Update smoke / dust / steam / fire sprites
    for (let i = 0; i < this.puffSprites.length; i++) {
      const { sprite, p } = this.puffSprites[i];
      if (!p.active) continue;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        sprite.visible = false;
        continue;
      }
      const t = p.life / p.maxLife;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.kind === 'fire') {
        p.vy += 3.2 * dt;
        sprite.material.opacity = Math.sin(Math.min(1, t * 5) * Math.PI * 0.5) * (1 - t) * 0.92;
      } else if (p.kind === 'steam') {
        p.vx *= 1 - Math.min(1, dt * 1.6);
        p.vz *= 1 - Math.min(1, dt * 1.6);
        p.vy += 1.4 * dt;
        sprite.material.opacity = Math.sin(Math.min(1, t * 3.5) * Math.PI * 0.5) * (1 - t) * 0.48;
      } else {
        p.vx *= 1 - Math.min(1, dt * 1.2);
        p.vz *= 1 - Math.min(1, dt * 1.2);
        p.vy += 0.85 * dt;
        sprite.material.opacity =
          Math.sin(Math.min(1, t * 4) * Math.PI * 0.5) *
          (1 - t) *
          (p.kind === 'dust' ? 0.58 : 0.72);
      }
      const sz = p.size + p.grow * t;
      sprite.position.set(p.x, p.y, p.z);
      sprite.scale.set(sz, sz, 1);
    }

    // 4. Update detached tumbling debris (metallic scraps throw tiny sparks on bounce!)
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.life -= dt;
      if (d.life <= 0) {
        this.group.remove(d.mesh);
        d.mesh.geometry.dispose();
        this.debris.splice(i, 1);
        continue;
      }
      d.vy -= 18 * dt;
      d.mesh.position.x += d.vx * dt;
      d.mesh.position.y += d.vy * dt;
      d.mesh.position.z += d.vz * dt;
      this.tmpAxis.set(d.wx, d.wy, d.wz);
      const wLen = this.tmpAxis.length();
      if (wLen > 0.05) {
        this.tmpAxis.divideScalar(wLen);
        this.tmpQuat.setFromAxisAngle(this.tmpAxis, wLen * dt);
        d.mesh.quaternion.premultiply(this.tmpQuat);
      }
      const gy = this.getGroundY(d.mesh.position.x, d.mesh.position.z) + d.radius;
      if (d.mesh.position.y < gy) {
        d.mesh.position.y = gy;
        const speedHoriz = Math.hypot(d.vx, d.vz);
        if (d.metallic && speedHoriz > 4.5 && Math.random() < 0.45) {
          this.emitSparks(d.mesh.position.x, gy, d.mesh.position.z, 2, d.vx * 0.4, 1.5, d.vz * 0.4, 6);
        }
        if (Math.abs(d.vy) > 1.0) {
          d.vy = -d.vy * 0.36;
        } else {
          d.vy = 0;
        }
        d.vx *= 0.86;
        d.vz *= 0.86;
        d.wx *= 0.82;
        d.wy *= 0.82;
        d.wz *= 0.82;
      }
    }
  }

  public dispose() {
    this.clearDynamic();
    this.disposables.forEach((d) => d.dispose());
  }
}
