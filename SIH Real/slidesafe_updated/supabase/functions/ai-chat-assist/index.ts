// SlideSafe — AI Chat Assistant Edge Function
//
// Powers the "Ask SlideSafe AI" chat widget. Takes the visitor's question
// plus the same live risk context already computed client-side (city,
// factors, composite score) and asks a Groq-hosted LLM to answer grounded
// in that data — not generic landslide trivia. Same secret/deploy pattern
// as ai-risk-explain, and lives in the same Supabase project.
//
// Deploy (see SETUP_AI.md):
//   supabase functions deploy ai-chat-assist --no-verify-jwt
//   (reuses the GROQ_API_KEY secret already set for ai-risk-explain)
//
// If this function is never deployed, or the call fails, js/ai-chat.js
// automatically falls back to a small local FAQ responder — the widget
// keeps working either way.

import { serve } from "https://deno.land/std@0.203.0/http/server.ts";

const GROQ_API_KEY = Deno.env.get("GROQ_API_KEY");
const MODEL = "openai/gpt-oss-120b"; // swap for any current Groq model id (see console.groq.com/docs/models)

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
    const { question, cityName, factors, risk, nearestHazards, history } = await req.json();

    if (!question || typeof question !== "string") {
      return jsonResponse({ error: "Missing question in request body." }, 400);
    }

    const hazardLines = Array.isArray(nearestHazards) && nearestHazards.length
      ? nearestHazards.slice(0, 4).map((h: any) => `- ${h.name} (${h.severity}, ~${h.distance} away)`).join("\n")
      : "- None reported nearby right now";

    const historyLines = Array.isArray(history) && history.length
      ? history.slice(-6).map((m: any) => `${m.role === "user" ? "Resident" : "SlideSafe AI"}: ${m.text}`).join("\n") + "\n"
      : "";

    const systemPrompt = `You are the SlideSafe AI assistant — a landslide safety and early-warning helper for ${cityName || "the North Eastern Region of India"}.

Live conditions right now:
- Composite risk score: ${risk?.score ?? "unknown"}/100 (${risk?.level ?? "unknown"})
- 24h rainfall intensity index: ${factors?.rainfall ?? "unknown"}/100
- Peak IoT sensor ground movement: ${factors?.maxMovement ?? "unknown"} mm/day
- Estimated soil saturation: ${factors?.soilSaturation ?? "unknown"}/100
- Active hazard reports nearby: ${factors?.activeHazards ?? 0} (${factors?.severeHazards ?? 0} severe)
Nearest reported hazards:
${hazardLines}

Reply in 2-4 short sentences, plain language, no markdown or headers. Ground your answer in the live numbers above rather than generic advice. Only mention the emergency numbers (National Emergency 112, NDMA Disaster Helpline 1078, NER State DM Cell 1070) if the question is genuinely about an emergency, evacuation, or immediate danger. If the question has nothing to do with landslide risk, safety, weather, or this app, politely say that's outside what you can help with here.`;

    const messages = [
      { role: "system", content: systemPrompt },
      ...(historyLines
        ? [{ role: "user", content: `Conversation so far:\n${historyLines}` }]
        : []),
      { role: "user", content: question }
    ];

    const resp = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "authorization": `Bearer ${GROQ_API_KEY}`
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 260,
        temperature: 0.5,
        messages
      })
    });

    if (!resp.ok) {
      const errText = await resp.text();
      console.error("Groq API error:", resp.status, errText);
      return jsonResponse({ error: `Groq API returned ${resp.status}` }, 502);
    }

    const data = await resp.json();
    const answer = (data.choices?.[0]?.message?.content || "").trim();

    return jsonResponse({ answer: answer || "I couldn't generate a response just now — please try again." });
  } catch (err) {
    console.error("ai-chat-assist failed:", err);
    return jsonResponse({ error: String(err) }, 500);
  }
});
