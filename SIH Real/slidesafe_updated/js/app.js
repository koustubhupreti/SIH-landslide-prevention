/* ===== SlideSafe — app logic ===== */

let landslideMap, hazardLayer, userMarker;
let pickedLatLng = null; // set when user picks a spot on the map for a new report

// Live reports loaded from Supabase (was a hardcoded mock array before).
let hazards = [];

const YOU_START = [25.5788, 91.8933]; // Shillong, Meghalaya

/* ---------- Supabase ---------- */

const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

// severity in the DB is LOW/MEDIUM/HIGH; the UI uses Minor/Moderate/Severe.
function dbSeverityToLabel(sev) {
  return sev === "HIGH" ? "Severe" : sev === "MEDIUM" ? "Moderate" : "Minor";
}
function labelToDbSeverity(label) {
  return label === "Severe" ? "HIGH" : label === "Moderate" ? "MEDIUM" : "LOW";
}

let currentUser = null; // Supabase auth user, or null when browsing as a guest
let currentUserRole = null; // 'citizen' | 'shopkeeper' | 'driver' | 'authority' | 'admin' | null (guest)

function isAuthorityUser() {
  return currentUserRole === "authority" || currentUserRole === "admin";
}

async function fetchCurrentUserRole() {
  if (!currentUser) { currentUserRole = null; return; }
  const { data, error } = await supabaseClient
    .from("profiles")
    .select("role")
    .eq("id", currentUser.id)
    .maybeSingle();
  currentUserRole = error ? null : (data ? data.role : null);
}

function initAuth() {
  supabaseClient.auth.onAuthStateChange(async (_event, session) => {
    currentUser = session ? session.user : null;
    await fetchCurrentUserRole();
    await loadMyConfirmations();
    updateAuthUI();
    if (currentUser) refreshFromServer(); // pick up "reported by me" once logged in
  });
}

async function getInitialSession() {
  const { data: { session } } = await supabaseClient.auth.getSession();
  currentUser = session ? session.user : null;
  await fetchCurrentUserRole();
  await loadMyConfirmations();
  updateAuthUI();
}

/* ---------- Community confirmations ---------- */
/* Mock-auth note: this app no longer creates real Supabase sessions (see
   sendCode()), so auth.uid() never resolves and the report_confirmations
   RLS policies would reject any real insert/delete here. Confirmations are
   tracked locally instead — they reset on reload and aren't shared between
   users, but the UI behaves the same for demo purposes. */

let confirmedByMe = new Set(); // report ids the current mock user has "confirmed" this session

async function loadMyConfirmations() {
  // No server-backed confirmations to load under mock auth; keep whatever
  // was confirmed locally this session (or clear it if signed out).
  if (!currentUser) confirmedByMe = new Set();
}

async function confirmHazard(id) {
  if (!currentUser) {
    toast("Please sign in to confirm a hazard");
    openAuthModal();
    return;
  }

  const h = hazards.find((x) => x.id === id);

  if (confirmedByMe.has(id)) {
    confirmedByMe.delete(id);
    if (h) h.confirmations = Math.max(0, (h.confirmations || 0) - 1);
    toast("Confirmation removed");
  } else {
    confirmedByMe.add(id);
    if (h) h.confirmations = (h.confirmations || 0) + 1;
    toast("Thanks — hazard confirmed");
  }

  if (landslideMap) landslideMap.closePopup();
  await renderHazardsFromCurrentState();
}

async function fetchResolvedCount() {
  const { count, error } = await supabaseClient
    .from("landslide_reports")
    .select("id", { count: "exact", head: true })
    .eq("status", "RESOLVED");
  return error ? null : count;
}

async function updateReportStatus(id, newStatus) {
  if (!isAuthorityUser()) {
    toast("Only authority/admin accounts can update report status");
    return;
  }
  const { error } = await supabaseClient
    .from("landslide_reports")
    .update({ status: newStatus })
    .eq("id", id);

  if (error) {
    console.error("Failed to update report status:", error);
    toast("Couldn't update report status");
    return;
  }

  toast(newStatus === "RESOLVED" ? "Marked as resolved" : `Marked ${newStatus.toLowerCase()}`);
  if (landslideMap) landslideMap.closePopup();
  refreshFromServer();
}
async function fetchReports() {
  const { data, error } = await supabaseClient
    .from("landslide_reports_view")
    .select("*")
    .in("status", ["ACTIVE", "VERIFIED", "PENDING"])
    .order("created_at", { ascending: false });

  if (error) {
    console.error("Failed to load reports:", error);
    toast("Couldn't load reports from the server");
    return [];
  }

  return (data || []).map((r) => ({
    id: r.id,
    name: r.road_name || "Unnamed location",
    lat: r.lat,
    lng: r.lng,
    severity: dbSeverityToLabel(r.severity),
    level: "—",
    distance: "—",
    status: r.status,
    photo_url: r.photo_url || null,
    reported_by: r.reported_by || null,
    reporter_name: r.reporter_name || null,
    confirmations: r.confirmations || 0,
    created_at: r.created_at
  }));
}

