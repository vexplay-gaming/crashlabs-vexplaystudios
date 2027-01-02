# Autoware integration (offline research mode)

CrashLabs can import a compact JSON export of selected Autoware ROS 2 topics.
This adapter is intended for offline inspection and benchmark preparation; it
does not connect to a ROS graph, subscribe to live topics, publish commands, or
interface with vehicle hardware.

## Import workflow

1. In an Autoware simulation/research environment, export selected topic messages
   to JSON using your ROS 2 tooling.
2. Place those messages under a top-level `topics` object, keyed by full topic
   name. Each topic value may be one message or an array of messages.
3. Import the JSON in **FSD 6 → Research Mode → Overview → Import evaluation /
   Autoware export**.

Supported trajectory topic names:

- `/planning/scenario_planning/trajectory`
- `/planning/scenario_planning/lane_driving/trajectory`
- `/planning/trajectory`

Supported predicted-object topics:

- `/perception/object_recognition/objects`
- `/perception/object_recognition/detection/objects`

Optional ground-truth trajectory topics:

- `/evaluation/ground_truth/trajectory`
- `/ground_truth/trajectory`

The adapter reads trajectory point positions from common ROS message shapes,
including `pose.position` and `pose.pose.position`. Predicted paths are read
from `objects[].kinematics.predicted_paths[].path` (or `predicted_paths`).

## Minimal example

```json
{
  "frame_id": "map",
  "topics": {
    "/planning/scenario_planning/trajectory": [
      {
        "points": [
          { "pose": { "position": { "x": 1.0, "y": 2.0, "z": 0.0 } } },
          { "pose": { "position": { "x": 2.0, "y": 2.5, "z": 0.0 } } }
        ]
      }
    ],
    "/ground_truth/trajectory": [
      {
        "points": [
          { "pose": { "position": { "x": 1.1, "y": 2.0, "z": 0.0 } } },
          { "pose": { "position": { "x": 2.1, "y": 2.5, "z": 0.0 } } }
        ]
      }
    ]
  }
}
```

## Important limitations

- This is a JSON topic-export adapter, not a native rosbag reader or live ROS 2
  bridge. Convert rosbag2 data to the documented JSON structure first.
- The adapter preserves coordinates as exported. It does not transform between
  `map`, `odom`, `base_link`, or sensor frames.
- Trajectory comparison is meaningful only after frame, timestamp, units, and
  sampling alignment are verified. The current dashboard compares the first
  available trajectory pair by point order.
- Autoware object detections are not converted to 2D boxes yet; perception
  precision/recall therefore remains unavailable for these exports.
- No output from this integration may be used to command a real vehicle.
