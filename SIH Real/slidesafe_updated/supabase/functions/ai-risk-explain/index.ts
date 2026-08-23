// SlideSafe — AI Risk Explanation Edge Function
//
// Takes the client-computed risk factors + score and asks a Groq-hosted
// LLM to turn them into a short, plain-language early-warning explanation.
// The Groq API key lives only here as a server-side secret — it is never
// sent to or stored in the browser.
//
// Deploy (see SETUP_AI.md for the full walkthrough):
//   supabase functions deploy ai-risk-explain --no-verify-jwt
//   supabase secrets set GROQ_API_KEY=gsk_...
//
// If this function is never deployed, or the call fails for any reason,
// the SlideSafe frontend (js/ai.js) automatically falls back to a local
// template-based explanation — the dashboard keeps working either way.

import { serve } from "https://deno.land/std@0.203.0/http/server.ts";

const GROQ_API_KEY = Deno.env.get("GROQ_API_KEY");
// Groq's free tier serves fast open-weight models. Swap for any current
// model id from https://console.groq.com/docs/models if this one is retired.
const MODEL = "openai/gpt-oss-120b";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type"
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" }
  });
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  if (!GROQ_API_KEY) {
    return jsonResponse({ error: "GROQ_API_KEY secret is not configured on this project." }, 500);
  }

  try {
    const { cityName, factors, risk } = await req.json();

    if (!factors || !risk) {
      return jsonResponse({ error: "Missing factors or risk in request body." }, 400);
    }

    const prompt = `You are the AI early-warning module of a landslide risk monitoring system for ${cityName}, in India's North Eastern Region (NER).

Live readings:
- 24h rainfall intensity index: ${factors.rainfall}/100
- Peak IoT sensor ground movement: ${factors.maxMovement} mm/day
- Average sensor ground movement: ${factors.avgMovement} mm/day
- Estimated soil saturation: ${factors.soilSaturation}/100
- Active hazard reports nearby: ${factors.activeHazards} (of which ${factors.severeHazards} are severe)
- Computed composite risk score: ${risk.score}/100 (${risk.level})

Write a short (2-3 sentence) plain-language early-warning explanation for a resident-facing dashboard. Name the 1-2 biggest contributing factors, state the risk level plainly, and end with one practical, specific safety recommendation for someone in or near ${cityName}. No markdown, no headers, no bullet points — just prose.`;

    const resp = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "authorization": `Bearer ${GROQ_API_KEY}`
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 220,
        temperature: 0.4,
        messages: [{ role: "user", content: prompt }]
      })
    });

    if (!resp.ok) {
      const errText = await resp.text();
      console.error("Groq API error:", resp.status, errText);
      return jsonResponse({ error: `Groq API returned ${resp.status}` }, 502);
    }

    const data = await resp.json();
    const explanation = (data.choices?.[0]?.message?.content || "").trim();

    return jsonResponse({ explanation: explanation || "AI explanation unavailable right now." });
  } catch (err) {
    console.error("ai-risk-explain failed:", err);
    return jsonResponse({ error: String(err) }, 500);
  }
});