async function uploadReportPhoto(file) {
  if (!file) return null;
  const ext = (file.name.split(".").pop() || "jpg").toLowerCase();
  const path = `${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;

  const { error: uploadError } = await supabaseClient
    .storage
    .from("report-photos")
    .upload(path, file, { cacheControl: "3600", upsert: false });

  if (uploadError) {
    console.error("Photo upload failed:", uploadError);
    toast("Couldn't upload photo — report will be submitted without it");
    return null;
  }

  const { data } = supabaseClient.storage.from("report-photos").getPublicUrl(path);
  return data ? data.publicUrl : null;
}

async function insertReport({ road_name, description, severityLabel, lat, lng, photo_url }) {
  const { data, error } = await supabaseClient
    .from("landslide_reports")
    .insert({
      road_name,
      description,
      severity: labelToDbSeverity(severityLabel),
      location: `SRID=4326;POINT(${lng} ${lat})`,
      photo_url: photo_url || null
    })
    .select()
    .single();

  if (error) {
    console.error("Failed to submit report:", error);
    toast("Couldn't submit report — " + (error.message || "check console"));
    return null;
  }
  return data;
}

async function refreshFromServer() {
  hazards = await fetchReports();
  await renderHazardsFromCurrentState();
}

async function renderHazardsFromCurrentState() {
  if (viewingMyReports && currentUser) {
    renderReportsTable(hazards.filter((h) => h.reported_by === currentUser.id));
  } else {
    renderReportsTable(hazards);
  }
  renderStats(hazards);
  renderNearestHazards(hazards);
  if (hazardLayer) {
    hazardLayer.clearLayers();
    hazards.forEach(addHazardMarker);
  }
  if (typeof renderAIStat === "function") renderAIStat();

  const resolvedCount = await fetchResolvedCount();
  const resolvedEl = document.getElementById("resolvedCount");
  if (resolvedEl) resolvedEl.textContent = resolvedCount === null ? "—" : resolvedCount;
}

/* ---------- Map ---------- */

function severityClass(severity) {
  return severity === "Severe" ? "hazard-high" : severity === "Moderate" ? "hazard-moderate" : "hazard-minor";
}

function severityColor(severity) {
  return severity === "Severe" ? "#ee4d55" : severity === "Moderate" ? "#f3a01b" : "#25ad6a";
}

function severityRadiusM(severity) {
  return severity === "Severe" ? 220 : severity === "Moderate" ? 150 : 90;
}

function makePin(severity) {
  const cls = severityClass(severity);
  const icon = severity === "Minor" ? "✓" : "!";
  return L.divIcon({
    className: "",
    html: `<div class="hazard-zone ${cls}"><div class="ping"></div><div class="core"><span>${icon}</span></div></div>`,
    iconSize: [26, 26], iconAnchor: [13, 13], popupAnchor: [0, -14]
  });
}

function youIcon() {
  return L.divIcon({ className: "", html: '<div class="you-pin"></div>', iconSize: [20, 20], iconAnchor: [10, 10] });
}

function setMapStatus(msg, show) {
  const el = document.getElementById("mapStatus");
  if (!el) return;
  el.textContent = msg || "";
  el.classList.toggle("show", !!show);
}

function severityFillOpacity(severity) {
  return severity === "Severe" ? 0.28 : severity === "Moderate" ? 0.2 : 0.14;
}

function addHazardMarker(h) {
  const color = severityColor(h.severity);

  const zoneCircle = L.circle([h.lat, h.lng], {
    radius: severityRadiusM(h.severity),
    color,
    weight: 2,
    opacity: 0.7,
    fillColor: color,
    fillOpacity: severityFillOpacity(h.severity)
  });
  zoneCircle.addTo(hazardLayer);

  const marker = L.marker([h.lat, h.lng], { icon: makePin(h.severity) });
  const photoHtml = h.photo_url
    ? `<img class="popup-photo" src="${h.photo_url}" alt="Reported photo">`
    : "";

  let actionsHtml = "";
  if (isAuthorityUser()) {
    const btns = [];
    if (h.status !== "VERIFIED") {
      btns.push(`<button class="popup-action-btn verify" onclick="updateReportStatus('${h.id}','VERIFIED')">✓ Verify</button>`);
    }
    if (h.status !== "RESOLVED") {
      btns.push(`<button class="popup-action-btn resolve" onclick="updateReportStatus('${h.id}','RESOLVED')">✕ Resolve</button>`);
    }
    if (btns.length) {
      actionsHtml = `<div class="popup-actions">${btns.join("")}</div>`;
    }
  }

  const isConfirmed = confirmedByMe.has(h.id);
  const confirmHtml = `<div class="popup-confirm">` +
    `<button class="popup-confirm-btn${isConfirmed ? " confirmed" : ""}" onclick="confirmHazard('${h.id}')">` +
    `${isConfirmed ? "✓ Confirmed" : "👍 Confirm this"}</button>` +
    `<span class="popup-confirm-count">${h.confirmations || 0} confirmed</span>` +
    `</div>`;

  marker.bindPopup(
    `<div class="popup-title">${h.name}</div>` +
    photoHtml +
    `<div class="popup-meta"><b>${h.severity}</b> landslide risk<br>` +
    `Approx. distance: ${h.distance}<br>` +
    `<span style="color:#4d66df">Source: SlideSafe hazard data</span></div>` +
    confirmHtml +
    actionsHtml
  );
  marker.addTo(hazardLayer);
  return marker;
}

function initRealMap() {
  const container = document.getElementById("realMap");
  if (typeof L === "undefined") {
    setMapStatus("Map library failed to load. Check your internet connection and reload.", true);
    return;
  }
  if (!container) return;

  try {
    landslideMap = L.map("realMap", { zoomControl: true }).setView(YOU_START, 11);

    const tiles = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap contributors"
    });
    let tileErrorShown = false;
    tiles.on("tileerror", () => {
      if (!tileErrorShown) {
        tileErrorShown = true;
        setMapStatus("Map tiles are having trouble loading. Check your connection.", true);
      }
    });
    tiles.on("tileload", () => setMapStatus("", false));
    tiles.addTo(landslideMap);

    hazardLayer = L.layerGroup().addTo(landslideMap);
    hazards.forEach(addHazardMarker); // populated by refreshFromServer() before this runs

    userMarker = L.marker(YOU_START, { icon: youIcon() })
      .addTo(landslideMap)
      .bindPopup("<b>Your current area (Shillong)</b><br><span style='font-size:11px;color:#718096'>Location shown for demo; GPS can replace this.</span>");

    landslideMap.on("click", (e) => {
      if (pickMode) {
        pickedLatLng = e.latlng;
        document.getElementById("loc").value = `Pinned location (${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)})`;
        togglePickMode(false);
        toast("Location pinned — now finish the report form");
        openModal(true);
      } else {
        toast("Map location: " + e.latlng.lat.toFixed(5) + ", " + e.latlng.lng.toFixed(5));
      }
    });

    // Leaflet needs an explicit size recalculation if the container's size
    // wasn't final at construction time (grid layout, webfonts, sidebar
    // collapse, etc.) — this is the #1 cause of a grey/blank map.
    requestAnimationFrame(() => landslideMap.invalidateSize());
    setTimeout(() => landslideMap.invalidateSize(), 150);
    setTimeout(() => landslideMap.invalidateSize(), 600);
    window.addEventListener("resize", () => landslideMap.invalidateSize());

    if (window.ResizeObserver) {
      new ResizeObserver(() => landslideMap.invalidateSize()).observe(container);
    }
  } catch (err) {
    console.error("SlideSafe map init failed:", err);
    setMapStatus("Couldn't load the map. Please reload the page.", true);
  }
}

function toggleHazards() {
  if (!hazardLayer) return;
  const stateEl = document.getElementById("hazardState");
  if (landslideMap.hasLayer(hazardLayer)) {
    landslideMap.removeLayer(hazardLayer);
    stateEl.textContent = "Off";
  } else {
    hazardLayer.addTo(landslideMap);
    stateEl.textContent = "On";
  }
}

function searchLocation() {
  const q = document.getElementById("search").value.trim().toLowerCase();
  if (!landslideMap) return;
  if (!q) { landslideMap.setView(YOU_START, 11); return; }
  const found = hazards.find((h) => h.name.toLowerCase().includes(q));
  if (found) {
    landslideMap.setView([found.lat, found.lng], 15);
    toast("Found " + found.name);
    return;
  }
  toast("Try a location name such as Shillong, Guwahati, Gangtok or Kohima");
}

function locate() {
  if (!navigator.geolocation) return toast("GPS unavailable");
  navigator.geolocation.getCurrentPosition(
    (p) => {
      const lat = p.coords.latitude, lng = p.coords.longitude;
      if (landslideMap) {
        landslideMap.setView([lat, lng], 15);
        if (userMarker) userMarker.setLatLng([lat, lng]);
        else userMarker = L.marker([lat, lng], { icon: youIcon() }).addTo(landslideMap);
      }
      toast("Your live location is shown on the map");
      renderNearestHazards(hazards);
    },
    () => toast("Location permission denied")
  );
}

/* ---------- Report modal ---------- */

let pickMode = false;

function togglePickMode(forceState) {
  pickMode = typeof forceState === "boolean" ? forceState : !pickMode;
  const btn = document.getElementById("pinBtn");
  if (btn) btn.textContent = pickMode ? "Click the map to drop a pin…" : "📍 Pin exact spot on map";
  if (landslideMap) {
    const el = document.getElementById("realMap");
    el.style.cursor = pickMode ? "crosshair" : "";
  }
}

function openModal(skipReset) {
  if (!currentUser) {
    toast("Please sign in to submit a report");
    openAuthModal();
    return;
  }
  const modal = document.getElementById("modal");
  modal.classList.add("show");
  if (!skipReset) {
    pickedLatLng = null;
    document.getElementById("loc").value = "";
    document.getElementById("desc").value = "";
    document.getElementById("sev").value = "orange";
    togglePickMode(false);
    resetPhotoInput();
  }
}

function closeModal() {
  document.getElementById("modal").classList.remove("show");
  togglePickMode(false);
}

/* ---------- Analytics modal ---------- */

function openAnalyticsModal() {
  renderAnalytics();
  document.getElementById("analyticsModal").classList.add("show");
  closeAllDropdowns();
}

function closeAnalyticsModal() {
  document.getElementById("analyticsModal").classList.remove("show");
}

function renderAnalytics() {
  const body = document.getElementById("analyticsBody");
  if (!body) return;

  const total = hazards.length;
  const active = hazards.filter((h) => h.status === "ACTIVE" || h.status === "VERIFIED").length;
  const resolved = hazards.filter((h) => h.status === "RESOLVED").length;
  const bySeverity = { Severe: 0, Moderate: 0, Minor: 0 };
  hazards.forEach((h) => { if (bySeverity[h.severity] !== undefined) bySeverity[h.severity]++; });

  const today = new Date().toDateString();
  const reportsToday = hazards.filter((h) => h.reported_at && new Date(h.reported_at).toDateString() === today).length;

  const sevColor = { Severe: "#ee4d55", Moderate: "#f3a01b", Minor: "#25ad6a" };
  const sevBars = Object.keys(bySeverity)
    .map((k) => {
      const pct = total ? Math.round((bySeverity[k] / total) * 100) : 0;
      return `<div class="analytics-bar-row"><span class="lbl">${k}</span><div class="analytics-bar-track"><div class="analytics-bar-fill" style="width:${pct}%;background:${sevColor[k]}"></div></div><span class="val">${bySeverity[k]}</span></div>`;
    })
    .join("");

  const sensorRows = Object.keys(sensorState)
    .map((id) => {
      const s = sensorState[id];
      const pct = Math.min(100, Math.round((s.movement / 40) * 100));
      const color = s.movement >= 15 ? "#ee4d55" : s.movement >= 5 ? "#f3a01b" : "#25ad6a";
      return `<div class="analytics-bar-row"><span class="lbl">${id}</span><div class="analytics-bar-track"><div class="analytics-bar-fill" style="width:${pct}%;background:${color}"></div></div><span class="val">${s.movement}mm</span></div>`;
    })
    .join("");

  body.innerHTML = `
    <div class="analytics-grid">
      <div class="a-card"><small>Total Reports</small><strong>${total}</strong></div>
      <div class="a-card"><small>Active Hazards</small><strong>${active}</strong></div>
      <div class="a-card"><small>Resolved</small><strong>${resolved}</strong></div>
      <div class="a-card"><small>Reports Today</small><strong>${reportsToday}</strong></div>
    </div>
    <div class="analytics-section">
      <h4>Reports by Severity</h4>
      ${sevBars || '<p style="color:#a0abbb;font-size:12px">No reports yet.</p>'}
    </div>
    <div class="analytics-section">
      <h4>Sensor Ground Movement</h4>
      ${sensorRows}
    </div>`;
}

/* ---------- Settings modal ---------- */

const SETTINGS_KEY = "slidesafe_settings";

function loadSettings() {
  try {
    return { unit: "km", notify: true, autoRefresh: false, hazardDefault: true, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") };
  } catch (e) {
    return { unit: "km", notify: true, autoRefresh: false, hazardDefault: true };
  }
}

let appSettings = loadSettings();
let autoRefreshTimer = null;

function openSettingsModal() {
  closeAllDropdowns();
  const acc = document.getElementById("settingsAccount");
  if (currentUser) {
    acc.innerHTML = `<span>Signed in as ${(currentUser.email || "").replace(/[<>]/g, "")}</span><button onclick="signOut(); closeSettingsModal();">Log Out</button>`;
  } else {
    acc.innerHTML = `<span>Browsing as Guest</span><button onclick="closeSettingsModal(); openAuthModal();">Sign In</button>`;
  }

  document.getElementById("setUnit").value = appSettings.unit;
  document.getElementById("setNotify").checked = appSettings.notify;
  document.getElementById("setAutoRefresh").checked = appSettings.autoRefresh;
  document.getElementById("setHazardDefault").checked = appSettings.hazardDefault;

  document.getElementById("settingsModal").classList.add("show");
}

function closeSettingsModal() {
  document.getElementById("settingsModal").classList.remove("show");
}

function applyAutoRefresh() {
  if (autoRefreshTimer) { clearInterval(autoRefreshTimer); autoRefreshTimer = null; }
  if (appSettings.autoRefresh) {
    autoRefreshTimer = setInterval(refreshFromServer, 60000);
  }
}

function saveSettings() {
  appSettings = {
    unit: document.getElementById("setUnit").value,
    notify: document.getElementById("setNotify").checked,
    autoRefresh: document.getElementById("setAutoRefresh").checked,
    hazardDefault: document.getElementById("setHazardDefault").checked
  };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(appSettings));
  applyAutoRefresh();
  closeSettingsModal();
  toastRaw("Settings saved");
}

// toastRaw always shows, even if in-app notifications are muted — used for settings' own feedback
function toastRaw(s) {
  const prevNotify = appSettings.notify;
  appSettings.notify = true;
  toast(s);
  appSettings.notify = prevNotify;
}

/* ---------- Route check modal ---------- */

function openRouteModal() {
  closeAllDropdowns();
  document.getElementById("routeFrom").value = "";
  document.getElementById("routeTo").value = "";
  document.getElementById("routeResult").innerHTML = "";
  document.getElementById("routeModal").classList.add("show");
}

function closeRouteModal() {
  document.getElementById("routeModal").classList.remove("show");
}

function resolveRoutePoint(text) {
  const q = text.trim().toLowerCase();
  if (!q) return null;
  const cityMatch = Object.keys(CITY_DATA).find((name) => name.toLowerCase().includes(q) || q.includes(name.split(",")[0].toLowerCase()));
  if (cityMatch) return { lat: CITY_DATA[cityMatch].lat, lng: CITY_DATA[cityMatch].lng, label: cityMatch };
  const hazardMatch = hazards.find((h) => (h.name || "").toLowerCase().includes(q));
  if (hazardMatch) return { lat: hazardMatch.lat, lng: hazardMatch.lng, label: hazardMatch.name };
  return null;
}

function pointToSegmentKm(p, a, b) {
  // Approximate by sampling the great-circle-ish straight line in lat/lng space
  const steps = 20;
  let min = Infinity;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const lat = a.lat + (b.lat - a.lat) * t;
    const lng = a.lng + (b.lng - a.lng) * t;
    const d = haversineKm(p.lat, p.lng, lat, lng);
    if (d < min) min = d;
  }
  return min;
}

function checkMyRoute() {
  const fromText = document.getElementById("routeFrom").value;
  const toText = document.getElementById("routeTo").value;
  const resultEl = document.getElementById("routeResult");

  let from = resolveRoutePoint(fromText);
  if (!from && !fromText.trim()) from = { ...currentUserLatLng(), label: "Your current location" };

  const to = resolveRoutePoint(toText);

  if (!from || !to) {
    resultEl.innerHTML = `<div class="route-result warn">Couldn't recognize ${!from ? '"' + fromText + '"' : '"' + toText + '"'}. Try a listed city (e.g. Shillong, Guwahati, Kohima) or a location that has an active report.</div>`;
    return;
  }

  const BUFFER_KM = 5;
  const nearby = hazards
    .filter((h) => h.status !== "RESOLVED" && h.status !== "EXPIRED")
    .map((h) => ({ ...h, distKm: pointToSegmentKm({ lat: h.lat, lng: h.lng }, from, to) }))
    .filter((h) => h.distKm <= BUFFER_KM)
    .sort((a, b) => a.distKm - b.distKm);

  const worst = nearby.reduce((acc, h) => {
    const rank = { Severe: 3, Moderate: 2, Minor: 1 };
    return rank[h.severity] > rank[acc] ? h.severity : acc;
  }, null);

  let cls = "safe", headline = `No reported hazards within ${BUFFER_KM} km of this route — looks clear.`;
  if (worst === "Moderate") { cls = "warn"; headline = "Moderate hazards reported near this route. Travel with caution."; }
  if (worst === "Severe") { cls = "danger"; headline = "Severe hazard(s) reported near this route. Consider an alternate path."; }

  const list = nearby
    .slice(0, 6)
    .map((h) => `<div class="route-hazard-item"><span>${(h.name || "Unnamed").replace(/[<>]/g, "")} · ${h.severity}</span><span>${h.distKm < 1 ? Math.round(h.distKm * 1000) + " m" : h.distKm.toFixed(1) + " km"} from route</span></div>`)
    .join("");

  resultEl.innerHTML = `<div class="route-result ${cls}"><b>${from.label} → ${to.label}</b><br>${headline}</div>${list}`;

  if (landslideMap) {
    landslideMap.fitBounds([[from.lat, from.lng], [to.lat, to.lng]], { padding: [40, 40] });
  }
  toast(worst ? `Route check: ${worst} hazard(s) nearby` : "Route check: clear");
}

