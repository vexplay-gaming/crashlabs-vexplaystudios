/**
 * CrashLabs research dataset registry.
 *
 * Large datasets are intentionally not bundled in the web app. Users obtain them
 * from the official providers and load permitted clips/exports into RealWorldLab.
 */
export type ResearchDatasetId = 'comma2k19' | 'nuplan' | 'nuscenes' | 'waymo' | 'bdd100k' | 'custom';

export interface DatasetDescriptor {
  id: ResearchDatasetId;
  name: string;
  provider: string;
  description: string;
  capabilities: string[];
  accessUrl: string;
  docsUrl: string;
  requiresAccount: boolean;
  localImport: boolean;
  notes: string;
}

export const RESEARCH_DATASETS: DatasetDescriptor[] = [
  {
    id: 'comma2k19',
    name: 'comma2k19',
    provider: 'comma.ai',
    description: 'Road-facing video with synchronized vehicle telemetry from highway driving.',
    capabilities: ['Road video', 'Speed', 'Steering', 'IMU / CAN-derived signals'],
    accessUrl: 'https://huggingface.co/datasets/commaai/comma2k19',
    docsUrl: 'https://github.com/commaai/comma2k19',
    requiresAccount: false,
    localImport: true,
    notes: 'Best fit for the existing RealWorldLab video + telemetry workflow. Check dataset terms before redistribution.',
  },
  {
    id: 'nuplan',
    name: 'nuPlan',
    provider: 'Motional',
    description: 'Large-scale urban driving logs and planning benchmark scenarios.',
    capabilities: ['Urban scenes', 'Intersections', 'Traffic controls', 'Planning metrics'],
    accessUrl: 'https://www.nuscenes.org/nuplan',
    docsUrl: 'https://github.com/motional/nuplan-devkit',
    requiresAccount: true,
    localImport: true,
    notes: 'Use the official devkit to export selected scenes; raw dataset is not bundled.',
  },
  {
    id: 'nuscenes',
    name: 'nuScenes',
    provider: 'nuTonomy',
    description: 'Multi-sensor urban driving dataset with annotated objects and scene metadata.',
    capabilities: ['Camera', 'LiDAR', 'Radar', '3D boxes', 'Traffic scenes'],
    accessUrl: 'https://www.nuscenes.org/',
    docsUrl: 'https://github.com/nutonomy/nuscenes-devkit',
    requiresAccount: true,
    localImport: true,
    notes: 'Export camera clips and annotation summaries using the official devkit.',
  },
  {
    id: 'waymo',
    name: 'Waymo Open Dataset',
    provider: 'Waymo',
    description: 'Perception and motion datasets with 3D labels and motion-oriented annotations.',
    capabilities: ['Multi-camera', 'LiDAR', '3D boxes', 'Motion', 'Occupancy'],
    accessUrl: 'https://waymo.com/open/',
    docsUrl: 'https://github.com/waymo-research/waymo-open-dataset',
    requiresAccount: true,
    localImport: true,
    notes: 'Use the official download portal and terms. Export compact metadata for browser playback.',
  },
  {
    id: 'bdd100k',
    name: 'BDD100K',
    provider: 'Berkeley DeepDrive',
    description: 'Diverse driving video and annotations across weather, lighting, and road types.',
    capabilities: ['Day / night', 'Rain', 'Highway', 'City', 'Lane and object labels'],
    accessUrl: 'https://bdd-data.berkeley.edu/',
    docsUrl: 'https://github.com/bdd100k/bdd100k',
    requiresAccount: true,
    localImport: true,
    notes: 'Import permitted video samples and annotation JSON; do not mirror the full dataset.',
  },
];

export interface NormalizedTelemetrySample {
  timeSec: number;
  speedKmh?: number;
  steeringDeg?: number;
  accelerationMs2?: number;
  yawRateRadSec?: number;
  sourceIndex: number;
}

const finite = (value: unknown): number | undefined => {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : undefined;
};

const firstNumber = (row: Record<string, unknown>, keys: string[]): number | undefined => {
  for (const key of keys) {
    const value = finite(row[key]);
    if (value !== undefined) return value;
  }
  return undefined;
};

/** Normalize common comma2k19/custom CSV or JSON telemetry into a stable timeline. */
export function normalizeTelemetry(input: string): NormalizedTelemetrySample[] {
  const raw = input.trim();
  if (!raw) return [];
  let rows: Record<string, unknown>[] = [];

  if (raw.startsWith('{') || raw.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object'
          ? ((parsed as Record<string, unknown>).samples ??
             (parsed as Record<string, unknown>).telemetry ??
             (parsed as Record<string, unknown>).data)
          : null;
      if (Array.isArray(list)) rows = list.filter((v): v is Record<string, unknown> => !!v && typeof v === 'object');
    } catch {
      return [];
    }
  } else {
    const lines = raw.split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) return [];
    const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
    rows = lines.slice(1).map((line) => {
      const values = line.split(',');
      return Object.fromEntries(headers.map((h, i) => [h, values[i]?.trim()]));
    });
  }

  return rows.map((row, sourceIndex) => {
    const timeSec = firstNumber(row, ['timeSec', 'time_sec', 'timestamp', 'time', 't']) ?? sourceIndex;
    const speedRaw = firstNumber(row, ['speedKmh', 'speed_kmh', 'speed', 'vEgo', 'v_ego']);
    const speedKmh = speedRaw === undefined ? undefined : (
      // comma/openpilot vEgo is conventionally metres per second.
      row.vEgo !== undefined || row.v_ego !== undefined ? speedRaw * 3.6 : speedRaw
    );
    return {
      timeSec,
      speedKmh,
      steeringDeg: firstNumber(row, ['steeringDeg', 'steering_deg', 'steering_angle_deg', 'steering']),
      accelerationMs2: firstNumber(row, ['accelerationMs2', 'acceleration', 'longitudinal_accel']),
      yawRateRadSec: firstNumber(row, ['yawRateRadSec', 'yaw_rate', 'yawRate']),
      sourceIndex,
    };
  }).filter((sample) => Number.isFinite(sample.timeSec))
    .sort((a, b) => a.timeSec - b.timeSec);
}
