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
for `samples/`, `sweeps/`, `maps/`, and `v1.0-mini/`, then runs
`tools/train_nuscenes_temporal_model.py`.

## What the model learns

The trainer reads the nuScenes `sample.json`, `sample_annotation.json`, and
`category.json` metadata tables. It turns each scene's consecutive annotated
samples into examples: object-category counts in the current sample are inputs,
and broad object-group presence in the next sample is the target. It trains a
multi-output Random Forest and holds out entire scenes for evaluation, reducing
leakage from adjacent samples.

The workflow uploads only:
- `nuscenes-temporal-model.joblib` (trained checkpoint)
- `nuscenes-training-report.json` (sample counts and held-out metrics)

These are available as the `crashlabs-nuscenes-research-model` Actions
artifact for 30 days. Raw dataset files stay on the temporary runner.

## Important limitations

This is genuine supervised learning from nuScenes ground-truth annotation
metadata, not image or point-cloud perception training. It predicts broad
object-group presence for the next annotated sample. nuScenes Mini is small,
so metrics are a baseline and not a safety measure. Results are for offline
research and simulation only, never real-vehicle control or safety certification.
