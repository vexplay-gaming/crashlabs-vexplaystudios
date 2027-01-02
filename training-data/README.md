# Background research training data

Put permitted, labelled JSONL feature rows in this directory. The GitHub Actions
workflow runs weekly and can also be started manually from the Actions tab.

Each line is one labelled scene sample:

```json
{"source":"your-permitted-dataset-and-split","label":"following","features":{"object_count":8,"mean_confidence":0.82,"nearest_object_distance_m":24.5,"lane_curvature":0.001,"lane_offset_m":0.1,"ego_speed_kmh":52,"visibility_score":0.9,"traffic_density":0.35}}
```

Required numeric features:
- `object_count`
- `mean_confidence`
- `nearest_object_distance_m`
- `lane_curvature`
- `lane_offset_m`
- `ego_speed_kmh`
- `visibility_score`
- `traffic_density`

Allowed labels: `clear`, `following`, `curve`, `merge`, `hazard`.

Use only data you are allowed to use, and preserve each dataset's terms, attribution,
and split rules. Do not commit full provider videos or large datasets to this repo.
Waymo, nuPlan, nuScenes and BDD100K do not automatically provide this exact JSONL
schema: their permitted annotations/features need to be converted first. Raw video
by itself is not a labelled training set.

The trainer needs at least 10 valid rows and at least two labels. It creates:
- `public/training/latest-model.json`: compact decision-tree checkpoint.
- `public/training/training-report.json`: held-out metrics and label counts.

No data means no model is trained. The checkpoint is for offline research and
simulation only; it is not validated for real-world driving and has no vehicle-control
interface.
