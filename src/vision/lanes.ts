import { CameraCalibration, LaneEstimate } from './types';

/**
 * Lightweight real-time road lane & vanishing-point estimator.
 * Samples white/yellow high-contrast edges across the lower road trapezoid
 * on a compact offscreen canvas (~1-2ms per frame).
 */
export class LaneEstimator {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private readonly w = 160;
  private readonly h = 90;
  private smoothed: LaneEstimate = {
    detected: false,
    confidence: 0,
    horizonY: 0.46,
    leftBottomX: 0.16,
    rightBottomX: 0.84,
    vanishX: 0.5,
    laneOffsetM: 0,
    curvature: 0,
  };

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.w;
    this.canvas.height = this.h;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
  }

  public reset(horizonY = 0.46): void {
    this.smoothed = {
      detected: false,
      confidence: 0,
      horizonY,
      leftBottomX: 0.16,
      rightBottomX: 0.84,
      vanishX: 0.5,
      laneOffsetM: 0,
      curvature: 0,
    };
  }

  public estimate(source: HTMLVideoElement | HTMLCanvasElement, cal: CameraCalibration): LaneEstimate {
    if (!this.ctx) return this.smoothed;
    this.ctx.drawImage(source, 0, 0, this.w, this.h);
    const img = this.ctx.getImageData(0, 0, this.w, this.h).data;

    const horizonPx = Math.max(22, Math.min(this.h - 24, Math.round(cal.horizonY * this.h)));
    const rows = [
      Math.round(this.h * 0.9),
      Math.round(this.h * 0.78),
      Math.round(this.h * 0.66),
      Math.round(this.h * 0.56),
    ].filter((r) => r > horizonPx + 4 && r < this.h - 1);

    if (rows.length < 2) return this.smoothed;

    const leftPts: Array<{ x: number; y: number; score: number }> = [];
    const rightPts: Array<{ x: number; y: number; score: number }> = [];

    for (const y of rows) {
      // Expected perspective envelope narrows linearly toward horizon
      const t = (y - horizonPx) / Math.max(1, this.h - horizonPx);
      const minLeft = Math.max(2, Math.round(this.w * (0.48 - 0.45 * t)));
      const maxLeft = Math.round(this.w * (0.49 - 0.08 * t));
      const minRight = Math.round(this.w * (0.51 + 0.08 * t));
      const maxRight = Math.min(this.w - 3, Math.round(this.w * (0.52 + 0.45 * t)));

      let bestL = -1;
      let bestLScore = 24;
      for (let x = minLeft; x < maxLeft; x++) {
        const s = this.lanePixelScore(img, x, y);
        if (s > bestLScore) {
          bestLScore = s;
          bestL = x;
        }
      }
      if (bestL >= 0) leftPts.push({ x: bestL / this.w, y: y / this.h, score: bestLScore });

      let bestR = -1;
      let bestRScore = 24;
      for (let x = minRight; x < maxRight; x++) {
        const s = this.lanePixelScore(img, x, y);
        if (s > bestRScore) {
          bestRScore = s;
          bestR = x;
        }
      }
      if (bestR >= 0) rightPts.push({ x: bestR / this.w, y: y / this.h, score: bestRScore });
    }

    let leftBottomX = this.smoothed.leftBottomX;
    let rightBottomX = this.smoothed.rightBottomX;
    let vanishX = this.smoothed.vanishX;
    let conf = 0;

    const fitLine = (pts: Array<{ x: number; y: number }>) => {
      if (pts.length < 2) return null;
      let sy = 0;
      let sx = 0;
      let syy = 0;
      let sxy = 0;
      for (const p of pts) {
        sy += p.y;
        sx += p.x;
        syy += p.y * p.y;
        sxy += p.x * p.y;
      }
      const n = pts.length;
      const denom = n * syy - sy * sy;
      if (Math.abs(denom) < 1e-5) return null;
      const slope = (n * sxy - sy * sx) / denom; // dx / dy
      const intercept = (sx - slope * sy) / n;
      return { slope, intercept };
    };

    const lf = fitLine(leftPts);
    const rf = fitLine(rightPts);

    if (lf && rf) {
      const lBot = lf.slope * 1.0 + lf.intercept;
      const rBot = rf.slope * 1.0 + rf.intercept;
      const lTop = lf.slope * cal.horizonY + lf.intercept;
      const rTop = rf.slope * cal.horizonY + rf.intercept;
      const laneWBot = rBot - lBot;
      if (laneWBot > 0.25 && laneWBot < 0.98 && lBot < 0.48 && rBot > 0.52) {
        leftBottomX = Math.max(0.02, Math.min(0.45, lBot));
        rightBottomX = Math.max(0.55, Math.min(0.98, rBot));
        vanishX = Math.max(0.26, Math.min(0.74, (lTop + rTop) * 0.5));
        conf = Math.min(1, (leftPts.length + rightPts.length) / (rows.length * 2));
      }
    } else if (lf) {
      const lBot = Math.max(0.02, Math.min(0.45, lf.slope * 1.0 + lf.intercept));
      const lTop = lf.slope * cal.horizonY + lf.intercept;
      leftBottomX = lBot;
      rightBottomX = Math.min(0.98, lBot + 0.68);
      vanishX = Math.max(0.26, Math.min(0.74, lTop + 0.08));
      conf = 0.42;
    } else if (rf) {
      const rBot = Math.max(0.55, Math.min(0.98, rf.slope * 1.0 + rf.intercept));
      const rTop = rf.slope * cal.horizonY + rf.intercept;
      rightBottomX = rBot;
      leftBottomX = Math.max(0.02, rBot - 0.68);
      vanishX = Math.max(0.26, Math.min(0.74, rTop - 0.08));
      conf = 0.42;
    }

    const alpha = conf > 0.1 ? 0.16 : 0.06;
    const defaultLeft = 0.16;
    const defaultRight = 0.84;
    const targetLeft = conf > 0.1 ? leftBottomX : defaultLeft;
    const targetRight = conf > 0.1 ? rightBottomX : defaultRight;
    const targetVanish = conf > 0.1 ? vanishX : 0.5;

    this.smoothed.horizonY = cal.horizonY;
    this.smoothed.leftBottomX += (targetLeft - this.smoothed.leftBottomX) * alpha;
    this.smoothed.rightBottomX += (targetRight - this.smoothed.rightBottomX) * alpha;
    this.smoothed.vanishX += (targetVanish - this.smoothed.vanishX) * alpha;
    this.smoothed.confidence += (conf - this.smoothed.confidence) * 0.2;
    this.smoothed.detected = this.smoothed.confidence > 0.22;

    const laneCenterBot = (this.smoothed.leftBottomX + this.smoothed.rightBottomX) * 0.5;
    const lanePixelWidth = Math.max(0.2, this.smoothed.rightBottomX - this.smoothed.leftBottomX);
    this.smoothed.laneOffsetM = ((0.5 - laneCenterBot) / lanePixelWidth) * cal.laneWidthM;
    this.smoothed.curvature = Math.max(-0.028, Math.min(0.028, (this.smoothed.vanishX - 0.5) * 0.075));

    return this.smoothed;
  }

  private lanePixelScore(img: Uint8ClampedArray, x: number, y: number): number {
    const idx = (y * this.w + x) * 4;
    const idxL = (y * this.w + (x - 2)) * 4;
    const idxR = (y * this.w + (x + 2)) * 4;
    const r = img[idx];
    const g = img[idx + 1];
    const b = img[idx + 2];
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    const lumaL = 0.299 * img[idxL] + 0.587 * img[idxL + 1] + 0.114 * img[idxL + 2];
    const lumaR = 0.299 * img[idxR] + 0.587 * img[idxR + 1] + 0.114 * img[idxR + 2];

    // Ridge response: bright stripe flanked by darker asphalt
    const ridge = luma - 0.5 * (lumaL + lumaR);
    if (ridge < 10) return 0;

    // Yellow-line boost (high R+G, lower B)
    const yellowBonus = r > 135 && g > 115 && b < Math.min(r, g) * 0.72 ? 22 : 0;
    // White-line boost (high bright neutral luma)
    const whiteBonus = luma > 165 ? 14 : 0;
    return ridge + yellowBonus + whiteBonus;
  }
}