/* ---------- Rendering: table + stats (driven by live `hazards`) ---------- */

const severityTag = { Severe: "red", Moderate: "orange", Minor: "green" };

function timeAgo(iso) {
  if (!iso) return "just now";
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.round(diffMs / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min${mins === 1 ? "" : "s"} ago`;
  const hrs = Math.round(mins / 60);
  return `${hrs} hour${hrs === 1 ? "" : "s"} ago`;
}

function renderReportsTable(list) {
  const rows = document.getElementById("rows");
  if (!rows) return;
  const showActions = isAuthorityUser();
  rows.innerHTML = list
    .slice(0, 25)
    .map((h) => {
      const tag = severityTag[h.severity] || "orange";
      const statusTag = h.status === "RESOLVED" ? "green" : h.status === "PENDING" ? "orange" : "red";
      const photoIcon = h.photo_url ? ` <span title="Has photo" style="color:#4d66df">📷</span>` : "";
      const confirmBadge = h.confirmations ? ` <span class="confirm-badge" title="${h.confirmations} people confirmed this">👍 ${h.confirmations}</span>` : "";
      const reporter = (h.reporter_name || "Community").replace(/[<>]/g, "");
      const actionsCell = showActions
        ? `<td class="row-actions">` +
          (h.status !== "VERIFIED" ? `<button class="row-action-btn verify" onclick="updateReportStatus('${h.id}','VERIFIED')">Verify</button>` : "") +
          (h.status !== "RESOLVED" ? `<button class="row-action-btn resolve" onclick="updateReportStatus('${h.id}','RESOLVED')">Resolve</button>` : "") +
          `</td>`
        : "";
      return `<tr><td>${(h.name || "").replace(/[<>]/g, "")}${photoIcon}${confirmBadge}</td>` +
        `<td><span class="tag ${tag}">${h.severity}</span></td>` +
        `<td>${reporter}</td><td>${timeAgo(h.created_at)}</td>` +
        `<td><span class="tag ${statusTag}">${h.status || "ACTIVE"}</span></td>${actionsCell}</tr>`;
    })
    .join("");

  const actionsHeader = document.getElementById("reportsActionsHeader");
  if (actionsHeader) actionsHeader.style.display = showActions ? "" : "none";
}

function renderStats(list) {
  const active = list.filter((h) => h.status === "ACTIVE" || h.status === "VERIFIED").length;
  const activeEl = document.getElementById("active");
  const countEl = document.getElementById("count");
  if (activeEl) activeEl.textContent = active;
  if (countEl) countEl.textContent = list.length;
}

/* ---------- Rendering: nearest hazards panel ---------- */

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function currentUserLatLng() {
  if (userMarker) {
    const ll = userMarker.getLatLng();
    return { lat: ll.lat, lng: ll.lng };
  }
  return { lat: YOU_START[0], lng: YOU_START[1] };
}

function renderNearestHazards(list) {
  const panel = document.getElementById("nearestHazards");
  if (!panel) return;

  if (!list.length) {
    panel.innerHTML = `<p style="color:#a0abbb;font-size:12px;padding:10px 0">No active hazards nearby right now.</p>`;
    return;
  }

  const { lat, lng } = currentUserLatLng();
  const withDist = list
    .filter((h) => h.status !== "RESOLVED" && h.status !== "EXPIRED")
    .map((h) => ({ ...h, km: haversineKm(lat, lng, h.lat, h.lng) }))
    .sort((a, b) => a.km - b.km)
    .slice(0, 4);

  if (!withDist.length) {
    panel.innerHTML = `<p style="color:#a0abbb;font-size:12px;padding:10px 0">No active hazards nearby right now.</p>`;
    return;
  }

  const circleClass = { Severe: "red", Moderate: "orange", Minor: "green" };
  panel.innerHTML = withDist
    .map((h) => {
      const cc = circleClass[h.severity] || "orange";
      const icon = h.severity === "Minor" ? "✓" : "▲";
      const distLabel = h.km < 1 ? `${Math.round(h.km * 1000)} m away` : `${h.km.toFixed(1)} km away`;
      return `<div class="hazard" style="cursor:pointer" data-lat="${h.lat}" data-lng="${h.lng}">` +
        `<div class="circle ${cc}">${icon}</div>` +
        `<div><b>${(h.name || "Unnamed location").replace(/[<>]/g, "")}</b><small>${h.severity} • ${distLabel}</small></div>` +
        `<span class="dist">${h.km < 1 ? Math.round(h.km * 1000) + " m" : h.km.toFixed(1) + " km"} ›</span>` +
        `</div>`;
    })
    .join("");

  panel.querySelectorAll(".hazard").forEach((el) => {
    el.addEventListener("click", () => {
      const lat = parseFloat(el.dataset.lat), lng = parseFloat(el.dataset.lng);
      if (landslideMap && !Number.isNaN(lat) && !Number.isNaN(lng)) {
        landslideMap.setView([lat, lng], 16);
      }
    });
  });
}

/* ---------- Auth: mock sign-in (no real backend auth) + My Reports ---------- */

function openAuthModal() {
  document.getElementById("authModal").classList.add("show");
  document.getElementById("authEmail").value = "";
  document.getElementById("authStatus").textContent = "";
}

function closeAuthModal() {
  document.getElementById("authModal").classList.remove("show");
}

async function sendCode() {
  // Mock sign-in: no email is actually sent, no Supabase auth call is made.
  // We just fabricate a local "user" so the UI can show a signed-in state.
  const emailInput = document.getElementById("authEmail");
  const status = document.getElementById("authStatus");
  const email = emailInput.value.trim();

  if (!email || !email.includes("@")) {
    status.textContent = "Enter a valid email address.";
    status.style.color = "#ee4d55";
    return;
  }

  currentUser = { id: "mock-" + btoa(email).replace(/[^a-zA-Z0-9]/g, ""), email, user_metadata: {} };
  currentUserRole = null;
  updateAuthUI();
  closeAuthModal();
  toast("Signed in");
}

async function signOut() {
  currentUser = null;
  currentUserRole = null;
  updateAuthUI();
  toast("Signed out");
  showAllReports();
}

let viewingMyReports = false;

function getInitials(label) {
  if (!label) return "?";
  const namePart = label.includes("@") ? label.split("@")[0] : label;
  const parts = namePart.split(/[.\s_-]+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function updateAuthUI() {
  const nameEl = document.getElementById("profileName");
  const avatarEl = document.getElementById("profileAvatar");
  const menu = document.getElementById("profileMenu");
  if (!nameEl || !menu) return;

  if (currentUser) {
    const label = currentUser.email || currentUser.user_metadata?.full_name || "My Account";
    nameEl.textContent = label.length > 18 ? label.slice(0, 18) + "…" : label;
    if (avatarEl) avatarEl.textContent = getInitials(currentUser.user_metadata?.full_name || currentUser.email);
    menu.innerHTML = `
      <button onclick="toast('Signed in as ${currentUser.email || ''}')">My Profile</button>
      <button onclick="showMyReports()">My Reports</button>
      <button onclick="openSettingsModal()">Settings</button>
      <button onclick="signOut()">Log Out</button>`;
  } else {
    nameEl.textContent = "Guest";
    if (avatarEl) avatarEl.textContent = "G";
    menu.innerHTML = `
      <button onclick="openAuthModal()">Sign In</button>
      <button onclick="openSettingsModal()">Settings</button>`;
  }
}

function showMyReports() {
  if (!currentUser) { openAuthModal(); return; }
  viewingMyReports = true;
  const mine = hazards.filter((h) => h.reported_by === currentUser.id);
  renderReportsTable(mine);
  const header = document.querySelector(".reports header h3");
  const link = document.querySelector(".reports header a");
  if (header) header.textContent = "My Reports";
  if (link) { link.textContent = "Show All"; link.setAttribute("onclick", "showAllReports()"); }
}

function showAllReports() {
  viewingMyReports = false;
  renderReportsTable(hazards);
  const header = document.querySelector(".reports header h3");
  const link = document.querySelector(".reports header a");
  if (header) header.textContent = "Recent Reports";
  if (link) { link.textContent = "View All"; link.setAttribute("onclick", "toast('All reports')"); }
}

/* ---------- Photo attachment for reports ---------- */

const MAX_PHOTO_BYTES = 5 * 1024 * 1024; // 5 MB

function resetPhotoInput() {
  const input = document.getElementById("photo");
  const preview = document.getElementById("photoPreview");
  if (input) input.value = "";
  if (preview) { preview.innerHTML = ""; preview.classList.remove("show"); }
}

function handlePhotoSelected() {
  const input = document.getElementById("photo");
  const preview = document.getElementById("photoPreview");
  if (!input || !preview) return;
  const file = input.files && input.files[0];
  if (!file) { preview.innerHTML = ""; preview.classList.remove("show"); return; }

  if (!file.type.startsWith("image/")) {
    toast("Please choose an image file");
    input.value = "";
    return;
  }
  if (file.size > MAX_PHOTO_BYTES) {
    toast("Photo is too large — please choose one under 5 MB");
    input.value = "";
    return;
  }

  const reader = new FileReader();
  reader.onload = () => {
    preview.innerHTML = `<img src="${reader.result}" alt="Selected photo"><span class="remove" onclick="resetPhotoInput()">✕</span>`;
    preview.classList.add("show");
  };
  reader.readAsDataURL(file);
}

/* ---------- "Be a Hero" — session contribution tracker ---------- */

let myReportCount = 0;

function renderHeroPanel() {
  const el = document.getElementById("heroText");
  if (!el) return;
  el.textContent = myReportCount > 0
    ? `You've reported ${myReportCount} hazard${myReportCount === 1 ? "" : "s"} this session. Thank you for keeping your city safe!`
    : "Report landslides and help thousands travel safely.";
}

async function submitReport() {
  if (!currentUser) {
    closeModal();
    toast("Please sign in to submit a report");
    openAuthModal();
    return;
  }

  const locInput = document.getElementById("loc");
  const roadName = locInput.value.trim() || "New reported location";
  const s = document.getElementById("sev").value; // red | orange | green
  const severityLabel = s === "red" ? "Severe" : s === "orange" ? "Moderate" : "Minor";
  const description = document.getElementById("desc").value.trim();
  const photoInput = document.getElementById("photo");
  const photoFile = photoInput && photoInput.files ? photoInput.files[0] : null;

  const coords = pickedLatLng || (landslideMap ? landslideMap.getCenter() : { lat: YOU_START[0], lng: YOU_START[1] });

  const submitBtn = document.querySelector(".box .submit");
  if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = photoFile ? "Uploading photo…" : "Submitting…"; }

  let photo_url = null;
  if (photoFile) {
    photo_url = await uploadReportPhoto(photoFile);
    if (submitBtn) submitBtn.textContent = "Submitting…";
  }

  const saved = await insertReport({
    road_name: roadName,
    description,
    severityLabel,
    lat: coords.lat,
    lng: coords.lng,
    photo_url
  });

  if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = "Submit Report"; }

  if (!saved) return; // error already toasted by insertReport()

  myReportCount++;
  renderHeroPanel();

  closeModal();
  toast("Report submitted");
  await refreshFromServer(); // realtime subscription will also catch this, but refresh immediately for instant feedback
}

