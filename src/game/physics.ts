import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { CrashAudioEngine } from './audio';
import { CarVisual, createCarVisual } from './carMesh';
import { createProceduralTextures, ProceduralTextures } from './textures';
import {
  CameraMode,
  ControlInput,
  DamageZones,
  HudSnapshot,
  MapId,
  StaticBoxCollider,
  SurfaceType,
  TimeOfDay,
  TrafficMode,
  VEHICLE_ORDER,
  VEHICLE_SPECS,
  VehicleSpec,
  VehicleType,
} from './types';
import { CrashVfxSystem } from './vfx';
import { buildProvingGround, querySurfaceInfo, setActiveWorldMap, WorldData, WORLD_BOUND } from './world';

const GRAVITY = 9.81;

interface GamepadRumbleActuator {
  playEffect?: (
    type: string,
    params: {
      startDelay?: number;
      duration: number;
      weakMagnitude?: number;
      strongMagnitude?: number;
    }
  ) => Promise<string> | string;
  pulse?: (value: number, duration: number) => Promise<boolean> | boolean;
}

type GamepadExtended = Gamepad & {
  vibrationActuator?: GamepadRumbleActuator | null;
  hapticActuators?: GamepadRumbleActuator[];
};

const SURFACE_PACEJKA: Record<
  SurfaceType,
  { B: number; C: number; E: number; muScale: number }
> = {
  tarmac: { B: 11.2, C: 1.55, E: 0.45, muScale: 1.06 },
  steel: { B: 10.2, C: 1.48, E: 0.35, muScale: 0.94 },
  wet: { B: 6.2, C: 1.32, E: 0.05, muScale: 0.58 },
  gravel: { B: 4.8, C: 1.25, E: -0.20, muScale: 0.62 },
  ice: { B: 2.8, C: 1.15, E: -0.45, muScale: 0.25 },
  sand: { B: 4.2, C: 1.20, E: -0.25, muScale: 0.56 },
};

function pacejkaLat(slipRad: number, B: number, C: number, E: number): number {
  const bx = B * slipRad;
  return Math.sin(C * Math.atan(bx - E * (bx - Math.atan(bx))));
}

const TIME_SCALES = [1, 0.5, 0.25, 0.1];

interface VehicleBody {
  id: string;
  isPlayer: boolean;
  spec: VehicleSpec;
  visual: CarVisual;
  drivetrain: 'RWD' | 'AWD' | 'FWD';
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  yawRate: number;
  pitch: number;
  pitchVel: number;
  roll: number;
  rollVel: number;
  steerAngle: number;
  wheelSpin: number;
  wheelComp: [number, number, number, number];
  wheelLoads: [number, number, number, number];
  wheelSlips: [number, number, number, number];
  wheelGroundY: [number, number, number, number];
  wheelToeBend: [number, number, number, number];
  wheelCamberBend: [number, number, number, number];
  grounded: boolean;
  airTime: number;
  flipped: boolean;
  onFire: boolean;
  engineStalled: boolean;
  fireTimer: number;
  surface: SurfaceType;
  longAccelFilt: number;
  latAccelFilt: number;
  longG: number;
  latG: number;
  driftAngleDeg: number;
  rpmRatio: number;
  gearIdx: number; // 0=N, 1..6 forward, -1=R
  gear: string;
  prevThrottle: number;
  damage: DamageZones;
  trafficWaypoint: number;
}

interface DynamicProp {
  mesh: THREE.Mesh;
  kind: 'barrel' | 'cone' | 'crate';
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  wx: number;
  wy: number;
  wz: number;
  radius: number;
  halfH: number;
  mass: number;
}

function detectSoftwareGl(): boolean {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (!ext) return false;
    const info = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
    return /swiftshader|llvmpipe|software/i.test(info);
  } catch {
    return false;
  }
}

export class CrashLabEngine {
  private container: HTMLElement;
  private onHudUpdate: (hud: HudSnapshot) => void;
  private isSoftwareGl: boolean;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private fillLight: THREE.DirectionalLight;

  private textures: ProceduralTextures;
  private world: WorldData;
  private vfx: CrashVfxSystem;
  private audio: CrashAudioEngine;

  private playerVehicle!: VehicleBody;
  private trafficVehicles: VehicleBody[] = [];
  private vehicles: VehicleBody[] = [];
  private props: DynamicProp[] = [];
  private propDisposables: Array<{ dispose: () => void }> = [];

  private input: ControlInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  private keys = new Set<string>();
  private cameraMode: CameraMode = 'chase';
  private trafficMode: TrafficMode = 'parked';
  private mapId: MapId = 'desert';
  private timeOfDay: TimeOfDay = 'day';
  private tcEnabled = true;
  private absEnabled = true;
  private manualGearbox = false;
  private timeScale = 1.0;
  private showBeams = false;
  private hazardsOn = false;
  private hazardTimer = 0;
  private hornActive = false;
  private hitStopTimer = 0;
  private currentVehicleType: VehicleType = 'coupe';
  private customPaintColor: number | null = null;

  private orbitYaw = 0.65;
  private orbitPitch = 0.30;
  private orbitDist = 10.2;
  private isDraggingOrbit = false;
  private lastPointerX = 0;
  private lastPointerY = 0;

  private camPos = new THREE.Vector3(0, 4.2, 52);
  private camLook = new THREE.Vector3(0, 1.2, 40);
  private camShake = 0;
  private camFov = 62;
  private impactCamTimer = 0;
  private impactCamPoint = new THREE.Vector3();

  private impacts = 0;
  private peakG = 0;
  private bestG = 0;
  private lastImpactG = 0;
  private lastImpactSpeedKmh = 0;
  private lastImpactZone = 'FRONT';
  private lastImpactAt = 0;
  private scrapeIntensity = 0;
  private lastTurboAt = 0;

  private crashTestActive = false;
  private crashTestTimer = 0;

  private gamepadConnected = false;
  private gamepadName = '';
  private gamepadInput: ControlInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  private prevGpButtons: boolean[] = [];
  private lastScrapeRumbleAt = 0;
  private lastSurfaceRumbleAt = 0;

  private frameId = 0;
  private lastTime = 0;
  private accumulator = 0;
  private hudTimer = 0;
  private disposed = false;
  private contextLost = false;
  private resizeObserver: ResizeObserver;

  private _v1 = new THREE.Vector3();
  private _v2 = new THREE.Vector3();
  private _v3 = new THREE.Vector3();
  private _v4 = new THREE.Vector3();
  private _q1 = new THREE.Quaternion();
  private _axis = new THREE.Vector3(0, 1, 0);

  constructor(container: HTMLElement, onHudUpdate: (hud: HudSnapshot) => void) {
    this.container = container;
    this.onHudUpdate = onHudUpdate;
    this.isSoftwareGl = detectSoftwareGl();

    try {
      const saved = Number(localStorage.getItem('crashlab_best_g') || '0');
      if (Number.isFinite(saved) && saved > 0) this.bestG = saved;
    } catch {
      // ignore
    }

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x9abed8);
    this.scene.fog = new THREE.FogExp2(0xbed1df, 0.0028);

    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(62, w / h, 0.15, 920);
    this.camera.position.copy(this.camPos);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    pmremGenerator.compileEquirectangularShader();
    this.scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    pmremGenerator.dispose();

