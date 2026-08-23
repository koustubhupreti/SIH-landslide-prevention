/* ===== SlideSafe — AI Landslide Risk Engine =====
   Two layers of "AI" here, by design:

   1. A transparent, explainable risk-SCORING model (rule-based / weighted —
      the kind of lightweight model you can actually defend to judges) that
      turns live rainfall, soil-saturation, IoT ground-movement and hazard-
      report signals into a 0-100 composite risk score + level. Runs fully
      client-side, no API needed, always available.

   2. An AI-GENERATED plain-language explanation of *why* the score is what
      it is. This calls a Supabase Edge Function (`ai-risk-explain`) that
      forwards the computed factors to the Anthropic API server-side (so no
      API key is ever exposed in the browser). See
      /supabase_functions/ai-risk-explain/index.ts and SETUP_AI.md for how
      to deploy it. If it isn't deployed yet, or the call fails, this file
      automatically falls back to a template-based explanation built from
      the same factors — so the dashboard never looks broken and the demo
      still works with zero extra setup.
*/

/* ---------- Rainfall intensity model ---------- */
// Maps the dashboard's weather condition label to a 0-100 "rainfall intensity"
// index. In a production build this would come from IMD / NER state weather
// APIs or a live rain-gauge feed instead of the dashboard's display condition.
const RAIN_INTENSITY = {
  "Thunderstorms": 90,
  "Heavy Rain": 80,
  "Light Rain": 40,
  "Drizzle": 25,
  "Foggy": 15,
  "Overcast": 10,
  "Clear": 0
};

function getCurrentCityData() {
  const label = (document.getElementById("cityLabel") || {}).textContent || "Shillong, Meghalaya";
  const data = CITY_DATA[label] || CITY_DATA["Shillong, Meghalaya"];
  return { name: label, data };
}

/* ---------- Risk factor collection ---------- */

function computeRiskFactors() {
  const { name: cityName, data } = getCurrentCityData();
  const rainfall = RAIN_INTENSITY[data.cond] !== undefined ? RAIN_INTENSITY[data.cond] : 20;

  const movements = Object.values(sensorState).map((s) => s.movement);
  const maxMovement = movements.length ? Math.max(...movements) : 0;
  const avgMovement = movements.length ? movements.reduce((a, b) => a + b, 0) / movements.length : 0;

  const activeList = (typeof hazards !== "undefined" ? hazards : []).filter(
    (h) => h.status === "ACTIVE" || h.status === "VERIFIED" || h.status === "PENDING"
  );
  const activeHazards = activeList.length;
  const severeHazards = activeList.filter((h) => h.severity === "Severe").length;

  // Soil saturation is simulated from recent rainfall intensity plus a small
  // bump per nearby active hazard (saturated slopes tend to keep failing).
  // Swap for real soil-moisture-sensor telemetry once hardware exists.
  const soilSaturation = Math.min(100, Math.round(rainfall * 0.65 + activeHazards * 4));

  return { cityName, rainfall, maxMovement, avgMovement: Math.round(avgMovement * 10) / 10, activeHazards, severeHazards, soilSaturation };
}

/* ---------- Composite score ---------- */

function computeAIRiskScore(f) {
  const rainScore = Math.min(100, f.rainfall) * 0.30;
  const moveScore = Math.min(100, (f.maxMovement / 25) * 100) * 0.35;
  const soilScore = Math.min(100, f.soilSaturation) * 0.20;
  const hazardScore = Math.min(100, f.severeHazards * 30 + f.activeHazards * 10) * 0.15;

  const total = Math.round(rainScore + moveScore + soilScore + hazardScore);
  const score = Math.max(0, Math.min(100, total));

  let level = "Low";
  if (score >= 75) level = "Critical";
  else if (score >= 55) level = "High";
  else if (score >= 30) level = "Moderate";

  return {
    score,
    level,
    breakdown: [
      { label: "Rainfall intensity", value: f.rainfall, weightPct: 30, contribution: Math.round(rainScore) },
      { label: "Sensor ground movement", value: f.maxMovement + " mm/day", weightPct: 35, contribution: Math.round(moveScore) },
      { label: "Soil saturation", value: f.soilSaturation, weightPct: 20, contribution: Math.round(soilScore) },
      { label: "Active hazard reports", value: f.activeHazards + " (" + f.severeHazards + " severe)", weightPct: 15, contribution: Math.round(hazardScore) }
    ]
  };
}

