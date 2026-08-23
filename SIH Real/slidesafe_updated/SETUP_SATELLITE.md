# SlideSafe — Satellite Change Detection setup

## What this adds

A new **🛰 Satellite Change** card on the dashboard and a matching modal
(sidebar nav → "Satellite Change", or click the card). Unlike the other AI
layers in this app, this one is **real earth-observation data, not a
simulation**: it pulls actual Sentinel-2 imagery for the selected city/slope
and compares two time windows.

For the selected city it shows:
- A **before/after slider** — two true-colour Sentinel-2 snapshots (a wide
  9-month "before" lookback vs. the last 60 days), so you can drag to
  compare.
- A **change-detection map** — a per-pixel NDVI comparison, colour-coded red
  where vegetation/ground cover has dropped sharply (a possible slope scar
  or debris runout) and green where it's grown back.
- **NDVI before / after / delta** and an estimated **% cover loss**, computed
  from real Sentinel Hub Statistical API aggregates (not derived from the
  picture pixels).

Why this matters for landslide early warning: bare, freshly-stripped slopes
are far more prone to further failure than intact vegetated ones, and a
sudden vegetation drop in imagery can flag a slide that hasn't been reported
yet — especially in remote NER terrain with sparse road/foot traffic.

## How it's built

- `js/satellite.js` (client) — calls the Edge Function, caches results per
  city for the session, and renders the slider/change-map/stats. No API
  keys live here.
- `supabase/functions/satellite-change-detect/index.ts` (server) — talks to
  the **Sentinel Hub APIs on the Copernicus Data Space Ecosystem (CDSE)**:
  - Process API → renders the before/after PNGs and the change composite
  - Statistical API → aggregates real mean NDVI per window

Unlike `ai-risk-explain` and `ai-chat-assist`, **there's no local fallback**
here — you can't meaningfully fake satellite imagery client-side. If the
function isn't deployed yet, the card shows "Not connected" and the modal
explains what's missing, rather than the dashboard silently breaking.

## Deploying it

You'll need the [Supabase CLI](https://supabase.com/docs/guides/cli) and a
free [Copernicus Data Space Ecosystem](https://dataspace.copernicus.eu/)
account (no credit card required).

1. **Create a CDSE account** at dataspace.copernicus.eu and sign in.
2. **Get OAuth credentials**: click your profile icon → **Sentinel Hub** to
   open the Sentinel Hub dashboard, then **User Settings → OAuth clients →
   Create new**. Copy the **Client ID** and **Client Secret** it gives you
   (the secret is shown once).
3. **Deploy the function and set the secrets:**

```bash
# Log in and link this folder to your Supabase project (skip if already
# done for the AI functions in SETUP_AI.md)
supabase login
supabase link --project-ref <your-project-ref>

# Deploy
supabase functions deploy satellite-change-detect --no-verify-jwt

# Store your CDSE OAuth credentials as server-side secrets
supabase secrets set CDSE_CLIENT_ID=... CDSE_CLIENT_SECRET=...
```

That's it — `js/satellite.js` already calls `satellite-change-detect` by
name (`supabaseClient.functions.invoke(...)`), so once deployed the
dashboard card and modal will start showing real Sentinel-2 comparisons.

## Notes for judges / demo day

- The CDSE free tier gives a monthly allotment of Sentinel Hub **processing
  units** — each scan (3 image renders + 2 statistics calls) uses a small
  handful. Results are cached per city for the session, so re-opening the
  modal for the same city doesn't re-fetch; only "↻ Re-scan" or switching
  city does.
- Sentinel-2's revisit time is ~5 days, but the North Eastern Region is
  heavily monsoon-affected, so cloud-free scenes can be sparse. The function
  already searches a wide 9-month "before" window with least-cloud
  mosaicking to maximise the odds of a usable image; if a request still
  comes back empty for a very cloudy stretch, re-scanning later (or picking
  a different city) usually resolves it.
- The CDSE client secret never touches the browser; it's a Supabase secret
  read only inside the Edge Function runtime, same pattern as `GROQ_API_KEY`
  in `SETUP_AI.md`.
- If you don't want to burn processing units during judging, just don't
  deploy the function — the card degrades to a clear "Not connected" state
  instead of looking broken.
- API endpoints and OAuth client setup live on the Copernicus Data Space
  Ecosystem's Sentinel Hub dashboard; if any endpoint path in
  `supabase/functions/satellite-change-detect/index.ts` has moved since this
  was written, check the current docs at
  https://documentation.dataspace.copernicus.eu/APIs/SentinelHub.html.
