const state = { items: [], selectedId: null, status: "", query: "", busy: false };
const $ = (selector) => document.querySelector(selector);
const escapeHtml = (value) => String(value ?? "—").replace(/[&<>'"]/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;","'":"&#39;",'"':"&quot;"}[ch]));
const pick = (obj, key, fallback = "—") => obj && obj[key] !== undefined && obj[key] !== null && obj[key] !== "" ? obj[key] : fallback;
const number = (value, digits = 2) => Number.isFinite(Number(value)) ? Number(value).toFixed(digits).replace(/\.00$/, "") : "—";
const percent = (value) => Math.max(0, Math.min(100, Number(value || 0) * 100));
const verdictText = value => ({pass:"PASS", revise:"REVISE", reject:"REJECT", selected:"已选优", no_safe_plan:"需人工接管"}[value] || value || "未知");
const severityText = value => ({low:"低", medium:"中", high:"高", critical:"严重", none:"无"}[String(value).toLowerCase()] || value || "未知");

function formatTime(value) {
  if (!value) return "时间未知";
  const date = new Date(String(value).replace(" ", "T"));
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString("zh-CN", {hour12:false});
}

function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 2600);
}

function badge(value) { return `<span class="badge ${escapeHtml(value)}">${escapeHtml(verdictText(value))}</span>`; }

function renderList() {
  const list = $("#caseList");
  if (!state.items.length) {
    list.innerHTML = `<div class="list-empty">当前筛选条件下没有事件</div>`;
    return;
  }
  list.innerHTML = state.items.map(item => {
    const camera = item.camera || {};
    const scene = item.scene_assessment || {};
    return `<button class="case-card ${item.id === state.selectedId ? "active" : ""}" data-id="${item.id}">
      <div class="case-card-head"><strong>${escapeHtml(pick(camera, "stake", pick(camera, "camera_id")))}</strong>${badge(item.status)}</div>
      <p>${escapeHtml(pick(scene, "incident_type", "未标注事件"))} · ${escapeHtml(severityText(scene.severity))}级</p>
      <div class="case-meta"><span>${escapeHtml(pick(camera, "travel_direction", pick(camera, "carriageway", "方向未知")))}</span><span>${escapeHtml(formatTime(item.generated_at))}</span></div>
    </button>`;
  }).join("");
  list.querySelectorAll(".case-card").forEach(card => card.addEventListener("click", () => selectCase(card.dataset.id)));
}

function metric(label, value, unit = "") {
  return `<div class="metric"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}${unit}</strong></div>`;
}

function scoreCard(label, value) {
  return `<div class="score"><div class="score-head"><span>${escapeHtml(label)}</span><strong>${number(value)}</strong></div><div class="meter"><i style="width:${percent(value)}%"></i></div></div>`;
}

function renderActions(plan) {
  const actions = plan.actions || [];
  if (!actions.length) return `<div class="warning-box">无自动限速动作，维持当前控制或等待人工接管。</div>`;
  return `<div class="action-list">${actions.map(action => {
    const kmh = Number.isFinite(Number(action.speed_mps)) ? Math.round(Number(action.speed_mps) * 3.6) : "—";
    return `<div class="action"><div><strong>${escapeHtml(pick(action, "from_stake"))} → ${escapeHtml(pick(action, "to_stake"))}</strong><p>${escapeHtml(pick(action, "reason", "分区限速控制"))}</p></div><span class="speed">${kmh} km/h</span></div>`;
  }).join("")}</div>`;
}

function renderRanking(ranking, selectedId) {
  if (!ranking.length) return `<p class="list-empty">没有候选排名数据</p>`;
  return `<div class="table-wrap"><table><thead><tr><th>候选</th><th>分档</th><th>语义</th><th>SUMO</th><th>综合</th><th>反馈</th></tr></thead><tbody>${ranking.map(row => `<tr>
    <td><strong>${escapeHtml(row.candidate_id)}</strong>${row.candidate_id === selectedId ? " · 最优" : ""}</td><td>${badge(row.verdict)}</td>
    <td>${number(row.semantic_score)}</td><td>${number(row.simulation_score)}</td><td>${number(row.combined_score)}</td>
    <td class="feedback">${escapeHtml((row.feedback || []).join("；") || "—")}</td></tr>`).join("")}</tbody></table></div>`;
}

