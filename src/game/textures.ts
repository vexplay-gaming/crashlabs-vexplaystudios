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
  asphaltBump: THREE.CanvasTexture;
  sandMap: THREE.CanvasTexture;
  sandBump: THREE.CanvasTexture;
  concreteMap: THREE.CanvasTexture;
  concreteBump: THREE.CanvasTexture;
  hazardMap: THREE.CanvasTexture;
  checkerBoardMap: THREE.CanvasTexture;
  skidAlphaMap: THREE.CanvasTexture;
  smokePuffMap: THREE.CanvasTexture;
  shadowBlobMap: THREE.CanvasTexture;
  tireTreadMap: THREE.CanvasTexture;
  tireTreadBump: THREE.CanvasTexture;
  tireSidewallMap: THREE.CanvasTexture;
  brakeRotorMap: THREE.CanvasTexture;
  grilleMeshMap: THREE.CanvasTexture;
  carbonFiberMap: THREE.CanvasTexture;
  dashClusterMap: THREE.CanvasTexture;
  busSignMap: THREE.CanvasTexture;
  plateMap: THREE.CanvasTexture;
  headlightLensMap: THREE.CanvasTexture;
  crackedGlassMap: THREE.CanvasTexture;
  crateMap: THREE.CanvasTexture;
  gravelMap: THREE.CanvasTexture;
  iceMap: THREE.CanvasTexture;
  scratchDecalMap: THREE.CanvasTexture;
  scrapeStreakMap: THREE.CanvasTexture;
  dispose: () => void;
}

