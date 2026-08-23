import { serve } from "https://deno.land/std@0.203.0/http/server.ts";
 
const CDSE_CLIENT_ID = Deno.env.get("CDSE_CLIENT_ID");
const CDSE_CLIENT_SECRET = Deno.env.get("CDSE_CLIENT_SECRET");
 
const TOKEN_URL = "https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token";
const PROCESS_URL = "https://sh.dataspace.copernicus.eu/api/v1/process";
const STATS_URL = "https://sh.dataspace.copernicus.eu/api/v1/statistics";
 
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
 
/* ---------- Auth ---------- */
 
async function getAccessToken(): Promise<string> {
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: CDSE_CLIENT_ID!,
    client_secret: CDSE_CLIENT_SECRET!
  });
  const resp = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body
  });
  if (!resp.ok) {
    throw new Error(`CDSE token request failed: ${resp.status} ${await resp.text()}`);
  }
  const data = await resp.json();
  return data.access_token;
}
 
/* ---------- Geometry ---------- */
 
// Square bounding box `radiusKm` around the point, in WGS84 degrees.
// Good enough at the scale we care about (a few km across a slope/valley) —
// no need for proper geodesic buffering here.
function bboxAround(lat: number, lng: number, radiusKm: number) {
  const dLat = radiusKm / 111.32;
  const dLng = radiusKm / (111.32 * Math.cos((lat * Math.PI) / 180));
  return [lng - dLng, lat - dLat, lng + dLng, lat + dLat]; // [minX, minY, maxX, maxY]
}
 
/* ---------- Evalscripts ---------- */
 
const TRUE_COLOR_EVALSCRIPT = `//VERSION=3
function setup() {
  return { input: [{ bands: ["B04", "B03", "B02", "dataMask"] }], output: { bands: 4 } };
}
function evaluatePixel(s) {
  const gain = 2.8;
  return [s.B04 * gain, s.B03 * gain, s.B02 * gain, s.dataMask];
}`;
 
// Compares an earlier ("before") and later ("after") Sentinel-2 scene of the
// same area and colour-codes NDVI change: red = vegetation loss / new bare
// ground (possible slope scar or debris runout), green = vegetation
// regrowth, grey = little change. Clouds/no-data in either scene are masked
// out (shown dimmed) rather than counted as change.
const CHANGE_EVALSCRIPT = `//VERSION=3
function setup() {
  return {
    input: [
      { datasource: "before", bands: ["B04", "B08", "SCL", "dataMask"] },
      { datasource: "after", bands: ["B04", "B08", "SCL", "dataMask"] }
    ],
    output: { bands: 4 }
  };
}
function isCloudLike(scl) {
  // 3 cloud shadow, 8/9 cloud med/high prob, 10 thin cirrus, 11 snow/ice
  return scl === 3 || scl === 8 || scl === 9 || scl === 10 || scl === 11;
}
function evaluatePixel(samples) {
  const b = samples.before[0];
  const a = samples.after[0];
  const valid = b.dataMask === 1 && a.dataMask === 1 && !isCloudLike(b.SCL) && !isCloudLike(a.SCL);
  if (!valid) return [0.85, 0.85, 0.88, 0.35];
 
  const ndviBefore = (b.B08 - b.B04) / (b.B08 + b.B04 + 1e-6);
  const ndviAfter = (a.B08 - a.B04) / (a.B08 + a.B04 + 1e-6);
  const delta = ndviAfter - ndviBefore;
 
  const LOSS_T = 0.15;
  const GAIN_T = 0.15;
  if (delta <= -LOSS_T) {
    const mag = Math.min(1, (-delta - LOSS_T) / 0.35);
    return [0.75 + 0.25 * mag, 0.18, 0.16, 1];
  }
  if (delta >= GAIN_T) {
    const mag = Math.min(1, (delta - GAIN_T) / 0.35);
    return [0.15, 0.55 + 0.35 * mag, 0.22, 1];
  }
  // Neutral — faint true-colour-ish grey from the "after" scene for context
  const g = Math.min(1, a.B04 * 2.2);
  return [g * 0.9, g * 0.9, g, 1];
}`;
 
const NDVI_STATS_EVALSCRIPT = `//VERSION=3
function setup() {
  return {
    input: [{ bands: ["B04", "B08", "SCL", "dataMask"] }],
    output: [{ id: "ndvi", bands: 1, sampleType: "FLOAT32" }, { id: "dataMask", bands: 1 }]
  };
}
function evaluatePixel(s) {
  const cloud = s.SCL === 3 || s.SCL === 8 || s.SCL === 9 || s.SCL === 10 || s.SCL === 11;
  const mask = s.dataMask === 1 && !cloud ? 1 : 0;
  const ndvi = (s.B08 - s.B04) / (s.B08 + s.B04 + 1e-6);
  return { ndvi: [ndvi], dataMask: [mask] };
}`;
 
/* ---------- Sentinel Hub calls ---------- */
 
async function fetchTrueColorPng(token: string, bbox: number[], from: string, to: string) {
  const resp = await fetch(PROCESS_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      input: {
        bounds: { bbox, properties: { crs: "http://www.opengis.net/def/crs/OGC/1.3/CRS84" } },
        data: [
          {
            type: "sentinel-2-l2a",
            dataFilter: {
              timeRange: { from, to },
              mosaickingOrder: "leastCC",
              maxCloudCoverage: 60
            }
          }
        ]
      },
      output: { width: 512, height: 512, responses: [{ identifier: "default", format: { type: "image/png" } }] },
      evalscript: TRUE_COLOR_EVALSCRIPT
    })
  });
  if (!resp.ok) throw new Error(`Process API (true colour) failed: ${resp.status} ${await resp.text()}`);
  const buf = new Uint8Array(await resp.arrayBuffer());
  return `data:image/png;base64,${encodeBase64(buf)}`;
}
 
