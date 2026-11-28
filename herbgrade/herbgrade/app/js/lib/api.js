// Calls the research API served by server.py.

export async function getHealth() {
  try {
    const res = await fetch('/api/health');
    if (!res.ok) return { ok: false, reason: 'no-server' };
    return await res.json();
  } catch {
    return { ok: false, reason: 'no-server' };
  }
}

export async function runResearch(params, signal) {
  const res = await fetch('/api/research', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params),
    signal,
  });
  let body;
  try { body = await res.json(); } catch { body = {}; }
  if (!res.ok) throw new Error(body.error || `Server returned ${res.status}`);
  return body;
}

/** One tiny OpenAI call through the server, to confirm the key and model work. */
export async function checkAI() {
  try {
    const res = await fetch('/api/ai/check');
    return await res.json();
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