export function createProceduralTextures(maxAnisotropy: number): ProceduralTextures {
  // 1. High-detail Asphalt Albedo + Roughness + Bump
  const [aCanvas, aCtx] = createCanvas(512, 512);
  const [arCanvas, arCtx] = createCanvas(512, 512);
  const [abCanvas, abCtx] = createCanvas(512, 512);
  aCtx.fillStyle = '#383c42';
  aCtx.fillRect(0, 0, 512, 512);
  arCtx.fillStyle = '#d0d0d0';
  arCtx.fillRect(0, 0, 512, 512);
  abCtx.fillStyle = '#808080';
  abCtx.fillRect(0, 0, 512, 512);

  // Subtle tonal patches (weathered aggregate)
  for (let i = 0; i < 45; i++) {
    const px = Math.random() * 512;
    const py = Math.random() * 512;
    const rad = 24 + Math.random() * 72;
    const grad = aCtx.createRadialGradient(px, py, 2, px, py, rad);
    const dark = Math.random() < 0.5;
    grad.addColorStop(0, dark ? 'rgba(28,31,36,0.16)' : 'rgba(84,88,94,0.12)');
    grad.addColorStop(1, 'rgba(56,60,66,0)');
    aCtx.fillStyle = grad;
    aCtx.fillRect(px - rad, py - rad, rad * 2, rad * 2);
  }

  for (let i = 0; i < 8000; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    const s = Math.random() < 0.8 ? 1 : 2;
    const v = 38 + Math.floor(Math.random() * 44);
    aCtx.fillStyle = `rgb(${v}, ${v + 2}, ${v + 4})`;
    aCtx.fillRect(x, y, s, s);
    const rv = 155 + Math.floor(Math.random() * 88);
    arCtx.fillStyle = `rgb(${rv},${rv},${rv})`;
    arCtx.fillRect(x, y, s, s);
    const bv = 75 + Math.floor(Math.random() * 110);
    abCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
    abCtx.fillRect(x, y, s, s);
  }
  // Fine tar crack lines
  aCtx.strokeStyle = 'rgba(18, 20, 24, 0.55)';
  aCtx.lineWidth = 1.6;
  abCtx.strokeStyle = '#303030';
  abCtx.lineWidth = 2;
  for (let c = 0; c < 4; c++) {
    let cx = Math.random() * 512;
    let cy = Math.random() * 512;
    aCtx.beginPath();
    abCtx.beginPath();
    aCtx.moveTo(cx, cy);
    abCtx.moveTo(cx, cy);
    for (let s = 0; s < 10; s++) {
      cx += (Math.random() - 0.5) * 46;
      cy += (Math.random() - 0.5) * 46;
      aCtx.lineTo(cx, cy);
      abCtx.lineTo(cx, cy);
    }
    aCtx.stroke();
    abCtx.stroke();
  }
  // Expansion joints
  aCtx.strokeStyle = 'rgba(20, 22, 26, 0.5)';
  aCtx.lineWidth = 2;
  aCtx.beginPath();
  aCtx.moveTo(0, 256);
  aCtx.lineTo(512, 256);
  aCtx.moveTo(256, 0);
  aCtx.lineTo(256, 512);
  aCtx.stroke();

  const asphaltMap = configureTexture(aCanvas, 32, 32, true, maxAnisotropy);
  const asphaltRoughness = configureTexture(arCanvas, 32, 32, false, maxAnisotropy);
  const asphaltBump = configureTexture(abCanvas, 32, 32, false, maxAnisotropy);

  // 2. Desert Sand / Dirt with Wind Ripples + Bump
  const [sCanvas, sCtx] = createCanvas(512, 512);
  const [sbCanvas, sbCtx] = createCanvas(512, 512);
  sCtx.fillStyle = '#c8af8a';
  sCtx.fillRect(0, 0, 512, 512);
  sbCtx.fillStyle = '#808080';
  sbCtx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 5000; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    const w = 1 + Math.random() * 2.8;
    const h = 1 + Math.random() * 2.2;
    const shade = Math.random() * 34 - 17;
    sCtx.fillStyle = `rgb(${Math.round(198 + shade)}, ${Math.round(172 + shade)}, ${Math.round(135 + shade)})`;
    sCtx.fillRect(x, y, w, h);
    const bv = Math.round(128 + shade * 2.5);
    sbCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
    sbCtx.fillRect(x, y, w, h);
  }
  sCtx.strokeStyle = 'rgba(148, 120, 86, 0.24)';
  sCtx.lineWidth = 3;
  sbCtx.strokeStyle = 'rgba(195, 195, 195, 0.45)';
  sbCtx.lineWidth = 4;
  for (let y = 0; y < 512; y += 20) {
    sCtx.beginPath();
    sbCtx.beginPath();
    for (let x = 0; x <= 512; x += 16) {
      const yy = y + Math.sin(x * 0.025 + y * 0.05) * 4.5;
      if (x === 0) {
        sCtx.moveTo(x, yy);
        sbCtx.moveTo(x, yy);
      } else {
        sCtx.lineTo(x, yy);
        sbCtx.lineTo(x, yy);
      }
    }
    sCtx.stroke();
    sbCtx.stroke();
  }
  const sandMap = configureTexture(sCanvas, 36, 36, true, maxAnisotropy);
  const sandBump = configureTexture(sbCanvas, 36, 36, false, maxAnisotropy);

  // 3. Poured Concrete + Bump
  const [cCanvas, cCtx] = createCanvas(256, 256);
  const [cbmCanvas, cbmCtx] = createCanvas(256, 256);
  cCtx.fillStyle = '#b4b1aa';
  cCtx.fillRect(0, 0, 256, 256);
  cbmCtx.fillStyle = '#808080';
  cbmCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 3000; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const d = Math.floor(Math.random() * 32 - 16);
    cCtx.fillStyle = `rgb(${178 + d},${175 + d},${168 + d})`;
    cCtx.fillRect(x, y, 2, 2);
    const bv = 128 + d * 2;
    cbmCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
    cbmCtx.fillRect(x, y, 2, 2);
  }
  cCtx.strokeStyle = 'rgba(72, 70, 65, 0.4)';
  cCtx.lineWidth = 2;
  cCtx.strokeRect(1, 1, 254, 254);
  cCtx.beginPath();
  cCtx.moveTo(0, 128);
  cCtx.lineTo(256, 128);
  cCtx.stroke();
  const concreteMap = configureTexture(cCanvas, 2, 1, true, maxAnisotropy);
  const concreteBump = configureTexture(cbmCanvas, 2, 1, false, maxAnisotropy);

  // 4. Hazard Stripes
  const [hCanvas, hCtx] = createCanvas(256, 128);
  hCtx.fillStyle = '#d9a425';
  hCtx.fillRect(0, 0, 256, 128);
  hCtx.fillStyle = '#1b1f25';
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
  skCtx.fillStyle = 'rgba(16, 16, 18, 0.88)';
  skCtx.fillRect(5, 0, 17, 64);
  skCtx.fillRect(42, 0, 17, 64);
  skCtx.fillStyle = 'rgba(26, 26, 28, 0.45)';
  skCtx.fillRect(22, 0, 20, 64);
  const skidAlphaMap = configureTexture(skCanvas, 1, 1, true, maxAnisotropy);
  skidAlphaMap.wrapS = THREE.ClampToEdgeWrapping;
  skidAlphaMap.wrapT = THREE.ClampToEdgeWrapping;

  // 7. Smoke / Dust Puff
  const [smCanvas, smCtx] = createCanvas(128, 128);
  const grad = smCtx.createRadialGradient(64, 64, 6, 64, 64, 62);
  grad.addColorStop(0, 'rgba(255,255,255,0.95)');
  grad.addColorStop(0.42, 'rgba(240,240,240,0.62)');
  grad.addColorStop(0.75, 'rgba(220,220,220,0.22)');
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
  const sg = shCtx.createRadialGradient(0, 0, 14, 0, 0, 62);
  sg.addColorStop(0, 'rgba(6, 8, 12, 0.90)');
  sg.addColorStop(0.62, 'rgba(6, 8, 12, 0.48)');
  sg.addColorStop(1, 'rgba(6, 8, 12, 0)');
  shCtx.fillStyle = sg;
  shCtx.beginPath();
  shCtx.arc(0, 0, 62, 0, Math.PI * 2);
  shCtx.fill();
  shCtx.restore();
  const shadowBlobMap = new THREE.CanvasTexture(shCanvas);
  shadowBlobMap.colorSpace = THREE.SRGBColorSpace;

  // 9. Realistic Tire Tread + Bump
  const [tCanvas, tCtx] = createCanvas(256, 256);
  const [tbCanvas, tbCtx] = createCanvas(256, 256);
  tCtx.fillStyle = '#1b1d21';
  tCtx.fillRect(0, 0, 256, 256);
  tbCtx.fillStyle = '#c8c8c8';
  tbCtx.fillRect(0, 0, 256, 256);
  // Circumferential rain grooves
  for (const gx of [46, 102, 146, 202]) {
    tCtx.fillStyle = '#0c0d0f';
    tCtx.fillRect(gx, 0, 10, 256);
    tbCtx.fillStyle = '#202020';
    tbCtx.fillRect(gx, 0, 10, 256);
  }
  // Angled sipes / shoulder blocks
  for (let y = 0; y < 256; y += 24) {
    tCtx.fillStyle = '#0f1013';
    tbCtx.fillStyle = '#383838';
    tCtx.beginPath();
    tCtx.moveTo(0, y);
    tCtx.lineTo(44, y + 8);
    tCtx.lineTo(44, y + 14);
    tCtx.lineTo(0, y + 6);
    tCtx.fill();
    tbCtx.beginPath();
    tbCtx.moveTo(0, y);
    tbCtx.lineTo(44, y + 8);
    tbCtx.lineTo(44, y + 14);
    tbCtx.lineTo(0, y + 6);
    tbCtx.fill();

    tCtx.beginPath();
    tCtx.moveTo(256, y);
    tCtx.lineTo(212, y + 8);
    tCtx.lineTo(212, y + 14);
    tCtx.lineTo(256, y + 6);
    tCtx.fill();
    tbCtx.beginPath();
    tbCtx.moveTo(256, y);
    tbCtx.lineTo(212, y + 8);
    tbCtx.lineTo(212, y + 14);
    tbCtx.lineTo(256, y + 6);
    tbCtx.fill();

    tCtx.fillRect(58, y + 10, 40, 5);
    tCtx.fillRect(114, y + 4, 28, 5);
    tCtx.fillRect(158, y + 12, 40, 5);
    tbCtx.fillRect(58, y + 10, 40, 5);
    tbCtx.fillRect(114, y + 4, 28, 5);
    tbCtx.fillRect(158, y + 12, 40, 5);
  }
  const tireTreadMap = configureTexture(tCanvas, 1, 7, true, maxAnisotropy);
  const tireTreadBump = configureTexture(tbCanvas, 1, 7, false, maxAnisotropy);

  // 10. Tire Sidewall Radial Lettering
  const [swCanvas, swCtx] = createCanvas(256, 256);
  swCtx.fillStyle = '#181a1e';
  swCtx.fillRect(0, 0, 256, 256);
  swCtx.strokeStyle = '#25282e';
  swCtx.lineWidth = 4;
  swCtx.beginPath();
  swCtx.arc(128, 128, 108, 0, Math.PI * 2);
  swCtx.stroke();
  swCtx.strokeStyle = 'rgba(210, 215, 222, 0.35)';
  swCtx.lineWidth = 2;
  swCtx.beginPath();
  swCtx.arc(128, 128, 92, 0.3, 1.4);
  swCtx.stroke();
  swCtx.beginPath();
  swCtx.arc(128, 128, 92, Math.PI + 0.3, Math.PI + 1.4);
  swCtx.stroke();
  const tireSidewallMap = configureTexture(swCanvas, 1, 1, true, maxAnisotropy);

  // 11. Cross-Drilled Ventilated Brake Rotor
  const [brCanvas, brCtx] = createCanvas(256, 256);
  brCtx.fillStyle = '#737982';
  brCtx.fillRect(0, 0, 256, 256);
  brCtx.strokeStyle = '#9aa1ab';
  for (let r = 64; r < 120; r += 3) {
    brCtx.lineWidth = 1;
    brCtx.beginPath();
    brCtx.arc(128, 128, r, 0, Math.PI * 2);
    brCtx.stroke();
  }
  // Cross-drilled holes
  brCtx.fillStyle = '#1d2026';
  for (let a = 0; a < 12; a++) {
    const baseA = (a / 12) * Math.PI * 2;
    for (let k = 0; k < 3; k++) {
      const rr = 74 + k * 17;
      const ang = baseA + k * 0.12;
      brCtx.beginPath();
      brCtx.arc(128 + Math.cos(ang) * rr, 128 + Math.sin(ang) * rr, 3.2, 0, Math.PI * 2);
      brCtx.fill();
    }
  }
  brCtx.fillStyle = '#2d3138';
  brCtx.beginPath();
  brCtx.arc(128, 128, 56, 0, Math.PI * 2);
  brCtx.fill();
  const brakeRotorMap = configureTexture(brCanvas, 1, 1, true, maxAnisotropy);

  // 12. Honeycomb / Performance Grille Mesh
  const [gmCanvas, gmCtx] = createCanvas(256, 128);
  gmCtx.fillStyle = '#0c0e11';
  gmCtx.fillRect(0, 0, 256, 128);
  gmCtx.strokeStyle = '#2a2e35';
  gmCtx.lineWidth = 2.6;
  const hw = 14;
  const hh = 12;
  for (let row = 0; row < 12; row++) {
    const y = row * hh;
    const offX = (row % 2) * (hw * 0.5);
    for (let col = -1; col < 20; col++) {
      const x = col * hw + offX;
      gmCtx.beginPath();
      gmCtx.moveTo(x + hw * 0.5, y);
      gmCtx.lineTo(x + hw, y + hh * 0.35);
      gmCtx.lineTo(x + hw, y + hh * 0.8);
      gmCtx.lineTo(x + hw * 0.5, y + hh * 1.15);
      gmCtx.lineTo(x, y + hh * 0.8);
      gmCtx.lineTo(x, y + hh * 0.35);
      gmCtx.closePath();
      gmCtx.stroke();
    }
  }
  const grilleMeshMap = configureTexture(gmCanvas, 2, 1, true, maxAnisotropy);

  // 13. Carbon Fiber Weave (roof, splitter, wing, trim)
  const [cfCanvas, cfCtx] = createCanvas(128, 128);
  cfCtx.fillStyle = '#14171c';
  cfCtx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 8) {
    for (let x = 0; x < 128; x += 8) {
      const shift = ((x + y) / 8) % 2 === 0;
      cfCtx.fillStyle = shift ? '#242931' : '#181c22';
      cfCtx.fillRect(x, y, 7, 4);
      cfCtx.fillStyle = shift ? '#181c22' : '#2a303a';
      cfCtx.fillRect(x, y + 4, 7, 4);
    }
  }
  const carbonFiberMap = configureTexture(cfCanvas, 4, 4, true, maxAnisotropy);

  // 14. Digital Instrument Cluster (for Cockpit Camera!)
  const [dcCanvas, dcCtx] = createCanvas(512, 128);
  dcCtx.fillStyle = '#070a0e';
  dcCtx.fillRect(0, 0, 512, 128);
  // Tachometer ring
  dcCtx.strokeStyle = '#334155';
  dcCtx.lineWidth = 8;
  dcCtx.beginPath();
  dcCtx.arc(256, 72, 46, Math.PI * 0.8, Math.PI * 2.2);
  dcCtx.stroke();
  dcCtx.strokeStyle = '#f59e0b';
  dcCtx.lineWidth = 8;
  dcCtx.beginPath();
  dcCtx.arc(256, 72, 46, Math.PI * 0.8, Math.PI * 1.55);
  dcCtx.stroke();
  dcCtx.strokeStyle = '#ef4444';
  dcCtx.beginPath();
  dcCtx.arc(256, 72, 46, Math.PI * 1.95, Math.PI * 2.2);
  dcCtx.stroke();
  // Speedometer left
  dcCtx.strokeStyle = '#38bdf8';
  dcCtx.lineWidth = 4;
  dcCtx.beginPath();
  dcCtx.arc(118, 70, 34, Math.PI * 0.75, Math.PI * 2.25);
  dcCtx.stroke();
  // Right info display
  dcCtx.fillStyle = '#1e293b';
  dcCtx.fillRect(352, 34, 118, 62);
  dcCtx.fillStyle = '#e2e8f0';
  dcCtx.font = 'bold 18px monospace';
  dcCtx.textAlign = 'center';
  dcCtx.fillText('TRACK', 411, 60);
  dcCtx.fillStyle = '#22c55e';
  dcCtx.font = '14px monospace';
  dcCtx.fillText('ABS  TC  ON', 411, 82);
  dcCtx.fillStyle = '#f8fafc';
  dcCtx.font = 'bold 20px monospace';
  dcCtx.fillText('RPM', 256, 78);
  const dashClusterMap = configureTexture(dcCanvas, 1, 1, true, maxAnisotropy);
  dashClusterMap.wrapS = THREE.ClampToEdgeWrapping;
  dashClusterMap.wrapT = THREE.ClampToEdgeWrapping;

  // 15. Bus LED Destination Sign
  const [bsCanvas, bsCtx] = createCanvas(512, 96);
  bsCtx.fillStyle = '#0c0e11';
  bsCtx.fillRect(0, 0, 512, 96);
  bsCtx.fillStyle = '#f59e0b';
  bsCtx.font = 'bold 52px monospace';
  bsCtx.textAlign = 'center';
  bsCtx.textBaseline = 'middle';
  bsCtx.fillText('101 EXPRESS', 256, 49);
  const busSignMap = configureTexture(bsCanvas, 1, 1, true, maxAnisotropy);
  busSignMap.wrapS = THREE.ClampToEdgeWrapping;
  busSignMap.wrapT = THREE.ClampToEdgeWrapping;

  // 16. Realistic Test License Plate
  const [plCanvas, plCtx] = createCanvas(256, 96);
  plCtx.fillStyle = '#e8ecf0';
  plCtx.fillRect(0, 0, 256, 96);
  plCtx.fillStyle = '#1d4ed8';
  plCtx.fillRect(0, 0, 32, 96);
  plCtx.strokeStyle = '#1e293b';
  plCtx.lineWidth = 4;
  plCtx.strokeRect(2, 2, 252, 92);
  plCtx.fillStyle = '#0f172a';
  plCtx.font = 'bold 42px sans-serif';
  plCtx.textAlign = 'center';
  plCtx.textBaseline = 'middle';
  plCtx.fillText('CLB 911', 144, 52);
  const plateMap = configureTexture(plCanvas, 1, 1, true, maxAnisotropy);
  plateMap.wrapS = THREE.ClampToEdgeWrapping;
  plateMap.wrapT = THREE.ClampToEdgeWrapping;

  // 17. Headlight Projector Lens Detail
  const [hlCanvas, hlCtx] = createCanvas(256, 128);
  hlCtx.fillStyle = '#11151b';
  hlCtx.fillRect(0, 0, 256, 128);
  const lGrad = hlCtx.createRadialGradient(84, 64, 6, 84, 64, 42);
  lGrad.addColorStop(0, '#ffffff');
  lGrad.addColorStop(0.45, '#e8f3ff');
  lGrad.addColorStop(1, '#26303d');
  hlCtx.fillStyle = lGrad;
  hlCtx.beginPath();
  hlCtx.arc(84, 64, 38, 0, Math.PI * 2);
  hlCtx.fill();
  const rGrad = hlCtx.createRadialGradient(176, 64, 6, 176, 64, 34);
  rGrad.addColorStop(0, '#fff7e0');
  rGrad.addColorStop(0.45, '#d9e8ff');
  rGrad.addColorStop(1, '#26303d');
  hlCtx.fillStyle = rGrad;
  hlCtx.beginPath();
  hlCtx.arc(176, 64, 30, 0, Math.PI * 2);
  hlCtx.fill();
  hlCtx.strokeStyle = '#e8f6ff';
  hlCtx.lineWidth = 6;
  hlCtx.beginPath();
  hlCtx.moveTo(14, 96);
  hlCtx.lineTo(234, 96);
  hlCtx.stroke();
  const headlightLensMap = configureTexture(hlCanvas, 1, 1, true, maxAnisotropy);
  headlightLensMap.wrapS = THREE.ClampToEdgeWrapping;
  headlightLensMap.wrapT = THREE.ClampToEdgeWrapping;

  // 18. Cracked Spiderweb Glass Overlay
  const [gCanvas, gCtx] = createCanvas(256, 256);
  gCtx.fillStyle = 'rgba(205, 225, 238, 0.45)';
  gCtx.fillRect(0, 0, 256, 256);
  gCtx.strokeStyle = 'rgba(255, 255, 255, 0.90)';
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
        cx = ox + Math.cos(ang + (Math.random() - 0.5) * 0.14) * ((len * s) / 4);
        cy = oy + Math.sin(ang + (Math.random() - 0.5) * 0.14) * ((len * s) / 4);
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

  // 19. Wooden Test Crate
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

  // 20. Loose Gravel Rally Surface
  const [grCanvas, grCtx] = createCanvas(256, 256);
  grCtx.fillStyle = '#9c8a72';
  grCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 3000; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const r = 0.8 + Math.random() * 2.2;
    const tone = Math.floor(Math.random() * 64 - 32);
    grCtx.fillStyle = `rgb(${156 + tone}, ${138 + tone}, ${114 + tone})`;
    grCtx.fillRect(x, y, r, r);
  }
  const gravelMap = configureTexture(grCanvas, 12, 10, true, maxAnisotropy);

  // 21. Packed Ice Skidpad Surface
  const [icCanvas, icCtx] = createCanvas(256, 256);
  icCtx.fillStyle = '#c8deec';
  icCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 200; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const len = 18 + Math.random() * 64;
    const a = Math.random() * Math.PI;
    icCtx.strokeStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.48)' : 'rgba(130,175,205,0.34)';
    icCtx.lineWidth = 1 + Math.random() * 2;
    icCtx.beginPath();
    icCtx.moveTo(x, y);
    icCtx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
    icCtx.stroke();
  }
  const iceMap = configureTexture(icCanvas, 5, 5, true, maxAnisotropy);

  // 22. Light Scratch / Clearcoat Scuff Decal (transparent alpha, clamped edges)
  const [scCanvas, scCtx] = createCanvas(256, 256);
  scCtx.clearRect(0, 0, 256, 256);
  // Soft milky-white clearcoat abrasion haze
  for (let i = 0; i < 6; i++) {
    const ox = 128 + (Math.random() - 0.5) * 46;
    const oy = 128 + (Math.random() - 0.5) * 40;
    const rx = 28 + Math.random() * 44;
    const grad = scCtx.createRadialGradient(ox, oy, 2, ox, oy, rx);
    grad.addColorStop(0, 'rgba(236, 240, 246, 0.34)');
    grad.addColorStop(0.55, 'rgba(218, 224, 232, 0.14)');
    grad.addColorStop(1, 'rgba(218, 224, 232, 0)');
    scCtx.fillStyle = grad;
    scCtx.beginPath();
    scCtx.arc(ox, oy, rx, 0, Math.PI * 2);
    scCtx.fill();
  }
  // Micro dark charcoal primer gashes
  for (let i = 0; i < 16; i++) {
    const angle = (Math.random() - 0.5) * 1.1;
    const cx = 128 + (Math.random() - 0.5) * 90;
    const cy = 128 + (Math.random() - 0.5) * 76;
    const halfLen = 14 + Math.random() * 48;
    const dx = Math.cos(angle) * halfLen;
    const dy = Math.sin(angle) * halfLen;
    const distFromCenter = Math.hypot(cx - 128, cy - 128) / 118;
    const alpha = Math.max(0.18, 0.86 * (1 - distFromCenter * 0.65));
    scCtx.strokeStyle = `rgba(34, 38, 44, ${alpha.toFixed(2)})`;
    scCtx.lineWidth = 1.1 + Math.random() * 2.4;
    scCtx.lineCap = 'round';
    scCtx.beginPath();
    scCtx.moveTo(cx - dx, cy - dy);
    scCtx.quadraticCurveTo(cx + (Math.random() - 0.5) * 12, cy + (Math.random() - 0.5) * 12, cx + dx, cy + dy);
    scCtx.stroke();
  }
  // Bright brushed bare-metal silver scratches + white clearcoat highlights
  for (let i = 0; i < 24; i++) {
    const angle = (Math.random() - 0.5) * 0.95;
    const cx = 128 + (Math.random() - 0.5) * 86;
    const cy = 128 + (Math.random() - 0.5) * 68;
    const halfLen = 12 + Math.random() * 56;
    const dx = Math.cos(angle) * halfLen;
    const dy = Math.sin(angle) * halfLen;
    const isClearcoat = Math.random() < 0.45;
    scCtx.strokeStyle = isClearcoat
      ? `rgba(244, 247, 252, ${(0.38 + Math.random() * 0.42).toFixed(2)})`
      : `rgba(182, 190, 200, ${(0.48 + Math.random() * 0.44).toFixed(2)})`;
    scCtx.lineWidth = isClearcoat ? 0.9 + Math.random() * 1.6 : 1.0 + Math.random() * 2.1;
    scCtx.lineCap = 'round';
    scCtx.beginPath();
    scCtx.moveTo(cx - dx, cy - dy);
    scCtx.quadraticCurveTo(cx + (Math.random() - 0.5) * 9, cy + (Math.random() - 0.5) * 9, cx + dx, cy + dy);
    scCtx.stroke();
  }
  // Tiny chipped primer specks near impact core
  for (let i = 0; i < 42; i++) {
    const r = Math.random() * 64;
    const th = Math.random() * Math.PI * 2;
    const px = 128 + Math.cos(th) * r;
    const py = 128 + Math.sin(th) * r * 0.85;
    const sz = 0.8 + Math.random() * 2.4;
    scCtx.fillStyle = Math.random() < 0.5 ? 'rgba(28, 32, 38, 0.78)' : 'rgba(210, 218, 226, 0.65)';
    scCtx.fillRect(px, py, sz, sz * 0.8);
  }
  const scratchDecalMap = new THREE.CanvasTexture(scCanvas);
  scratchDecalMap.wrapS = THREE.ClampToEdgeWrapping;
  scratchDecalMap.wrapT = THREE.ClampToEdgeWrapping;
  scratchDecalMap.anisotropy = maxAnisotropy;
  scratchDecalMap.colorSpace = THREE.SRGBColorSpace;
  scratchDecalMap.needsUpdate = true;

  // 23. Elongated Scrape Streak Decal (horizontal along +X, clamped edges)
  const [srCanvas, srCtx] = createCanvas(512, 160);
  srCtx.clearRect(0, 0, 512, 160);
  // Wide soft clearcoat scuff bed fading smoothly at left/right ends
  const bedGrad = srCtx.createLinearGradient(0, 0, 512, 0);
  bedGrad.addColorStop(0, 'rgba(232, 238, 245, 0)');
  bedGrad.addColorStop(0.18, 'rgba(232, 238, 245, 0.28)');
  bedGrad.addColorStop(0.5, 'rgba(220, 228, 238, 0.42)');
  bedGrad.addColorStop(0.82, 'rgba(232, 238, 245, 0.28)');
  bedGrad.addColorStop(1, 'rgba(232, 238, 245, 0)');
  srCtx.fillStyle = bedGrad;
  srCtx.beginPath();
  srCtx.ellipse(256, 80, 238, 42, 0, 0, Math.PI * 2);
  srCtx.fill();

  // Horizontal dark primer grooves
  for (let i = 0; i < 18; i++) {
    const startX = 18 + Math.random() * 140;
    const endX = 350 + Math.random() * 144;
    const baseY = 44 + Math.random() * 72;
    const driftY = (Math.random() - 0.5) * 10;
    const g = srCtx.createLinearGradient(startX, baseY, endX, baseY + driftY);
    const midA = (0.45 + Math.random() * 0.46).toFixed(2);
    g.addColorStop(0, 'rgba(32, 36, 42, 0)');
    g.addColorStop(0.2, `rgba(32, 36, 42, ${midA})`);
    g.addColorStop(0.8, `rgba(38, 42, 48, ${midA})`);
    g.addColorStop(1, 'rgba(32, 36, 42, 0)');
    srCtx.strokeStyle = g;
    srCtx.lineWidth = 1.2 + Math.random() * 3.2;
    srCtx.lineCap = 'round';
    srCtx.beginPath();
    srCtx.moveTo(startX, baseY);
    srCtx.quadraticCurveTo((startX + endX) * 0.5, baseY + (Math.random() - 0.5) * 8, endX, baseY + driftY);
    srCtx.stroke();
  }
  // Crisp brushed bare-metal silver ribbons & milky clearcoat streaks
  for (let i = 0; i < 32; i++) {
    const startX = 10 + Math.random() * 130;
    const endX = 340 + Math.random() * 162;
    const baseY = 38 + Math.random() * 84;
    const driftY = (Math.random() - 0.5) * 8;
    const isWhite = Math.random() < 0.46;
    const rgb = isWhite ? '244, 248, 252' : '186, 195, 206';
    const peakA = (isWhite ? 0.36 + Math.random() * 0.44 : 0.48 + Math.random() * 0.44).toFixed(2);
    const g = srCtx.createLinearGradient(startX, baseY, endX, baseY + driftY);
    g.addColorStop(0, `rgba(${rgb}, 0)`);
    g.addColorStop(0.16, `rgba(${rgb}, ${peakA})`);
    g.addColorStop(0.84, `rgba(${rgb}, ${peakA})`);
    g.addColorStop(1, `rgba(${rgb}, 0)`);
    srCtx.strokeStyle = g;
    srCtx.lineWidth = 0.8 + Math.random() * 2.2;
    srCtx.lineCap = 'round';
    srCtx.beginPath();
    srCtx.moveTo(startX, baseY);
    srCtx.quadraticCurveTo((startX + endX) * 0.5, baseY + (Math.random() - 0.5) * 6, endX, baseY + driftY);
    srCtx.stroke();
  }
  const scrapeStreakMap = new THREE.CanvasTexture(srCanvas);
  scrapeStreakMap.wrapS = THREE.ClampToEdgeWrapping;
  scrapeStreakMap.wrapT = THREE.ClampToEdgeWrapping;
  scrapeStreakMap.anisotropy = maxAnisotropy;
  scrapeStreakMap.colorSpace = THREE.SRGBColorSpace;
  scrapeStreakMap.needsUpdate = true;

  const allTex = [
    asphaltMap,
    asphaltRoughness,
    asphaltBump,
    sandMap,
    sandBump,
    concreteMap,
    concreteBump,
    hazardMap,
    checkerBoardMap,
    skidAlphaMap,
    smokePuffMap,
    shadowBlobMap,
    tireTreadMap,
    tireTreadBump,
    tireSidewallMap,
    brakeRotorMap,
    grilleMeshMap,
    carbonFiberMap,
    dashClusterMap,
    busSignMap,
    plateMap,
    headlightLensMap,
    crackedGlassMap,
    crateMap,
    gravelMap,
    iceMap,
    scratchDecalMap,
    scrapeStreakMap,
  ];

  return {
    asphaltMap,
    asphaltRoughness,
    asphaltBump,
    sandMap,
    sandBump,
    concreteMap,
    concreteBump,
    hazardMap,
    checkerBoardMap,
    skidAlphaMap,
    smokePuffMap,
    shadowBlobMap,
    tireTreadMap,
    tireTreadBump,
    tireSidewallMap,
    brakeRotorMap,
    grilleMeshMap,
    carbonFiberMap,
    dashClusterMap,
    busSignMap,
    plateMap,
    headlightLensMap,
    crackedGlassMap,
    crateMap,
    gravelMap,
    iceMap,
    scratchDecalMap,
    scrapeStreakMap,
    dispose() {
      allTex.forEach((t) => t.dispose());
    },
  };
}
