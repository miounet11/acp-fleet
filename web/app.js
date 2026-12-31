const state = {
  view: "overview",
  demo: false,
  overview: null,
  workers: null,
  runs: [],
  onboarding: null,
  expanded: {},
};

const titles = {
  overview: ["总览与算力分工矩阵", "一键装机、六宿主接线，以及调研 / 编码 / 主控三层算力。"],
  workers: ["ACP 资源池管理", "探测本机二进制、调整并发与路径，新增资源只写本地覆盖配置。"],
  dispatch: ["任务调度与 Worktree 监控", "按 dependsOn 波次和 writeScope 隔离执行任务，查看日志、阻塞状态并清理 worktree。"],
  onboarding: ["快速开启与多机复用", "一条无需密码的命令即可在任意 macOS / Linux 机器安装并复用。"],
};

async function api(path, options) {
  const response = await fetch(path, {
    headers: { "content-type": "application/json" },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

async function loadDemo() {
  const response = await fetch("./demo.json");
  return response.json();
}

function toast(message) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.classList.remove("hidden");
  setTimeout(() => el.classList.add("hidden"), 2200);
}

function categoryBadge(kind, category) {
  const label = category || (kind === "bot-http" ? "Bot" : String(kind || "").includes("mcp") ? "MCP" : "CLI");
  return `<span class="badge info">${label}</span>`;
}

function badge(status) {
  const map = {
    ready: "ok",
    skipped: "warn",
    succeeded: "ok",
    external: "info",
    running: "info",
    disabled: "warn",
    template: "warn",
    missing: "bad",
    failed: "bad",
    scope_violation: "bad",
    verify_failed: "bad",
    timeout: "bad",
    blocked: "warn",
    queued: "info",
    interrupted: "warn",
    cooldown: "warn",
  };
  return `<span class="badge ${map[status] || ""}">${status}</span>`;
}

function renderTaskSummary(task) {
  const deps = (task.dependsOn || []).map((id) => `<span class="tag">dependsOn ${id}</span>`).join("");
  const wave = task.wave === undefined || task.wave === null ? "" : `<span class="badge info">wave ${task.wave}</span>`;
  const blocked = task.blockedBy ? `<span class="tag warn">blockedBy ${task.blockedBy}</span>` : "";
  const rerouted = task.reroutedFrom ? `<span class="tag warn">reroutedFrom ${task.reroutedFrom}</span>` : "";
  return `<div class="task-meta"><strong>${task.id}</strong>${badge(task.status)}${wave}${deps}${blocked}${rerouted}<span class="muted">rev ${task.revisionCount ?? 0}/${task.maxRevisions ?? 2}</span></div>`;
}

function copyText(text) {
  navigator.clipboard.writeText(text).then(() => toast("已复制"));
}

function setView(view) {
  state.view = view;
  document.querySelectorAll(".nav-btn").forEach((btn) => btn.classList.toggle("active", btn.dataset.view === view));
  document.querySelectorAll(".view").forEach((el) => el.classList.add("hidden"));
  document.getElementById(`view-${view}`).classList.remove("hidden");
  document.getElementById("view-title").textContent = titles[view][0];
  document.getElementById("view-sub").textContent = titles[view][1];
  render();
}

async function refresh() {
  try {
    const [overview, workers, runs, onboarding] = await Promise.all([
      api("/api/overview"),
      api("/api/workers"),
      api("/api/runs"),
      api("/api/onboarding"),
    ]);
    state.demo = Boolean(overview.demo);
    state.overview = overview;
    state.workers = workers;
    state.runs = runs.runs || [];
    state.onboarding = onboarding;
  } catch {
    const demo = await loadDemo();
    state.demo = true;
    state.overview = demo.overview;
    state.workers = demo.workers;
    state.runs = demo.runs.runs;
    state.onboarding = demo.onboarding;
  }
  document.getElementById("demo-chip").classList.toggle("hidden", !state.demo);
  const probe = state.overview?.probe;
  document.getElementById("host-chip").textContent = probe
    ? `${probe.hostname} · ${probe.platform}`
    : "未探测";
  render();
}

function renderMatrixSetup(probe) {
  const matrix = probe?.matrix || [];
  const hosts = probe?.hosts || [];
  const warnings = probe?.warnings || [];
  return `
    <article class="card" style="margin-top:16px">
      <div class="row">
        <h3>一键装机与宿主接线 (Matrix Setup)</h3>
        <div class="row">
          <button class="btn ghost small" id="btn-setup-dry">预览 setup --with mcp-hosts</button>
          <button class="btn small" id="btn-setup-mcp">应用 MCP 接线</button>
        </div>
      </div>
      <p class="muted">检测 clavue-go、geminidock、grok、cursor-agent、claude、codex、Grok Bot、Muse，并把 acp-fleet MCP 写入 6 个宿主。</p>
      <div class="table-wrap"><table>
        <thead><tr><th>矩阵工具</th><th>状态</th><th>路径</th><th>警告</th></tr></thead>
        <tbody>
          ${matrix.map((item) => `<tr><td>${item.name}</td><td>${badge(item.status)}</td><td>${item.resolvedPath || item.command || "-"}</td><td>${(item.warnings || []).join("；") || "-"}</td></tr>`).join("") || `<tr><td colspan="4" class="muted">暂无矩阵探测结果</td></tr>`}
        </tbody>
      </table></div>
      <div class="table-wrap" style="margin-top:12px"><table>
        <thead><tr><th>宿主</th><th>配置</th><th>acp-fleet</th><th>gemini-app</th></tr></thead>
        <tbody>
          ${hosts.map((host) => `<tr><td>${host.name}</td><td>${host.configPath}</td><td>${host.acpFleet ? badge("ready").replace("ready", "已注册") : badge("missing").replace("missing", "未注册")}</td><td>${host.geminiApp ? badge("ready").replace("ready", "已注册") : badge("missing").replace("missing", "未注册")}</td></tr>`).join("") || `<tr><td colspan="4" class="muted">暂无宿主接线状态</td></tr>`}
        </tbody>
      </table></div>
      ${warnings.length ? `<p class="muted">警告：${warnings.join("；")}</p>` : ""}
      <pre class="code" id="setup-preview" hidden></pre>
    </article>
  `;
}

function bindMatrixSetup() {
  document.getElementById("btn-setup-dry")?.addEventListener("click", async () => {
    try {
      const result = await api("/api/setup", { method: "POST", body: JSON.stringify({ dryRun: true, with: "mcp-hosts" }) });
      const preview = document.getElementById("setup-preview");
      if (preview) {
        preview.hidden = false;
        preview.textContent = JSON.stringify(result, null, 2);
      }
      toast("已生成 dry-run 预览");
    } catch (error) {
      toast(error.message);
    }
  });
  document.getElementById("btn-setup-mcp")?.addEventListener("click", async () => {
    try {
      await api("/api/setup", { method: "POST", body: JSON.stringify({ dryRun: false, with: "mcp-hosts" }) });
      toast("已写入 6 宿主 MCP 配置");
      await refresh();
    } catch (error) {
      toast(error.message);
    }
  });
}

function renderOverview() {
  const data = state.overview;
  if (!data) return;
  const research = data.config.research || {};
  const probeWorkers = data.probe?.workers || [];
  const ready = probeWorkers.filter((item) => item.status === "ready").length;
  document.getElementById("view-overview").innerHTML = `
    <div class="grid cols-3">
      <article class="card tier-research">
        <h3>调研评审层</h3>
        <p class="muted">${research.gappne?.title || "gappne / Neon"} + ${research.gappcar?.title || "gappcar / Carbon"}</p>
        <p>${research.gappne?.notes || ""}</p>
        <p>${research.gappcar?.notes || ""}</p>
      </article>
      <article class="card tier-coding">
        <h3>ACP 并行编码层</h3>
        <p class="muted">clavue-go · grok · cursor-agent · claude · codex · Grok Bot</p>
        <p>并行编码、重构、测试编写。每个任务进入独立 git worktree，并强制 writeScope。</p>
      </article>
      <article class="card tier-agy">
        <h3>${data.config.orchestrator?.title || "AGY 主控层"}</h3>
        <p>${data.config.orchestrator?.notes || ""}</p>
      </article>
    </div>
    <div class="grid cols-4" style="margin-top:16px">
      <article class="card"><div class="muted">本机就绪 Worker</div><div class="metric">${ready}</div></article>
      <article class="card"><div class="muted">运行中任务</div><div class="metric">${data.metrics?.activeWorkers ?? 0}</div></article>
      <article class="card"><div class="muted">历史 Run</div><div class="metric">${data.metrics?.runs ?? 0}</div></article>
      <article class="card"><div class="muted">writeScope 违规</div><div class="metric">${data.metrics?.scopeViolations ?? 0}</div></article>
    </div>
    ${renderMatrixSetup(data.probe)}
    <article class="card" style="margin-top:16px">
      <div class="row"><h3>本机探测</h3><span class="muted">${data.probe?.hostname || ""} · git ${data.probe?.git?.status || ""}</span></div>
      <div class="table-wrap"><table>
        <thead><tr><th>资源</th><th>状态</th><th>路径</th><th>版本</th></tr></thead>
        <tbody>
          ${probeWorkers.map((item) => `<tr><td>${item.id}</td><td>${badge(item.status)}${item.cooldownUntil ? ` <span class="badge warn">until ${item.cooldownUntil}</span>` : ""}</td><td>${item.resolvedPath || item.command || "-"}</td><td>${item.version || "-"}</td></tr>`).join("")}
        </tbody>
      </table></div>
    </article>
  `;
  bindMatrixSetup();
}

function renderWorkers() {
  const workers = state.workers?.workers || [];
  const probe = Object.fromEntries((state.workers?.probe || []).map((item) => [item.id, item]));
  document.getElementById("view-workers").innerHTML = `
    <div class="row" style="margin-bottom:16px">
      <p class="muted">启用开关、本地路径和并发写入 fleet.local.yaml，sync 不会覆盖。</p>
      <button class="btn" id="btn-add-worker">添加新 ACP 资源</button>
    </div>
    <div class="grid cols-2">
      ${workers.map((worker) => {
        const live = probe[worker.id] || {};
        return `<article class="card worker-card">
          <div class="row"><h3>${worker.name}</h3><span>${categoryBadge(worker.kind, worker.category)} ${badge(live.status || (worker.enabled ? "ready" : "disabled"))}${live.cooldownUntil ? ` <span class="badge warn">cooldown ${live.cooldownUntil}</span>` : ""}</span></div>
          <div class="muted">${worker.id} · ${worker.kind} · 成本 ${worker.costTier}</div>
          <div>路径：${live.resolvedPath || worker.url || worker.command || worker.mcp || "未配置"}</div>
          <div>能力：${(worker.capabilities || []).join(" / ")}</div>
          <p class="muted">${worker.notes || ""}</p>
          <div class="form-grid">
            <label>本地命令<input data-worker="${worker.id}" data-field="command" value="${worker.command || ""}" /></label>
            <label>并发<input data-worker="${worker.id}" data-field="concurrency" type="number" min="1" value="${worker.concurrency || 1}" /></label>
          </div>
          <div class="row">
            <label class="row" style="justify-content:flex-start;gap:8px;color:var(--text)">
              <input type="checkbox" data-toggle="${worker.id}" ${worker.enabled ? "checked" : ""} /> 启用
            </label>
            <button class="btn small" data-save="${worker.id}">保存本地覆盖</button>
          </div>
        </article>`;
      }).join("")}
    </div>
  `;
  document.getElementById("btn-add-worker")?.addEventListener("click", () => document.getElementById("modal").classList.remove("hidden"));
  document.querySelectorAll("[data-save]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.save;
      const command = document.querySelector(`[data-worker="${id}"][data-field="command"]`).value;
      const concurrency = Number(document.querySelector(`[data-worker="${id}"][data-field="concurrency"]`).value);
      const enabled = document.querySelector(`[data-toggle="${id}"]`).checked;
      try {
        await api(`/api/workers/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify({ command, concurrency, enabled }),
        });
        toast("已写入本地配置");
        await refresh();
      } catch (error) {
        toast(error.message);
      }
    });
  });
}

function renderDispatch() {
  const workers = (state.workers?.workers || []).filter((item) => item.enabled);
  document.getElementById("view-dispatch").innerHTML = `
    <article class="card">
      <h3>快速派发</h3>
      <form id="dispatch-form" class="form-grid">
        <label>仓库路径<input name="repo" required placeholder="/path/to/repo" /></label>
        <label>基线分支<input name="baseBranch" placeholder="main" /></label>
        <label>Worker
          <select name="worker">${workers.map((item) => `<option value="${item.id}">${item.name}</option>`).join("")}</select>
        </label>
        <label>writeScope<input name="writeScope" required placeholder="src/auth/**" /></label>
        <label class="full">任务说明<textarea name="prompt" required placeholder="实现登录接口并补测试"></textarea></label>
        <label class="full">验收命令<input name="verify" placeholder="npm test" /></label>
        <div class="full"><button class="btn" type="submit">派发到隔离 Worktree</button></div>
      </form>
    </article>
    <article class="card" style="margin-top:16px">
      <div class="row"><h3>运行历史</h3><span><button class="btn ghost small" id="btn-cleanup-stale">清理 24h 旧 Worktree</button> <button class="btn ghost small" id="btn-cleanup-all">清理已结束 worktree</button></span></div>
      <div class="table-wrap"><table>
        <thead><tr><th>Run</th><th>状态</th><th>仓库</th><th>任务</th><th>writeScope</th><th></th></tr></thead>
        <tbody>
          ${state.runs.map((run) => {
            const scopeOk = (run.tasks || []).every((task) => task.scope?.ok !== false && task.status !== "scope_violation");
            return `<tr class="expandable" data-run="${run.id}">
              <td>${run.id}</td>
              <td>${badge(run.status)}</td>
              <td>${run.repo}</td>
              <td>${(run.tasks || []).map((task) => renderTaskSummary(task)).join("")}</td>
              <td>${scopeOk ? badge("succeeded").replace("succeeded", "合规") : badge("scope_violation").replace("scope_violation", "越界")}</td>
              <td>
                <button class="btn small" data-resume="${run.id}">断点续跑 / 重试</button>
                <button class="btn ghost small" data-cleanup="${run.id}">清理</button>
              </td>
            </tr>
            <tr class="${state.expanded[run.id] ? "" : "hidden"}" data-detail="${run.id}"><td colspan="6"><pre>加载日志中…</pre></td></tr>`;
          }).join("") || `<tr><td colspan="6" class="muted">暂无运行记录。可先派发一个任务，或在无后端时查看演示数据。</td></tr>`}
        </tbody>
      </table></div>
    </article>
  `;
  document.getElementById("dispatch-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
      const result = await api("/api/dispatch", {
        method: "POST",
        body: JSON.stringify({
          repo: form.get("repo"),
          baseBranch: form.get("baseBranch") || undefined,
          tasks: [{
            id: "task-1",
            worker: form.get("worker"),
            prompt: form.get("prompt"),
            writeScope: String(form.get("writeScope") || "").split(",").map((item) => item.trim()).filter(Boolean),
            verify: form.get("verify") ? [form.get("verify")] : [],
          }],
        }),
      });
      toast(`已派发 ${result.runId}`);
      setTimeout(refresh, 800);
    } catch (error) {
      toast(error.message);
    }
  });
  document.querySelectorAll("[data-run]").forEach((row) => {
    row.addEventListener("click", async (event) => {
      if (event.target.closest("[data-cleanup], [data-resume]")) return;
      const runId = row.dataset.run;
      state.expanded[runId] = !state.expanded[runId];
      renderDispatch();
      if (!state.expanded[runId]) return;
      const detail = document.querySelector(`[data-detail="${runId}"] pre`);
      try {
        const [logs, runDetail] = await Promise.all([
          api(`/api/runs/${encodeURIComponent(runId)}/logs`),
          api(`/api/runs/${encodeURIComponent(runId)}`),
        ]);
        const timeline = (runDetail.tasks || []).map((task) => ({
          id: task.id,
          status: task.status,
          wave: task.wave ?? runDetail.state?.tasks?.[task.id]?.wave,
          dependsOn: task.dependsOn || runDetail.state?.tasks?.[task.id]?.dependsOn || [],
          blockedBy: task.blockedBy || runDetail.state?.tasks?.[task.id]?.blockedBy,
          upstreamResults: task.upstreamResults || runDetail.state?.tasks?.[task.id]?.upstreamResults || [],
          revisionCount: task.revisionCount ?? 0,
          continuationId: task.continuationId,
          attempts: task.attempts || runDetail.state?.tasks?.[task.id]?.attempts || [],
        }));
        detail.textContent = JSON.stringify({ timeline, logs }, null, 2);
      } catch {
        const run = state.runs.find((item) => item.id === runId);
        detail.textContent = JSON.stringify(run, null, 2);
      }
    });
  });
  document.querySelectorAll("[data-resume]").forEach((btn) => {
    btn.addEventListener("click", async (event) => {
      event.stopPropagation();
      try {
        await api(`/api/runs/${encodeURIComponent(btn.dataset.resume)}/resume`, { method: "POST", body: "{}" });
        toast("已开始断点续跑");
        setTimeout(refresh, 800);
      } catch (error) {
        toast(error.message);
      }
    });
  });
  document.querySelectorAll("[data-cleanup]").forEach((btn) => {
    btn.addEventListener("click", async (event) => {
      event.stopPropagation();
      try {
        await api("/api/cleanup", { method: "POST", body: JSON.stringify({ runId: btn.dataset.cleanup }) });
        toast("已清理");
        await refresh();
      } catch (error) {
        toast(error.message);
      }
    });
  });
  document.getElementById("btn-cleanup-stale")?.addEventListener("click", async () => {
    try {
      await api("/api/cleanup", { method: "POST", body: JSON.stringify({ olderThanHours: 24 }) });
      toast("已清理 24h 旧 Worktree");
      await refresh();
    } catch (error) {
      toast(error.message);
    }
  });
  document.getElementById("btn-cleanup-all")?.addEventListener("click", async () => {
    try {
      await api("/api/cleanup", { method: "POST", body: JSON.stringify({ allFinished: true }) });
      toast("已清理结束任务");
      await refresh();
    } catch (error) {
      toast(error.message);
    }
  });
}

function copyBlock(label, value) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return `<article class="card">
    <div class="row"><h3>${label}</h3><button class="btn small" data-copy="${encodeURIComponent(text)}">复制</button></div>
    <pre class="code">${text.replace(/[<>&]/g, (ch) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[ch]))}</pre>
  </article>`;
}

function renderOnboarding() {
  const data = state.onboarding || {};
  const skills = data.skillStatus?.targets || [];
  const repoUrl = data.repoUrl || "https://github.com/miounet11/acp-fleet";
  const oneLiner =
    data.bootstrap ||
    "curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash";
  document.getElementById("view-onboarding").innerHTML = `
    <article class="card" style="margin-bottom:16px">
      <div class="row"><h3>一键安装（无需密码）</h3><button class="btn small" data-copy="${encodeURIComponent(oneLiner)}">复制</button></div>
      <p class="muted">公开仓库：<a href="${repoUrl}" target="_blank" rel="noreferrer">${repoUrl}</a></p>
      <pre class="code">${oneLiner.replace(/[<>&]/g, (ch) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[ch]))}</pre>
      <p class="muted">macOS / Linux 均可。默认安装到 ~/src/acp-fleet，并自动启用后台服务。推荐打开 <strong>http://clavue</strong>；未安装域名时使用 http://127.0.0.1:4310。若 4310 被占用，面板会自动改用空闲端口。可重复执行。</p>
    </article>
    <div class="grid cols-2">
      ${copyBlock("默认安装并启用后台服务", data.bootstrapService || oneLiner)}
      ${copyBlock("安装但跳过后台服务", data.bootstrapNoService || `${oneLiner} -s -- --no-service`)}
      ${copyBlock("安装后前台打开面板", data.bootstrapStartUi || `${oneLiner} -s -- --start-ui`)}
      ${copyBlock("安装并执行矩阵装机", data.bootstrapSetupAll || `${oneLiner} -s -- --setup-all`)}
      ${copyBlock("矩阵装机 dry-run", data.setupDryRun || "acp-fleet setup --all --dry-run")}
      ${copyBlock("当前仓库本地引导", data.bootstrapLocal || "./scripts/bootstrap.sh")}
      ${copyBlock("打开 http://clavue", data.domainUrl || "http://clavue")}
      ${copyBlock("安装本地域名", data.domainInstall || "sudo acp-fleet domain install")}
      ${copyBlock("打开当前面板", data.open || "acp-fleet open")}
      ${copyBlock("打开管理面板", data.ui || "acp-fleet ui --port 4310")}
      ${copyBlock("安装后台服务", data.service || "acp-fleet service install")}
      ${copyBlock("MCP 注册片段（AGY / Cursor / Claude）", data.mcp || {})}
      ${copyBlock("同步仓库且保留本机配置", data.sync || "acp-fleet sync")}
    </div>
    <article class="card" style="margin-top:16px">
      <h3>Skill 安装状态</h3>
      <p class="muted">日常默认命令是 /ccc。会安装 /cc、/ccc、/cccc、/ccp、/ccr 到 ~/.agents/skills、~/.clavue/skills 以及其他宿主 Skill 目录，并清理指向本仓库的旧 Skill 链接。</p>
      <div class="table-wrap"><table>
        <thead><tr><th>Skill</th><th>目标目录</th><th>状态</th></tr></thead>
        <tbody>
          ${skills.map((item) => `<tr><td>${item.skill || item.name || "ccc"}</td><td>${item.target}</td><td>${badge(item.state === "missing" ? "missing" : "ready").replace("ready", item.state)}</td></tr>`).join("")}
        </tbody>
      </table></div>
      <p class="muted">多机复用步骤：每台机器执行同一条 curl 安装命令。默认会安装并启动后台服务；如需跳过，追加 --no-service。本机路径差异只改 ~/.acp-fleet/fleet.local.yaml。</p>
    </article>
  `;
  document.querySelectorAll("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", () => copyText(decodeURIComponent(btn.dataset.copy)));
  });
}

function render() {
  if (state.view === "overview") renderOverview();
  if (state.view === "workers") renderWorkers();
  if (state.view === "dispatch") renderDispatch();
  if (state.view === "onboarding") renderOnboarding();
}

document.querySelectorAll(".nav-btn").forEach((btn) => btn.addEventListener("click", () => setView(btn.dataset.view)));
document.getElementById("btn-refresh").addEventListener("click", refresh);
document.getElementById("btn-probe").addEventListener("click", async () => {
  try { await api("/api/probe", { method: "POST" }); } catch { /* demo */ }
  await refresh();
  toast("探测完成");
});
document.getElementById("btn-close-modal").addEventListener("click", () => document.getElementById("modal").classList.add("hidden"));
document.getElementById("add-worker-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  try {
    await api("/api/workers", {
      method: "POST",
      body: JSON.stringify({
        id: form.get("id"),
        name: form.get("name") || form.get("id"),
        kind: form.get("kind"),
        command: form.get("command"),
        url: form.get("url") || undefined,
        args: String(form.get("args") || "").split(/\s+/).filter(Boolean),
        concurrency: Number(form.get("concurrency") || 1),
        costTier: form.get("costTier"),
        authHeaderEnv: form.get("authHeaderEnv") || undefined,
        fallbackWorkerId: form.get("fallbackWorkerId") || undefined,
        enabled: true,
      }),
    });
    document.getElementById("modal").classList.add("hidden");
    toast("已添加资源");
    await refresh();
  } catch (error) {
    toast(error.message);
  }
});

refresh();
setInterval(() => {
  if (state.view === "dispatch" || state.view === "overview") refresh();
}, 8000);
