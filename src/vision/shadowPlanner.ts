import { FsdProfile } from '../game/types';
import { Learned2k19Params } from './videoLearner';
import { predictTrackAt, summarizePredictionQuality } from './prediction';
import {
  CameraCalibration,
  GeminiSceneAnalysis,
  LaneEstimate,
  ShadowPlanOutput,
  ShadowTrajectoryCandidate,
  ShadowTrajectoryPoint,
  TrackedObject,
} from './types';

function quinticEase(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * c * (10 - 15 * c + 6 * c * c);
}

const LANE_OFFSETS = [-3.5, -1.75, -0.85, 0, 0.85, 1.75, 3.5];

export function computeShadowPlan(
  tracks: TrackedObject[],
  lanes: LaneEstimate,
  cal: CameraCalibration,
  profile: FsdProfile,
  gemini: GeminiSceneAnalysis | null,
  learned?: Learned2k19Params | null,
  sourceAgreementPct = 100
): ShadowPlanOutput {
  const egoV = Math.max(0, cal.egoSpeedKmh / 3.6);
  const predictionQualityPct = summarizePredictionQuality(tracks, 2);
  const averageTrackScore = tracks.length
    ? tracks.reduce((sum, track) => sum + Math.max(0, Math.min(1, track.confidence)), 0) / tracks.length
    : 0.85;
  const perceptionQualityPct = Math.round(Math.max(0, Math.min(100, lanes.confidence * 100 * (0.65 + 0.35 * averageTrackScore))));
  const baseHeadway = profile === 'chill' ? 1.9 : profile === 'hurry' ? 1.15 : 1.5;
  const headwayT =
    learned && learned.framesLearned > 0 ? learned.headwaySec * 0.75 + baseHeadway * 0.25 : baseHeadway;
  const maxAccel = profile === 'chill' ? 1.7 : profile === 'hurry' ? 2.8 : 2.2;
  const comfortDecel = profile === 'chill' ? 2.1 : profile === 'hurry' ? 3.2 : 2.6;
  const baseLatG = profile === 'chill' ? 0.24 : profile === 'hurry' ? 0.42 : 0.32;
  const latGBudget =
    learned && learned.framesLearned > 0 ? learned.comfortLatG * 0.75 + baseLatG * 0.25 : baseLatG;

  // Base speed limit from Gemini if visible, otherwise conservative assumption near user speed
  let effectiveLimitKmh =
    gemini && gemini.speedLimitKmh > 15 ? gemini.speedLimitKmh : Math.max(40, Math.min(110, Math.round(cal.egoSpeedKmh / 5) * 5 + 5));
  if (learned && learned.framesLearned > 0) {
    effectiveLimitKmh *= learned.paceGain;
  }

  // Road condition & hazard speed adjustments
  if (gemini) {
    if (gemini.constructionZone) effectiveLimitKmh = Math.min(effectiveLimitKmh, 45);
    if (gemini.roadCondition === 'snow_ice') effectiveLimitKmh *= 0.65;
    else if (gemini.roadCondition === 'wet' || gemini.roadCondition === 'fog') effectiveLimitKmh *= 0.85;
    if (gemini.crosswalk) effectiveLimitKmh = Math.min(effectiveLimitKmh, 40);
  }
  const curveCapMs =
    Math.abs(lanes.curvature) > 0.004
      ? Math.sqrt((latGBudget * 9.81) / Math.max(0.004, Math.abs(lanes.curvature)))
      : 38;
  const v0 = Math.max(6, Math.min(effectiveLimitKmh / 3.6, curveCapMs));

  // Determine active signal phase (Gemini takes priority; otherwise check tracked traffic lights/stop sign)
  const signalPhase: 'none' | 'red' | 'amber' | 'green' = gemini ? gemini.trafficLight : 'none';
  const hasStopSign = Boolean(gemini?.stopSign) || tracks.some((t) => t.label === 'stop_sign' && t.zM < 34);

  // Determine virtual stop bar distance if red/amber/stop sign applies
  let stopBarDistM: number | null = null;
  let stopReason: ShadowPlanOutput['stopReason'] = 'none';
  if (signalPhase === 'red' || signalPhase === 'amber') {
    const lightTrack = tracks
      .filter((t) => t.label === 'traffic_light' && t.zM > 6 && t.zM < 52)
      .sort((a, b) => a.zM - b.zM)[0];
    stopBarDistM = lightTrack ? Math.max(6, lightTrack.zM - 3.5) : 22;
    stopReason = signalPhase === 'red' ? 'red-light' : 'amber-light';
  } else if (hasStopSign) {
    const signTrack = tracks
      .filter((t) => t.label === 'stop_sign' && t.zM > 4 && t.zM < 42)
      .sort((a, b) => a.zM - b.zM)[0];
    stopBarDistM = signTrack ? Math.max(5, signTrack.zM - 1.5) : 18;
    stopReason = 'stop-sign';
  }

  // Horizon length scales gently with ego speed
  const horizonM = Math.max(24, Math.min(48, 22 + egoV * 1.45));
  const laneBiasOffset =
    gemini?.recommendedAction === 'change_left'
      ? -1.6
      : gemini?.recommendedAction === 'change_right'
        ? 1.6
        : 0;

  let cutInRisk = false;
  let cutInId: number | null = null;
  for (const t of tracks) {
    if (t.cutInRisk) {
      cutInRisk = true;
      cutInId = t.id;
      break;
    }
  }

  // Evaluate 7 quintic S-curve candidate trajectories
  const samples = 14;
  const candidates: ShadowTrajectoryCandidate[] = [];
  let bestIdx = 3; // center lane default
  let bestCost = Infinity;

  for (let i = 0; i < LANE_OFFSETS.length; i++) {
    const targetOffset = LANE_OFFSETS[i];
    const points: ShadowTrajectoryPoint[] = [];
    for (let s = 0; s <= samples; s++) {
      const u = s / samples;
      const zM = u * horizonM;
      // Smooth road curve + quintic lateral transition
      const roadCurveX = 0.5 * lanes.curvature * zM * zM;
      const xM = roadCurveX + lanes.laneOffsetM * (1 - quinticEase(u * 1.15)) * 0.25 + targetOffset * quinticEase(u);
      points.push({ xM, zM });
    }

    // Score candidate: prefer lane center, low jerk, clearance from vehicles/pedestrians/cones
    let cost = Math.abs(targetOffset - laneBiasOffset) * (Math.abs(targetOffset) > 2.2 ? 9.5 : 3.4);
    let blocked = false;

    for (const tr of tracks) {
      if (tr.label === 'traffic_light' || tr.label === 'stop_sign') continue;
      const baseSafeLat = tr.widthM * 0.5 + 1.05;
      for (let s = 2; s <= samples; s++) {
        const pt = points[s];
        const tSec = pt.zM / Math.max(5, egoV);
        const prediction = predictTrackAt(tr, tSec);
        const predX = prediction.xM;
        const predZ = prediction.zM;
        const safeLat = baseSafeLat + prediction.uncertaintyM * 0.55;
        const dz = Math.abs(pt.zM - predZ);
        if (dz > tr.lengthM * 0.6 + 2.8) continue;
        const dx = Math.abs(pt.xM - predX);
        if (dx < safeLat) {
          const proximityPenalty = ((safeLat - dx) / safeLat) * (tr.label === 'person' ? 90 : 52) * (1 - pt.zM / (horizonM * 1.4));
          cost += prediction.uncertaintyM * 1.8;
          cost += proximityPenalty;
          if (dx < tr.widthM * 0.5 + 0.45 && tr.zM < 24) blocked = true;
        } else if (dx < safeLat + 0.8) {
          cost += 4.5 * (1 - (dx - safeLat) / 0.8);
        }
      }
    }

    if (gemini) {
      if (gemini.laneCount <= 1 && Math.abs(targetOffset) > 2.2) cost += 26;
      if (gemini.egoLaneIndex === 0 && targetOffset < -2.2) cost += 18;
      if (gemini.egoLaneIndex >= gemini.laneCount - 1 && targetOffset > 2.2) cost += 18;
    }

    if (blocked) cost += 1000;

    candidates.push({
      id: i,
      offsetM: targetOffset,
      cost,
      blocked,
      selected: false,
      points,
    });

    if (cost < bestCost) {
      bestCost = cost;
      bestIdx = i;
    }
  }

  candidates[bestIdx].selected = true;
  const selectedOffsetM = candidates[bestIdx].offsetM;
  const rankedCandidates = candidates.filter((candidate) => !candidate.blocked).sort((a, b) => a.cost - b.cost);
  const bestMargin = rankedCandidates.length > 1 ? Math.max(0, rankedCandidates[1].cost - rankedCandidates[0].cost) : 0;
  const decisionQualityPct = Math.round(Math.max(0, Math.min(100,
    perceptionQualityPct * 0.35 + predictionQualityPct * 0.35 + Math.max(0, Math.min(100, sourceAgreementPct)) * 0.20 + Math.min(100, bestMargin * 2) * 0.10
  )));
  const blockedCandidates = candidates.filter((candidate) => candidate.blocked).length;

  // Find closest lead obstacle along chosen trajectory
  let leadId: number | null = null;
  let leadDistM: number | null = null;
  let leadRelVel = 0; // relative speed vzMs (negative = closing)
  let leadTtcSec: number | null = null;

  for (const tr of tracks) {
    if (tr.label === 'traffic_light' || tr.label === 'stop_sign' || tr.zM < 1.8) continue;
    const roadXAtZ = 0.5 * lanes.curvature * tr.zM * tr.zM + selectedOffsetM * quinticEase(Math.min(1, tr.zM / horizonM));
    const latErr = Math.abs(tr.xM - roadXAtZ);
    const corridorW = tr.widthM * 0.5 + 1.05;
    const isRelevant = latErr < corridorW || (tr.cutInRisk && tr.zM < 30);
    if (!isRelevant) continue;
    const bumperGap = Math.max(0.5, tr.zM - tr.lengthM * 0.5);
    if (leadDistM === null || bumperGap < leadDistM) {
      leadDistM = bumperGap;
      leadId = tr.id;
      leadRelVel = tr.vzMs;
      leadTtcSec = tr.ttcSec;
    }
  }

  // IDM longitudinal acceleration (real Intelligent Driver Model)
  const freeRatio = egoV / Math.max(1, v0);
  let idmAccel = maxAccel * (1 - Math.pow(Math.min(1.6, freeRatio), 4));

  // Interaction with lead vehicle
  if (leadDistM !== null) {
    const s0 = profile === 'chill' ? 4.2 : profile === 'hurry' ? 2.6 : 3.3;
    const deltaV = -leadRelVel; // positive when ego is faster than lead
    const sStar = s0 + Math.max(0, egoV * headwayT + (egoV * deltaV) / (2 * Math.sqrt(maxAccel * comfortDecel)));
    const vehAccel = maxAccel * (1 - Math.pow(Math.min(1.6, freeRatio), 4) - Math.pow(sStar / Math.max(0.8, leadDistM), 2));
    if (vehAccel < idmAccel) {
      idmAccel = vehAccel;
      stopReason = 'lead-vehicle';
    }
  }

  // Interaction with virtual red/amber/stop-sign bar
  if (stopBarDistM !== null && (leadDistM === null || stopBarDistM < leadDistM + 2)) {
    const s0 = 1.8;
    const sStar = s0 + Math.max(0, egoV * headwayT * 0.85 + (egoV * egoV) / (2 * Math.sqrt(maxAccel * comfortDecel)));
    const barAccel = maxAccel * (1 - Math.pow(Math.min(1.6, freeRatio), 4) - Math.pow(sStar / Math.max(0.8, stopBarDistM), 2));
    if (barAccel < idmAccel) {
      idmAccel = barAccel;
    }
  } else if (gemini?.crosswalk && tracks.some((t) => t.label === 'person' && t.zM < 28 && Math.abs(t.xM) < 4.5)) {
    idmAccel = Math.min(idmAccel, -2.4);
    stopReason = 'crosswalk';
  }

  idmAccel = Math.max(-7.5, Math.min(3.5, idmAccel));

  // Convert IDM acceleration over 1.2s lookahead to suggested target speed
  const targetSpeedKmh = Math.max(0, Math.min(effectiveLimitKmh, Math.round((egoV + idmAccel * 1.2) * 3.6)));

  let plannerMode: ShadowPlanOutput['plannerMode'] = 'quintic-cruise';
  let decisionReason = 'Holding centered quintic path along detected lane.';
  let signalIntent: ShadowPlanOutput['signalIntent'] = 'off';

  if (stopBarDistM !== null && idmAccel < -1.0) {
    plannerMode = 'quintic-stop';
    decisionReason =
      stopReason === 'red-light'
        ? `Red signal ahead — IDM stopping at virtual bar (~${stopBarDistM.toFixed(0)}m).`
        : stopReason === 'amber-light'
          ? `Amber signal ahead — smooth IDM stop (~${stopBarDistM.toFixed(0)}m).`
          : `Stop sign detected — decelerating for virtual bar (~${stopBarDistM.toFixed(0)}m).`;
  } else if (cutInRisk) {
    plannerMode = 'quintic-yield';
    decisionReason = `Adjacent actor cutting in (#${cutInId}) — early IDM yield and lateral cushion.`;
  } else if (Math.abs(selectedOffsetM) >= 1.5) {
    plannerMode = 'quintic-nudge';
    signalIntent = selectedOffsetM < 0 ? 'left' : 'right';
    decisionReason = `Shifting ${selectedOffsetM < 0 ? 'left' : 'right'} (${selectedOffsetM.toFixed(1)}m) for clearer corridor.`;
  } else if (Math.abs(selectedOffsetM) >= 0.7) {
    plannerMode = 'quintic-nudge';
    decisionReason = `Subtle in-lane cushion (${selectedOffsetM > 0 ? '+' : ''}${selectedOffsetM.toFixed(2)}m) around nearby threat.`;
  } else if (leadDistM !== null && leadDistM < 34) {
    plannerMode = 'quintic-follow';
    decisionReason = `Following actor #${leadId} at ~${leadDistM.toFixed(1)}m (${headwayT.toFixed(1)}s headway).`;
  }

  // Shadow agreement: how closely human speed matches FSD 5.0 planned target speed
  const speedDeltaKmh = Math.abs(cal.egoSpeedKmh - targetSpeedKmh);
  const shadowAgreementPct = Math.max(0, Math.min(100, Math.round(100 - speedDeltaKmh * 1.9)));

  const recommendedAction =
    plannerMode === 'quintic-stop'
      ? 'Stop smoothly'
      : cutInRisk
        ? 'Yield for cut-in'
        : plannerMode === 'quintic-nudge'
          ? `Bias ${selectedOffsetM < 0 ? 'left' : 'right'}`
          : gemini?.recommendedAction
            ? gemini.recommendedAction.replace('_', ' ')
            : 'Cruise steady';

  const rawSteerDeg = selectedOffsetM * 3.8 + lanes.curvature * 140;
  const steerDeg =
    learned && learned.framesLearned > 0
      ? rawSteerDeg * learned.steerGain + learned.steerBiasDeg
      : rawSteerDeg;

  return {
    steerDeg,
    profile,
    plannerMode,
    candidates,
    selectedOffsetM,
    idmAccelMs2: idmAccel,
    targetSpeedKmh,
    effectiveLimitKmh: Math.round(effectiveLimitKmh),
    stopBarDistM,
    stopReason,
    cutInRisk,
    cutInId,
    leadId,
    leadDistM,
    leadTtcSec,
    latGBudget,
    signalPhase,
    shadowAgreementPct,
    recommendedAction,
    decisionReason,
    signalIntent,
    perceptionQualityPct,
    predictionQualityPct,
    decisionQualityPct,
    sourceAgreementPct: Math.max(0, Math.min(100, Math.round(sourceAgreementPct))),
    blockedCandidates,
  };
}