async function fetchChangePng(
  token: string,
  bbox: number[],
  beforeRange: { from: string; to: string },
  afterRange: { from: string; to: string }
) {
  const resp = await fetch(PROCESS_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      input: {
        bounds: { bbox, properties: { crs: "http://www.opengis.net/def/crs/OGC/1.3/CRS84" } },
        data: [
          {
            type: "sentinel-2-l2a",
            id: "before",
            dataFilter: { timeRange: beforeRange, mosaickingOrder: "leastCC", maxCloudCoverage: 60 }
          },
          {
            type: "sentinel-2-l2a",
            id: "after",
            dataFilter: { timeRange: afterRange, mosaickingOrder: "leastCC", maxCloudCoverage: 60 }
          }
        ]
      },
      output: { width: 512, height: 512, responses: [{ identifier: "default", format: { type: "image/png" } }] },
      evalscript: CHANGE_EVALSCRIPT
    })
  });
  if (!resp.ok) throw new Error(`Process API (change) failed: ${resp.status} ${await resp.text()}`);
  const buf = new Uint8Array(await resp.arrayBuffer());
  return `data:image/png;base64,${encodeBase64(buf)}`;
}
 
async function fetchMeanNdvi(token: string, bbox: number[], from: string, to: string): Promise<number | null> {
  const resp = await fetch(STATS_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      input: {
        bounds: { bbox, properties: { crs: "http://www.opengis.net/def/crs/OGC/1.3/CRS84" } },
        data: [{ type: "sentinel-2-l2a", dataFilter: { timeRange: { from, to }, maxCloudCoverage: 60 } }]
      },
      aggregation: {
        timeRange: { from, to },
        aggregationInterval: { of: "P30D" },
        evalscript: NDVI_STATS_EVALSCRIPT
      },
      calculations: { ndvi: { statistics: { default: {} } } }
    })
  });
  if (!resp.ok) throw new Error(`Statistical API failed: ${resp.status} ${await resp.text()}`);
  const data = await resp.json();
 
  const means: number[] = [];
  for (const interval of data?.data || []) {
    const stat = interval?.outputs?.ndvi?.bands?.B0?.stats;
    if (stat && typeof stat.mean === "number" && stat.sampleCount > (stat.noDataCount || 0)) {
      means.push(stat.mean);
    }
  }
  if (!means.length) return null;
  return means.reduce((a, b) => a + b, 0) / means.length;
}
 
function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
 
// Full ISO-8601 datetime (not just a date) — the Statistical API rejects
// date-only strings like "2025-08-23" with a 400 COMMON_BAD_PAYLOAD error.
function isoDaysAgo(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString();
}
 
/* ---------- Handler ---------- */
 
serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
 
  if (!CDSE_CLIENT_ID || !CDSE_CLIENT_SECRET) {
    return jsonResponse(
      { error: "CDSE_CLIENT_ID / CDSE_CLIENT_SECRET secrets are not configured on this project." },
      500
    );
  }
 
  try {
    const { lat, lng, cityName, radiusKm } = await req.json();
    if (typeof lat !== "number" || typeof lng !== "number") {
      return jsonResponse({ error: "Missing or invalid lat/lng in request body." }, 400);
    }
    const bbox = bboxAround(lat, lng, radiusKm || 3);
 
    // "Before" window: a wide 9-month lookback so a clear (low-cloud) scene
    // is very likely even in a heavy-monsoon region like the NER. "After":
    // the most recent 60 days.
    const beforeRange = { from: isoDaysAgo(365), to: isoDaysAgo(120) };
    const afterRange = { from: isoDaysAgo(60), to: isoDaysAgo(0) };
 
    const token = await getAccessToken();
 
    const [beforeImage, afterImage, changeImage, ndviBefore, ndviAfter] = await Promise.all([
      fetchTrueColorPng(token, bbox, beforeRange.from, beforeRange.to),
      fetchTrueColorPng(token, bbox, afterRange.from, afterRange.to),
      fetchChangePng(token, bbox, beforeRange, afterRange),
      fetchMeanNdvi(token, bbox, beforeRange.from, beforeRange.to),
      fetchMeanNdvi(token, bbox, afterRange.from, afterRange.to)
    ]);
 
    let ndviDelta = null;
    let vegetationLossPct = null;
    if (ndviBefore !== null && ndviAfter !== null) {
      ndviDelta = Math.round((ndviAfter - ndviBefore) * 1000) / 1000;
      // Rough, transparent conversion: express the NDVI drop as a percentage
      // of the "before" green cover — clamped to a sane 0-100 range.
      vegetationLossPct =
        ndviBefore > 0.05 ? Math.max(0, Math.min(100, Math.round((-ndviDelta / ndviBefore) * 100))) : null;
    }
 
    return jsonResponse({
      cityName,
      bbox,
      beforeImage,
      afterImage,
      changeImage,
      ndviBefore: ndviBefore !== null ? Math.round(ndviBefore * 1000) / 1000 : null,
      ndviAfter: ndviAfter !== null ? Math.round(ndviAfter * 1000) / 1000 : null,
      ndviDelta,
      vegetationLossPct,
      beforeRange,
      afterRange,
      source: "Sentinel-2 L2A via Copernicus Data Space Ecosystem"
    });
  } catch (err) {
    console.error("satellite-change-detect failed:", err);
    return jsonResponse({ error: String(err instanceof Error ? err.message : err) }, 502);
  }
});