/* ---------- Simulated IoT sensors ----------
   No real hardware is wired up yet — these numbers are simulated client-side
   so the panel doesn't look frozen/fake next to the now-live report data.
   Swap this for a real Supabase `iot_sensors` table + subscription once
   actual sensor hardware exists; renderSensors() is the only thing to change. */

const sensorState = {
  SLD01: { movement: 2, signal: 85 },
  SLD02: { movement: 6, signal: 72 },
  SLD03: { movement: 1, signal: 91 }
};

const SENSOR_NAMES = {
  SLD01: "Umiam Lake Slope, Shillong",
  SLD02: "NH-2 Cutting, Kohima",
  SLD03: "Teesta Valley Slope, Gangtok"
};

function jitter(value, delta, min, max) {
  const next = value + (Math.random() * 2 - 1) * delta;
  return Math.max(min, Math.min(max, Math.round(next)));
}

function tickSensors() {
  Object.keys(sensorState).forEach((id) => {
    const s = sensorState[id];
    s.movement = jitter(s.movement, 1, 0, 40);
    s.signal = jitter(s.signal, 3, 40, 99);

    const row = document.querySelector(`.sensor[data-sensor="${id}"]`);
    if (!row) return;
    row.querySelector(".lvl").textContent = `${s.movement} mm/day`;
    row.querySelector(".sig").textContent = `${s.signal}% ›`;
  });
  if (typeof renderAIStat === "function") renderAIStat();
}