function riskColor(level) {
  return level === "Critical" ? "#c22630"
    : level === "High" ? "#ee4d55"
    : level === "Moderate" ? "#db8b0e"
    : "#159556";
}

/* ---------- Stat card (always-on, live) ---------- */

function renderAIStat() {
  const f = computeRiskFactors();
  const risk = computeAIRiskScore(f);

  const levelEl = document.getElementById("aiRiskLevel");
  const icoEl = document.getElementById("aiIco");
  const cardEl = document.getElementById("aiStatCard");
  const cityNameEl = document.getElementById("aiCityName");

  if (levelEl) levelEl.textContent = `${risk.level} (${risk.score})`;
  if (icoEl) icoEl.style.background = riskColor(risk.level) + "22", icoEl.style.color = riskColor(risk.level);
  if (cardEl) cardEl.title = `AI composite risk score for ${f.cityName}: ${risk.score}/100`;
  if (cityNameEl) cityNameEl.textContent = f.cityName;

  return { f, risk };
}

/* ---------- AI-generated explanation ---------- */

let _lastExplanationKey = null;
let _lastExplanationText = null;

function explanationCacheKey(f, risk) {
  return [f.cityName, f.rainfall, f.maxMovement, f.soilSaturation, f.activeHazards, f.severeHazards, risk.score].join("|");
}

function buildFallbackExplanation(f, risk) {
  // Rank factors by contribution so the explanation names the biggest drivers.
  const top = [...risk.breakdown].sort((a, b) => b.contribution - a.contribution).slice(0, 2);
  const driverText = top.map((t) => t.label.toLowerCase()).join(" and ");

  const actions = {
    Critical: "Avoid travel on affected slopes and follow local disaster-management guidance immediately.",
    High: "Avoid unnecessary travel near steep or reported slopes and monitor alerts closely.",
    Moderate: "Stay alert near hilly stretches, especially after sustained rainfall.",
    Low: "No immediate action needed — conditions are within normal range for the region."
  };

  return `Risk for ${f.cityName} is assessed as ${risk.level.toUpperCase()} (${risk.score}/100), driven mainly by ${driverText}. ` +
    `Peak sensor ground movement is ${f.maxMovement} mm/day with an estimated soil saturation of ${f.soilSaturation}/100, ` +
    `alongside ${f.activeHazards} active hazard report(s) nearby. ${actions[risk.level]}`;
}

async function fetchAIExplanation(f, risk, forceRefresh) {
  const key = explanationCacheKey(f, risk);
  if (!forceRefresh && key === _lastExplanationKey && _lastExplanationText) {
    return { text: _lastExplanationText, source: "cache" };
  }

  try {
    if (typeof supabaseClient === "undefined" || !supabaseClient.functions) throw new Error("no functions client");
    const { data, error } = await supabaseClient.functions.invoke("ai-risk-explain", {
      body: { cityName: f.cityName, factors: f, risk: { score: risk.score, level: risk.level } }
    });
    if (error || !data || !data.explanation) throw error || new Error("empty response");

    _lastExplanationKey = key;
    _lastExplanationText = data.explanation;
    return { text: data.explanation, source: "ai" };
  } catch (err) {
    console.warn("AI explanation call failed, using local fallback:", err && err.message ? err.message : err);
    const text = buildFallbackExplanation(f, risk);
    _lastExplanationKey = key;
    _lastExplanationText = text;
    return { text, source: "fallback" };
  }
}

/* ---------- Modal rendering ---------- */

function renderAIBody(f, risk, explanation) {
  const body = document.getElementById("aiBody");
  if (!body) return;

  const color = riskColor(risk.level);
  const bars = risk.breakdown
    .map((b) => {
      const pct = Math.max(0, Math.min(100, (b.contribution / b.weightPct) * 100 || 0));
      return `<div class="analytics-bar-row"><span class="lbl">${b.label}</span>` +
        `<div class="analytics-bar-track"><div class="analytics-bar-fill" style="width:${pct}%;background:${color}"></div></div>` +
        `<span class="val">${b.value}</span></div>`;
    })
    .join("");

  const sourceTag = explanation && explanation.source === "ai"
    ? `<span style="color:#7653d2;font-weight:600">✺ AI-generated</span>`
    : `<span style="color:#8492a6">local model</span>`;

  body.innerHTML = `
    <div class="ai-gauge-row">
      <div class="ai-gauge" style="--gauge-color:${color}">
        <div class="ai-gauge-score">${risk.score}</div>
        <div class="ai-gauge-label">/ 100</div>
      </div>
      <div class="ai-gauge-meta">
        <div class="ai-gauge-level" style="color:${color}">${risk.level} Risk</div>
        <div class="ai-gauge-sub">Composite score for ${f.cityName}</div>
      </div>
    </div>
    <div class="analytics-section">
      <h4>Contributing Factors</h4>
      ${bars}
    </div>
    <div class="analytics-section">
      <h4>AI Insight <span style="float:right;font-size:11px;font-weight:normal">${sourceTag}</span></h4>
      <p id="aiExplanationText" style="font-size:12.5px;color:#374151;line-height:1.6;margin:6px 0 0">${explanation ? explanation.text : "Generating insight…"}</p>
    </div>`;
}