    this.hemiLight = new THREE.HemisphereLight(0xcce2f5, 0xa89275, 0.92);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff1d6, 2.35);
    this.sunLight.position.set(60, 72, 48);
    this.sunLight.castShadow = !this.isSoftwareGl;
    this.sunLight.shadow.mapSize.width = 2048;
    this.sunLight.shadow.mapSize.height = 2048;
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 260;
    const d = 88;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0006;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.fillLight = new THREE.DirectionalLight(0x88b0d4, 0.45);
    this.fillLight.position.set(-45, 25, -40);
    this.scene.add(this.fillLight);

    this.textures = createProceduralTextures(Math.min(8, this.renderer.capabilities.getMaxAnisotropy()));
    this.world = buildProvingGround(this.textures, this.mapId);
    this.scene.add(this.world.group);

    this.vfx = new CrashVfxSystem(this.textures, (x, z) => querySurfaceInfo(x, z, this.mapId).height);
    this.scene.add(this.vfx.group);

    this.audio = new CrashAudioEngine();

    this.spawnVehicles();
    this.spawnProps();
    this.applyTimeOfDay(this.timeOfDay);

    this.bindEvents();
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);

    this.lastTime = performance.now();
    this.pushHud();
    this.tick();
  }

  private emptyDamage(): DamageZones {
    return {
      front: 0, rear: 0, left: 0, right: 0, roof: 0, engine: 0, glass: 0,
      wheels: [0, 0, 0, 0],
    };
  }

  private createVehicleBody(
    id: string,
    type: VehicleType,
    isPlayer: boolean,
    x: number,
    z: number,
    yaw: number,
    overrideColor?: number
  ): VehicleBody {
    const spec = VEHICLE_SPECS[type];
    const visual = createCarVisual(spec, this.textures, overrideColor);
    visual.setShowBeams(this.showBeams);
    visual.setNightLights(this.timeOfDay === 'night');
    const gy = querySurfaceInfo(x, z, this.mapId).height;
    visual.root.position.set(x, gy + spec.cgHeight, z);
    visual.root.rotation.y = yaw;
    this.scene.add(visual.root);

    return {
      id,
      isPlayer,
      spec,
      visual,
      drivetrain: spec.drivetrain,
      x,
      y: gy + spec.cgHeight,
      z,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw,
      yawRate: 0,
      pitch: 0,
      pitchVel: 0,
      roll: 0,
      rollVel: 0,
      steerAngle: 0,
      wheelSpin: 0,
      wheelComp: [0, 0, 0, 0],
      wheelLoads: [1, 1, 1, 1],
      wheelSlips: [0, 0, 0, 0],
      wheelGroundY: [gy, gy, gy, gy],
      wheelToeBend: [0, 0, 0, 0],
      wheelCamberBend: [0, 0, 0, 0],
      grounded: true,
      airTime: 0,
      flipped: false,
      onFire: false,
      engineStalled: false,
      fireTimer: 0,
      surface: 'tarmac',
      longAccelFilt: 0,
      latAccelFilt: 0,
      longG: 0,
      latG: 0,
      driftAngleDeg: 0,
      rpmRatio: 0.14,
      gearIdx: 0,
      gear: 'N',
      prevThrottle: 0,
      damage: this.emptyDamage(),
      trafficWaypoint: 0,
    };
  }

  private spawnVehicles() {
    for (const v of this.vehicles) {
      this.scene.remove(v.visual.root);
      v.visual.dispose();
    }
    this.vehicles = [];
    this.trafficVehicles = [];

    const pSpec = VEHICLE_SPECS[this.currentVehicleType];
    this.playerVehicle = this.createVehicleBody(
      'player',
      this.currentVehicleType,
      true,
      0,
      this.currentVehicleType === 'bus' ? 56 : 48,
      0,
      this.customPaintColor ?? pSpec.paintColor
    );
    this.vehicles.push(this.playerVehicle);

    this.spawnTrafficFleet();
  }

  private spawnTrafficFleet() {
    for (const tv of this.trafficVehicles) {
      this.scene.remove(tv.visual.root);
      tv.visual.dispose();
    }
    this.trafficVehicles = [];
    this.vehicles = [this.playerVehicle];

    const configs: Array<{ id: string; type: VehicleType; x: number; z: number; yaw: number; color: number }> =
      this.trafficMode === 'pileup'
        ? [
            { id: 't1', type: 'sedan', x: -3.2, z: -2, yaw: Math.PI * 0.45, color: 0xb8c0c8 },
            { id: 't2', type: 'hatch', x: 3.0, z: -12, yaw: -Math.PI * 0.48, color: 0x26998a },
            { id: 't3', type: 'van', x: 0.0, z: -22, yaw: Math.PI * 0.5, color: 0xdce1e8 },
          ]
        : this.trafficMode === 'headon'
          ? [{ id: 't1', type: this.currentVehicleType === 'semi' ? 'bus' : 'truck', x: 0, z: -64, yaw: Math.PI, color: 0xd98a1c }]
          : this.trafficMode === 'pursuit'
            ? [
                { id: 't1', type: 'suv', x: -24, z: -16, yaw: Math.PI, color: 0x2f6a45 },
                { id: 't2', type: 'muscle', x: 24, z: -28, yaw: Math.PI, color: 0x1e2228 },
              ]
            : this.trafficMode === 'traffic'
              ? [
                  { id: 't1', type: 'sedan', x: -30, z: -10, yaw: 0, color: 0xb8c0c8 },
                  { id: 't2', type: 'hatch', x: 30, z: 24, yaw: Math.PI, color: 0x1a5fd1 },
                ]
              : [
                  // T-bone target parked right in runway
                  { id: 't1', type: 'sedan', x: 0, z: 6, yaw: Math.PI * 0.5, color: 0xb8c0c8 },
                ];

    for (const c of configs) {
      const tv = this.createVehicleBody(c.id, c.type, false, c.x, c.z, c.yaw, c.color);
      this.trafficVehicles.push(tv);
      this.vehicles.push(tv);
    }
  }

  private spawnProps() {
    for (const p of this.props) this.scene.remove(p.mesh);
    this.propDisposables.forEach((d) => d.dispose());
    this.props = [];
    this.propDisposables = [];

    const barrelGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.96, 12);
    const coneGeo = new THREE.ConeGeometry(0.28, 0.68, 10);
    const crateGeo = new THREE.BoxGeometry(1.12, 1.12, 1.12);
    this.propDisposables.push(barrelGeo, coneGeo, crateGeo);

    for (const sp of this.world.propSpawns) {
      let geo: THREE.BufferGeometry = barrelGeo;
      let radius = 0.44;
      let halfH = 0.48;
      let mass = 42;
      if (sp.kind === 'cone') {
        geo = coneGeo;
        radius = 0.28;
        halfH = 0.34;
        mass = 8;
      } else if (sp.kind === 'crate') {
        geo = crateGeo;
        radius = 0.58;
        halfH = 0.56;
        mass = 75;
      }
      const mat = new THREE.MeshStandardMaterial({
        color: sp.color,
        roughness: sp.kind === 'barrel' ? 0.42 : 0.78,
        metalness: sp.kind === 'barrel' ? 0.55 : 0.05,
      });
      this.propDisposables.push(mat);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(sp.x, sp.y, sp.z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);

      this.props.push({
        mesh, kind: sp.kind, x: sp.x, y: sp.y, z: sp.z,
        vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0, radius, halfH, mass,
      });
    }
  }

  private applyTimeOfDay(tod: TimeOfDay) {
    this.timeOfDay = tod;
    if (tod === 'day') {
      this.scene.background = new THREE.Color(this.mapId === 'grid' ? 0x6f8296 : 0x9abed8);
      this.scene.fog = new THREE.FogExp2(this.mapId === 'grid' ? 0x768596 : 0xbed1df, 0.0024);
      this.sunLight.color.setHex(0xfff1d6);
      this.sunLight.intensity = 2.35;
      this.hemiLight.color.setHex(0xcce2f5);
      this.hemiLight.groundColor.setHex(0xa89275);
      this.hemiLight.intensity = 0.92;
      this.fillLight.intensity = 0.45;
      this.renderer.toneMappingExposure = 1.06;
    } else if (tod === 'sunset') {
      this.scene.background = new THREE.Color(0xc4724e);
      this.scene.fog = new THREE.FogExp2(0x9a6450, 0.0032);
      this.sunLight.color.setHex(0xff9c54);
      this.sunLight.intensity = 2.05;
      this.hemiLight.color.setHex(0xf2aa79);
      this.hemiLight.groundColor.setHex(0x523930);
      this.hemiLight.intensity = 0.65;
      this.fillLight.intensity = 0.30;
      this.renderer.toneMappingExposure = 1.02;
    } else {
      this.scene.background = new THREE.Color(0x0c121c);
      this.scene.fog = new THREE.FogExp2(0x0c1320, 0.0046);
      this.sunLight.color.setHex(0x88a8d8);
      this.sunLight.intensity = 0.45;
      this.hemiLight.color.setHex(0x283a58);
      this.hemiLight.groundColor.setHex(0x101318);
      this.hemiLight.intensity = 0.42;
      this.fillLight.intensity = 0.16;
      this.renderer.toneMappingExposure = 1.15;
    }
    const isNight = tod === 'night';
    for (const v of this.vehicles) {
      v.visual.setNightLights(isNight);
    }
  }

  // ===== Public Control API =====
  public setVehicleType(type: VehicleType) {
    if (this.currentVehicleType === type) return;
    this.currentVehicleType = type;
    this.customPaintColor = null;
    this.hazardsOn = false;
    this.spawnVehicles();
    this.pushHud();
  }

  public setPaintColor(hex: number) {
    this.customPaintColor = hex;
    this.spawnVehicles();
    this.pushHud();
  }

  public setDrivetrain(dt: 'RWD' | 'AWD' | 'FWD') {
    this.playerVehicle.drivetrain = dt;
    this.pushHud();
  }

  public setTcEnabled(enabled: boolean) {
    this.tcEnabled = enabled;
    this.pushHud();
  }

  public setAbsEnabled(enabled: boolean) {
    this.absEnabled = enabled;
    this.pushHud();
  }

  public setManualGearbox(enabled: boolean) {
    this.manualGearbox = enabled;
    if (enabled && this.playerVehicle.gearIdx === 0) {
      this.playerVehicle.gearIdx = 1;
    }
    this.pushHud();
  }

  public shiftGear(delta: number) {
    if (!this.manualGearbox) return;
    const v = this.playerVehicle;
    const next = THREE.MathUtils.clamp(v.gearIdx + delta, -1, 6);
    if (next !== v.gearIdx) {
      v.gearIdx = next;
      this.audio.playGearShift();
      this.pushHud();
    }
  }

  public setCameraMode(mode: CameraMode) {
    this.cameraMode = mode;
    if (mode !== 'impact') this.impactCamTimer = 0;
    this.pushHud();
  }

  public cycleCamera() {
    const order: CameraMode[] = ['chase', 'orbit', 'hood', 'interior', 'bumper', 'impact'];
    this.setCameraMode(order[(order.indexOf(this.cameraMode) + 1) % order.length]);
  }

  public setTrafficMode(mode: TrafficMode) {
    this.trafficMode = mode;
    this.spawnTrafficFleet();
    this.pushHud();
  }

  public setMapId(mapId: MapId) {
    if (this.mapId === mapId) return;
    this.mapId = mapId;
    setActiveWorldMap(mapId);
    this.scene.remove(this.world.group);
    this.world.dispose();
    this.world = buildProvingGround(this.textures, mapId);
    this.scene.add(this.world.group);
    this.vfx.clearDynamic();
    this.spawnProps();
    this.spawnVehicles();
    this.applyTimeOfDay(this.timeOfDay);
    this.pushHud();
  }

  public setTimeOfDay(tod: TimeOfDay) {
    this.applyTimeOfDay(tod);
    this.pushHud();
  }

  public setTimeScale(scale: number) {
    this.timeScale = scale;
    this.pushHud();
  }

  public cycleTimeScale() {
    const idx = TIME_SCALES.indexOf(this.timeScale);
    this.timeScale = TIME_SCALES[(idx + 1) % TIME_SCALES.length];
    this.pushHud();
  }

  public setShowBeams(show: boolean) {
    this.showBeams = show;
    for (const v of this.vehicles) v.visual.setShowBeams(show);
    this.pushHud();
  }

  public setHazards(on: boolean) {
    this.hazardsOn = on;
    if (!on) this.playerVehicle.visual.setHazardLights(false);
    this.pushHud();
  }

  public setHorn(active: boolean) {
    this.audio.unlock();
    this.hornActive = active;
    const isHeavy = this.playerVehicle.spec.id === 'bus' || this.playerVehicle.spec.id === 'semi';
    this.audio.setHorn(active, isHeavy);
  }

  public setMuted(muted: boolean) {
    this.audio.setMuted(muted);
  }

  public setTouchInput(partial: Partial<ControlInput>) {
    this.audio.unlock();
    Object.assign(this.input, partial);
  }

  public repairPlayer() {
    const v = this.playerVehicle;
    v.damage = this.emptyDamage();
    v.onFire = false;
    v.engineStalled = false;
    v.flipped = false;
    v.pitch = 0;
    v.pitchVel = 0;
    v.roll = 0;
    v.rollVel = 0;
    v.vy = 0;
    v.vx = 0;
    v.vz = 0;
    v.yawRate = 0;
    v.wheelToeBend = [0, 0, 0, 0];
    v.wheelCamberBend = [0, 0, 0, 0];
    v.visual.wheelDetached = [false, false, false, false];
    v.y = querySurfaceInfo(v.x, v.z, this.mapId).height + v.spec.cgHeight + 0.1;
    v.visual.resetVisual();
    v.visual.setNightLights(this.timeOfDay === 'night');
    this.hazardsOn = false;
    this.crashTestActive = false;
    this.pushHud();
  }

  public resetWorld() {
    this.impacts = 0;
    this.peakG = 0;
    this.lastImpactG = 0;
    this.lastImpactAt = 0;
    this.hazardsOn = false;
    this.crashTestActive = false;
    this.vfx.clearDynamic();
    this.spawnProps();
    this.spawnVehicles();
    this.pushHud();
  }

  public triggerCrashTest() {
    this.audio.unlock();
    this.repairPlayer();
    const v = this.playerVehicle;
    v.x = 0;
    v.z = this.currentVehicleType === 'bus' ? 58 : 54;
    v.yaw = 0;
    v.vx = 0;
    v.vz = -Math.min(28, v.spec.maxSpeed * 0.55);
    v.vy = 0;
    v.y = querySurfaceInfo(v.x, v.z, this.mapId).height + v.spec.cgHeight;
    if (this.trafficMode === 'parked' || this.trafficMode === 'pileup') {
      this.spawnTrafficFleet();
    }
    this.crashTestActive = true;
    this.crashTestTimer = 6.0;
    this.pushHud();
  }

  // ===== Event Binding =====
  private onKeyDown = (e: KeyboardEvent) => {
    const code = e.code;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) {
      e.preventDefault();
    }
    this.audio.unlock();
    if (!this.keys.has(code)) {
      if (code === 'KeyR') this.repairPlayer();
      else if (code === 'KeyC') this.cycleCamera();
      else if (code === 'KeyT') this.setTcEnabled(!this.tcEnabled);
      else if (code === 'KeyF') this.cycleTimeScale();
      else if (code === 'KeyB') this.setShowBeams(!this.showBeams);
      else if (code === 'KeyJ') this.setHazards(!this.hazardsOn);
      else if (code === 'KeyL') this.setHorn(true);
      else if (code === 'KeyQ') this.shiftGear(-1);
      else if (code === 'KeyE') this.shiftGear(1);
      else if (code === 'KeyX') this.triggerCrashTest();
    }
    this.keys.add(code);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    if (e.code === 'KeyL') this.setHorn(false);
    this.keys.delete(e.code);
  };

  private onPointerDown = (e: PointerEvent) => {
    this.audio.unlock();
    if (this.cameraMode === 'orbit' || e.button === 2) {
      this.isDraggingOrbit = true;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
    }
  };

  private onPointerMove = (e: PointerEvent) => {
    if (!this.isDraggingOrbit) return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.orbitYaw -= dx * 0.007;
    this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + dy * 0.006, 0.08, 1.25);
  };

  private onPointerUp = () => {
    this.isDraggingOrbit = false;
  };

  private onWheel = (e: WheelEvent) => {
    if (this.cameraMode === 'orbit') {
      this.orbitDist = THREE.MathUtils.clamp(this.orbitDist + e.deltaY * 0.01, 5.2, 28);
    }
  };

  private onContextLost = (e: Event) => {
    e.preventDefault();
    this.contextLost = true;
  };

  private onContextRestored = () => {
    this.contextLost = false;
  };

  private onGamepadConnected = (e: GamepadEvent) => {
    this.gamepadConnected = true;
    this.gamepadName = e.gamepad.id.replace(/\s*\(.*?\)\s*/g, '').trim() || 'Controller';
    this.triggerRumble(0.28, 0.45, 110);
    this.pushHud();
  };

  private onGamepadDisconnected = () => {
    const pads = typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
    const stillConnected = Array.from(pads).find((p) => p && p.connected);
    if (!stillConnected) {
      this.gamepadConnected = false;
      this.gamepadName = '';
      this.gamepadInput.throttle = 0;
      this.gamepadInput.brake = 0;
      this.gamepadInput.steer = 0;
      this.gamepadInput.handbrake = false;
      this.prevGpButtons.length = 0;
      this.pushHud();
    }
  };

  private getActiveGamepad(): GamepadExtended | null {
    if (typeof navigator.getGamepads !== 'function') return null;
    const pads = navigator.getGamepads();
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (p && p.connected) return p as GamepadExtended;
    }
    return null;
  }

  private triggerRumble(strong: number, weak: number, durationMs: number, delayMs = 0) {
    const gp = this.getActiveGamepad();
    if (!gp) return;
    const s = THREE.MathUtils.clamp(strong, 0, 1);
    const w = THREE.MathUtils.clamp(weak, 0, 1);
    const dur = Math.max(20, Math.round(durationMs));
    const delay = Math.max(0, Math.round(delayMs));
    if (s <= 0.01 && w <= 0.01) return;

    const act = gp.vibrationActuator;
    if (act && typeof act.playEffect === 'function') {
      try {
        const res = act.playEffect('dual-rumble', {
          startDelay: delay, duration: dur, weakMagnitude: w, strongMagnitude: s,
        });
        if (res && typeof (res as Promise<string>).catch === 'function') {
          (res as Promise<string>).catch(() => {});
        }
      } catch {
        // ignore
      }
      return;
    }
    const legacy = gp.hapticActuators?.[0];
    if (legacy && typeof legacy.pulse === 'function') {
      try {
        const res = legacy.pulse(Math.max(s, w), dur);
        if (res && typeof (res as Promise<boolean>).catch === 'function') {
          (res as Promise<boolean>).catch(() => {});
        }
      } catch {
        // ignore
      }
    }
  }

  private triggerImpactRumble(v: VehicleBody, localPt: THREE.Vector3, impactSpeed: number) {
    if (!v.isPlayer || impactSpeed <= 2.2) return;
    const normImpact = THREE.MathUtils.clamp(impactSpeed / 26, 0.16, 1.0);
    const hw = Math.max(0.2, v.spec.width * 0.5);
    const hl = Math.max(0.4, v.spec.length * 0.5);
    const leftBias = THREE.MathUtils.clamp(-localPt.x / hw, -1, 1);
    const isFrontHit = localPt.z < -hl * 0.42;
    const isRearHit = localPt.z > hl * 0.42;
    const dur = 180 + normImpact * 340;

    if (isRearHit) {
      const lWeight = leftBias >= 0 ? 1 : THREE.MathUtils.lerp(1, 0.35, -leftBias);
      const rWeight = leftBias <= 0 ? 1 : THREE.MathUtils.lerp(1, 0.35, leftBias);
      this.triggerRumble(normImpact * 0.85 * lWeight, normImpact * 0.9 * rWeight, 115, 0);
      this.triggerRumble(normImpact * 0.55 * lWeight, normImpact * 0.65 * rWeight, 125, 145);
      return;
    }
    if (isFrontHit) {
      const strong = normImpact * (leftBias >= 0 ? 1.0 : THREE.MathUtils.lerp(1.0, 0.45, -leftBias));
      const weak = normImpact * (leftBias <= 0 ? 1.0 : THREE.MathUtils.lerp(1.0, 0.45, leftBias));
      this.triggerRumble(strong, weak, dur);
      return;
    }
    if (Math.abs(leftBias) > 0.25) {
      if (leftBias > 0) {
        this.triggerRumble(normImpact, normImpact * THREE.MathUtils.lerp(0.65, 0.22, leftBias), dur * 0.9);
      } else {
        this.triggerRumble(normImpact * THREE.MathUtils.lerp(0.65, 0.22, -leftBias), normImpact, dur * 0.9);
      }
      return;
    }
    this.triggerRumble(normImpact * 0.9, normImpact * 0.48, 240);
  }

  private pollGamepad(rawDt: number) {
    const gp = this.getActiveGamepad();
    if (!gp) {
      if (this.gamepadConnected) {
        this.gamepadConnected = false;
        this.gamepadName = '';
        this.gamepadInput.throttle = 0;
        this.gamepadInput.brake = 0;
        this.gamepadInput.steer = 0;
        this.gamepadInput.handbrake = false;
        this.prevGpButtons.length = 0;
        this.pushHud();
      }
      return;
    }
    if (!this.gamepadConnected) {
      this.gamepadConnected = true;
      this.gamepadName = gp.id.replace(/\s*\(.*?\)\s*/g, '').trim() || 'Controller';
      this.pushHud();
    }

    const rawSteer = gp.axes[0] ?? 0;
    const dead = 0.10;
    let steer = 0;
    if (Math.abs(rawSteer) > dead) {
      const mag = (Math.abs(rawSteer) - dead) / (1 - dead);
      steer = Math.sign(rawSteer) * Math.pow(Math.min(1, mag), 1.25);
    }

    if (this.cameraMode === 'orbit') {
      const rx = gp.axes[2] ?? 0;
      const ry = gp.axes[3] ?? 0;
      if (Math.abs(rx) > 0.12) this.orbitYaw -= rx * 2.1 * rawDt;
      if (Math.abs(ry) > 0.12) {
        this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + ry * 1.4 * rawDt, 0.08, 1.25);
      }
    }

    const buttons = gp.buttons;
    const throttle = buttons[7] ? buttons[7].value : 0;
    const brake = buttons[6] ? buttons[6].value : 0;
    const handbrake = Boolean(buttons[0]?.pressed);

    this.gamepadInput.steer = steer;
    this.gamepadInput.throttle = throttle > 0.03 ? throttle : 0;
    this.gamepadInput.brake = brake > 0.03 ? brake : 0;
    this.gamepadInput.handbrake = handbrake;

    const justPressed = (idx: number) => Boolean(buttons[idx]?.pressed) && !this.prevGpButtons[idx];
    if (justPressed(1)) { this.audio.unlock(); this.triggerCrashTest(); }
    else if (justPressed(2)) { this.audio.unlock(); this.repairPlayer(); }
    else if (justPressed(3)) this.cycleCamera();
    else if (justPressed(4)) this.cycleTimeScale();
    else if (justPressed(5)) this.setTcEnabled(!this.tcEnabled);
    else if (justPressed(12)) this.setShowBeams(!this.showBeams);
    else if (justPressed(13)) this.setHazards(!this.hazardsOn);
    else if (justPressed(14)) {
      const idx = VEHICLE_ORDER.indexOf(this.currentVehicleType);
      this.setVehicleType(VEHICLE_ORDER[(idx + VEHICLE_ORDER.length - 1) % VEHICLE_ORDER.length]);
    } else if (justPressed(15)) {
      const idx = VEHICLE_ORDER.indexOf(this.currentVehicleType);
      this.setVehicleType(VEHICLE_ORDER[(idx + 1) % VEHICLE_ORDER.length]);
    }

    if (throttle > 0.1 || brake > 0.1 || handbrake) this.audio.unlock();
    for (let i = 0; i < buttons.length; i++) this.prevGpButtons[i] = Boolean(buttons[i]?.pressed);
  }

  private bindEvents() {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('gamepadconnected', this.onGamepadConnected);
    window.addEventListener('gamepaddisconnected', this.onGamepadDisconnected);
    const dom = this.renderer.domElement;
    dom.addEventListener('pointerdown', this.onPointerDown);
    dom.addEventListener('pointermove', this.onPointerMove);
    dom.addEventListener('wheel', this.onWheel, { passive: true });
    dom.addEventListener('webglcontextlost', this.onContextLost);
    dom.addEventListener('webglcontextrestored', this.onContextRestored);
  }

  private handleResize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  private afterDraw(cb: () => void) {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private tick = () => {
    if (this.disposed) return;
    const now = performance.now();
    const rawDt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    if (this.hitStopTimer > 0) this.hitStopTimer = Math.max(0, this.hitStopTimer - rawDt);
    const effTimeScale = this.hitStopTimer > 0 ? Math.min(this.timeScale, 0.22) : this.timeScale;
    const scaledDt = rawDt * effTimeScale;

    this.pollGamepad(rawDt);
    this.scrapeIntensity = Math.max(0, this.scrapeIntensity - rawDt * 4.5);

    // Hazard blinkers flash at ~1.5 Hz
    if (this.hazardsOn) {
      this.hazardTimer += rawDt;
      const blinkOn = Math.floor(this.hazardTimer * 3) % 2 === 0;
      this.playerVehicle.visual.setHazardLights(blinkOn);
    }

    const fixedDt = 1 / 120;
    this.accumulator += scaledDt;
    let steps = 0;
    while (this.accumulator >= fixedDt && steps < 8) {
      this.stepPhysics(fixedDt);
      this.accumulator -= fixedDt;
      steps++;
    }

    for (const v of this.vehicles) v.visual.updateSoftBody(scaledDt);
    this.vfx.update(scaledDt);

    this.updateCamera(rawDt);
    this.sunLight.position.set(this.playerVehicle.x + 56, 72, this.playerVehicle.z + 44);
    this.sunLight.target.position.set(this.playerVehicle.x, 0, this.playerVehicle.z);
    this.sunLight.target.updateMatrixWorld();

    // Audio & continuous haptics
    const p = this.playerVehicle;
    const ctrl = this.getCombinedControl(p);
    // Turbo flutter on lift-off!
    if ((p.spec.sound === 'turbo' || p.spec.sound === 'v6') && p.prevThrottle > 0.7 && ctrl.throttle < 0.15 && p.rpmRatio > 0.55 && now - this.lastTurboAt > 850) {
      this.lastTurboAt = now;
      this.audio.playTurboFlutter();
    }
    p.prevThrottle = ctrl.throttle;

    const maxSlip = Math.max(
      Math.abs(p.wheelSlips[0]), Math.abs(p.wheelSlips[1]), Math.abs(p.wheelSlips[2]), Math.abs(p.wheelSlips[3])
    );
    const speed = Math.hypot(p.vx, p.vz);
    const skidAudio =
      p.grounded && speed > 2.5
        ? THREE.MathUtils.clamp((maxSlip - 7) / 22, 0, 1) * (p.surface === 'gravel' || p.surface === 'sand' ? 0.45 : p.surface === 'ice' ? 0.3 : 1.0)
        : 0;
    this.audio.updateContinuous(
      p.rpmRatio, ctrl.throttle, skidAudio, this.scrapeIntensity, true, p.damage.engine, effTimeScale, p.spec.sound, p.engineStalled
    );
    if (this.hornActive) {
      this.audio.setHorn(true, p.spec.id === 'bus' || p.spec.id === 'semi');
    }

    if (this.gamepadConnected && p.grounded && speed > 4.0 && now - this.lastSurfaceRumbleAt > 85) {
      let surfWeak = 0;
      let surfStrong = 0;
      if (p.surface === 'gravel' || p.surface === 'sand') {
        const sf = THREE.MathUtils.clamp((speed - 4) / 28, 0.08, 0.34);
        surfWeak = sf * 0.7;
        surfStrong = sf * 0.3;
      }
      if (maxSlip > 12.5) {
        const slf = THREE.MathUtils.clamp((maxSlip - 12.5) / 24, 0, 0.36);
        surfWeak = Math.max(surfWeak, slf);
        surfStrong = Math.max(surfStrong, slf * 0.25);
      }
      if (surfWeak > 0.05 || surfStrong > 0.05) {
        this.lastSurfaceRumbleAt = now;
        this.triggerRumble(surfStrong, surfWeak, 75);
      }
    }

    if (!this.contextLost) {
      this.renderer.render(this.scene, this.camera);
    }

    this.hudTimer += rawDt;
    if (this.hudTimer >= 0.05) {
      this.hudTimer = 0;
      this.pushHud();
    }

    if (this.isSoftwareGl) this.afterDraw(this.tick);
    else this.frameId = requestAnimationFrame(this.tick);
  };

  private getCombinedControl(v: VehicleBody): ControlInput {
    if (!v.isPlayer) return this.getTrafficControl(v);

    const gpActive =
      this.gamepadInput.throttle > 0.08 ||
      this.gamepadInput.brake > 0.08 ||
      Math.abs(this.gamepadInput.steer) > 0.22 ||
      this.gamepadInput.handbrake;
    if (this.crashTestActive) {
      this.crashTestTimer -= 1 / 120;
      if (this.crashTestTimer <= 0 || this.keys.size > 0 || gpActive) {
        this.crashTestActive = false;
      } else {
        return { throttle: 1, brake: 0, steer: 0, handbrake: false };
      }
    }
    const kbThrottle = this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0;
    const kbBrake = this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0;
    const kbLeft = this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0;
    const kbRight = this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0;
    const kbSteer = kbRight - kbLeft;

    return {
      throttle: v.engineStalled ? 0 : Math.max(kbThrottle, this.input.throttle, this.gamepadInput.throttle),
      brake: Math.max(kbBrake, this.input.brake, this.gamepadInput.brake),
      steer: kbSteer !== 0 ? kbSteer : Math.abs(this.gamepadInput.steer) > 0.01 ? this.gamepadInput.steer : this.input.steer,
      handbrake: this.keys.has('Space') || this.input.handbrake || this.gamepadInput.handbrake,
    };
  }

  private getTrafficControl(v: VehicleBody): ControlInput {
    if (this.trafficMode === 'parked' || this.trafficMode === 'pileup') {
      return { throttle: 0, brake: 0.4, steer: 0, handbrake: true };
    }
    if (this.trafficMode === 'headon') {
      if (v.z > 42 || v.damage.front > 0.35 || v.engineStalled) {
        return { throttle: 0, brake: 0.8, steer: 0, handbrake: true };
      }
      const errX = -v.x;
      const desiredYaw = Math.PI + THREE.MathUtils.clamp(errX * 0.04, -0.35, 0.35);
      let dYaw = desiredYaw - v.yaw;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      return { throttle: 0.88, brake: 0, steer: THREE.MathUtils.clamp(-dYaw * 2.2, -1, 1), handbrake: false };
    }
    if (this.trafficMode === 'pursuit' && !v.engineStalled) {
      const dx = this.playerVehicle.x - v.x;
      const dz = this.playerVehicle.z - v.z;
      const desiredYaw = Math.atan2(-dx, -dz);
      let dYaw = desiredYaw - v.yaw;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      return {
        throttle: Math.abs(dYaw) > 1.2 ? 0.45 : 0.86,
        brake: 0,
        steer: THREE.MathUtils.clamp(-dYaw * 2.4, -1, 1),
        handbrake: false,
      };
    }

    // Circuit waypoints
    const pts: Array<[number, number]> = [
      [-32, -55], [32, -55], [40, 26], [-32, 26],
    ];
    const [tx, tz] = pts[v.trafficWaypoint % pts.length];
    const dx = tx - v.x;
    const dz = tz - v.z;
    if (dx * dx + dz * dz < 14 * 14) v.trafficWaypoint = (v.trafficWaypoint + 1) % pts.length;
    const desiredYaw = Math.atan2(-dx, -dz);
    let dYaw = desiredYaw - v.yaw;
    while (dYaw > Math.PI) dYaw -= Math.PI * 2;
    while (dYaw < -Math.PI) dYaw += Math.PI * 2;
    return {
      throttle: v.engineStalled ? 0 : Math.abs(dYaw) > 0.7 ? 0.35 : 0.62,
      brake: Math.abs(dYaw) > 1.2 ? 0.3 : 0,
      steer: THREE.MathUtils.clamp(-dYaw * 2.0, -1, 1),
      handbrake: false,
    };
  }

  private stepPhysics(dt: number) {
    for (let i = 0; i < this.vehicles.length; i++) {
      this.stepVehicle(this.vehicles[i], dt);
    }
    for (let i = 0; i < this.vehicles.length; i++) {
      for (let j = i + 1; j < this.vehicles.length; j++) {
        this.resolveVehiclePairCollision(this.vehicles[i], this.vehicles[j]);
      }
    }
    for (let i = 0; i < this.vehicles.length; i++) {
      this.resolveStaticCollisions(this.vehicles[i]);
    }
    this.stepProps(dt);
  }

  private stepVehicle(v: VehicleBody, dt: number) {
    const spec = v.spec;
    const ctrl = this.getCombinedControl(v);

    const cosY = Math.cos(v.yaw);
    const sinY = Math.sin(v.yaw);
    const fwdX = -sinY;
    const fwdZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;

    const vLong = v.vx * fwdX + v.vz * fwdZ;
    const vLat = v.vx * rightX + v.vz * rightZ;
    const speed = Math.hypot(vLong, vLat);

    const speedFactor = 1 / (1 + speed * 0.052);
    const maxSteer = spec.steerAngleMax * (0.34 + 0.66 * speedFactor);
    const dmgPull = (v.damage.wheels[1] - v.damage.wheels[0]) * 0.045;
    const targetSteer = -ctrl.steer * maxSteer + dmgPull;
    v.steerAngle = THREE.MathUtils.damp(v.steerAngle, targetSteer, ctrl.steer !== 0 ? 9.5 : 14, dt);

    const hw = spec.trackWidth * 0.5;
    const hl = spec.wheelBase * 0.5;
    const wheelLocal: Array<[number, number]> = [
      [-hw, -hl], [hw, -hl], [-hw, hl], [hw, hl],
    ];

    let avgGroundY = 0;
    let avgNx = 0;
    let avgNz = 0;
    let avgDrag = 0;
    let anyGrounded = false;
    const wheelSurface: SurfaceType[] = ['tarmac', 'tarmac', 'tarmac', 'tarmac'];
    const wheelMu: number[] = [1, 1, 1, 1];

    for (let i = 0; i < 4; i++) {
      const lx = wheelLocal[i][0];
      const lz = wheelLocal[i][1];
      const wx = v.x + lx * rightX + lz * (-fwdX);
      const wz = v.z + lx * rightZ + lz * (-fwdZ);
      const sInfo = querySurfaceInfo(wx, wz, this.mapId);
      v.wheelGroundY[i] = sInfo.height;
      wheelSurface[i] = sInfo.surface;
      wheelMu[i] = sInfo.friction;
      avgGroundY += sInfo.height * 0.25;
      avgNx += sInfo.nx * 0.25;
      avgNz += sInfo.nz * 0.25;
      avgDrag += sInfo.rollingDrag * 0.25;
    }
    v.surface = wheelSurface[0];

    const restY = avgGroundY + spec.cgHeight;
    const prevVy = v.vy;
    const heightError = restY - v.y;

    if (heightError >= -0.22) {
      anyGrounded = true;
      if (!v.grounded && v.airTime > 0.25) {
        const impactVy = Math.abs(prevVy);
        if (impactVy > 2.2) {
          this.audio.playSuspensionThud(Math.min(1, impactVy / 10));
          this.camShake = Math.max(this.camShake, Math.min(0.48, impactVy * 0.032));
          if (v.isPlayer) {
            const landStr = THREE.MathUtils.clamp(impactVy / 10, 0.18, 0.85);
            this.triggerRumble(landStr, landStr * 0.35, 115);
          }
          if (impactVy > 7.5) {
            this.applyStructuralDamage(v, new THREE.Vector3(0, -0.35, 0), new THREE.Vector3(0, 1, 0), impactVy * 1.15, 0);
          }
        }
      }
      v.airTime = 0;
      const kVert = spec.suspensionStiffness * 1.65;
      const cVert = spec.suspensionDamping * 2.25;
      const fVert = Math.max(0, heightError * kVert - v.vy * cVert + spec.mass * GRAVITY);
      v.vy += (fVert / spec.mass - GRAVITY) * dt;
      v.y += v.vy * dt;
      if (v.y < avgGroundY + spec.clearance + 0.08) {
        v.y = avgGroundY + spec.clearance + 0.08;
        if (v.vy < 0) v.vy = 0;
      }
    } else {
      anyGrounded = false;
      v.airTime += dt;
      v.vy -= GRAVITY * dt;
      v.y += v.vy * dt;
    }
    v.grounded = anyGrounded;

    const frontAvgY = (v.wheelGroundY[0] + v.wheelGroundY[1]) * 0.5;
    const rearAvgY = (v.wheelGroundY[2] + v.wheelGroundY[3]) * 0.5;
    const leftAvgY = (v.wheelGroundY[0] + v.wheelGroundY[2]) * 0.5;
    const rightAvgY = (v.wheelGroundY[1] + v.wheelGroundY[3]) * 0.5;
    const groundPitch = Math.atan2(frontAvgY - rearAvgY, spec.wheelBase);
    const groundRoll = Math.atan2(rightAvgY - leftAvgY, spec.trackWidth);

    const staticLoad = (spec.mass * GRAVITY) * 0.25;
    const dFzLong = (spec.mass * v.longAccelFilt * spec.cgHeight) / (2 * spec.wheelBase);
    const dFzLat = (spec.mass * v.latAccelFilt * spec.cgHeight) / (2 * spec.trackWidth);

    const fzRaw: [number, number, number, number] = [
      staticLoad - dFzLong - dFzLat,
      staticLoad - dFzLong + dFzLat,
      staticLoad + dFzLong - dFzLat,
      staticLoad + dFzLong + dFzLat,
    ];
    for (let i = 0; i < 4; i++) {
      fzRaw[i] = THREE.MathUtils.clamp(fzRaw[i], staticLoad * 0.18, staticLoad * 1.95);
      v.wheelLoads[i] = fzRaw[i] / staticLoad;
    }

    // Detached wheel causes corner to drop dramatically & shower scraping sparks!
    let dropPitch = 0;
    let dropRoll = 0;
    for (let i = 0; i < 4; i++) {
      if (v.visual.wheelDetached[i]) {
        dropPitch += i < 2 ? -0.05 : 0.05;
        dropRoll += i % 2 === 0 ? -0.06 : 0.06;
        if (anyGrounded && speed > 2.2 && Math.random() < 0.48) {
          const wx = v.x + wheelLocal[i][0] * rightX + wheelLocal[i][1] * (-fwdX);
          const wz = v.z + wheelLocal[i][0] * rightZ + wheelLocal[i][1] * (-fwdZ);
          this.vfx.emitSparks(wx, v.wheelGroundY[i] + 0.08, wz, 2, v.vx * 0.45, 2.0, v.vz * 0.45, 9);
          if (v.isPlayer) this.scrapeIntensity = Math.max(this.scrapeIntensity, Math.min(1, speed / 22));
        }
      }
    }

    const targetPitch = (anyGrounded ? groundPitch : 0) + dropPitch + THREE.MathUtils.clamp(v.longAccelFilt * 0.0082, -0.14, 0.12);
    const targetRoll = (anyGrounded ? groundRoll : 0) + dropRoll + THREE.MathUtils.clamp(v.latAccelFilt * 0.0098, -0.18, 0.18);
    v.pitchVel += ((targetPitch - v.pitch) * 68 - v.pitchVel * 9.2) * dt;
    v.rollVel += ((targetRoll - v.roll) * 62 - v.rollVel * 8.6) * dt;
    v.pitch += v.pitchVel * dt;
    v.roll += v.rollVel * dt;

    for (let i = 0; i < 4; i++) {
      const targetComp = v.visual.wheelDetached[i]
        ? 0.15
        : anyGrounded
          ? THREE.MathUtils.clamp((v.wheelLoads[i] - 1) * 0.085, -0.14, 0.15)
          : -0.16;
      v.wheelComp[i] = THREE.MathUtils.damp(v.wheelComp[i], targetComp, 16, dt);
    }

    // Drive & Reverse force (snappy reverse!)
    let sumFxLocal = 0;
    let sumFzLocal = 0;
    let sumYawTorque = 0;

    const isReversing = this.manualGearbox ? v.gearIdx === -1 : ctrl.brake > 0.1 && vLong < 2.2;
    const dmgPowerMult = v.engineStalled ? 0 : 1 - v.damage.engine * 0.55;
    const throttleForceTotal =
      ctrl.throttle > 0.01 && !isReversing && !v.engineStalled
        ? ctrl.throttle * spec.engineForce * dmgPowerMult * (speed > spec.maxSpeed ? 0 : 1 - Math.pow(speed / spec.maxSpeed, 2.4) * 0.6)
        : 0;
    const revSpeedNorm = Math.min(1, Math.max(0, -vLong) / 30);
    const reverseDrive = this.manualGearbox ? ctrl.throttle : ctrl.brake;
    const reverseForceTotal =
      isReversing && vLong > -30 && !v.engineStalled
        ? -reverseDrive * spec.engineForce * 0.86 * dmgPowerMult * (1 - revSpeedNorm * revSpeedNorm * 0.45)
        : 0;
    const brakeForceTotal = !isReversing && ctrl.brake > 0.01 ? ctrl.brake * spec.brakeForce : 0;

    if (anyGrounded) {
      for (let i = 0; i < 4; i++) {
        const isFront = i < 2;
        const lx = wheelLocal[i][0];
        const lz = wheelLocal[i][1];
        const fzCorner = fzRaw[i];

        const loadRatio = v.wheelLoads[i];
        const loadSens = THREE.MathUtils.clamp(1.06 - 0.11 * (loadRatio - 1), 0.78, 1.20);
        const surfP = SURFACE_PACEJKA[wheelSurface[i]];
        const rearBias = isFront ? 1.0 : 1.12;
        const dmgGripMult = v.visual.wheelDetached[i] ? 0.12 : 1 - v.damage.wheels[i] * 0.32;
        const muEff = wheelMu[i] * surfP.muScale * loadSens * rearBias * dmgGripMult;
        const maxTireForce = muEff * fzCorner;

        const wvLong = vLong + v.yawRate * lx;
        const wvLat = vLat + v.yawRate * lz;

        const delta = isFront ? v.steerAngle * (i === 0 ? 1.03 : 0.97) : 0;
        const cosD = Math.cos(delta);
        const sinD = Math.sin(delta);
        const wLongRot = wvLong * cosD - wvLat * sinD;
        const wLatRot = wvLong * sinD + wvLat * cosD;

        const denom = Math.max(1.8, Math.abs(wLongRot));
        const slipRad = Math.atan2(wLatRot, denom);
        v.wheelSlips[i] = THREE.MathUtils.radToDeg(slipRad);

        let driveShare = 0;
        if (v.drivetrain === 'RWD') driveShare = isFront ? 0 : 0.5;
        else if (v.drivetrain === 'FWD') driveShare = isFront ? 0.5 : 0;
        else driveShare = isFront ? 0.24 : 0.26;

        let fxWheel = (throttleForceTotal + reverseForceTotal) * driveShare;

        if (brakeForceTotal > 0.1) {
          const bShare = isFront ? 0.32 : 0.18;
          const sign = Math.abs(wLongRot) > 0.25 ? Math.sign(wLongRot) : 0;
          // ABS pulses high brake force to preserve steering!
          const absPulse = this.absEnabled && Math.abs(wLongRot) > 3 ? (Math.sin(performance.now() * 0.045) > 0 ? 0.92 : 0.72) : 1.0;
          fxWheel -= sign * brakeForceTotal * bShare * absPulse;
        }

        const isRearLocked = !isFront && ctrl.handbrake;
        if (isRearLocked) {
          const sign = Math.abs(wLongRot) > 0.2 ? Math.sign(wLongRot) : 0;
          fxWheel = -sign * maxTireForce * 0.92;
        }

        if (this.tcEnabled && !isRearLocked && fxWheel > maxTireForce * 0.80) {
          fxWheel = maxTireForce * 0.80;
        }

        let fyFactor = pacejkaLat(slipRad, surfP.B, surfP.C, surfP.E);
        if (isRearLocked) fyFactor *= 0.24;
        let fyWheel = -fyFactor * maxTireForce;

        const fMag = Math.hypot(fxWheel, fyWheel);
        if (fMag > maxTireForce && fMag > 1e-4) {
          if (this.tcEnabled && !isRearLocked && Math.abs(fxWheel) > 0) {
            const availLat = Math.min(Math.abs(fyWheel), maxTireForce * 0.90);
            const availLong = Math.sqrt(Math.max(0, maxTireForce * maxTireForce - availLat * availLat));
            fyWheel = Math.sign(fyWheel) * availLat;
            fxWheel = Math.sign(fxWheel) * Math.min(Math.abs(fxWheel), availLong);
          } else {
            const s = maxTireForce / fMag;
            fxWheel *= s;
            fyWheel *= s;
          }
        }

        const fCarLong = fxWheel * cosD + fyWheel * sinD;
        const fCarLat = -fxWheel * sinD + fyWheel * cosD;

        sumFxLocal += fCarLat;
        sumFzLocal += -fCarLong;
        sumYawTorque += fCarLat * lz + fCarLong * lx;

        const absSlip = Math.abs(v.wheelSlips[i]);
        const slipThresh = wheelSurface[i] === 'tarmac' || wheelSurface[i] === 'steel' ? 12.5 : 8.5;
        const isSkidding =
          !v.visual.wheelDetached[i] &&
          ((absSlip > slipThresh && speed > 4.2) ||
            (isRearLocked && speed > 2.8) ||
            (Math.abs(fxWheel) > maxTireForce * 0.95 && speed > 5.0));
        if (isSkidding && Math.random() < 0.42) {
          const wx = v.x + lx * rightX + lz * (-fwdX);
          const wz = v.z + lx * rightZ + lz * (-fwdZ);
          const gy = v.wheelGroundY[i];
          this.vfx.addSkidMark(wx, gy, wz, v.yaw + delta, wheelSurface[i] === 'wet', wheelSurface[i] === 'gravel' || wheelSurface[i] === 'sand');
          if (Math.random() < 0.45) {
            const col = wheelSurface[i] === 'wet' ? 0xcad8e5 : wheelSurface[i] === 'ice' ? 0xe8f5ff : wheelSurface[i] === 'gravel' || wheelSurface[i] === 'sand' ? 0xb89c78 : 0xe2e6eb;
            this.vfx.emitPuff(wheelSurface[i] === 'gravel' || wheelSurface[i] === 'sand' ? 'dust' : 'smoke', wx, gy + 0.2, wz, v.vx * 0.16 + (Math.random() - 0.5) * 1.4, 0.95 + Math.random(), v.vz * 0.16 + (Math.random() - 0.5) * 1.4, 0.62, 1.8, 0.8, col);
          }
        }
      }
    }

    const slopeFx = avgNx * spec.mass * GRAVITY * 0.45;
    const slopeFz = avgNz * spec.mass * GRAVITY * 0.45;
    const dragMag = 0.52 * speed * speed + avgDrag * spec.mass * GRAVITY * Math.min(1, speed * 0.35);
    const dragFx = speed > 0.1 ? (-v.vx / speed) * dragMag : 0;
    const dragFz = speed > 0.1 ? (-v.vz / speed) * dragMag : 0;

    v.longAccelFilt = THREE.MathUtils.damp(v.longAccelFilt, -sumFzLocal / spec.mass, 12, dt);
    v.latAccelFilt = THREE.MathUtils.damp(v.latAccelFilt, -sumFxLocal / spec.mass, 12, dt);
    v.longG = v.longAccelFilt / GRAVITY;
    v.latG = v.latAccelFilt / GRAVITY;

    const worldFx = sumFxLocal * rightX + (-sumFzLocal) * fwdX + dragFx + slopeFx;
    const worldFz = sumFxLocal * rightZ + (-sumFzLocal) * fwdZ + dragFz + slopeFz;
    v.vx += (worldFx / spec.mass) * dt;
    v.vz += (worldFz / spec.mass) * dt;

    const inertiaY = spec.mass * (spec.length * spec.length + spec.width * spec.width) / 10.5;
    const yawDamp = anyGrounded ? (ctrl.handbrake ? 0.9 : this.tcEnabled ? 3.1 : 1.75) : 0.25;
    v.yawRate += (sumYawTorque / inertiaY - v.yawRate * yawDamp) * dt;
    v.yawRate = THREE.MathUtils.clamp(v.yawRate, -4.2, 4.2);

    if (speed < 0.25 && ctrl.throttle < 0.05 && (ctrl.brake > 0.05 || ctrl.handbrake)) {
      v.vx *= 0.85;
      v.vz *= 0.85;
      v.yawRate *= 0.85;
    }

    v.x += v.vx * dt;
    v.z += v.vz * dt;
    v.yaw += v.yawRate * dt;

    if (Math.abs(v.x) > WORLD_BOUND) {
      v.x = Math.sign(v.x) * WORLD_BOUND;
      v.vx = -v.vx * 0.25;
    }
    if (Math.abs(v.z) > WORLD_BOUND) {
      v.z = Math.sign(v.z) * WORLD_BOUND;
      v.vz = -v.vz * 0.25;
    }

    v.driftAngleDeg = speed > 2.2
      ? THREE.MathUtils.radToDeg(Math.atan2(vLat, Math.max(0.5, Math.abs(vLong))))
      : THREE.MathUtils.damp(v.driftAngleDeg, 0, 8, dt);

    // Transmission & RPM
    if (isReversing) {
      v.gear = 'R';
      v.rpmRatio = THREE.MathUtils.clamp(0.18 + Math.abs(vLong) / 28, 0.16, 0.96);
    } else if (!this.manualGearbox && speed < 0.4 && ctrl.throttle < 0.05) {
      v.gear = 'N';
      v.gearIdx = 0;
      v.rpmRatio = THREE.MathUtils.damp(v.rpmRatio, 0.13, 8, dt);
    } else if (this.manualGearbox) {
      v.gear = v.gearIdx === -1 ? 'R' : v.gearIdx === 0 ? 'N' : String(v.gearIdx);
      const gearRatio = Math.max(1, v.gearIdx);
      const maxForGear = (spec.maxSpeed / 6) * gearRatio;
      v.rpmRatio = THREE.MathUtils.clamp(0.18 + (Math.abs(vLong) / Math.max(4, maxForGear)) * 0.78, 0.14, 1.0);
    } else {
      const speedNorm = Math.min(1, Math.max(0, vLong) / spec.maxSpeed);
      const prevG = v.gearIdx;
      const gIdx = Math.min(5, Math.floor(speedNorm * 6));
      v.gearIdx = gIdx + 1;
      v.gear = String(v.gearIdx);
      if (v.isPlayer && prevG > 0 && v.gearIdx > prevG) this.audio.playGearShift();
      const gearLow = gIdx / 6;
      const inGear = (speedNorm - gearLow) / (1 / 6);
      v.rpmRatio = THREE.MathUtils.damp(v.rpmRatio, THREE.MathUtils.clamp(0.24 + inGear * 0.72 + ctrl.throttle * 0.06, 0.14, 0.99), 10, dt);
    }

    v.wheelSpin += (vLong / spec.wheelRadius) * dt;

    // 3-Stage Engine Damage: Steam -> Dark Oil Smoke -> Fire + Scorch
    if (v.damage.engine > 0.30) {
      v.fireTimer += dt;
      const hx = v.x + fwdX * (spec.length * 0.36);
      const hz = v.z + fwdZ * (spec.length * 0.36);
      if (v.fireTimer > (v.onFire ? 0.045 : 0.095)) {
        v.fireTimer = 0;
        if (v.onFire) {
          this.vfx.emitPuff('smoke', hx + (Math.random() - 0.5) * 0.6, v.y + 0.75, hz + (Math.random() - 0.5) * 0.6, v.vx * 0.1 + (Math.random() - 0.5) * 0.7, 2.2 + Math.random() * 1.4, v.vz * 0.1 + (Math.random() - 0.5) * 0.7, 1.05, 3.2, 2.4, 0x1e1f22);
          this.vfx.emitPuff('fire', hx + (Math.random() - 0.5) * 0.5, v.y + 0.42, hz + (Math.random() - 0.5) * 0.5, v.vx * 0.08 + (Math.random() - 0.5) * 0.45, 2.4 + Math.random() * 1.6, v.vz * 0.08 + (Math.random() - 0.5) * 0.45, 0.85, 0.95, 0.45, Math.random() < 0.38 ? 0xffe46b : 0xff6b1a);
          if (Math.random() < 0.35) this.vfx.emitSparks(hx, v.y + 0.5, hz, 2, v.vx * 0.1, 4.5, v.vz * 0.1, 5.5);
          v.visual.fireLight.intensity = 6 + Math.random() * 9;
          v.visual.scorchFront(0.015);
        } else if (v.damage.engine > 0.52) {
          this.vfx.emitPuff('smoke', hx, v.y + 0.62, hz, v.vx * 0.12 + (Math.random() - 0.5) * 0.4, 1.85, v.vz * 0.12 + (Math.random() - 0.5) * 0.4, 0.65, 2.0, 1.8, 0x45494f);
        } else {
          this.vfx.emitPuff('steam', hx, v.y + 0.58, hz, v.vx * 0.15 + (Math.random() - 0.5) * 0.3, 1.7, v.vz * 0.15 + (Math.random() - 0.5) * 0.3, 0.52, 1.8, 1.35, 0xe8edf2);
        }
      }
    } else {
      v.visual.fireLight.intensity = 0;
    }

    // Sync Visual Mesh
    v.visual.root.position.set(v.x, v.y, v.z);
    v.visual.root.rotation.y = v.yaw;
    v.visual.bodyGroup.rotation.set(v.pitch, 0, v.roll);
    v.visual.steeringWheelMesh.rotation.z = -v.steerAngle * 3.8;
    v.visual.shadowMesh.position.y = avgGroundY - v.y + 0.04;

    const restWheelY = -spec.cgHeight + spec.wheelRadius;
    for (let i = 0; i < 4; i++) {
      const wg = v.visual.wheelGroups[i];
      if (!v.visual.wheelDetached[i]) {
        wg.position.y = restWheelY + v.wheelComp[i];
        wg.rotation.y = (i < 2 ? v.steerAngle : 0) + v.wheelToeBend[i];
        wg.rotation.z = v.wheelCamberBend[i];
        v.visual.wheelSpinGroups[i].rotation.x = v.wheelSpin;
      }
    }
    for (const extra of v.visual.extraRearSpinGroups) {
      extra.rotation.x = v.wheelSpin;
    }
    v.visual.setBrakeLights(ctrl.brake > 0.05 && !isReversing, isReversing);
  }

  private resolveStaticCollisions(v: VehicleBody) {
    const hw = v.spec.width * 0.5;
    const hl = v.spec.length * 0.5;
    const cosY = Math.cos(v.yaw);
    const sinY = Math.sin(v.yaw);
    const fwdX = -sinY;
    const fwdZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;

    const samplePts: Array<[number, number]> = [
      [-hw * 0.92, -hl * 0.94], [0, -hl], [hw * 0.92, -hl * 0.94],
      [-hw, 0], [hw, 0],
      [-hw * 0.92, hl * 0.94], [0, hl], [hw * 0.92, hl * 0.94],
    ];

    const cols = this.world.colliders;
    for (let c = 0; c < cols.length; c++) {
      const col = cols[c];
      if (v.y - v.spec.cgHeight > col.cy + col.hy + 0.1) continue;
      if (col.kind === 'pillar' || col.kind === 'bollard') {
        this.resolvePillarCollision(v, col, samplePts, fwdX, fwdZ, rightX, rightZ);
        continue;
      }
      const cCos = Math.cos(-col.rotY);
      const cSin = Math.sin(-col.rotY);
      let deepest = 0;
      let hitWx = 0;
      let hitWz = 0;
      let hitNx = 0;
      let hitNz = 0;

      for (let p = 0; p < samplePts.length; p++) {
        const lx = samplePts[p][0];
        const lz = samplePts[p][1];
        const wx = v.x + lx * rightX + lz * (-fwdX);
        const wz = v.z + lx * rightZ + lz * (-fwdZ);
        const dx = wx - col.cx;
        const dz = wz - col.cz;
        const bx = dx * cCos - dz * cSin;
        const bz = dx * cSin + dz * cCos;
        if (Math.abs(bx) < col.hx && Math.abs(bz) < col.hz) {
          const penX = col.hx - Math.abs(bx);
          const penZ = col.hz - Math.abs(bz);
          const pen = Math.min(penX, penZ);
          if (pen > deepest) {
            deepest = pen;
            hitWx = wx;
            hitWz = wz;
            const nbx = penX < penZ ? Math.sign(bx) : 0;
            const nbz = penX < penZ ? 0 : Math.sign(bz);
            const wCos = Math.cos(col.rotY);
            const wSin = Math.sin(col.rotY);
            hitNx = nbx * wCos - nbz * wSin;
            hitNz = nbx * wSin + nbz * wCos;
          }
        }
      }
      if (deepest > 0) {
        this.applyWallImpulseAndCrumple(v, hitWx, hitWz, hitNx, hitNz, deepest, col.restitution, col.friction);
      }
    }
  }

  private resolvePillarCollision(
    v: VehicleBody,
    col: StaticBoxCollider,
    samplePts: Array<[number, number]>,
    fwdX: number,
    fwdZ: number,
    rightX: number,
    rightZ: number
  ) {
    const rad = col.hx;
    const dx = v.x - col.cx;
    const dz = v.z - col.cz;
    const maxR = Math.hypot(v.spec.width, v.spec.length) * 0.5 + rad;
    if (dx * dx + dz * dz > maxR * maxR) return;

    let bestDist = Infinity;
    let hitWx = 0;
    let hitWz = 0;
    for (let p = 0; p < samplePts.length; p++) {
      const wx = v.x + samplePts[p][0] * rightX + samplePts[p][1] * (-fwdX);
      const wz = v.z + samplePts[p][0] * rightZ + samplePts[p][1] * (-fwdZ);
      const d = Math.hypot(wx - col.cx, wz - col.cz);
      if (d < bestDist) {
        bestDist = d;
        hitWx = wx;
        hitWz = wz;
      }
    }
    const pen = rad + 0.35 - bestDist;
    if (pen <= 0) return;
    const hitNx = (hitWx - col.cx) / (bestDist || 0.001);
    const hitNz = (hitWz - col.cz) / (bestDist || 0.001);
    this.applyWallImpulseAndCrumple(v, hitWx, hitWz, hitNx, hitNz, pen, col.restitution, col.friction);
  }

  private applyWallImpulseAndCrumple(
    v: VehicleBody,
    hitWx: number,
    hitWz: number,
    hitNx: number,
    hitNz: number,
    pen: number,
    restitution: number,
    friction: number
  ) {
    v.x += hitNx * pen;
    v.z += hitNz * pen;
    const rx = hitWx - v.x;
    const rz = hitWz - v.z;
    const vpX = v.vx + v.yawRate * rz;
    const vpZ = v.vz - v.yawRate * rx;
    const vn = vpX * hitNx + vpZ * hitNz;
    if (vn >= 0) return;

    const inertia = (v.spec.mass * (v.spec.length ** 2 + v.spec.width ** 2)) / 10.5;
    const rCrossN = rx * hitNz - rz * hitNx;
    const invEffMass = 1 / v.spec.mass + (rCrossN * rCrossN) / inertia;
    const jn = (-(1 + restitution) * vn) / invEffMass;
    v.vx += (jn * hitNx) / v.spec.mass;
    v.vz += (jn * hitNz) / v.spec.mass;
    v.yawRate += (-rCrossN * jn) / inertia;

    const tx = -hitNz;
    const tz = hitNx;
    const vt = vpX * tx + vpZ * tz;
    const jt = THREE.MathUtils.clamp(-vt / invEffMass, -jn * friction, jn * friction);
    v.vx += (jt * tx) / v.spec.mass;
    v.vz += (jt * tz) / v.spec.mass;

    const impactSpeed = -vn;
    const scrapeSpeed = Math.abs(vt);

    if (scrapeSpeed > 3.5) {
      if (v.isPlayer) {
        this.scrapeIntensity = Math.max(this.scrapeIntensity, Math.min(1, scrapeSpeed / 18));
        const now = performance.now();
        if (now - this.lastScrapeRumbleAt > 70) {
          this.lastScrapeRumbleAt = now;
          const buzz = THREE.MathUtils.clamp(scrapeSpeed / 22, 0.14, 0.68);
          this.triggerRumble(buzz * 0.30, buzz, 75);
        }
      }
      this.vfx.emitSparks(hitWx, v.y + 0.05, hitWz, 5, v.vx * 0.4, 2.2, v.vz * 0.4, 11);
    }

    if (impactSpeed > 1.8 || scrapeSpeed > 8.5) {
      const cosY = Math.cos(v.yaw);
      const sinY = Math.sin(v.yaw);
      const fwdX = -sinY;
      const fwdZ = -cosY;
      const rightX = cosY;
      const rightZ = -sinY;
      const localPt = this._v1.set(rx * rightX + rz * rightZ, 0.04, -(rx * fwdX + rz * fwdZ));
      const localNorm = this._v2.set(hitNx * rightX + hitNz * rightZ, 0.08, -(hitNx * fwdX + hitNz * fwdZ)).normalize();
      const localTan = this._v3.set(tx * rightX + tz * rightZ, 0, -(tx * fwdX + tz * fwdZ)).normalize();
      this.applyStructuralDamage(v, localPt, localNorm, impactSpeed, scrapeSpeed, localTan, hitWx, hitWz);
    }
  }

  private resolveVehiclePairCollision(a: VehicleBody, b: VehicleBody) {
    const rA = Math.hypot(a.spec.width, a.spec.length) * 0.5;
    const rB = Math.hypot(b.spec.width, b.spec.length) * 0.5;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const distSq = dx * dx + dz * dz;
    if (distSq > (rA + rB) * (rA + rB)) return;

    const dist = Math.sqrt(distSq) || 0.001;
    const nx = dx / dist;
    const nz = dz / dist;
    const projA = Math.abs(nx * Math.cos(a.yaw) + nz * -Math.sin(a.yaw)) * (a.spec.width * 0.5) + Math.abs(nx * -Math.sin(a.yaw) + nz * -Math.cos(a.yaw)) * (a.spec.length * 0.5);
    const projB = Math.abs(nx * Math.cos(b.yaw) + nz * -Math.sin(b.yaw)) * (b.spec.width * 0.5) + Math.abs(nx * -Math.sin(b.yaw) + nz * -Math.cos(b.yaw)) * (b.spec.length * 0.5);

    const overlap = projA + projB - dist;
    if (overlap <= 0) return;

    const totalMass = a.spec.mass + b.spec.mass;
    const shareA = b.spec.mass / totalMass;
    const shareB = a.spec.mass / totalMass;
    a.x -= nx * overlap * shareA;
    a.z -= nz * overlap * shareA;
    b.x += nx * overlap * shareB;
    b.z += nz * overlap * shareB;

    const hitWx = a.x + nx * projA;
    const hitWz = a.z + nz * projA;
    const rAx = hitWx - a.x;
    const rAz = hitWz - a.z;
    const rBx = hitWx - b.x;
    const rBz = hitWz - b.z;
    const relVx = (b.vx + b.yawRate * rBz) - (a.vx + a.yawRate * rAz);
    const relVz = (b.vz - b.yawRate * rBx) - (a.vz - a.yawRate * rAx);
    const vn = relVx * nx + relVz * nz;
    if (vn >= 0) return;

    const iA = (a.spec.mass * (a.spec.length ** 2 + a.spec.width ** 2)) / 10.5;
    const iB = (b.spec.mass * (b.spec.length ** 2 + b.spec.width ** 2)) / 10.5;
    const rACrossN = rAx * nz - rAz * nx;
    const rBCrossN = rBx * nz - rBz * nx;
    const invMassSum = 1 / a.spec.mass + 1 / b.spec.mass + (rACrossN ** 2) / iA + (rBCrossN ** 2) / iB;
    const j = (-(1 + 0.16) * vn) / invMassSum;

    a.vx -= (j * nx) / a.spec.mass;
    a.vz -= (j * nz) / a.spec.mass;
    a.yawRate += (rACrossN * j) / iA;
    b.vx += (j * nx) / b.spec.mass;
    b.vz += (j * nz) / b.spec.mass;
    b.yawRate -= (rBCrossN * j) / iB;

    const tx = -nz;
    const tz = nx;
    const vt = relVx * tx + relVz * tz;
    const impactSpeed = -vn;
    if (impactSpeed > 1.8) {
      this.deformCarFromWorldHit(a, hitWx, hitWz, -nx, -nz, impactSpeed * (0.45 + shareA * 0.9), Math.abs(vt), tx, tz);
      this.deformCarFromWorldHit(b, hitWx, hitWz, nx, nz, impactSpeed * (0.45 + shareB * 0.9), Math.abs(vt), tx, tz);
    }
  }

  private deformCarFromWorldHit(
    v: VehicleBody,
    hitWx: number,
    hitWz: number,
    inwardNx: number,
    inwardNz: number,
    impactSpeed: number,
    scrapeSpeed: number,
    tx: number,
    tz: number
  ) {
    const cosY = Math.cos(v.yaw);
    const sinY = Math.sin(v.yaw);
    const fwdX = -sinY;
    const fwdZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;
    const rx = hitWx - v.x;
    const rz = hitWz - v.z;
    const localPt = this._v1.set(rx * rightX + rz * rightZ, 0.06, -(rx * fwdX + rz * fwdZ));
    const localDir = this._v2.set(inwardNx * rightX + inwardNz * rightZ, 0.08, -(inwardNx * fwdX + inwardNz * fwdZ)).normalize();
    const localTan = this._v3.set(tx * rightX + tz * rightZ, 0, -(tx * fwdX + tz * fwdZ)).normalize();
    this.applyStructuralDamage(v, localPt, localDir, impactSpeed, scrapeSpeed, localTan, hitWx, hitWz);
  }

  private applyStructuralDamage(
    v: VehicleBody,
    localPt: THREE.Vector3,
    localDir: THREE.Vector3,
    impactSpeed: number,
    scrapeSpeed: number,
    localTan?: THREE.Vector3,
    hitWx?: number,
    hitWz?: number
  ) {
    const normSpeed = THREE.MathUtils.clamp(impactSpeed / 26, 0.04, 1.35);
    const scrapeStrength = THREE.MathUtils.clamp((scrapeSpeed - 6) / 38, 0, 0.24);
    const strength = normSpeed * 0.38;
    const radius = 1.05 + normSpeed * 0.95;
    const hl = v.spec.length * 0.5;
    const hw = v.spec.width * 0.5;

    let zone: keyof DamageZones = 'front';
    if (localPt.z < -hl * 0.42) {
      zone = 'front';
      v.damage.front = Math.min(1, v.damage.front + normSpeed * 0.48);
      v.damage.engine = Math.min(1, v.damage.engine + normSpeed * 0.35);
      v.damage.glass = Math.min(1, v.damage.glass + (impactSpeed > 14 ? normSpeed * 0.42 : 0));
    } else if (localPt.z > hl * 0.42) {
      zone = 'rear';
      v.damage.rear = Math.min(1, v.damage.rear + normSpeed * 0.48);
    } else if (localPt.x < -hw * 0.35) {
      zone = 'left';
      v.damage.left = Math.min(1, v.damage.left + normSpeed * 0.52);
      v.damage.glass = Math.min(1, v.damage.glass + normSpeed * 0.32);
    } else if (localPt.x > hw * 0.35) {
      zone = 'right';
      v.damage.right = Math.min(1, v.damage.right + normSpeed * 0.52);
      v.damage.glass = Math.min(1, v.damage.glass + normSpeed * 0.32);
    } else if (localPt.y < 0) {
      zone = 'front';
      v.damage.engine = Math.min(1, v.damage.engine + normSpeed * 0.25);
    } else {
      zone = 'roof';
      v.damage.roof = Math.min(1, v.damage.roof + normSpeed * 0.42);
      v.damage.glass = Math.min(1, v.damage.glass + normSpeed * 0.5);
    }

    v.visual.deformVertexImpact(localPt, localDir, strength, radius, zone, localTan, scrapeStrength);

    // Wheel damage + alignment bend + real HUB DETACHMENT on massive corner hits!
    const wheelCoords: Array<[number, number]> = [
      [-v.spec.trackWidth * 0.5, -v.spec.wheelBase * 0.5],
      [v.spec.trackWidth * 0.5, -v.spec.wheelBase * 0.5],
      [-v.spec.trackWidth * 0.5, v.spec.wheelBase * 0.5],
      [v.spec.trackWidth * 0.5, v.spec.wheelBase * 0.5],
    ];
    const wx = hitWx ?? v.x;
    const wz = hitWz ?? v.z;
    const quat = this._q1.setFromAxisAngle(this._axis, v.yaw);

    for (let i = 0; i < 4; i++) {
      const distW = Math.hypot(localPt.x - wheelCoords[i][0], localPt.z - wheelCoords[i][1]);
      if (distW < 1.5) {
        const wAmt = (1 - distW / 1.5) * normSpeed;
        v.damage.wheels[i] = Math.min(1, v.damage.wheels[i] + wAmt * 0.62);
        v.wheelToeBend[i] = THREE.MathUtils.clamp(v.wheelToeBend[i] + (Math.random() - 0.5) * wAmt * 0.28, -0.32, 0.32);
        v.wheelCamberBend[i] = THREE.MathUtils.clamp(v.wheelCamberBend[i] + (i % 2 === 0 ? 1 : -1) * wAmt * 0.24, -0.30, 0.30);

        if (v.damage.wheels[i] > 0.80 && !v.visual.wheelDetached[i]) {
          v.visual.wheelDetached[i] = true;
          v.visual.detachedFlags.wheels[i] = true;
          v.visual.wheelGroups[i].visible = false;
          this.audio.playWheelSnap();
          const tireGeo = new THREE.CylinderGeometry(v.spec.wheelRadius, v.spec.wheelRadius, v.spec.wheelWidth, 16);
          tireGeo.rotateZ(Math.PI / 2);
          const tireMat = new THREE.MeshStandardMaterial({ color: 0x1a1d22, roughness: 0.84, metalness: 0.15 });
          this.vfx.spawnDetachedDebris(
            tireGeo, tireMat,
            wx, v.y + 0.05, wz, quat,
            v.vx * 0.4 + (i % 2 === 0 ? -5.5 : 5.5), 4.5 + Math.random() * 3.5, v.vz * 0.4 + (Math.random() - 0.5) * 6,
            v.spec.wheelRadius, false
          );
          tireGeo.dispose();
        }
      }
    }

    if (v.damage.front > 0.55) v.visual.headlightMats.forEach((m) => (m.emissiveIntensity = 0.15));
    if (v.damage.engine > 0.68) v.onFire = true;
    if (v.damage.engine > 0.94) v.engineStalled = true;

    // Detach panels: bumpers, hood, trunk, doors, spoiler!
    const detach = (flag: keyof Omit<CarVisual['detachedFlags'], 'wheels'>, mesh: THREE.Mesh, upSpd: number, spread: number, rad = 0.24) => {
      v.visual.detachedFlags[flag] = true;
      mesh.visible = false;
      this.vfx.spawnDetachedDebris(
        mesh.geometry, mesh.material as THREE.Material,
        wx, v.y + 0.35, wz, quat,
        v.vx * 0.4 + (Math.random() - 0.5) * spread, upSpd + Math.random() * 4, v.vz * 0.4 + (Math.random() - 0.5) * spread,
        rad
      );
    };

    if (v.damage.front > 0.48 && !v.visual.detachedFlags.frontBumper) detach('frontBumper', v.visual.frontBumperMesh, 5.5, 9, 0.22);
    if (v.damage.front > 0.72 && !v.visual.detachedFlags.hood && v.visual.hoodMesh.visible) detach('hood', v.visual.hoodMesh, 8.8, 10, 0.26);
    if (v.damage.rear > 0.52 && !v.visual.detachedFlags.rearBumper) detach('rearBumper', v.visual.rearBumperMesh, 5.0, 8, 0.22);
    if (v.damage.rear > 0.68 && !v.visual.detachedFlags.trunk && v.visual.trunkMesh.visible) detach('trunk', v.visual.trunkMesh, 7.5, 9, 0.24);
    if (v.damage.left > 0.66 && !v.visual.detachedFlags.doorL) detach('doorL', v.visual.doorLMesh, 4.8, 10, 0.26);
    if (v.damage.right > 0.66 && !v.visual.detachedFlags.doorR) detach('doorR', v.visual.doorRMesh, 4.8, 10, 0.26);
    if (v.damage.rear > 0.68 && v.visual.spoilerMesh && !v.visual.detachedFlags.spoiler) detach('spoiler', v.visual.spoilerMesh, 7.2, 8, 0.18);

    // VFX bursts
    const sparkCount = Math.min(120, Math.floor(18 + impactSpeed * 3.4));
    this.vfx.emitSparks(wx, v.y + 0.18, wz, sparkCount, v.vx * 0.32, 3.8, v.vz * 0.32, 18 + Math.min(12, impactSpeed * 0.4));
    if (impactSpeed > 6.5) this.vfx.emitCrashBlast(wx, v.y, wz, normSpeed);
    if (impactSpeed > 8.5) {
      this.vfx.emitGlass(wx, v.y + 0.65, wz, Math.min(46, Math.floor(impactSpeed * 1.45)), v.vx * 0.3, 4.0, v.vz * 0.3);
      this.vfx.spawnPaintScrapBurst(wx, v.y + 0.32, wz, v.spec.paintColor, Math.min(11, Math.floor(impactSpeed * 0.38)), v.vx * 0.28, 3.0, v.vz * 0.28);
    }

    const gForce = impactSpeed * 2.15;
    if (v.isPlayer && impactSpeed > 3.2) {
      this.impacts++;
      this.lastImpactG = Math.round(gForce * 10) / 10;
      this.lastImpactSpeedKmh = Math.round(impactSpeed * 3.6);
      this.lastImpactZone = zone.toUpperCase();
      this.lastImpactAt = performance.now();
      if (this.lastImpactG > this.peakG) this.peakG = this.lastImpactG;
      if (this.lastImpactG > this.bestG) {
        this.bestG = this.lastImpactG;
        try { localStorage.setItem('crashlab_best_g', String(this.bestG)); } catch { /* ignore */ }
      }
      this.camShake = Math.max(this.camShake, Math.min(1.05, impactSpeed * 0.044));
      if (impactSpeed > 15 && this.timeScale >= 1) this.hitStopTimer = Math.max(this.hitStopTimer, 0.26);
      if (impactSpeed > 18) this.hazardsOn = true; // realistic auto-hazards after severe crash!
      this.impactCamPoint.set(wx, v.y + 0.3, wz);
      if (this.cameraMode === 'impact' && impactSpeed > 8) this.impactCamTimer = 2.8;
    }

    this.audio.playImpact(Math.min(1.25, impactSpeed / 22), impactSpeed > 12);
    this.triggerImpactRumble(v, localPt, impactSpeed);
    v.pitchVel += localDir.z * normSpeed * 3.2;
    v.rollVel += localDir.x * normSpeed * 3.4;
  }

  private stepProps(dt: number) {
    for (let i = 0; i < this.props.length; i++) {
      const p = this.props[i];
      for (const v of this.vehicles) {
        const dx = p.x - v.x;
        const dz = p.z - v.z;
        const hitR = v.spec.width * 0.56 + p.radius;
        if (dx * dx + dz * dz < hitR * hitR && Math.abs(p.y - v.y) < 1.65) {
          const d = Math.hypot(dx, dz) || 0.01;
          const nx = dx / d;
          const nz = dz / d;
          p.x += nx * (hitR - d);
          p.z += nz * (hitR - d);
          const vSpd = Math.hypot(v.vx, v.vz);
          const boost = Math.max(3.5, vSpd * 1.25);
          p.vx = v.vx * 0.8 + nx * boost + (Math.random() - 0.5) * 2.5;
          p.vz = v.vz * 0.8 + nz * boost + (Math.random() - 0.5) * 2.5;
          p.vy = Math.max(p.vy, 2.2 + Math.min(7, vSpd * 0.25));
          p.wx = (Math.random() - 0.5) * 14;
          p.wz = (Math.random() - 0.5) * 14;
          if (vSpd > 6) this.vfx.emitSparks(p.x, p.y, p.z, 3, p.vx * 0.3, 2, p.vz * 0.3, 7);
        }
      }
      p.vy -= 18 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const gy = querySurfaceInfo(p.x, p.z, this.mapId).height + p.halfH;
      if (p.y < gy) {
        p.y = gy;
        p.vy = Math.abs(p.vy) > 1.2 ? -p.vy * 0.38 : 0;
        p.vx *= 0.88;
        p.vz *= 0.88;
        p.wx *= 0.86;
        p.wz *= 0.86;
      }
      p.mesh.position.set(p.x, p.y, p.z);
      p.mesh.rotation.x += p.wx * dt;
      p.mesh.rotation.z += p.wz * dt;
    }
  }

  private updateCamera(dt: number) {
    const v = this.playerVehicle;
    const speed = Math.hypot(v.vx, v.vz);
    const cosY = Math.cos(v.yaw);
    const sinY = Math.sin(v.yaw);
    const fwdX = -sinY;
    const fwdZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;

    const targetFov = this.cameraMode === 'hood' || this.cameraMode === 'interior' ? 74 : this.cameraMode === 'bumper' ? 78 : 60 + Math.min(18, speed * 0.34);
    this.camFov = THREE.MathUtils.damp(this.camFov, targetFov, 6, dt);
    if (Math.abs(this.camera.fov - this.camFov) > 0.05) {
      this.camera.fov = this.camFov;
      this.camera.updateProjectionMatrix();
    }

    if (this.cameraMode === 'hood') {
      const hx = v.x + fwdX * 0.35;
      const hz = v.z + fwdZ * 0.35;
      const hy = v.y + v.spec.roofHeight - 0.14;
      this.camPos.set(hx, hy, hz);
      this.camLook.set(hx + fwdX * 14, hy - 0.25 + v.pitch * 4, hz + fwdZ * 14);
    } else if (this.cameraMode === 'interior') {
      const driverX = v.x - rightX * v.spec.width * 0.22 - fwdX * (v.spec.cabinStart + 0.85);
      const driverZ = v.z - rightZ * v.spec.width * 0.22 - fwdZ * (v.spec.cabinStart + 0.85);
      const driverY = v.y + v.spec.beltHeight + (v.spec.roofHeight - v.spec.beltHeight) * 0.56;
      this.camPos.set(driverX, driverY, driverZ);
      this.camLook.set(driverX + fwdX * 18, driverY - 0.4 + v.pitch * 6, driverZ + fwdZ * 18);
    } else if (this.cameraMode === 'bumper') {
      const bx = v.x + fwdX * (v.spec.length * 0.5 + 0.25);
      const bz = v.z + fwdZ * (v.spec.length * 0.5 + 0.25);
      const by = v.y - v.spec.cgHeight + v.spec.clearance + 0.28;
      this.camPos.set(bx, by, bz);
      this.camLook.set(bx + fwdX * 20, by + 0.1, bz + fwdZ * 20);
    } else if (this.cameraMode === 'orbit') {
      const ox = Math.sin(this.orbitYaw) * Math.cos(this.orbitPitch) * this.orbitDist;
      const oz = Math.cos(this.orbitYaw) * Math.cos(this.orbitPitch) * this.orbitDist;
      const oy = Math.sin(this.orbitPitch) * this.orbitDist;
      const tPos = this._v4.set(v.x + ox, v.y + oy + 0.6, v.z + oz);
      this.camPos.lerp(tPos, 1 - Math.exp(-9 * dt));
      this.camLook.set(v.x, v.y + 0.35, v.z);
    } else if (this.cameraMode === 'impact' && this.impactCamTimer > 0) {
      this.impactCamTimer -= dt;
      const ang = this.impactCamTimer * 0.55;
      const tPos = this._v4.set(
        this.impactCamPoint.x + Math.sin(ang) * 8.2,
        this.impactCamPoint.y + 2.4,
        this.impactCamPoint.z + Math.cos(ang) * 8.2
      );
      this.camPos.lerp(tPos, 1 - Math.exp(-4.5 * dt));
      this.camLook.lerp(this._v1.set(v.x, v.y + 0.2, v.z), 1 - Math.exp(-6 * dt));
    } else {
      const velBlend = speed > 4 ? THREE.MathUtils.clamp((speed - 4) / 22, 0, 0.42) : 0;
      const velDirX = speed > 0.5 ? v.vx / speed : fwdX;
      const velDirZ = speed > 0.5 ? v.vz / speed : fwdZ;
      const dirX = THREE.MathUtils.lerp(fwdX, velDirX, velBlend);
      const dirZ = THREE.MathUtils.lerp(fwdZ, velDirZ, velBlend);
      const dLen = Math.hypot(dirX, dirZ) || 1;
      const ndx = dirX / dLen;
      const ndz = dirZ / dLen;

      const sizeMult = v.spec.length > 7 ? 1.55 : v.spec.length > 5.3 ? 1.15 : 1.0;
      const chaseDist = (7.4 + Math.min(2.3, speed * 0.045)) * sizeMult;
      const chaseH = (2.42 + v.spec.height * 0.36) * (v.spec.length > 7 ? 1.25 : 1.0);
      const tPos = this._v4.set(v.x - ndx * chaseDist, v.y + chaseH, v.z - ndz * chaseDist);
      const gy = querySurfaceInfo(tPos.x, tPos.z, this.mapId).height;
      if (tPos.y < gy + 1.4) tPos.y = gy + 1.4;
      this.camPos.lerp(tPos, 1 - Math.exp(-7.5 * dt));
      const tLook = this._v1.set(v.x + ndx * 4.2, v.y + 0.55, v.z + ndz * 4.2);
      this.camLook.lerp(tLook, 1 - Math.exp(-11 * dt));
    }

    let sx = 0;
    let sy = 0;
    if (this.camShake > 0.004) {
      sx = (Math.random() - 0.5) * this.camShake;
      sy = (Math.random() - 0.5) * this.camShake;
      this.camShake *= Math.exp(-8.5 * dt);
    } else {
      this.camShake = 0;
    }

    this.camera.position.set(this.camPos.x + sx, this.camPos.y + sy, this.camPos.z);
    this.camera.lookAt(this.camLook);
  }

  private pushHud() {
    const v = this.playerVehicle;
    const speedKmh = Math.round(Math.hypot(v.vx, v.vz) * 3.6);
    const dmgAvg = (v.damage.front + v.damage.rear + v.damage.left + v.damage.right + v.damage.roof + v.damage.engine) / 6;
    const integrityPct = Math.max(0, Math.round((1 - dmgAvg) * 100));
    const f = v.visual.detachedFlags;
    const partsDetached =
      (f.hood ? 1 : 0) + (f.trunk ? 1 : 0) + (f.doorL ? 1 : 0) + (f.doorR ? 1 : 0) +
      (f.frontBumper ? 1 : 0) + (f.rearBumper ? 1 : 0) + (f.spoiler ? 1 : 0) +
      f.wheels.filter(Boolean).length;

    this.onHudUpdate({
      speedKmh,
      rpmRatio: v.rpmRatio,
      gear: v.gear,
      impacts: this.impacts,
      peakG: this.peakG,
      bestG: this.bestG,
      damage: { ...v.damage, wheels: [...v.damage.wheels] as [number, number, number, number] },
      wheelsDetached: [...v.visual.wheelDetached] as [boolean, boolean, boolean, boolean],
      partsDetached,
      integrityPct,
      onFire: v.onFire,
      engineStalled: v.engineStalled,
      flipped: v.flipped,
      hazardsOn: this.hazardsOn,
      lastImpactG: this.lastImpactG,
      lastImpactSpeedKmh: this.lastImpactSpeedKmh,
      lastImpactZone: this.lastImpactZone,
      lastImpactAt: this.lastImpactAt,
      timeScale: this.timeScale,
      showBeams: this.showBeams,
      surface: v.surface,
      longG: v.longG,
      latG: v.latG,
      driftAngleDeg: v.driftAngleDeg,
      wheelLoads: [...v.wheelLoads] as [number, number, number, number],
      wheelSlips: [...v.wheelSlips] as [number, number, number, number],
      drivetrain: v.drivetrain,
      tcEnabled: this.tcEnabled,
      absEnabled: this.absEnabled,
      manualGearbox: this.manualGearbox,
      pitchDeg: THREE.MathUtils.radToDeg(v.pitch),
      rollDeg: THREE.MathUtils.radToDeg(v.roll),
      chassisFlexPct: v.visual.getChassisFlexPct(),
      trafficMode: this.trafficMode,
      cameraMode: this.cameraMode,
      mapId: this.mapId,
      timeOfDay: this.timeOfDay,
      vehicleType: this.currentVehicleType,
      gamepadConnected: this.gamepadConnected,
      gamepadName: this.gamepadName,
    });
  }

  public dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    this.resizeObserver.disconnect();
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('gamepadconnected', this.onGamepadConnected);
    window.removeEventListener('gamepaddisconnected', this.onGamepadDisconnected);
    const dom = this.renderer.domElement;
    dom.removeEventListener('pointerdown', this.onPointerDown);
    dom.removeEventListener('pointermove', this.onPointerMove);
    dom.removeEventListener('wheel', this.onWheel);
    dom.removeEventListener('webglcontextlost', this.onContextLost);
    dom.removeEventListener('webglcontextrestored', this.onContextRestored);

    for (const v of this.vehicles) v.visual.dispose();
    this.propDisposables.forEach((d) => d.dispose());
    this.vfx.dispose();
    this.world.dispose();
    this.textures.dispose();
    this.audio.dispose();
    this.renderer.dispose();
    if (dom.parentNode === this.container) this.container.removeChild(dom);
  }
}
