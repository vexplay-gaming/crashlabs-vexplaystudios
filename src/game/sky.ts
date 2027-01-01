import * as THREE from 'three';
import { TimeOfDay } from './types';

export interface SkySystem {
  mesh: THREE.Mesh;
  sunDir: THREE.Vector3;
  setTimeOfDay: (tod: TimeOfDay, isGrid: boolean) => void;
  update: (elapsed: number, camPos: THREE.Vector3) => void;
  dispose: () => void;
}

const VERT = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const FRAG = /* glsl */ `
  varying vec3 vWorldDir;
  uniform vec3 uTopColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uGroundColor;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uCloudColor;
  uniform float uCloudAlpha;
  uniform float uStarAlpha;
  uniform float uTime;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p = p * 2.03 + vec2(13.1, 7.7);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    float y = dir.y;

    // Sky vertical gradient (Rayleigh + horizon haze)
    vec3 col;
    if (y >= 0.0) {
      float h = pow(1.0 - y, 2.8);
      col = mix(uTopColor, uHorizonColor, h);
    } else {
      col = mix(uHorizonColor, uGroundColor, clamp(-y * 4.5, 0.0, 1.0));
    }

    // Mie sun scattering glow + crisp solar disc
    float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
    col += uSunColor * pow(sunDot, 12.0) * 0.28;
    col += uSunColor * pow(sunDot, 140.0) * 0.55;
    col += uSunColor * smoothstep(0.9985, 0.9996, sunDot) * 2.2;

    // Procedural drifting clouds above horizon
    if (y > 0.02 && uCloudAlpha > 0.01) {
      vec2 uv = dir.xz / (y + 0.18) * 1.45 + vec2(uTime * 0.008, uTime * 0.003);
      float c = fbm(uv);
      float cloud = smoothstep(0.46, 0.78, c);
      float fade = smoothstep(0.02, 0.22, y);
      float sunLit = 0.78 + 0.32 * pow(sunDot, 3.0);
      col = mix(col, uCloudColor * sunLit, cloud * fade * uCloudAlpha);
    }

    // Crisp subtle starfield at night
    if (y > 0.05 && uStarAlpha > 0.01) {
      vec2 sUv = floor(dir.xz / (y + 0.35) * 165.0);
      float st = hash(sUv);
      if (st > 0.9955) {
        float b = smoothstep(0.9955, 1.0, st) * smoothstep(0.05, 0.28, y);
        col += vec3(0.85, 0.90, 1.0) * b * uStarAlpha;
      }
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

export function createSkySystem(): SkySystem {
  const geo = new THREE.SphereGeometry(680, 40, 24);
  const sunDir = new THREE.Vector3(0.56, 0.62, 0.44).normalize();

  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTopColor: { value: new THREE.Color(0x2867ab) },
      uHorizonColor: { value: new THREE.Color(0xc5dced) },
      uGroundColor: { value: new THREE.Color(0x8e7c66) },
      uSunDir: { value: sunDir.clone() },
      uSunColor: { value: new THREE.Color(0xfff1d0) },
      uCloudColor: { value: new THREE.Color(0xf7f9fc) },
      uCloudAlpha: { value: 0.48 },
      uStarAlpha: { value: 0.0 },
      uTime: { value: 0.0 },
    },
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;

  const setTimeOfDay = (tod: TimeOfDay, isGrid: boolean) => {
    if (tod === 'day') {
      sunDir.set(0.55, 0.62, 0.44).normalize();
      mat.uniforms.uTopColor.value.setHex(isGrid ? 0x3b5878 : 0x2867ab);
      mat.uniforms.uHorizonColor.value.setHex(isGrid ? 0x9aa8b5 : 0xc5dced);
      mat.uniforms.uGroundColor.value.setHex(isGrid ? 0x454b54 : 0x9e8b72);
      mat.uniforms.uSunColor.value.setHex(0xfff2d2);
      mat.uniforms.uCloudColor.value.setHex(0xf8fafc);
      mat.uniforms.uCloudAlpha.value = isGrid ? 0.28 : 0.48;
      mat.uniforms.uStarAlpha.value = 0.0;
    } else if (tod === 'sunset') {
      sunDir.set(-0.78, 0.20, -0.52).normalize();
      mat.uniforms.uTopColor.value.setHex(0x2d3560);
      mat.uniforms.uHorizonColor.value.setHex(0xee8a52);
      mat.uniforms.uGroundColor.value.setHex(0x47332b);
      mat.uniforms.uSunColor.value.setHex(0xffa852);
      mat.uniforms.uCloudColor.value.setHex(0xfbbf88);
      mat.uniforms.uCloudAlpha.value = 0.62;
      mat.uniforms.uStarAlpha.value = 0.12;
    } else {
      sunDir.set(0.45, 0.52, -0.55).normalize();
      mat.uniforms.uTopColor.value.setHex(0x04070e);
      mat.uniforms.uHorizonColor.value.setHex(0x132035);
      mat.uniforms.uGroundColor.value.setHex(0x090c12);
      mat.uniforms.uSunColor.value.setHex(0x9cb8dc); // soft moonlight glow
      mat.uniforms.uCloudColor.value.setHex(0x1d2c42);
      mat.uniforms.uCloudAlpha.value = 0.28;
      mat.uniforms.uStarAlpha.value = 1.0;
    }
    mat.uniforms.uSunDir.value.copy(sunDir);
  };

  const update = (elapsed: number, camPos: THREE.Vector3) => {
    mat.uniforms.uTime.value = elapsed;
    mesh.position.copy(camPos);
  };

  return {
    mesh,
    sunDir,
    setTimeOfDay,
    update,
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}
