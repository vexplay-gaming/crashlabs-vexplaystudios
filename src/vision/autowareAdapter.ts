/**
 * Autoware ROS 2 JSON export adapter.
 *
 * Accepts JSON exports with a `topics` object keyed by ROS topic name.
 * This is an offline bridge format, not a live ROS 2 connection or vehicle interface.
 */
export type AutowarePoint = { x: number; y: number; z?: number; timeSec?: number };
export type AutowareBundle = {
  dataset: string;
  split: string;
  groundTruth: { objects: Array<Record<string, unknown>>; trajectories: AutowarePoint[][]; lanes: unknown[] };
  predictions: { objects: Array<Record<string, unknown>>; trajectories: AutowarePoint[][]; lanes: unknown[] };
  metadata: Record<string, unknown>;
};

type AnyRecord = Record<string, any>;

const isRecord = (value: unknown): value is AnyRecord =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const asArray = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const topicMessages = (topics: AnyRecord, names: string[]) => {
  for (const name of names) {
    const value = topics[name];
    if (Array.isArray(value)) return value.filter(isRecord);
    if (isRecord(value)) return [value];
  }
  return [];
};

function positionOf(value: AnyRecord): AnyRecord | null {
  const candidates = [
    value.pose?.position,
    value.pose?.pose?.position,
    value.pose_with_covariance?.pose?.position,
    value.kinematics?.initial_pose_with_covariance?.pose?.position,
    value.kinematics?.pose_with_covariance?.pose?.position,
    value.position,
  ];
  return candidates.find(isRecord) ?? null;
}

function pointsFromMessage(message: AnyRecord): AutowarePoint[] {
  const raw = asArray(message.points).length ? asArray(message.points) : asArray(message.path);
  return raw.flatMap((entry, index) => {
    if (!isRecord(entry)) return [];
    const position = positionOf(entry) ?? positionOf(entry.pose ?? {});
    if (!position) return [];
    const x = Number(position.x);
    const y = Number(position.y);
    const z = Number(position.z ?? 0);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return [];
    return [{ x, y, z, timeSec: Number.isFinite(Number(entry.timeSec)) ? Number(entry.timeSec) : index }];
  });
}

function predictedPaths(message: AnyRecord): AutowarePoint[][] {
  const objects = asArray(message.objects);
  return objects.flatMap((item) => {
    if (!isRecord(item)) return [];
    const paths = asArray(item.kinematics?.predicted_paths ?? item.predicted_paths);
    return paths.map((path) => {
      if (!isRecord(path)) return [];
      return pointsFromMessage({ points: path.path ?? path.points ?? [] });
    }).filter((path) => path.length > 0);
  });
}

export function normalizeAutowareExport(input: unknown): AutowareBundle {
  if (!isRecord(input) || !isRecord(input.topics)) {
    throw new Error('Autoware export must contain a topics object keyed by ROS 2 topic name.');
  }
  const topics = input.topics;
  const trajectoryMessages = topicMessages(topics, [
    '/planning/scenario_planning/trajectory',
    '/planning/scenario_planning/lane_driving/trajectory',
    '/planning/trajectory',
  ]);
  const predictedObjectMessages = topicMessages(topics, [
    '/perception/object_recognition/objects',
    '/perception/object_recognition/detection/objects',
  ]);
  const groundTruthMessages = topicMessages(topics, [
    '/evaluation/ground_truth/trajectory',
    '/ground_truth/trajectory',
  ]);

  const predictedTrajectories = [
    ...trajectoryMessages.map(pointsFromMessage).filter((path) => path.length > 0),
    ...predictedObjectMessages.flatMap(predictedPaths),
  ];
  const groundTruthTrajectories = groundTruthMessages.map(pointsFromMessage).filter((path) => path.length > 0);

  if (!predictedTrajectories.length && !groundTruthTrajectories.length) {
    throw new Error('No supported Autoware trajectory topics were found. Export trajectory messages as JSON first.');
  }

  return {
    dataset: 'Autoware ROS 2 export',
    split: String(input.split ?? 'Imported ROS 2 topic export'),
    groundTruth: { objects: [], trajectories: groundTruthTrajectories, lanes: [] },
    predictions: { objects: [], trajectories: predictedTrajectories, lanes: [] },
    metadata: {
      source: 'Autoware',
      format: 'CrashLabs Autoware topic JSON adapter',
      frameId: input.frame_id ?? input.frameId ?? 'unspecified',
      topics: Object.keys(topics),
      note: 'Trajectory coordinates are preserved in the exported frame. Align frames and timestamps before comparing with ground truth.',
    },
  };
}