function renderScenarios(scenarios) {
  if (!scenarios.length) return `<p class="list-empty">该方案没有多场景指标（可能为无事件保持方案）。</p>`;
  return scenarios.map(item => {
    const p = item.profile || {}, m = item.metrics || {};
    return `<div class="scenario"><div class="scenario-title"><div><h3>${escapeHtml(p.label || p.profile_id || "仿真场景")}</h3><small>权重 ${number(p.weight)} · 流量系数 ${number(p.flow_scale)} · 事故影响 ${number(p.incident_capacity_factor)}</small></div>${badge(item.verdict)}</div>
      <div class="metric-grid">
        ${metric("场景得分", number(item.performance_score))}
        ${metric("平均速度", number(m.mean_speed_mps), " m/s")}
        ${metric("速度/限速比", number(m.mean_speed_ratio))}
        ${metric("平均占有率", number(m.mean_occupancy_percent), "%")}
        ${metric("平均停车车辆", number(m.mean_halting_vehicles), " 辆")}
        ${metric("排队增长", number(m.queue_growth_vehicles), " 辆")}
        ${metric("下游通过", number(m.throughput_vehicles, 0), " 辆")}
        ${metric("碰撞 / 紧急停车", `${number(m.collisions, 0)} / ${number(m.emergency_stops, 0)}`)}
      </div></div>`;
  }).join("");
}

async function selectCase(id) {
  state.selectedId = id;
  renderList();
  try {
    const response = await fetch(`/api/cases/${encodeURIComponent(id)}`, {cache:"no-store"});
    if (!response.ok) throw new Error((await response.json()).error || "读取失败");
    const item = await response.json();
    renderDetail(item);
  } catch (error) { toast(`读取事件失败：${error.message}`); }
}

function renderDetail(item) {
  const camera = item.camera || {}, scene = item.scene_assessment || {}, plan = item.control_plan || {}, scores = item.selected_scores || {};
  const visualCamera = item.visual_camera_reading || {};
  const result = item.selected_result || {}, scenarios = result.scenario_results || [];
  $("#emptyState").classList.add("hidden");
  const detail = $("#detailContent");
  detail.classList.remove("hidden");
  detail.innerHTML = `
    <div class="hero">
      <article class="image-card">${item.image_url ? `<img src="${item.image_url}?v=${item.modified_at}" alt="${escapeHtml(pick(camera, "stake"))} 车辆观测图">` : `<div class="image-placeholder">未找到本次车辆观测标注图</div>`}
        <div class="image-overlay"><span class="badge ${item.status}">${escapeHtml(verdictText(item.status))}</span><h2>${escapeHtml(pick(scene, "incident_type", "交通异常"))}</h2><p>${escapeHtml(pick(scene, "evidence", "暂无画面描述"))}</p></div>
      </article>
      <article class="decision-card">
        <div class="section-head"><div><p>FINAL CONTROL PLAN</p><h2>最终管控方案</h2></div>${badge(item.status)}</div>
        <div class="location-grid">
          <div><span>球机</span><strong>${escapeHtml(pick(camera, "camera_id"))}</strong></div>
          <div><span>桩号</span><strong>${escapeHtml(pick(camera, "stake"))}</strong></div>
          <div><span>行车方向</span><strong>${escapeHtml(pick(camera, "travel_direction", pick(camera, "carriageway")))}</strong></div>
          <div><span>拥堵等级</span><strong>${escapeHtml(pick(scene, "congestion_level", severityText(scene.severity)))}</strong></div>
          <div><span>事件类型</span><strong>${escapeHtml(pick(scene, "incident_type", "congestion"))}</strong></div>
          <div><span>判断置信度</span><strong>${escapeHtml(pick(scene, "confidence", "未记录"))}</strong></div>
        </div>
        ${renderActions(plan)}
        <p class="reasoning"><strong>决策说明：</strong>${escapeHtml(pick(plan, "reasoning", item.status === "no_safe_plan" ? "SUMO 验证未找到安全方案，请人工研判。" : "未提供说明"))}</p>
      </article>
    </div>
    <section class="score-row" aria-label="选优得分">${scoreCard("语义得分", scores.semantic_score)}${scoreCard("多场景 SUMO", scores.simulation_score)}${scoreCard("综合得分", scores.combined_score)}</section>
    <section class="content-card"><div class="section-head"><div><p>TOURNAMENT RANKING</p><h2>候选方案排名</h2></div><span class="badge pass">${item.candidate_count} 个候选</span></div>${renderRanking(item.ranking || [], item.selected_candidate_id)}</section>
    <section class="content-card"><div class="section-head"><div><p>SUMO VALIDATION</p><h2>最优方案多场景验证</h2></div><span class="badge revise">${scenarios.length} 个场景</span></div>${renderScenarios(scenarios)}</section>
    <section class="content-card"><div class="section-head"><div><p>TRACE</p><h2>事件信息</h2></div><span>${escapeHtml(formatTime(item.generated_at))}</span></div>
      <div class="metric-grid">${metric("事件编号", item.case_id)}${metric("最终候选", item.selected_candidate_id || "无")}${metric("交通数据来源", pick(item.traffic_context, "source", "预设场景"))}${metric("结果文件", item.source_file)}</div></section>`;
}