function startSensorSimulation() {
  tickSensors();
  setInterval(tickSensors, 4000);
}

/* ---------- City selector + profile dropdowns ---------- */

const CITY_DATA = {
  "Shillong, Meghalaya": { temp: 22, cond: "Thunderstorms", icon: "⛈️", lat: 25.5788, lng: 91.8933, zoom: 11 },
  "Guwahati, Assam": { temp: 27, cond: "Heavy Rain", icon: "🌧️", lat: 26.1445, lng: 91.7362, zoom: 11 },
  "Gangtok, Sikkim": { temp: 17, cond: "Thunderstorms", icon: "⛈️", lat: 27.3389, lng: 88.6065, zoom: 12 },
  "Itanagar, Arunachal Pradesh": { temp: 24, cond: "Heavy Rain", icon: "🌧️", lat: 27.0844, lng: 93.6053, zoom: 12 },
  "Kohima, Nagaland": { temp: 20, cond: "Foggy", icon: "🌫️", lat: 25.6751, lng: 94.1086, zoom: 12 },
  "Imphal, Manipur": { temp: 23, cond: "Overcast", icon: "☁️", lat: 24.8170, lng: 93.9368, zoom: 12 },
  "Aizawl, Mizoram": { temp: 21, cond: "Light Rain", icon: "🌦️", lat: 23.7271, lng: 92.7176, zoom: 12 },
  "Agartala, Tripura": { temp: 26, cond: "Drizzle", icon: "🌦️", lat: 23.8315, lng: 91.2868, zoom: 12 }
};

