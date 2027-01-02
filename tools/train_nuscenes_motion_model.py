#!/usr/bin/env python3
"""Train an offline multi-horizon motion-research model from nuScenes tracks.

Uses only nuScenes annotation translations and category metadata. It learns
short-horizon displacement patterns from three observed positions and evaluates
on held-out scenes. This is dataset research, not a vehicle-control component.
"""
from __future__ import annotations

import json
import os
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import joblib
import numpy as np
from sklearn.ensemble import RandomForestRegressor
from sklearn.metrics import mean_absolute_error
from sklearn.model_selection import GroupShuffleSplit
from sklearn.multioutput import MultiOutputRegressor

ROOT = Path(__file__).resolve().parents[1]
DATA_ROOT = Path(os.environ.get("NUSCENES_DATA_DIR", str(ROOT / "data" / "nuscenes-mini")))
OUT_DIR = ROOT / "research-output" / "nuscenes"
HISTORY = 3
HORIZON = 3
CATEGORIES = ["vehicle", "pedestrian", "cyclist", "other"]
FEATURE_NAMES = (
    [f"past_{step}_{axis}" for step in range(HISTORY - 1, -1, -1) for axis in ("x", "y")]
    + ["velocity_x", "velocity_y", "speed", "heading_sin", "heading_cos"]
    + [f"class_{name}" for name in CATEGORIES]
)
TARGET_NAMES = [f"future_{step}_{axis}" for step in range(1, HORIZON + 1) for axis in ("dx", "dy")]


def read_table(name: str) -> list[dict[str, Any]]:
    path = DATA_ROOT / "v1.0-mini" / f"{name}.json"
    if not path.is_file():
        raise FileNotFoundError(f"Missing nuScenes table: {path}")
    with path.open(encoding="utf-8") as handle:
        value = json.load(handle)
    if not isinstance(value, list):
        raise ValueError(f"Expected JSON array in {path}")
    return value


def category_group(name: str) -> str:
    if name in {"vehicle.bicycle", "vehicle.motorcycle"}:
        return "cyclist"
    if name.startswith("vehicle."):
        return "vehicle"
    if name.startswith("human.pedestrian"):
        return "pedestrian"
    return "other"


def make_features(history: np.ndarray, category: str) -> np.ndarray:
    velocity = history[-1] - history[-2]
    speed = float(np.linalg.norm(velocity))
    heading = velocity / speed if speed > 1e-6 else np.array([0.0, 0.0])
    one_hot = [1.0 if category == item else 0.0 for item in CATEGORIES]
    return np.concatenate([history.reshape(-1), velocity, [speed, heading[0], heading[1]], one_hot])


