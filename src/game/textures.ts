import * as THREE from 'three';

function createCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

function configureTexture(
  canvas: HTMLCanvasElement,
  repeatX = 1,
  repeatY = 1,
  isColor = true,
  maxAnisotropy = 8
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = maxAnisotropy;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export interface ProceduralTextures {
  asphaltMap: THREE.CanvasTexture;
  asphaltRoughness: THREE.CanvasTexture;
  sandMap: THREE.CanvasTexture;
  concreteMap: THREE.CanvasTexture;
  hazardMap: THREE.CanvasTexture;
  checkerBoardMap: THREE.CanvasTexture;
  skidAlphaMap: THREE.CanvasTexture;
  smokePuffMap: THREE.CanvasTexture;
  shadowBlobMap: THREE.CanvasTexture;
  tireTreadMap: THREE.CanvasTexture;
  crackedGlassMap: THREE.CanvasTexture;
  crateMap: THREE.CanvasTexture;
  gravelMap: THREE.CanvasTexture;
  iceMap: THREE.CanvasTexture;
  dispose: () => void;
}

export function createProceduralTextures(maxAnisotropy: number): ProceduralTextures {
  // 1. Asphalt Albedo + Roughness
  const [aCanvas, aCtx] = createCanvas(512, 512);
  const [arCanvas, arCtx] = createCanvas(512, 512);
  aCtx.fillStyle = '#3a3e44';
  aCtx.fillRect(0, 0, 512, 512);
  arCtx.fillStyle = '#c8c8c8';
  arCtx.fillRect(0, 0, 512, 512);

  // Subtle aggregate speckle
  for (let i = 0; i < 16000; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    const s = Math.random() < 0.85 ? 1 : 2;
    const v = 42 + Math.floor(Math.random() * 34);
    aCtx.fillStyle = `rgb(${v}, ${v + 2}, ${v + 5})`;
    aCtx.fillRect(x, y, s, s);
    const rv = 170 + Math.floor(Math.random() * 65);
    arCtx.fillStyle = `rgb(${rv},${rv},${rv})`;
    arCtx.fillRect(x, y, s, s);
  }
  // Subtle slab joints
  aCtx.strokeStyle = 'rgba(24, 27, 31, 0.55)';
  aCtx.lineWidth = 2;
  aCtx.beginPath();
  aCtx.moveTo(0, 256);
  aCtx.lineTo(512, 256);
  aCtx.moveTo(256, 0);
  aCtx.lineTo(256, 512);
  aCtx.stroke();
  // Subtle darker tire patch wear
  aCtx.fillStyle = 'rgba(20, 22, 26, 0.14)';
  aCtx.fillRect(60, 0, 80, 512);
  aCtx.fillRect(360, 0, 80, 512);

  const asphaltMap = configureTexture(aCanvas, 28, 28, true, maxAnisotropy);
  const asphaltRoughness = configureTexture(arCanvas, 28, 28, false, maxAnisotropy);

  // 2. Desert Sand / Dirt surround
  const [sCanvas, sCtx] = createCanvas(512, 512);
  sCtx.fillStyle = '#c9b394';
  sCtx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 12000; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    const w = 1 + Math.random() * 3;
    const h = 1 + Math.random() * 2;
    const shade = Math.random() * 28 - 14;
    sCtx.fillStyle = `rgb(${Math.round(200 + shade)}, ${Math.round(176 + shade)}, ${Math.round(142 + shade)})`;
    sCtx.fillRect(x, y, w, h);
  }
  // Subtle wind ripples
  sCtx.strokeStyle = 'rgba(155, 130, 96, 0.22)';
  sCtx.lineWidth = 3;
  for (let y = 0; y < 512; y += 22) {
    sCtx.beginPath();
    for (let x = 0; x <= 512; x += 16) {
      const yy = y + Math.sin(x * 0.025 + y * 0.05) * 4;
      if (x === 0) sCtx.moveTo(x, yy);
      else sCtx.lineTo(x, yy);
    }
    sCtx.stroke();
  }
  const sandMap = configureTexture(sCanvas, 32, 32, true, maxAnisotropy);

  // 3. Poured Concrete
  const [cCanvas, cCtx] = createCanvas(256, 256);
  cCtx.fillStyle = '#b4b1aa';
  cCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 6000; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const d = Math.floor(Math.random() * 26 - 13);
    cCtx.fillStyle = `rgb(${178 + d},${175 + d},${168 + d})`;
    cCtx.fillRect(x, y, 2, 2);
  }
  cCtx.strokeStyle = 'rgba(80, 78, 72, 0.35)';
  cCtx.lineWidth = 2;
  cCtx.strokeRect(1, 1, 254, 254);
  cCtx.beginPath();
  cCtx.moveTo(0, 128);
  cCtx.lineTo(256, 128);
  cCtx.stroke();
  const concreteMap = configureTexture(cCanvas, 2, 1, true, maxAnisotropy);

  // 4. Hazard Stripes (yellow / charcoal)
  const [hCanvas, hCtx] = createCanvas(256, 128);
  hCtx.fillStyle = '#d9a425';
  hCtx.fillRect(0, 0, 256, 128);
  hCtx.fillStyle = '#1e2228';
  for (let x = -128; x < 384; x += 48) {
    hCtx.beginPath();
    hCtx.moveTo(x, 0);
    hCtx.lineTo(x + 24, 0);
    hCtx.lineTo(x + 24 + 128, 128);
    hCtx.lineTo(x + 128, 128);
    hCtx.closePath();
    hCtx.fill();
  }
  const hazardMap = configureTexture(hCanvas, 2, 1, true, maxAnisotropy);

  // 5. Crash Test Calibration Checkerboard
  const [cbCanvas, cbCtx] = createCanvas(256, 256);
  const cell = 32;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      cbCtx.fillStyle = (x + y) % 2 === 0 ? '#e6a817' : '#181c22';
      cbCtx.fillRect(x * cell, y * cell, cell, cell);
    }
  }
  cbCtx.strokeStyle = '#d1d5db';
  cbCtx.lineWidth = 4;
  cbCtx.strokeRect(2, 2, 252, 252);
  const checkerBoardMap = configureTexture(cbCanvas, 1, 1, true, maxAnisotropy);

  // 6. Tire Skid Texture
  const [skCanvas, skCtx] = createCanvas(64, 64);
  skCtx.clearRect(0, 0, 64, 64);
  skCtx.fillStyle = 'rgba(18, 18, 20, 0.85)';
  skCtx.fillRect(6, 0, 18, 64);
  skCtx.fillRect(40, 0, 18, 64);
  skCtx.fillStyle = 'rgba(28, 28, 30, 0.45)';
  skCtx.fillRect(24, 0, 16, 64);
  const skidAlphaMap = configureTexture(skCanvas, 1, 1, true, maxAnisotropy);
  skidAlphaMap.wrapS = THREE.ClampToEdgeWrapping;
  skidAlphaMap.wrapT = THREE.ClampToEdgeWrapping;

  // 7. Smoke / Dust Puff
  const [smCanvas, smCtx] = createCanvas(128, 128);
  const grad = smCtx.createRadialGradient(64, 64, 6, 64, 64, 62);
  grad.addColorStop(0, 'rgba(255,255,255,0.95)');
  grad.addColorStop(0.4, 'rgba(240,240,240,0.6)');
  grad.addColorStop(0.75, 'rgba(220,220,220,0.2)');
  grad.addColorStop(1, 'rgba(220,220,220,0)');
  smCtx.fillStyle = grad;
  smCtx.fillRect(0, 0, 128, 128);
  const smokePuffMap = new THREE.CanvasTexture(smCanvas);
  smokePuffMap.colorSpace = THREE.SRGBColorSpace;

  // 8. Soft Contact Shadow Blob
  const [shCanvas, shCtx] = createCanvas(128, 256);
  shCtx.clearRect(0, 0, 128, 256);
  shCtx.save();
  shCtx.translate(64, 128);
  shCtx.scale(1, 2);
  const sg = shCtx.createRadialGradient(0, 0, 12, 0, 0, 62);
  sg.addColorStop(0, 'rgba(10, 12, 16, 0.85)');
  sg.addColorStop(0.65, 'rgba(10, 12, 16, 0.45)');
  sg.addColorStop(1, 'rgba(10, 12, 16, 0)');
  shCtx.fillStyle = sg;
  shCtx.beginPath();
  shCtx.arc(0, 0, 62, 0, Math.PI * 2);
  shCtx.fill();
  shCtx.restore();
  const shadowBlobMap = new THREE.CanvasTexture(shCanvas);
  shadowBlobMap.colorSpace = THREE.SRGBColorSpace;

  // 9. Tire Tread
  const [tCanvas, tCtx] = createCanvas(128, 128);
  tCtx.fillStyle = '#1b1d21';
  tCtx.fillRect(0, 0, 128, 128);
  tCtx.fillStyle = '#101214';
  tCtx.fillRect(28, 0, 8, 128);
  tCtx.fillRect(60, 0, 8, 128);
  tCtx.fillRect(92, 0, 8, 128);
  for (let y = 0; y < 128; y += 16) {
    tCtx.fillRect(0, y, 28, 5);
    tCtx.fillRect(36, y + 6, 24, 5);
    tCtx.fillRect(68, y + 2, 24, 5);
    tCtx.fillRect(100, y + 8, 28, 5);
  }
  const tireTreadMap = configureTexture(tCanvas, 1, 5, true, maxAnisotropy);

  // 10. Cracked Spiderweb Glass Overlay
  const [gCanvas, gCtx] = createCanvas(256, 256);
  gCtx.fillStyle = 'rgba(205, 225, 238, 0.45)';
  gCtx.fillRect(0, 0, 256, 256);
  gCtx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
  gCtx.lineWidth = 1.6;
  const origins = [
    [95, 118],
    [182, 92],
  ];
  for (const [ox, oy] of origins) {
    for (let i = 0; i < 14; i++) {
      const ang = (i / 14) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
      const len = 35 + Math.random() * 115;
      gCtx.beginPath();
      gCtx.moveTo(ox, oy);
      let cx = ox;
      let cy = oy;
      for (let s = 1; s <= 4; s++) {
        cx = ox + Math.cos(ang + (Math.random() - 0.5) * 0.14) * (len * s) / 4;
        cy = oy + Math.sin(ang + (Math.random() - 0.5) * 0.14) * (len * s) / 4;
        gCtx.lineTo(cx, cy);
      }
      gCtx.stroke();
    }
    for (let r = 14; r <= 78; r += 18) {
      gCtx.beginPath();
      gCtx.arc(ox, oy, r, 0, Math.PI * 2);
      gCtx.stroke();
    }
  }
  const crackedGlassMap = new THREE.CanvasTexture(gCanvas);
  crackedGlassMap.colorSpace = THREE.SRGBColorSpace;

  // 11. Wooden Test Crate
  const [crCanvas, crCtx] = createCanvas(128, 128);
  crCtx.fillStyle = '#a87d4b';
  crCtx.fillRect(0, 0, 128, 128);
  crCtx.strokeStyle = '#6f4e2a';
  crCtx.lineWidth = 10;
  crCtx.strokeRect(5, 5, 118, 118);
  crCtx.lineWidth = 8;
  crCtx.beginPath();
  crCtx.moveTo(10, 10);
  crCtx.lineTo(118, 118);
  crCtx.moveTo(118, 10);
  crCtx.lineTo(10, 118);
  crCtx.stroke();
  crCtx.strokeStyle = 'rgba(70, 48, 24, 0.35)';
  crCtx.lineWidth = 2;
  for (let y = 24; y < 120; y += 20) {
    crCtx.beginPath();
    crCtx.moveTo(10, y);
    crCtx.lineTo(118, y);
    crCtx.stroke();
  }
  const crateMap = configureTexture(crCanvas, 1, 1, true, maxAnisotropy);

  // 12. Loose Gravel Rally Surface
  const [grCanvas, grCtx] = createCanvas(256, 256);
  grCtx.fillStyle = '#9c8a72';
  grCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 6500; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const r = 0.8 + Math.random() * 2.1;
    const tone = Math.floor(Math.random() * 58 - 28);
    grCtx.fillStyle = `rgb(${156 + tone}, ${138 + tone}, ${114 + tone})`;
    grCtx.fillRect(x, y, r, r);
  }
  const gravelMap = configureTexture(grCanvas, 10, 8, true, maxAnisotropy);

  // 13. Packed Ice Skidpad Surface
  const [icCanvas, icCtx] = createCanvas(256, 256);
  icCtx.fillStyle = '#c8deec';
  icCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 180; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const len = 18 + Math.random() * 64;
    const a = Math.random() * Math.PI;
    icCtx.strokeStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.45)' : 'rgba(130,175,205,0.32)';
    icCtx.lineWidth = 1 + Math.random() * 2;
    icCtx.beginPath();
    icCtx.moveTo(x, y);
    icCtx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
    icCtx.stroke();
  }
  const iceMap = configureTexture(icCanvas, 5, 5, true, maxAnisotropy);

  return {
    asphaltMap,
    asphaltRoughness,
    sandMap,
    concreteMap,
    hazardMap,
    checkerBoardMap,
    skidAlphaMap,
    smokePuffMap,
    shadowBlobMap,
    tireTreadMap,
    crackedGlassMap,
    crateMap,
    gravelMap,
    iceMap,
    dispose() {
      asphaltMap.dispose();
      asphaltRoughness.dispose();
      sandMap.dispose();
      concreteMap.dispose();
      hazardMap.dispose();
      checkerBoardMap.dispose();
      skidAlphaMap.dispose();
      smokePuffMap.dispose();
      shadowBlobMap.dispose();
      tireTreadMap.dispose();
      crackedGlassMap.dispose();
      crateMap.dispose();
      gravelMap.dispose();
      iceMap.dispose();
    },
  };
}