async function openAIModal() {
  closeAllDropdowns();
  const { f, risk } = renderAIStat();
  renderAIBody(f, risk, null);
  document.getElementById("aiModal").classList.add("show");

  const btn = document.getElementById("aiRegenBtn");
  if (btn) { btn.disabled = true; btn.textContent = "Thinking…"; }
  const explanation = await fetchAIExplanation(f, risk, false);
  if (btn) { btn.disabled = false; btn.textContent = "↻ Regenerate AI Insight"; }
  renderAIBody(f, risk, explanation);
}

function closeAIModal() {
  document.getElementById("aiModal").classList.remove("show");
}

async function regenerateAIInsight() {
  const { f, risk } = renderAIStat();
  renderAIBody(f, risk, { text: "Generating a fresh insight…", source: "fallback" });

  const btn = document.getElementById("aiRegenBtn");
  if (btn) { btn.disabled = true; btn.textContent = "Thinking…"; }
  const explanation = await fetchAIExplanation(f, risk, true);
  if (btn) { btn.disabled = false; btn.textContent = "↻ Regenerate AI Insight"; }
  renderAIBody(f, risk, explanation);
}

/* ---------- AI report-assist: instant severity suggestion from free text ----------
   A small, transparent keyword-weighted classifier — same "explainable,
   no black box" philosophy as the risk-scoring engine above. Runs fully
   client-side with zero network calls, so it's instant while someone is
   still typing out a report. */

const SEVERITY_KEYWORDS = {
  Severe: ["collapse", "collapsed", "buried", "trapped", "casualt", "death", "died", "injur",
    "road closed", "road is closed", "completely blocked", "bridge", "washed away", "swept away",
    "houses damaged", "house damaged", "roof caved", "major landslide", "massive", "huge slide", "evacuat"],
  Moderate: ["crack", "debris", "partial", "slope giving", "muddy water", "water logging", "seepage",
    "small landslide", "rocks on road", "boulder", "traffic disrupted", "minor damage", "slope"],
  Minor: ["small", "tiny", "minor", "slight", "little", "drizzle only", "no damage", "just a few rocks"]
};

function suggestSeverityFromText(text) {
  const t = (text || "").toLowerCase();
  if (!t.trim()) return null;

  const scores = { Severe: 0, Moderate: 0, Minor: 0 };
  Object.keys(SEVERITY_KEYWORDS).forEach((label) => {
    SEVERITY_KEYWORDS[label].forEach((kw) => { if (t.includes(kw)) scores[label]++; });
  });

  // Ties resolve toward the more severe reading — an early-warning system
  // should err cautious, not average things out.
  const rank = { Severe: 3, Moderate: 2, Minor: 1 };
  const best = Object.keys(scores).reduce((a, b) => {
    if (scores[b] === 0) return a;
    if (scores[b] > scores[a] || (scores[b] === scores[a] && rank[b] > rank[a])) return b;
    return a;
  }, "Minor");

  if (scores[best] === 0) return null; // no signal — let the person choose manually
  return { label: best, matches: scores[best] };
}

function applyAISeverity() {
  const descEl = document.getElementById("desc");
  const sevEl = document.getElementById("sev");
  const badge = document.getElementById("aiSevBadge");
  if (!descEl || !sevEl || !badge) return;

  const suggestion = suggestSeverityFromText(descEl.value);
  badge.style.display = "block";

  if (!suggestion) {
    badge.style.color = "#8492a6";
    badge.textContent = "Add a bit more detail in the description so AI can suggest a severity.";
    return;
  }

  const dbMap = { Severe: "red", Moderate: "orange", Minor: "green" };
  sevEl.value = dbMap[suggestion.label];
  badge.style.color = "#7653d2";
  badge.textContent = `✺ AI suggested "${suggestion.label}" from your description — feel free to override it above.`;
}
