#!/usr/bin/env node

import { readdir, readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";

const staticRoot = resolve(".next/static");
const inspectedSuffixes = new Set([".css", ".js", ".json", ".map"]);
const sensitiveVariableNames = [
  "SESSION_SIGNING_SECRET",
  "DATABASE_URL",
  "OPENAI_API_KEY",
];
const runtimeValues = sensitiveVariableNames
  .map((name) => ({ label: `${name} value`, value: process.env[name] }))
  .filter((item) => item.value && item.value.length >= 8);
const markers = [
  ...sensitiveVariableNames.map((value) => ({
    label: `${value} name`,
    value,
  })),
  { label: "PostgreSQL URL", value: "postgresql://" },
  ...runtimeValues,
];

async function filesBelow(directory) {
  const entries = await readdir(directory);
  const files = [];

  for (const entry of entries) {
    const path = resolve(directory, entry);
    const pathStat = await stat(path);

    if (pathStat.isDirectory()) {
      files.push(...(await filesBelow(path)));
    } else if ([...inspectedSuffixes].some((suffix) => path.endsWith(suffix))) {
      files.push(path);
    }
  }

  return files;
}

let files;

try {
  files = await filesBelow(staticRoot);
} catch {
  console.error("FAIL: production client bundle is absent; run pnpm build first.");
  process.exit(1);
}

const findings = [];

for (const file of files) {
  const content = await readFile(file, "utf8");

  for (const marker of markers) {
    if (content.includes(marker.value)) {
      findings.push({ file, label: marker.label });
    }
  }
}

if (findings.length > 0) {
  for (const finding of findings) {
    console.error(`CLIENT_BUNDLE_SECRET ${finding.file} ${finding.label}`);
  }
  console.error(`FAIL: ${findings.length} client bundle secret finding(s).`);
  process.exit(1);
}

console.log(`PASS: inspected ${files.length} client bundle file(s).`);
