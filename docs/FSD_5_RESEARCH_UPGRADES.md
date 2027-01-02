# CrashLabs FSD 5.1 Research Upgrades

## Scope

These upgrades extend CrashLabs' offline video-analysis and simulation research. The RealWorldLab planner remains shadow-only: its outputs are visualized and evaluated, not sent to a real vehicle or actuator.

## Perception

- Local COCO-SSD and hosted scene-analysis detections are fused by overlap and class.
- Matching detections blend bounding-box coordinates and confidence scores.
- Class disagreements are preserved as separate hypotheses instead of silently discarding one.
- The HUD reports source agreement and a perception-quality proxy.

Confidence values are model scores, not calibrated probabilities. Source agreement is not a substitute for annotated ground truth.

## Prediction

- Tracked actors are projected with a damped constant-velocity estimate.
- Prediction uncertainty grows with horizon, lower detector confidence, and missed frames.
- Shadow trajectory scoring expands actor clearance margins as uncertainty grows.
- The HUD reports a prediction-quality proxy.

This is a lightweight baseline, not a learned multi-modal trajectory network.

## Planning and decision analysis

- Existing quintic candidate paths and IDM speed planning remain in place.
- Uncertainty-aware actor envelopes increase the cost of paths near uncertain tracks.
- Blocked candidate paths receive a strong penalty.
- Decision-quality telemetry combines lane confidence, track confidence, prediction quality, source agreement, and candidate-cost separation. It is an explainability/quality proxy, not a probability of safety.

## Offline evaluation

src/vision/evaluation.ts provides:
- Class-aware detection precision, recall, and F1 at an IoU threshold.
- Trajectory average and final displacement error (ADE/FDE) for timestamp-aligned samples.
- Lane-offset mean absolute error.

These metrics require ground-truth annotations. A video with predictions alone cannot establish accuracy.

## Validation

Run these commands:

    npm run test:vision
    npm run lint
    npm run build

GitHub Actions runs these checks on relevant changes and when manually dispatched.

## Limitations

- The browser detector is a lightweight baseline and can miss or misclassify objects.
- Monocular distance estimates depend on camera calibration and assumed object dimensions.
- Hosted scene analysis may be delayed or disagree with local detections.
- Constant-velocity prediction is weak for abrupt maneuvers.
- No claim of roadworthiness, autonomous-driving safety, or real-world control is made.