async function loadCases({quiet = false} = {}) {
  if (state.busy) return;
  state.busy = true;
  $("#refreshBtn").classList.add("loading");
  try {
    const params = new URLSearchParams();
    if (state.status) params.set("status", state.status);
    if (state.query) params.set("q", state.query);
    const response = await fetch(`/api/cases?${params}`, {cache:"no-store"});
    if (!response.ok) throw new Error("服务端读取失败");
    const data = await response.json();
    state.items = data.items || [];
    $("#statTotal").textContent = data.stats.total;
    $("#statSelected").textContent = data.stats.selected;
    $("#statUnsafe").textContent = data.stats.no_safe_plan;
    $("#statImages").textContent = data.stats.with_image;
    $("#dataRoot").textContent = data.root;
    $("#lastRefresh").textContent = `刷新于 ${new Date().toLocaleTimeString("zh-CN", {hour12:false})}`;
    renderList();
    if (!state.items.length) {
      state.selectedId = null;
      $("#detailContent").classList.add("hidden");
      $("#emptyState").classList.remove("hidden");
    } else if (!state.selectedId || !state.items.some(item => item.id === state.selectedId)) {
      await selectCase(state.items[0].id);
    } else {
      await selectCase(state.selectedId);
    }
    if (data.errors?.length && !quiet) toast(`${data.errors.length} 个结果文件暂时无法读取`);
  } catch (error) { if (!quiet) toast(`看板刷新失败：${error.message}`); }
  finally { state.busy = false; $("#refreshBtn").classList.remove("loading"); }
}

$("#refreshBtn").addEventListener("click", () => loadCases());
document.querySelectorAll(".filter").forEach(button => button.addEventListener("click", () => {
  document.querySelectorAll(".filter").forEach(item => item.classList.remove("active"));
  button.classList.add("active"); state.status = button.dataset.status; state.selectedId = null; loadCases();
}));
let searchTimer;
$("#searchInput").addEventListener("input", event => {
  clearTimeout(searchTimer); searchTimer = setTimeout(() => { state.query = event.target.value.trim(); state.selectedId = null; loadCases({quiet:true}); }, 260);
});

loadCases();
setInterval(() => loadCases({quiet:true}), 5000);
