import {
  handoffSectionTitles,
  type TherapistHandoff,
} from "@/shared/contracts/therapist-handoff";

export const handoffDocumentTitle = "My therapist brief";
export const handoffDocumentAttribution =
  "Excerpts from the account holder’s Chat and saved notes. The person sharing this brief may have edited or removed text. The source notes describe what was captured before review.";

export function handoffDocumentDate(preparedAt: string) {
  return `Prepared ${preparedAt.slice(0, 10)} (UTC)`;
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderTherapistHandoffHtml(brief: TherapistHandoff) {
  const sections = brief.sections
    .map(
      ({ source, scope, text }) => `
    <section>
      <h2>${handoffSectionTitles[source]}</h2>
      <p class="scope">${escapeHtml(scope)}</p>
      ${text.trim() ? `<p class="excerpt">${escapeHtml(text)}</p>` : ""}
    </section>`,
    )
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>${handoffDocumentTitle}</title>
  <style>
    @page { margin: 16mm; }
    body { max-width: 43rem; margin: 2rem auto; padding: 0 1rem; color: #172138; font: 11pt/1.55 system-ui, sans-serif; }
    h1, h2 { font-family: Georgia, serif; line-height: 1.2; break-after: avoid; }
    h1 { margin: 0; font-size: 24pt; }
    h2 { margin: 0; font-size: 15pt; }
    p { margin: .5rem 0; orphans: 3; widows: 3; }
    section { margin-top: 1.3rem; padding-top: .9rem; border-top: 1px solid #a0a7b4; }
    .scope { color: #46536e; font-size: 10pt; break-after: avoid; }
    .excerpt { white-space: pre-wrap; overflow-wrap: anywhere; }
    @media print { body { max-width: none; margin: 0; padding: 0; } }
  </style>
</head>
<body>
  <main>
    <h1>${handoffDocumentTitle}</h1>
    <p class="scope">${escapeHtml(handoffDocumentDate(brief.preparedAt))}</p>
    <p>${handoffDocumentAttribution}</p>
    ${sections}
  </main>
</body>
</html>`;
}

export function downloadTherapistHandoff(brief: TherapistHandoff) {
  const file = new Blob([renderTherapistHandoffHtml(brief)], {
    type: "text/html;charset=utf-8",
  });
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = "therapist-brief.html";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
