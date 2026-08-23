/* ===== SlideSafe — "Ask SlideSafe AI" chat widget =====
   A floating assistant grounded in the same live risk data as the AI Risk
   Engine (js/ai.js) and the reports/hazards already loaded by app.js. Calls
   the ai-chat-assist Supabase Edge Function (Claude, server-side key) and
   falls back to a small local FAQ responder if that function isn't
   deployed or the call fails — same resilience pattern as the risk engine's
   AI explanation, so the widget never looks broken in a demo.
*/

let aiChatHistory = []; // {role:'user'|'assistant', text, source}
let aiChatOpen = false;

function toggleAIChat(force) {
  const panel = document.getElementById("aiChatPanel");
  const fab = document.getElementById("aiChatFab");
  if (!panel) return;
  aiChatOpen = typeof force === "boolean" ? force : !aiChatOpen;
  panel.classList.toggle("show", aiChatOpen);
  if (fab) fab.classList.toggle("is-open", aiChatOpen);
  if (aiChatOpen) {
    const input = document.getElementById("aiChatInput");
    if (input) setTimeout(() => input.focus(), 150);
  }
}

function nearestHazardsForChat() {
  if (typeof hazards === "undefined" || !hazards.length) return [];
  const { lat, lng } = typeof currentUserLatLng === "function" ? currentUserLatLng() : { lat: 25.5788, lng: 91.8933 };
  return hazards
    .filter((h) => h.status !== "RESOLVED" && h.status !== "EXPIRED")
    .map((h) => {
      const km = typeof haversineKm === "function" ? haversineKm(lat, lng, h.lat, h.lng) : Infinity;
      const distance = km === Infinity ? "unknown distance" : km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`;
      return { name: h.name, severity: h.severity, distance, km };
    })
    .sort((a, b) => a.km - b.km)
    .slice(0, 4)
    .map(({ name, severity, distance }) => ({ name, severity, distance })); // drop internal km before sending to the model
}

function addChatMessage(role, text, source) {
  const body = document.getElementById("aiChatBody");
  if (!body) return;
  const el = document.createElement("div");
  el.className = `ai-chat-msg ${role}`;
  const tag = role === "assistant" && source
    ? `<span class="ai-chat-src ${source}">${source === "ai" ? "✺ AI" : "local"}</span>`
    : "";
  el.innerHTML = `<p>${(text || "").replace(/[<>]/g, "")}</p>${tag}`;
  body.appendChild(el);
  body.scrollTop = body.scrollHeight;
  return el;
}

function addTypingIndicator() {
  const body = document.getElementById("aiChatBody");
  if (!body) return null;
  const el = document.createElement("div");
  el.className = "ai-chat-msg assistant typing";
  el.innerHTML = `<span></span><span></span><span></span>`;
  body.appendChild(el);
  body.scrollTop = body.scrollHeight;
  return el;
}

function buildFallbackChatAnswer(question, f, risk, nearest) {
  const q = (question || "").toLowerCase();
  const hazardList = nearest.length
    ? nearest.map((h) => `${h.name} (${h.severity}, ${h.distance} away)`).join("; ")
    : "no active hazards reported nearby right now";

  if (/(emergency|evacuat|danger|help now|sos|trapped)/.test(q)) {
    return `If you're in immediate danger, call National Emergency 112, the NDMA Disaster Helpline 1078, or the NER State DM Cell at 1070 right away. ` +
      `Current risk for ${f.cityName} is ${risk.level} (${risk.score}/100) — move away from steep or saturated slopes and follow local authority guidance.`;
  }
  if (/(safe|travel|go outside|step out|venture)/.test(q)) {
    return `Risk for ${f.cityName} is currently ${risk.level} (${risk.score}/100), based on rainfall intensity, sensor ground movement, and ${f.activeHazards} active hazard report(s). ` +
      (risk.level === "Critical" || risk.level === "High"
        ? "I'd avoid non-essential travel near slopes until this eases."
        : "Routine travel looks reasonable, but stay alert near hilly stretches.");
  }
  if (/(near me|nearby|hazard|close by)/.test(q)) {
    return `Nearest reported hazards: ${hazardList}.`;
  }
  if (/(sensor|ground movement|iot)/.test(q)) {
    return `Peak IoT sensor ground movement right now is ${f.maxMovement} mm/day (average ${f.avgMovement} mm/day) — that's one of the biggest inputs to the composite risk score.`;
  }
  if (/(hi|hello|hey)/.test(q)) {
    return `Hi! I can tell you about the current risk level, nearby hazards, or what to do in an emergency for ${f.cityName}. What would you like to know?`;
  }
  return `I can help with landslide risk, safety, and hazards for ${f.cityName} specifically — current composite risk there is ${risk.level} (${risk.score}/100). Try asking about travel safety, nearby hazards, or emergency steps.`;
}

async function fetchAIChatAnswer(question) {
  const f = typeof computeRiskFactors === "function" ? computeRiskFactors() : { cityName: "your area" };
  const risk = typeof computeAIRiskScore === "function" ? computeAIRiskScore(f) : { score: 0, level: "Low" };
  const nearest = nearestHazardsForChat();

  try {
    if (typeof supabaseClient === "undefined" || !supabaseClient.functions) throw new Error("no functions client");
    const { data, error } = await supabaseClient.functions.invoke("ai-chat-assist", {
      body: {
        question,
        cityName: f.cityName,
        factors: f,
        risk: { score: risk.score, level: risk.level },
        nearestHazards: nearest,
        history: aiChatHistory.slice(-6)
      }
    });
    if (error || !data || !data.answer) throw error || new Error("empty response");
    return { text: data.answer, source: "ai" };
  } catch (err) {
    console.warn("AI chat call failed, using local fallback:", err && err.message ? err.message : err);
    return { text: buildFallbackChatAnswer(question, f, risk, nearest), source: "fallback" };
  }
}

async function sendAIChat() {
  const input = document.getElementById("aiChatInput");
  const sendBtn = document.getElementById("aiChatSendBtn");
  if (!input) return;
  const question = input.value.trim();
  if (!question) return;

  input.value = "";
  addChatMessage("user", question);
  aiChatHistory.push({ role: "user", text: question });
  if (sendBtn) sendBtn.disabled = true;

  const typing = addTypingIndicator();
  const { text, source } = await fetchAIChatAnswer(question);
  if (typing) typing.remove();

  addChatMessage("assistant", text, source);
  aiChatHistory.push({ role: "assistant", text });
  if (sendBtn) sendBtn.disabled = false;
}

function askSuggested(text) {
  const input = document.getElementById("aiChatInput");
  if (input) input.value = text;
  sendAIChat();
}

document.addEventListener("click", (e) => {
  if (!aiChatOpen) return;
  if (e.target.closest("#aiChatPanel") || e.target.closest("#aiChatFab")) return;
  toggleAIChat(false);
});
