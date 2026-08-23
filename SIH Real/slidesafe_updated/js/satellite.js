/* ===== SlideSafe — Satellite Change Detection =====
   Calls the `satellite-change-detect` Supabase Edge Function, which pulls
   real Sentinel-2 L2A imagery (Copernicus Data Space Ecosystem) for the
   selected city/slope and returns:
     - a "before" and "after" true-colour snapshot
     - a change-detection composite (red = vegetation loss / bare soil,
       green = regrowth, grey = no significant change)
     - mean NDVI for each window + an estimated vegetation-loss percentage

   Unlike the other "AI" layers in this app, there is no meaningful
   client-side fallback for real satellite imagery — if the function isn't
   deployed (no CDSE account configured yet) or a request fails, this shows
   a clear "not connected" state rather than making something up. See
   SETUP_SATELLITE.md.

   Results are cached per city for the session (a scan costs real Sentinel
   Hub processing units), so switching city tabs and back doesn't re-fetch.
*/

const SATELLITE_RADIUS_KM = 3;
const _satCache = {}; // cityName -> { data, error, fetchedAt }
let _satLoading = false;

function getCurrentCityLatLng() {
  const label = (document.getElementById("cityLabel") || {}).textContent || "Shillong, Meghalaya";
  const data = (typeof CITY_DATA !== "undefined" && CITY_DATA[label]) || { lat: 25.5788, lng: 91.8933 };
  return { name: label, lat: data.lat, lng: data.lng };
}

/* ---------- Dashboard stat card ---------- */

function renderSatStat() {
  const { name } = getCurrentCityLatLng();
  const entry = _satCache[name];

  const labelEl = document.getElementById("satChangeLabel");
  const icoEl = document.getElementById("satIco");
  if (!labelEl || !icoEl) return;

  if (_satLoading) {
    labelEl.textContent = "Scanning…";
    icoEl.style.background = "#e6eefc";
    icoEl.style.color = "#2b56d6";
    return;
  }

  if (!entry) {
    labelEl.textContent = "Tap to scan";
    icoEl.style.background = "#e6eefc";
    icoEl.style.color = "#2b56d6";
    return;
  }

  if (entry.error) {
    labelEl.textContent = "Not connected";
    icoEl.style.background = "#fff0d6";
    icoEl.style.color = "#db8b0e";
    return;
  }

  const pct = entry.data.vegetationLossPct;
  if (pct === null || pct === undefined) {
    labelEl.textContent = "No data";
    icoEl.style.background = "#eef1f6";
    icoEl.style.color = "#8492a6";
    return;
  }

  if (pct >= 15) {
    labelEl.textContent = `-${pct}% cover`;
    icoEl.style.background = "#ffe1e2";
    icoEl.style.color = "#c22630";
  } else if (pct > 0) {
    labelEl.textContent = `-${pct}% cover`;
    icoEl.style.background = "#fff0d6";
    icoEl.style.color = "#db8b0e";
  } else {
    labelEl.textContent = "Stable";
    icoEl.style.background = "#def7e8";
    icoEl.style.color = "#159556";
  }
}

/* ---------- Fetch ---------- */

async function runSatelliteScan(forceRefresh) {
  const { name, lat, lng } = getCurrentCityLatLng();

  if (!forceRefresh && _satCache[name] && !_satCache[name].error) {
    return _satCache[name];
  }

  _satLoading = true;
  renderSatStat();

  try {
    if (typeof supabaseClient === "undefined" || !supabaseClient.functions) {
      throw new Error("Supabase functions client unavailable");
    }
    const { data, error } = await supabaseClient.functions.invoke("satellite-change-detect", {
      body: { lat, lng, cityName: name, radiusKm: SATELLITE_RADIUS_KM }
    });
    if (error || !data || data.error || !data.beforeImage) {
      throw error || new Error((data && data.error) || "Empty response");
    }
    _satCache[name] = { data, error: null, fetchedAt: Date.now() };
  } catch (err) {
    console.warn("Satellite scan failed:", err && err.message ? err.message : err);
    _satCache[name] = { data: null, error: err, fetchedAt: Date.now() };
  } finally {
    _satLoading = false;
    renderSatStat();
  }
  return _satCache[name];
}

/* ---------- Modal ---------- */

function updateSatSlider(v) {
  const wrap = document.getElementById("satAfterWrap");
  const divider = document.getElementById("satDivider");
  if (wrap) wrap.style.width = v + "%";
  if (divider) divider.style.left = v + "%";
}

function renderSatEmptyState(err) {
  const body = document.getElementById("satBody");
  if (!body) return;
  const notConfigured = err && /secrets are not configured/i.test(err.message || "");
  body.innerHTML = `
    <div class="sat-empty">
      <div class="sat-empty-ico">🛰</div>
      <p><b>${notConfigured ? "Satellite change detection isn't connected yet." : "Couldn't complete a satellite scan."}</b></p>
      <p style="font-size:12px;color:#718096;max-width:420px;margin:6px auto 0">
        ${notConfigured
          ? "This feature pulls real Sentinel-2 imagery via a Copernicus Data Space Ecosystem account. Deploy the <code>satellite-change-detect</code> function and set your CDSE credentials — see <code>SETUP_SATELLITE.md</code>."
          : "This can happen if there's no sufficiently cloud-free Sentinel-2 scene in range for this area yet, or the request timed out. Try re-scanning in a moment."}
      </p>
    </div>`;
}

