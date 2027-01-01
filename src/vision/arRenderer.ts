import {
  CameraCalibration,
  CLASS_DIMENSIONS,
  LaneEstimate,
  ShadowPlanOutput,
  TrackedObject,
} from './types';

function projectGroundToScreen(
  xM: number,
  zM: number,
  cal: CameraCalibration,
  width: number,
  height: number
): { sx: number; sy: number } | null {
  if (zM < 1.2) return null;
  const aspect = Math.max(1.0, Math.min(2.4, width / Math.max(1, height)));
  const hfovRad = (cal.fovDeg * Math.PI) / 180;
  const focalX = 0.5 / Math.tan(hfovRad * 0.5);
  const focalY = focalX * aspect;
  const nx = 0.5 + (xM * focalX) / zM;
  const ny = cal.horizonY + (cal.cameraHeightM * focalY) / zM;
  return { sx: nx * width, sy: ny * height };
}

export function drawArOverlay(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  width: number,
  height: number,
  tracks: TrackedObject[],
  lanes: LaneEstimate,
  plan: ShadowPlanOutput | null,
  cal: CameraCalibration
): void {
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(video, 0, 0, width, height);

  // Subtle dark bottom/top vignette for crisp telemetry readability
  const vig = ctx.createLinearGradient(0, 0, 0, height);
  vig.addColorStop(0, 'rgba(6, 10, 18, 0.25)');
  vig.addColorStop(0.5, 'rgba(6, 10, 18, 0)');
  vig.addColorStop(1, 'rgba(6, 10, 18, 0.35)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, width, height);

  // Subtle calibrated horizon tick line
  const hy = cal.horizonY * height;
  ctx.save();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
  ctx.setLineDash([6, 8]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, hy);
  ctx.lineTo(width, hy);
  ctx.stroke();
  ctx.restore();

  // Detected road lane corridor boundaries
  const lBotX = lanes.leftBottomX * width;
  const rBotX = lanes.rightBottomX * width;
  const vX = lanes.vanishX * width;
  const lTopX = vX - (rBotX - lBotX) * 0.085;
  const rTopX = vX + (rBotX - lBotX) * 0.085;

  ctx.save();
  const laneAlpha = lanes.detected ? 0.55 : 0.22;
  ctx.strokeStyle = `rgba(148, 163, 184, ${laneAlpha})`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(lBotX, height);
  ctx.lineTo(lTopX, hy + 8);
  ctx.moveTo(rBotX, height);
  ctx.lineTo(rTopX, hy + 8);
  ctx.stroke();
  ctx.restore();

  // FSD 5.0 7 Quintic Candidate Ghost Lines + Glowing Chosen Ribbon
  if (plan && plan.candidates.length > 0) {
    // Draw non-selected ghost "thought tree" curves first
    for (const cand of plan.candidates) {
      if (cand.selected) continue;
      ctx.save();
      ctx.strokeStyle = cand.blocked ? 'rgba(239, 68, 68, 0.22)' : 'rgba(129, 140, 248, 0.22)';
      ctx.lineWidth = cand.blocked ? 1.5 : 1.25;
      ctx.beginPath();
      let started = false;
      for (let s = 1; s < cand.points.length; s++) {
        const p = cand.points[s];
        const pt = projectGroundToScreen(p.xM, Math.max(3.6, p.zM), cal, width, height);
        if (!pt) continue;
        if (!started) {
          ctx.moveTo(pt.sx, pt.sy);
          started = true;
        } else {
          ctx.lineTo(pt.sx, pt.sy);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    // Selected glowing indigo-violet ribbon + electric cyan spine
    const sel = plan.candidates.find((c) => c.selected);
    if (sel) {
      const leftEdge: Array<{ sx: number; sy: number }> = [];
      const rightEdge: Array<{ sx: number; sy: number }> = [];
      const centerPts: Array<{ sx: number; sy: number }> = [];

      for (let s = 1; s < sel.points.length; s++) {
        const p = sel.points[s];
        const z = Math.max(3.8, p.zM);
        const halfW = (1 - (s / sel.points.length) * 0.35) * 0.88;
        const c = projectGroundToScreen(p.xM, z, cal, width, height);
        const l = projectGroundToScreen(p.xM - halfW, z, cal, width, height);
        const r = projectGroundToScreen(p.xM + halfW, z, cal, width, height);
        if (c && l && r && c.sy >= hy - 4 && c.sy <= height + 20) {
          centerPts.push(c);
          leftEdge.push(l);
          rightEdge.push(r);
        }
      }

      if (leftEdge.length >= 2) {
        const baseColor =
          plan.plannerMode === 'quintic-stop'
            ? '239, 68, 68'
            : plan.cutInRisk
              ? '245, 158, 11'
              : '99, 102, 241';
        const spineColor =
          plan.plannerMode === 'quintic-stop'
            ? '#fca5a5'
            : plan.cutInRisk
              ? '#fde68a'
              : '#22d3ee';

        ctx.save();
        const grad = ctx.createLinearGradient(0, height, 0, hy);
        grad.addColorStop(0, `rgba(${baseColor}, 0.56)`);
        grad.addColorStop(0.75, `rgba(${baseColor}, 0.24)`);
        grad.addColorStop(1, `rgba(${baseColor}, 0.04)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(leftEdge[0].sx, leftEdge[0].sy);
        for (let i = 1; i < leftEdge.length; i++) ctx.lineTo(leftEdge[i].sx, leftEdge[i].sy);
        for (let i = rightEdge.length - 1; i >= 0; i--) ctx.lineTo(rightEdge[i].sx, rightEdge[i].sy);
        ctx.closePath();
        ctx.fill();

        // Outer neon rails
        ctx.strokeStyle = `rgba(${baseColor}, 0.72)`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(leftEdge[0].sx, leftEdge[0].sy);
        for (let i = 1; i < leftEdge.length; i++) ctx.lineTo(leftEdge[i].sx, leftEdge[i].sy);
        ctx.moveTo(rightEdge[0].sx, rightEdge[0].sy);
        for (let i = 1; i < rightEdge.length; i++) ctx.lineTo(rightEdge[i].sx, rightEdge[i].sy);
        ctx.stroke();

        // Bright center spine
        ctx.strokeStyle = spineColor;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(centerPts[0].sx, centerPts[0].sy);
        for (let i = 1; i < centerPts.length; i++) ctx.lineTo(centerPts[i].sx, centerPts[i].sy);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Virtual red/amber stop bar projected on road
    if (plan.stopBarDistM !== null) {
      const z = plan.stopBarDistM;
      const roadCx = 0.5 * lanes.curvature * z * z;
      const sl = projectGroundToScreen(roadCx - 2.3, z, cal, width, height);
      const sr = projectGroundToScreen(roadCx + 2.3, z, cal, width, height);
      if (sl && sr && sl.sy > hy) {
        ctx.save();
        ctx.strokeStyle = plan.signalPhase === 'amber' ? '#f59e0b' : '#ef4444';
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(sl.sx, sl.sy);
        ctx.lineTo(sr.sx, sr.sy);
        ctx.stroke();
        ctx.fillStyle = plan.signalPhase === 'amber' ? '#fef3c7' : '#fee2e2';
        ctx.font = '700 10px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(
          `${plan.stopReason.toUpperCase()} · ${z.toFixed(0)}m`,
          (sl.sx + sr.sx) * 0.5,
          sl.sy - 8
        );
        ctx.restore();
      }
    }
  }

  // Tracked objects: predicted motion trail vectors + color-coded boxes + telemetry tags
  for (const tr of tracks) {
    // Draw future motion trail for moving actors
    if (tr.predicted.length > 1 && tr.label !== 'traffic_light' && tr.label !== 'stop_sign' && tr.label !== 'cone') {
      const start = projectGroundToScreen(tr.xM, tr.zM, cal, width, height);
      if (start) {
        ctx.save();
        ctx.strokeStyle = tr.cutInRisk ? 'rgba(245, 158, 11, 0.85)' : 'rgba(34, 211, 238, 0.65)';
        ctx.lineWidth = tr.cutInRisk ? 2.5 : 1.75;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(start.sx, start.sy);
        for (const p of tr.predicted) {
          const pp = projectGroundToScreen(p.xM, p.zM, cal, width, height);
          if (pp && pp.sy > hy - 12 && pp.sy < height) ctx.lineTo(pp.sx, pp.sy);
        }
        ctx.stroke();
        ctx.restore();
      }
    }

    const bx = tr.xMin * width;
    const by = tr.yMin * height;
    const bw = Math.max(8, (tr.xMax - tr.xMin) * width);
    const bh = Math.max(8, (tr.yMax - tr.yMin) * height);

    const isHigh = tr.threatLevel === 'high' || tr.brakeLights;
    const isMed = tr.cutInRisk || tr.threatLevel === 'medium';
    const boxColor = isHigh
      ? '#ef4444'
      : isMed
        ? '#f59e0b'
        : CLASS_DIMENSIONS[tr.label].color;

    ctx.save();
    ctx.strokeStyle = boxColor;
    ctx.lineWidth = isHigh || isMed ? 2.4 : 1.6;
    ctx.strokeRect(bx, by, bw, bh);

    // Subtle corner brackets
    const cLen = Math.min(10, bw * 0.25, bh * 0.25);
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(bx, by + cLen);
    ctx.lineTo(bx, by);
    ctx.lineTo(bx + cLen, by);
    ctx.moveTo(bx + bw - cLen, by);
    ctx.lineTo(bx + bw, by);
    ctx.lineTo(bx + bw, by + cLen);
    ctx.moveTo(bx, by + bh - cLen);
    ctx.lineTo(bx, by + bh);
    ctx.lineTo(bx + cLen, by + bh);
    ctx.moveTo(bx + bw - cLen, by + bh);
    ctx.lineTo(bx + bw, by + bh);
    ctx.lineTo(bx + bw, by + bh - cLen);
    ctx.stroke();

    // Label pill
    const ttcTxt = tr.ttcSec !== null && tr.ttcSec < 6 ? ` · ${tr.ttcSec.toFixed(1)}s` : '';
    const flagTxt = tr.cutInRisk ? ' CUT-IN' : tr.brakeLights ? ' BRAKE' : '';
    const label = `#${tr.id} ${tr.label} ${tr.zM.toFixed(0)}m${ttcTxt}${flagTxt}`;
    ctx.font = '600 10px "JetBrains Mono", monospace';
    const textW = ctx.measureText(label).width;
    const tagY = Math.max(14, by - 4);
    ctx.fillStyle = 'rgba(10, 14, 22, 0.82)';
    ctx.fillRect(bx, tagY - 12, textW + 8, 15);
    ctx.fillStyle = boxColor;
    ctx.fillText(label, bx + 4, tagY - 1);
    ctx.restore();
  }
}