function toggleDropdown(menuId, e) {
  if (e) e.stopPropagation();
  document.querySelectorAll(".dropdown-menu.show").forEach((m) => {
    if (m.id !== menuId) m.classList.remove("show");
  });
  const menu = document.getElementById(menuId);
  if (menu) menu.classList.toggle("show");
}

function closeAllDropdowns() {
  document.querySelectorAll(".dropdown-menu.show").forEach((m) => m.classList.remove("show"));
}

function selectCity(name) {
  const data = CITY_DATA[name];
  if (!data) return;

  const cityLabel = document.getElementById("cityLabel");
  const weatherIcon = document.getElementById("weatherIcon");
  const weatherTemp = document.getElementById("weatherTemp");
  const weatherCond = document.getElementById("weatherCond");
  if (cityLabel) cityLabel.textContent = name;
  if (weatherIcon) weatherIcon.textContent = data.icon;
  if (weatherTemp) weatherTemp.textContent = `${data.temp}°C`;
  if (weatherCond) weatherCond.textContent = data.cond;

  closeAllDropdowns();

  if (landslideMap) landslideMap.setView([data.lat, data.lng], data.zoom);
  toast("Location set to " + name);
  if (typeof renderAIStat === "function") renderAIStat();
  if (typeof renderSatStat === "function") renderSatStat();
}