def main() -> None:
    samples = read_table("sample")
    annotations = read_table("sample_annotation")
    categories = {row["token"]: row["name"] for row in read_table("category")}
    sample_meta = {row["token"]: row for row in samples}
    ordered_samples: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for sample in samples:
        ordered_samples[sample["scene_token"]].append(sample)
    sample_order = {
        row["token"]: index
        for scene_rows in ordered_samples.values()
        for index, row in enumerate(sorted(scene_rows, key=lambda item: item["timestamp"]))
    }

    tracks: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for annotation in annotations:
        sample = sample_meta.get(annotation.get("sample_token"))
        category_name = categories.get(annotation.get("category_token"))
        if not sample or not category_name:
            continue
        translation = annotation.get("translation")
        if not isinstance(translation, list) or len(translation) < 2:
            continue
        tracks[annotation["instance_token"]].append({
            "scene": sample["scene_token"],
            "timestamp": int(sample["timestamp"]),
            "sample_index": sample_order[sample["token"]],
            "position": [float(translation[0]), float(translation[1])],
            "category": category_group(category_name),
        })

    x_rows: list[np.ndarray] = []
    y_rows: list[np.ndarray] = []
    scene_rows: list[str] = []
    for observations in tracks.values():
        ordered = sorted(observations, key=lambda row: row["timestamp"])
        for index in range(HISTORY - 1, len(ordered) - HORIZON):
            window = ordered[index - HISTORY + 1:index + 1]
            future = ordered[index + 1:index + HORIZON + 1]
            scene = window[-1]["scene"]
            if any(row["scene"] != scene for row in window + future):
                continue
            sample_indices = [row["sample_index"] for row in window + future]
            if any(right - left != 1 for left, right in zip(sample_indices, sample_indices[1:])):
                continue
            category = window[-1]["category"]
            if any(row["category"] != category for row in window):
                continue
            history = np.asarray([row["position"] for row in window], dtype=np.float32)
            origin = history[-1]
            targets = np.asarray(
                [np.asarray(row["position"], dtype=np.float32) - origin for row in future],
                dtype=np.float32,
            )
            x_rows.append(make_features(history, category))
            y_rows.append(targets.reshape(-1))
            scene_rows.append(scene)

    if len(x_rows) < 50 or len(set(scene_rows)) < 3:
        raise SystemExit(
            f"Not enough track windows: {len(x_rows)} windows across {len(set(scene_rows))} scenes. "
            "Check that annotation tables were downloaded completely."
        )

    x = np.asarray(x_rows, dtype=np.float32)
    y = np.asarray(y_rows, dtype=np.float32)
    scene_ids = np.asarray(scene_rows)
    splitter = GroupShuffleSplit(n_splits=1, test_size=0.25, random_state=29)
    train_idx, test_idx = next(splitter.split(x, y, scene_ids))

    estimator = RandomForestRegressor(
        n_estimators=180,
        max_depth=16,
        min_samples_leaf=2,
        max_features=0.9,
        random_state=29,
        n_jobs=-1,
    )
    model = MultiOutputRegressor(estimator, n_jobs=1)
    model.fit(x[train_idx], y[train_idx])
    predicted = model.predict(x[test_idx]).reshape(-1, HORIZON, 2)
    actual = y[test_idx].reshape(-1, HORIZON, 2)

    # A transparent constant-velocity baseline, using the last two observed positions.
    last_velocity = x[test_idx, 6:8]
    baseline = np.stack(
        [last_velocity * step for step in range(1, HORIZON + 1)], axis=1
    )
    learned_errors = np.linalg.norm(predicted - actual, axis=2)
    baseline_errors = np.linalg.norm(baseline - actual, axis=2)
    per_horizon = [
        {
            "horizonStep": step + 1,
            "learnedADE": float(np.mean(learned_errors[:, step])),
            "constantVelocityADE": float(np.mean(baseline_errors[:, step])),
            "learnedMAE": float(mean_absolute_error(actual[:, step, :], predicted[:, step, :])),
        }
        for step in range(HORIZON)
    ]

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    checkpoint = OUT_DIR / "nuscenes-motion-model.joblib"
    joblib.dump({
        "model": model,
        "featureNames": FEATURE_NAMES,
        "targetNames": TARGET_NAMES,
        "historySteps": HISTORY,
        "predictionHorizonSteps": HORIZON,
        "categoryNames": CATEGORIES,
        "researchOnly": True,
        "vehicleControl": False,
    }, checkpoint)

    report = {
        "modelType": "multioutput-random-forest-motion-regression",
        "dataset": "nuScenes Mini",
        "trainedAt": datetime.now(timezone.utc).isoformat(),
        "trackWindows": int(len(x)),
        "sceneCount": int(len(set(scene_rows))),
        "trainWindows": int(len(train_idx)),
        "testWindows": int(len(test_idx)),
        "trainScenes": int(len(set(scene_ids[train_idx]))),
        "testScenes": int(len(set(scene_ids[test_idx]))),
        "historySteps": HISTORY,
        "predictionHorizonSteps": HORIZON,
        "features": FEATURE_NAMES,
        "perHorizonMetrics": per_horizon,
        "overallLearnedADE": float(np.mean(learned_errors)),
        "overallConstantVelocityADE": float(np.mean(baseline_errors)),
        "learnedBeatsBaseline": bool(np.mean(learned_errors) < np.mean(baseline_errors)),
        "researchOnly": True,
        "vehicleControl": False,
        "limitations": [
            "Trains on annotated object positions, not raw camera pixels or LiDAR.",
            "Predicts recorded track displacement in nuScenes global XY coordinates.",
            "The mini split is small and results are not a safety or roadworthiness measure.",
            "Entire scenes are held out to reduce temporal leakage.",
        ],
    }
    report_path = OUT_DIR / "nuscenes-motion-training-report.json"
    report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(
        f"Motion model trained on {len(x)} windows across {len(set(scene_rows))} scenes; "
        f"held-out ADE={report['overallLearnedADE']:.3f}m, "
        f"constant-velocity baseline={report['overallConstantVelocityADE']:.3f}m"
    )
    print(f"Checkpoint: {checkpoint}")
    print(f"Report: {report_path}")


if __name__ == "__main__":
    main()
