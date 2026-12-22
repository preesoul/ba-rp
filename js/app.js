// The page: sessions, the chat log, the dialogs.

import * as data from "./data.js";
import { buildSystem } from "./prompt.js";
import { makeClient, listModels, runTurn, explain, DEFAULT_MODEL } from "./api.js";

const $ = (id) => document.getElementById(id);
const TEACHER = "선생님";
const SETTINGS_KEY = "barp.settings";
const DEFAULT_MODELS = [
  { id: "claude-opus-5-6", name: "Claude Opus 5.6" },
  { id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6" },
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5" },
  { id: "claude-fable-5-2", name: "Claude Fable 5.2" },
];

const state = {
  settings: {
    apiKey: "",
    model: DEFAULT_MODEL,
    effort: "medium",
    fallbacks: true,
    baseURL: "",
    models: DEFAULT_MODELS,
    ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}"),
  },
  sessions: [],
  current: null,
  busy: false,
  abort: null,
  picked: null,
};

// --- storage: sessions live in IndexedDB, settings in localStorage ----------

const db = new Promise((resolve, reject) => {
  const open = indexedDB.open("barp", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("sessions", { keyPath: "id" });
  open.onsuccess = () => resolve(open.result);
  open.onerror = () => reject(open.error);
});
const tx = async (mode, run) => {
  const store = (await db).transaction("sessions", mode).objectStore("sessions");
  return new Promise((resolve, reject) => {
    const req = run(store);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
};
const saveSession = (s) => tx("readwrite", (store) => store.put(s));
const removeSession = (id) => tx("readwrite", (store) => store.delete(id));
const saveSettings = () => localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));

// --- rendering ---------------------------------------------------------------

const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** Paragraphs, line breaks, and *actions* in italics. Nothing else is markup. */
function format(text) {
  return escapeHtml(text.trim())
    .split(/\n{2,}/)
    .map((p) => `<p>${p.replace(/\*([^*\n]+)\*/g, "<em>$1</em>").replace(/\n/g, "<br>")}</p>`)
    .join("");
}

const TOOL_LABEL = { search_lore: "설정 검색", read_lore: "설정 읽기", search_lines: "대사 검색", read_scene: "장면 읽기" };

function traceHtml(tools) {
  if (!tools.length) return "";
  const items = tools
    .map((t) => {
      const args = Object.values(t.input || {}).filter(Boolean).join(" / ");
      return `<li>${(Object.hasOwn(TOOL_LABEL, t.name) && TOOL_LABEL[t.name]) || escapeHtml(t.name)} <code>${escapeHtml(args)}</code> ${escapeHtml(t.summary || "")}</li>`;
    })
    .join("");
  return `<details class="trace"><summary>자료 조회 ${tools.length}건</summary><ul>${items}</ul></details>`;
}

/** Groups the API messages into what the reader sees: user bubbles and character turns. */
function turns(session) {
  const out = [];
  let bot = null;
  session.messages.forEach((m, i) => {
    if (m.role === "user" && typeof m.content === "string") {
      bot = null;
      out.push({ kind: /^\(.*\)$/s.test(m.content.trim()) ? "note" : "user", text: m.content });
      return;
    }
    if (m.role !== "assistant") return;
    if (!bot) out.push((bot = { kind: "bot", texts: [], tools: [], end: i }));
    bot.end = i;
    for (const block of m.content) {
      if (block.type === "text" && block.text.trim()) bot.texts.push(block.text);
      if (block.type === "tool_use") {
        bot.tools.push({ name: block.name, input: block.input, summary: session.trace?.[block.id] });
      }
    }
  });
  return out;
}

function botHtml(name, texts, tools, extra = "") {
  return `<div class="who">${escapeHtml(name)}</div>${traceHtml(tools)}<div class="body">${format(texts.join("\n\n"))}</div>${extra}`;
}

function usageLine(u) {
  if (!u) return "";
  const total = u.input + u.cacheRead + u.cacheWrite;
  return `<div class="meta">입력 ${total.toLocaleString()} 토큰 (캐시에서 ${u.cacheRead.toLocaleString()}) · 출력 ${u.output.toLocaleString()} 토큰${u.model ? ` · ${escapeHtml(u.model)}` : ""}</div>`;
}

function renderChat() {
  const s = state.current;
  $("app").classList.toggle("has-chat", !!s);
  $("composer").hidden = !s;
  $("empty-key").hidden = !!state.settings.apiKey;
  if (!s) {
    $("chat-title").textContent = "";
    $("chat-sub").textContent = "";
    return;
  }
  $("chat-title").textContent = s.name;
  $("chat-sub").textContent = [s.userName !== TEACHER ? `상대: ${s.userName}` : "", s.scenario].filter(Boolean).join(" · ");
  const log = $("log");
  log.innerHTML = "";
  for (const t of turns(s)) {
    const el = document.createElement("div");
    el.className = `msg ${t.kind}`;
    if (t.kind === "bot") {
      const u = s.usage?.[t.end];
      const warn = u?.note ? `<div class="warn">${escapeHtml(u.note)}</div>` : "";
      el.innerHTML = botHtml(s.name, t.texts, t.tools, warn + usageLine(u));
    } else {
      el.innerHTML = format(t.text);
    }
    log.append(el);
  }
  log.scrollTop = log.scrollHeight;
  updateButtons();
}

function updateButtons() {
  const s = state.current;
  const hasTurn = !!s && s.messages.some((m) => m.role === "assistant");
  const last = s?.messages.at(-1);
  $("btn-regen").disabled = state.busy || !s || !s.messages.length;
  $("btn-regen").textContent = last && last.role === "user" ? "다시 보내기" : "다시 생성";
  $("btn-undo").disabled = state.busy || !s || !s.messages.length || (!hasTurn && !last);
  $("btn-send").hidden = state.busy;
  $("btn-stop").hidden = !state.busy;
  $("btn-new").disabled = state.busy;
}

function renderSessions() {
  const list = $("sessions");
  list.innerHTML = "";
  for (const s of state.sessions) {
    const li = document.createElement("li");
    li.className = s === state.current ? "on" : "";
    const when = new Date(s.updated).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
    li.innerHTML = `<div class="name"><b>${escapeHtml(s.name)}</b><span>${when}</span></div><button class="del" title="대화 지우기">✕</button>`;
    li.querySelector(".name").onclick = () => openSession(s);
    li.querySelector(".del").onclick = async (e) => {
      e.stopPropagation();
      if (state.busy || !confirm(`'${s.name}' 대화를 지울까요? 되돌릴 수 없습니다.`)) return;
      await removeSession(s.id);
      state.sessions = state.sessions.filter((x) => x !== s);
      if (state.current === s) state.current = null;
      renderSessions();
      renderChat();
    };
    list.append(li);
  }
}

function openSession(s) {
  if (state.busy) return;
  state.current = s;
  $("app").classList.remove("menu");
  renderSessions();
  renderChat();
  $("input").focus();
}

function showError(text) {
  const el = document.createElement("div");
  el.className = "msg error";
  el.textContent = text;
  $("log").append(el);
  $("log").scrollTop = $("log").scrollHeight;
}

// --- a turn ------------------------------------------------------------------

async function send(text) {
  const s = state.current;
  if (!s || state.busy) return;
  if (!state.settings.apiKey) return openSettings();
  if (text !== null) s.messages.push({ role: "user", content: text });
  state.busy = true;
  state.abort = new AbortController();
  renderChat();

  const live = document.createElement("div");
  live.className = "msg bot";
  $("log").append(live);
  const tools = [];
  let shown = "";
  let status = "생각하는 중…";
  const draw = () => {
    live.innerHTML = botHtml(s.name, shown ? [shown] : [], tools, `<div class="status">${status}</div>`);
    $("log").scrollTop = $("log").scrollHeight;
  };
  draw();

  try {
    await data.loadAll();
    const result = await runTurn({
      client: makeClient(state.settings),
      model: state.settings.model,
      effort: state.settings.effort,
      fallbacks: state.settings.fallbacks,
      system: s.system,
      messages: s.messages,
      signal: state.abort.signal,
      on: {
        round: (n) => {
          status = n ? "찾은 자료를 읽는 중…" : "생각하는 중…";
          draw();
        },
        text: (delta) => {
          shown += delta;
          status = "";
          draw();
        },
        reset: () => {
          shown = "";
          draw();
        },
        tool: (t) => {
          tools.push(t);
          (s.trace ??= {})[t.id] = t.summary;
          shown = shown ? `${shown}\n\n` : "";
          status = "자료를 찾는 중…";
          draw();
        },
      },
    });
    (s.usage ??= {})[s.messages.length - 1] = { ...result.usage, note: result.note, model: result.model };
    s.updated = Date.now();
    await saveSession(s);
    state.busy = false;
    state.sessions.sort((a, b) => b.updated - a.updated);
    renderSessions();
    renderChat();
  } catch (err) {
    state.busy = false;
    await saveSession(s);
    renderChat();
    showError(state.abort.signal.aborted ? "중단했습니다. '다시 보내기'로 이어서 받을 수 있습니다." : explain(err));
  } finally {
    state.busy = false;
    updateButtons();
    $("input").focus();
  }
}

/** Index of the last message the user typed, or -1. */
const lastUserIndex = (s) => s.messages.findLastIndex((m) => m.role === "user" && typeof m.content === "string");

function dropUsageFrom(s, index) {
  for (const key of Object.keys(s.usage || {})) if (Number(key) >= index) delete s.usage[key];
}

// --- dialogs -----------------------------------------------------------------

function fillModels() {
  const sel = $("set-model");
  const models = state.settings.models?.length ? state.settings.models : DEFAULT_MODELS;
  const ids = new Set(models.map((m) => m.id));
  const list = ids.has(state.settings.model) ? models : [{ id: state.settings.model, name: state.settings.model }, ...models];
  sel.innerHTML = list.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)} (${escapeHtml(m.id)})</option>`).join("");
  sel.value = state.settings.model;
}

function openSettings() {
  $("set-key").value = state.settings.apiKey;
  $("set-effort").value = state.settings.effort;
  $("set-fallback").checked = state.settings.fallbacks;
  $("set-base").value = state.settings.baseURL;
  $("set-models-note").textContent = "Claude Opus 5.6은 계정의 데이터 보존 기간이 30일이어야 쓸 수 있습니다.";
  fillModels();
  $("dlg-settings").showModal();
}

function drawCharList() {
  const q = $("char-filter").value.trim().toLowerCase();
  const school = $("char-school").value;
  const list = $("char-list");
  list.innerHTML = "";
  const chars = data.characters().filter(
    (c) => (!school || c.school === school) && (!q || c.ko.toLowerCase().includes(q) || c.en.toLowerCase().includes(q)),
  );
  chars.sort((a, b) => b.lines + b.sheets.length * 50 - (a.lines + a.sheets.length * 50));
  for (const c of chars) {
    const el = document.createElement("div");
    el.className = `item${state.picked === c ? " on" : ""}`;
    el.innerHTML = `<span>${escapeHtml(c.ko)}</span><small>${escapeHtml(c.school)} · 대사 ${c.lines.toLocaleString()}줄</small>`;
    el.onclick = () => {
      state.picked = c;
      $("char-picked").textContent = c.lines + c.sheets.length
        ? `${c.ko}: 스토리 대사 ${c.lines.toLocaleString()}줄, 음성 대사 묶음 ${c.sheets.length}개`
        : `${c.ko}: 수록된 대사가 없어 설정 문서만으로 말투를 잡습니다. 정확도가 낮을 수 있습니다.`;
      $("new-create").disabled = false;
      drawCharList();
    };
    list.append(el);
  }
}

async function openNew() {
  await data.loadMeta();
  const schools = [...new Set(data.characters().map((c) => c.school))].sort();
  $("char-school").innerHTML = `<option value="">전체</option>${schools.map((s) => `<option>${escapeHtml(s)}</option>`).join("")}`;
  state.picked = null;
  $("char-picked").textContent = "";
  $("new-create").disabled = true;
  drawCharList();
  $("dlg-new").showModal();
}

async function createSession() {
  const c = state.picked;
  if (!c) return;
  const btn = $("new-create");
  btn.disabled = true;
  btn.textContent = "자료 받는 중…";
  try {
    await data.loadAll();
  } catch (err) {
    btn.textContent = "시작";
    btn.disabled = false;
    $("char-picked").textContent = `자료를 받지 못했습니다: ${err.message}`;
    return;
  }
  btn.textContent = "시작";
  const userName = $("new-user").value.trim() || TEACHER;
  const scenario = $("new-scene").value.trim();
  const s = {
    id: crypto.randomUUID(),
    charId: c.id,
    name: c.ko,
    userName,
    scenario,
    // Built once: the same text is sent on every turn of this session.
    system: buildSystem(c, { userName, userNote: $("new-note").value, scenario }),
    messages: [],
    trace: {},
    usage: {},
    created: Date.now(),
    updated: Date.now(),
  };
  state.sessions.unshift(s);
  await saveSession(s);
  $("dlg-new").close();
  openSession(s);
  const who = c.given || c.ko;
  // 이/가 by whether the name ends in a final consonant.
  const josa = (who.charCodeAt(who.length - 1) - 0xac00) % 28 > 0 ? "이" : "가";
  if ($("new-first").checked) send(`(장면 시작. ${who}${josa} 먼저 말을 건다.)`);
}

// --- wiring ------------------------------------------------------------------

$("btn-new").onclick = openNew;
$("new-cancel").onclick = () => $("dlg-new").close();
$("new-create").onclick = createSession;
$("char-filter").oninput = drawCharList;
$("char-school").onchange = drawCharList;
$("btn-settings").onclick = openSettings;
$("btn-key").onclick = openSettings;
$("set-cancel").onclick = () => $("dlg-settings").close();
$("set-forget").onclick = () => {
  data.forgetKey();
  $("set-forget-note").textContent = "지웠습니다. 다음에 열 때 비밀번호를 다시 묻습니다.";
};
$("btn-about").onclick = () => $("dlg-about").showModal();
$("btn-menu").onclick = () => $("app").classList.toggle("menu");
$("btn-stop").onclick = () => state.abort?.abort();

$("set-save").onclick = () => {
  Object.assign(state.settings, {
    apiKey: $("set-key").value.trim(),
    model: $("set-model").value || DEFAULT_MODEL,
    effort: $("set-effort").value,
    fallbacks: $("set-fallback").checked,
    baseURL: $("set-base").value.trim(),
  });
  saveSettings();
  $("dlg-settings").close();
  renderChat();
};

$("set-models").onclick = async () => {
  const note = $("set-models-note");
  const apiKey = $("set-key").value.trim();
  if (!apiKey) return (note.textContent = "키를 먼저 넣어 주세요.");
  note.textContent = "불러오는 중…";
  try {
    const models = await listModels(makeClient({ apiKey, baseURL: $("set-base").value.trim() }));
    if (!models.length) throw new Error("목록이 비어 있습니다.");
    state.settings.models = models;
    fillModels();
    note.textContent = `모델 ${models.length}개를 불러왔습니다. 키가 정상입니다.`;
  } catch (err) {
    note.textContent = explain(err);
  }
};

$("composer").onsubmit = (e) => {
  e.preventDefault();
  const input = $("input");
  const text = input.value.trim();
  if (!text || state.busy) return;
  // No key yet: keep what was typed and ask for the key.
  if (!state.settings.apiKey) return openSettings();
  input.value = "";
  input.style.height = "";
  send(text);
};
$("input").onkeydown = (e) => {
  // isComposing: Enter that only confirms a Hangul syllable must not send.
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $("composer").requestSubmit();
  }
};
$("input").oninput = (e) => {
  e.target.style.height = "";
  e.target.style.height = `${Math.min(200, e.target.scrollHeight)}px`;
};

// Both buttons only ever cut the end of the history, never the middle.
$("btn-regen").onclick = () => {
  const s = state.current;
  if (!s || state.busy) return;
  const i = lastUserIndex(s);
  if (i < 0) return;
  if (!state.settings.apiKey) return openSettings();
  s.messages.length = i + 1;
  dropUsageFrom(s, i);
  send(null);
};
$("btn-undo").onclick = async () => {
  const s = state.current;
  if (!s || state.busy) return;
  const i = lastUserIndex(s);
  if (i < 0) return;
  const text = s.messages[i].content;
  s.messages.length = i;
  dropUsageFrom(s, i);
  await saveSession(s);
  renderChat();
  if (!/^\(.*\)$/s.test(text)) $("input").value = text;
};

/** Keeps the passphrase dialog up until the data opens. */
function askPassphrase() {
  const dlg = $("dlg-unlock");
  const note = $("unlock-note");
  return new Promise((resolve) => {
    dlg.oncancel = (e) => e.preventDefault();
    $("form-unlock").onsubmit = async (e) => {
      e.preventDefault();
      $("unlock-go").disabled = true;
      note.hidden = true;
      const ok = await data.unlock($("unlock-pass").value, $("unlock-keep").checked).catch(() => false);
      $("unlock-go").disabled = false;
      if (!ok) {
        note.textContent = "비밀번호가 맞지 않습니다.";
        note.hidden = false;
        return;
      }
      $("unlock-pass").value = "";
      dlg.close();
      resolve();
    };
    dlg.showModal();
  });
}

async function start() {
  state.sessions = (await tx("readonly", (store) => store.getAll())).sort((a, b) => b.updated - a.updated);
  renderSessions();
  renderChat();
  const status = $("data-status");
  try {
    if ((await data.init()).locked) await askPassphrase();
    const meta = await data.loadMeta();
    $("about-counts").textContent = `수록: 스토리 ${meta.counts.lines.toLocaleString()}줄, 음성 대사 ${meta.counts.voices.toLocaleString()}줄, 설정 문서 ${meta.counts.pages.toLocaleString()}쪽.`;
    await data.loadAll((done, total) => (status.textContent = `자료 받는 중 ${done}/${total}`));
    status.textContent = `자료 준비됨 · 캐릭터 ${meta.chars.length}명`;
  } catch (err) {
    status.textContent = `자료를 받지 못했습니다: ${err.message}. 새로고침해 주세요.`;
  }
}
start();