function showSensorDetail(id) {
  const s = sensorState[id];
  if (!s) return;
  toast(`Sensor ${id} (${SENSOR_NAMES[id] || ""}) — Ground movement ${s.movement} mm/day, Signal ${s.signal}%`);
}

document.addEventListener("click", (e) => {
  if (!e.target.closest(".dropdown") && !e.target.closest(".profile")) {
    closeAllDropdowns();
  }
});

/* ---------- Toast ---------- */

function toast(s) {
  if (!s) return;
  if (typeof appSettings !== "undefined" && appSettings && appSettings.notify === false) return;
  let t = document.getElementById("toast");
  if (!t) {
    t = document.createElement("div");
    t.id = "toast";
    document.body.appendChild(t);
  }
  t.textContent = s;
  t.style.display = "block";
  clearTimeout(window._wsToastTimer);
  window._wsToastTimer = setTimeout(() => (t.style.display = "none"), 2200);
}

/* ---------- Wire up ---------- */

document.addEventListener("DOMContentLoaded", () => {
  document.getElementById("modal").addEventListener("click", (e) => {
    if (e.target.id === "modal") closeModal();
  });
  document.getElementById("authModal").addEventListener("click", (e) => {
    if (e.target.id === "authModal") closeAuthModal();
  });
  document.getElementById("search").addEventListener("keydown", (e) => {
    if (e.key === "Enter") searchLocation();
  });
  document.getElementById("authEmail").addEventListener("keydown", (e) => {
    if (e.key === "Enter") sendCode();
  });
  document.getElementById("pinBtn").addEventListener("click", () => {
    closeModal();
    togglePickMode(true);
    toast("Click anywhere on the map to drop a pin");
  });
  document.getElementById("analyticsModal").addEventListener("click", (e) => {
    if (e.target.id === "analyticsModal") closeAnalyticsModal();
  });
  document.getElementById("settingsModal").addEventListener("click", (e) => {
    if (e.target.id === "settingsModal") closeSettingsModal();
  });
  document.getElementById("routeModal").addEventListener("click", (e) => {
    if (e.target.id === "routeModal") closeRouteModal();
  });
  document.getElementById("aiModal").addEventListener("click", (e) => {
    if (e.target.id === "aiModal") closeAIModal();
  });
  document.getElementById("routeUseLocation").addEventListener("click", () => {
    document.getElementById("routeFrom").value = "";
    toast("Using your current location as the starting point");
  });
  ["routeFrom", "routeTo"].forEach((id) => {
    document.getElementById(id).addEventListener("keydown", (e) => {
      if (e.key === "Enter") checkMyRoute();
    });
  });
});

function subscribeToReportChanges() {
  supabaseClient
    .channel("landslide_reports_changes")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "landslide_reports" },
      () => refreshFromServer()
    )
    .subscribe();
}

async function boot() {
  initAuth();
  await getInitialSession();
  hazards = await fetchReports();       // load data first — guests can read without signing in
  initRealMap();                        // then build the map with it
  renderReportsTable(hazards);
  renderStats(hazards);
  renderNearestHazards(hazards);
  renderHeroPanel();
  const resolvedCount = await fetchResolvedCount();
  const resolvedEl = document.getElementById("resolvedCount");
  if (resolvedEl) resolvedEl.textContent = resolvedCount === null ? "—" : resolvedCount;
  startSensorSimulation();
  subscribeToReportChanges();
  applyAutoRefresh();
  if (typeof renderAIStat === "function") renderAIStat();
  if (!appSettings.hazardDefault && hazardLayer && landslideMap && landslideMap.hasLayer(hazardLayer)) {
    toggleHazards();
  }
}

window.addEventListener("load", boot);
