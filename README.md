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
