# SlideSafe — AI Risk Engine setup

## What changed

**Region:** the whole app now defaults to the North Eastern Region (NER) —
city picker, default map view, IoT sensor names, and emergency-contact
labels all reference Shillong, Guwahati, Gangtok, Itanagar, Kohima, Imphal,
Aizawl, and Agartala instead of the old pan-India hill-station list.

**AI:** there are now **three** AI layers:

1. **AI risk-scoring engine** (`js/ai.js`, runs entirely in the browser).
   Combines rainfall intensity, simulated soil saturation, live IoT
   ground-movement readings, and nearby active hazard reports into a 0–100
   composite risk score with a Low / Moderate / High / Critical level. This
   powers the new **AI Risk Level** card on the dashboard and needs no setup
   — it works immediately.

2. **AI-generated risk explanation** (Supabase Edge Function +
   `supabase/functions/ai-risk-explain/index.ts`). When you open the new
   **AI Risk Engine** panel (sidebar nav, or click the AI Risk Level card),
   the app asks a Groq-hosted LLM to turn the computed factors into a short
   plain-English early-warning explanation with a safety tip. Optional to
   deploy — falls back to a locally generated explanation if it isn't set
   up or the request fails, so nothing breaks in a live demo.

3. **"Ask SlideSafe AI" chat assistant** (`js/ai-chat.js` + Supabase Edge
   Function `ai-chat-assist/index.ts`) — a floating chat widget (bottom-right
   ✺ button, or sidebar "Ask AI Assistant") that answers free-form questions
   — *"is it safe to travel today?"*, *"what hazards are near me?"*,
   *"what do I do in an emergency?"* — grounded in the same live risk score,
   factors, and nearest hazard reports as the AI Risk Engine, plus recent
   chat history for follow-up questions. Same resilience pattern: if the
   Edge Function isn't deployed or fails, it falls back to a small local
   FAQ responder built from the same live numbers, so the widget always
   answers something coherent.

There's also a small **AI report-assist** feature with no deployment
needed: in the "Report Landslide" form, the **✺ AI Suggest Severity**
button under the description field runs a transparent, keyword-weighted
classifier over what you typed and suggests Severe / Moderate / Minor —
entirely client-side, instant, and always overridable.

## Deploying the AI explanation + chat functions (optional but recommended)

You'll need the [Supabase CLI](https://supabase.com/docs/guides/cli) and a
free [Groq API key](https://console.groq.com/keys) (no credit card
required — sign in, go to API Keys, create one).

The function files already live in the right place for the Supabase CLI:
`supabase/functions/ai-risk-explain/index.ts` and
`supabase/functions/ai-chat-assist/index.ts`.

```bash
# 1. Log in and link this folder to your Supabase project
supabase login
supabase link --project-ref <your-project-ref>

# 2. Deploy both functions (public — the dashboard calls them as a guest too)
supabase functions deploy ai-risk-explain --no-verify-jwt
supabase functions deploy ai-chat-assist --no-verify-jwt

# 3. Store your Groq key as a server-side secret (shared by both functions)
supabase secrets set GROQ_API_KEY=gsk_...
```

That's it — `js/ai.js` already calls `ai-risk-explain` by name, and
`js/ai-chat.js` already calls `ai-chat-assist` by name
(`supabaseClient.functions.invoke(...)`), so once deployed both the "AI
Risk Engine" panel and the chat widget will start showing real
AI-generated responses tagged **✺ AI** instead of the local fallback.

### Notes for judges / demo day
- If you don't want to burn free-tier requests during judging, just don't
  deploy either function — both fallbacks are built from the same live
  factors, so the demo still looks complete and coherent.
- The Groq key never touches the browser; it's a Supabase secret read
  only inside the Edge Function runtime, shared by both functions.
- Groq's free tier (as of writing) is generous but rate-limited — swap the
  `MODEL` constant at the top of each `index.ts` for whichever current
  Groq model you have access to if `llama-3.3-70b-versatile` is retired,
  see https://console.groq.com/docs/models.

## Related: real satellite imagery

There's a fourth, separate layer — **🛰 Satellite Change Detection** — that
pulls real Sentinel-2 imagery instead of simulating anything. It has its own
setup doc and its own credentials (a free Copernicus Data Space Ecosystem
account, not Groq): see `SETUP_SATELLITE.md`.