function renderSatBody(data) {
  const body = document.getElementById("satBody");
  if (!body) return;

  const lossPct = data.vegetationLossPct;
  let banner = "";
  if (lossPct !== null && lossPct !== undefined) {
    if (lossPct >= 25) {
      banner = `<div class="route-result danger">🛰 Significant vegetation loss detected (${lossPct}%) — consistent with a fresh slope scar or debris runout. Cross-check against nearby hazard reports and sensors.</div>`;
    } else if (lossPct >= 15) {
      banner = `<div class="route-result warn">🛰 Moderate vegetation / cover loss detected (${lossPct}%) since the last clear scene — worth a closer look.</div>`;
    } else if (lossPct > 0) {
      banner = `<div class="route-result safe">🛰 Minor cover change detected (${lossPct}%) — within normal seasonal variation for the area.</div>`;
    } else {
      banner = `<div class="route-result safe">🛰 No meaningful vegetation loss detected between the two scenes.</div>`;
    }
  }

  const fmtDate = (d) => new Date(d).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

  body.innerHTML = `
    <div class="sat-compare" id="satCompare">
      <img class="sat-img-before" src="${data.beforeImage}" alt="Before">
      <div class="sat-after-wrap" id="satAfterWrap" style="width:50%">
        <img class="sat-img-after" src="${data.afterImage}" alt="After">
      </div>
      <div class="sat-compare-divider" id="satDivider" style="left:50%"></div>
      <input type="range" min="0" max="100" value="50" class="sat-compare-slider" id="satSlider"
        oninput="updateSatSlider(this.value)" aria-label="Drag to compare before and after imagery">
      <span class="sat-compare-tag left">Before · ${fmtDate(data.beforeRange.to)}</span>
      <span class="sat-compare-tag right">After · ${fmtDate(data.afterRange.to)}</span>
    </div>
    <p style="font-size:11px;color:#a0abbb;margin:4px 0 0">Drag the slider to compare · Sentinel-2 L2A true-colour</p>

    ${banner}

    <div class="analytics-section">
      <h4>Change Detection Map</h4>
      <img class="sat-change-img" src="${data.changeImage}" alt="NDVI change composite">
      <div class="sat-legend">
        <span><i style="background:#c22630"></i>Vegetation loss / bare soil</span>
        <span><i style="background:#159556"></i>Regrowth</span>
        <span><i style="background:#c7cdd6"></i>No significant change</span>
      </div>
    </div>

    <div class="analytics-grid">
      <div class="a-card"><small>NDVI before</small><strong>${data.ndviBefore ?? "—"}</strong></div>
      <div class="a-card"><small>NDVI after</small><strong>${data.ndviAfter ?? "—"}</strong></div>
      <div class="a-card"><small>NDVI change</small><strong style="color:${(data.ndviDelta || 0) < 0 ? "#c22630" : "#159556"}">${data.ndviDelta ?? "—"}</strong></div>
      <div class="a-card"><small>Est. cover loss</small><strong>${lossPct !== null && lossPct !== undefined ? lossPct + "%" : "—"}</strong></div>
    </div>

    <p style="font-size:11px;color:#a0abbb;margin:10px 0 0">
      Before window: ${fmtDate(data.beforeRange.from)} – ${fmtDate(data.beforeRange.to)} &nbsp;·&nbsp;
      After window: ${fmtDate(data.afterRange.from)} – ${fmtDate(data.afterRange.to)} &nbsp;·&nbsp;
      Source: ${data.source}
    </p>`;
}

async function openSatelliteModal() {
  closeAllDropdowns();
  const { name } = getCurrentCityLatLng();
  document.getElementById("satCityName").textContent = name;
  document.getElementById("satelliteModal").classList.add("show");

  const body = document.getElementById("satBody");
  const btn = document.getElementById("satRegenBtn");
  if (btn) { btn.disabled = true; btn.textContent = "Scanning…"; }

  const cached = _satCache[name];
  if (cached && !cached.error) {
    renderSatBody(cached.data);
  } else if (body) {
    body.innerHTML = `<div class="sat-empty"><div class="sat-empty-ico">🛰</div><p>Pulling the latest Sentinel-2 imagery…</p></div>`;
  }

  const result = await runSatelliteScan(false);
  if (btn) { btn.disabled = false; btn.textContent = "↻ Re-scan"; }

  if (result.error) renderSatEmptyState(result.error);
  else renderSatBody(result.data);
}

function closeSatelliteModal() {
  document.getElementById("satelliteModal").classList.remove("show");
}

async function regenerateSatelliteScan() {
  const btn = document.getElementById("satRegenBtn");
  if (btn) { btn.disabled = true; btn.textContent = "Scanning…"; }

  const result = await runSatelliteScan(true);

  if (btn) { btn.disabled = false; btn.textContent = "↻ Re-scan"; }
  if (result.error) renderSatEmptyState(result.error);
  else renderSatBody(result.data);
}
