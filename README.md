# Health & Discovery — combined workspace

Run `npm start` and open http://localhost:3000. Requires Node.js 20+ and Python 3 (standard library only).

The overview brings together HerbGrade from main and the liver fibrosis research tools from liver_damage_predictor. Shared navigation provides access to batch grading, botanical evidence, the plant atlas, research, markets and liver model evaluation. The liver tools retain all original tabs in an embedded workspace.

One Node server serves the interface and liver APIs and starts the Python research service automatically on port 8001. Set `PORT`, `RESEARCH_PORT` or `PYTHON` to override defaults. Optional research credentials remain in `herbgrade/herbgrade/.env` (see its `.env.example`). Without credentials, the existing non-AI research mode remains available. No credentials are needed for the local model or botanical datasets.

Run `npm test` for liver inference and HerbGrade JavaScript checks. The original HerbGrade implementations and their documentation remain under `herbgrade/`; the richer nested application is the active one. This is a local integration, not a hosted deployment.

# HepatoSense AI

```sh
npm start
# Open http://localhost:3000
npm test
```
Node.js 20+ required. No Python runtime or npm dependencies required. Charts load Plotly from its CDN.

- `public/index.html`: interface and visualizations
- `server/index.js`: HTTP server, `/api/predict` and `/api/results`
- `server/inference.js`: JavaScript model inference and input validation
- `server/model.json`: exported trained regression/classification parameters
- `server/results.json`: actual experiment results and chart data
- `server/parity.json`: reference predictions for numerical parity tests
- `data/raw`: original research CSVs, ignored by Git; retained for provenance

Training used discovery-only preprocessing, nested GGT cross-fitting, and fold-local categorical-aware SMOTE (SMOTENC). The active classifier is logistic regression with estimated GGT. External cohorts are never resampled. Python training sources and legacy UI were moved out of this npm project to `/tmp/hepatosense-legacy` for recovery; the npm app requires none of them. This temporary archive is not durable training provenance.

China discovery n=540; Malaysia external n=147; India external n=97. Advanced fibrosis is S34 (F3–F4); S0_2 is F0–F2. Original source: https://github.com/chentianlu/LiveFbr and https://pmc.ncbi.nlm.nih.gov/articles/PMC7940822/ . No explicit dataset redistribution license was found.

Research prototype only. Estimated GGT adds no independent patient information. No Thai validation, diagnostic use, or safe test-omission claim. Conditional development CV does not fully nest regression model selection. SMOTE probabilities require further calibration. The interval uses a separate split-conformal model.
