/**
 * gemini-image-proxy-worker.js
 *
 * Cloudflare Worker that proxies image-generation requests to the
 * Gemini 2.5 Flash Image API, keeping the real API key hidden on the
 * server side. The bloommath textbook.html page calls THIS worker's
 * URL instead of calling Google directly, so the key never appears
 * in the page source.
 *
 * ── DEPLOY STEPS ──────────────────────────────────────────────────
 * 1. Go to https://dash.cloudflare.com → sign up free (no credit card
 *    needed for the free plan).
 * 2. Left sidebar → "Workers & Pages" → "Create" → "Create Worker".
 * 3. Give it a name, e.g. "bloommath-image-proxy" → Deploy.
 * 4. Click "Edit code", delete the sample code, paste this whole file
 *    in, then click "Deploy" again.
 * 5. Go to the worker's "Settings" → "Variables and Secrets" →
 *    "Add" → name: GEMINI_API_KEY, value: (your real key from
 *    https://aistudio.google.com/apikey), type: Secret → Save.
 * 6. Also add ALLOWED_ORIGIN (type: plain text) set exactly to
 *    https://bloommath.github.io — no trailing slash and no page path.
 *    If this value points at an old address, browsers block the response
 *    and the page reports "Failed to fetch" even though the worker is up.
 * 7. Copy the worker's URL (looks like
 *    https://bloommath-image-proxy.YOUR-SUBDOMAIN.workers.dev).
 * 8. Paste that URL into PROXY_URL in textbook.html (see the
 *    accompanying instructions).
 * ──────────────────────────────────────────────────────────────────
 */

export default {
  async fetch(request, env) {
    // Allow the browser's CORS preflight request through.
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders(request, env) });
    }

    if (request.method !== "POST") {
      return json({ error: "POST only" }, 405, request, env);
    }

    // Basic origin check so random sites can't ride on your quota.
    const origin = request.headers.get("Origin") || "";
    if (!allowedOrigins(env).includes(origin)) {
      return json({ error: "Origin not allowed" }, 403, request, env);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400, request, env);
    }

    const prompt = (body && body.prompt || "").toString().trim();
    if (!prompt) {
      return json({ error: "Missing 'prompt'" }, 400, request, env);
    }
    // Keep prompts bounded to control cost/abuse.
    if (prompt.length > 900) {
      return json({ error: "Prompt too long" }, 400, request, env);
    }

    const apiKey = env.GEMINI_API_KEY;
    if (!apiKey) {
      return json({ error: "Server is missing GEMINI_API_KEY" }, 500, request, env);
    }

    try {
      const upstream = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
        }
      );

      if (!upstream.ok) {
        return json({ error: `Upstream error ${upstream.status}` }, 502, request, env);
      }

      const result = await upstream.json();
      const parts = result?.candidates?.[0]?.content?.parts || [];
      const imagePart = parts.find((p) => p.inlineData?.data);

      if (!imagePart) {
        return json({ error: "No image returned" }, 502, request, env);
      }

      return json(
        {
          mimeType: imagePart.inlineData.mimeType || "image/png",
          data: imagePart.inlineData.data,
        },
        200,
        request,
        env
      );
    } catch (err) {
      return json({ error: "Proxy request failed" }, 500, request, env);
    }
  },
};

function allowedOrigins(env) {
  const configured = (env.ALLOWED_ORIGINS || env.ALLOWED_ORIGIN || "")
    .split(",")
    .map((value) => value.trim().replace(/\/$/, ""))
    .filter(Boolean);
  return configured.length ? configured : ["https://bloommath.github.io"];
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = allowedOrigins(env);
  return {
    "Access-Control-Allow-Origin": allowed.includes(origin) ? origin : allowed[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}

function json(obj, status, request, env) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...corsHeaders(request, env),
    },
  });
}
