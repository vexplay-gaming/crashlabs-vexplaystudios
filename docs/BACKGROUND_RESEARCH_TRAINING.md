# Background research training

CrashLabs downloads the private nuScenes Mini folder from Google Drive onto an
ephemeral GitHub-hosted Actions runner. The raw dataset is not committed,
published to Cloud Run, or uploaded as a workflow artifact.

## One-time repository configuration

- Secret: `GOOGLE_SERVICE_ACCOUNT_JSON` (dedicated read-only service account key).
- Variable: `NUSCENES_DRIVE_FOLDER_ID` (ID of the extracted nuScenes Mini folder).

Share the folder with the service account as **Viewer** and keep general access
**Restricted**. Never commit the JSON key or paste it into logs, source files,
or chat.

## Run it

1. Open the repository's **Actions** tab.
2. Select **Background research training**.
3. Choose **Run workflow** and wait for the download and training steps.

The workflow downloads the dataset to the runner's temporary directory, checks
for `samples/`, `sweeps/`, `maps/`, and `v1.0-mini/`, then runs both
nuScenes trainers.

## What the models learn

The temporal classifier reads the nuScenes `sample.json`,
`sample_annotation.json`, and `category.json` tables. It uses object-group
counts in one annotated sample to predict which groups appear in the next
sample. It uses a scene-separated holdout.

The motion model groups annotations by tracked instance. It uses three
observed positions and object category to learn future XY displacement at
three successive sample horizons. It is evaluated on held-out scenes and
compared with a constant-velocity baseline. The report records average
displacement error at each horizon and whether the learned model actually
beats that baseline.

## Artifacts

The workflow uploads only these model checkpoints and reports:

- `nuscenes-temporal-model.joblib`
- `nuscenes-training-report.json`
- `nuscenes-motion-model.joblib`
- `nuscenes-motion-training-report.json`

They are available in the `crashlabs-nuscenes-research-models` Actions
artifact for 30 days. Raw dataset files stay on the temporary runner.

## Limitations

Both models learn from nuScenes annotation metadata and object positions, not
raw camera pixels or LiDAR points. nuScenes Mini is small, so results are
research baselines rather than safety measures. Trajectory prediction is
evaluated offline only; these checkpoints are not connected to vehicle control
or real-world driving systems.
