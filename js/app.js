// The page: sessions, the chat log, the dialogs.

import * as data from "./data.js?v=73907de7ed";
import { buildSystem, buildFreeSystem, directorNote, findCharacter } from "./prompt.js?v=73907de7ed";
import FACES from "./faces.js?v=73907de7ed";
import { makeClient, listModels, runTurn, explain, DEFAULT_MODEL } from "./api.js?v=73907de7ed";
import * as voice from "./voice.js?v=73907de7ed";

const $ = (id) => document.getElementById(id);
// free.html: no character data and no lookups; the user writes the whole setup.
const FREE = document.documentElement.dataset.mode === "free";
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
    length: "normal",
    tone: "standard",
    teacherName: "",
    lastScenario: "",
    showThinking: true,
    fallbacks: true,
    baseURL: "",
    models: DEFAULT_MODELS,
    // Lines heard aloud: the ElevenLabs key, when to play, and the speech model.
    xiKey: "",
    voiceWhen: "auto",
    voiceModel: voice.DEFAULT_VOICE_MODEL,
    voiceModels: voice.VOICE_MODELS,
    // The language lines are spoken in ("" is as written), and the model that translates them ("" is the chat model).
    voiceLanguage: "ja",
    translationModel: "",
    // The user's own voice picks and speaking styles, by character.
    voices: {},
    // One voice of the account for every character without their own pick ("" is the table's voices), and the account's voices as last listed.
    // How much of a character's speaking style opens each line: "short", "full" or "none".
    voiceCue: "short",
    voiceAll: "",
    voiceAllName: "",
    myVoices: [],
    xiBase: "",
    ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}"),
  },
  sessions: [],
  current: null,
  busy: false,
  abort: null,
  picks: [],
};

// --- storage: sessions live in IndexedDB, settings in localStorage ----------

const db = new Promise((resolve, reject) => {
  const open = indexedDB.open(FREE ? "barp-free" : "barp", 1);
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
// The two pages share the settings: take in what another tab saved, so a later save here does not undo it.
window.addEventListener("storage", (e) => {
  if (e.key !== SETTINGS_KEY || !e.newValue) return;
  try {
    Object.assign(state.settings, JSON.parse(e.newValue));
  } catch {
    // Not ours to fix.
  }
});

// --- rendering ---------------------------------------------------------------

const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** Paragraphs, line breaks, and *actions* in italics. Nothing else is markup. */
function format(text) {
  return escapeHtml(text.trim())
    .split(/\n{2,}/)
    .map((p) => {
      // The model's own report that it held something back.
      const held = /^\[가림[:：]/.test(p) ? ' class="held"' : "";
      return `<p${held}>${p.replace(/\*([^*\n]+)\*/g, "<em>$1</em>").replace(/\n/g, "<br>")}</p>`;
    })
    .join("");
}

function thoughtHtml(thoughts) {
  const text = thoughts.join("\n\n").trim();
  if (!text) return "";
  return `<details class="trace think"><summary>생각 요약</summary><div>${escapeHtml(text).replace(/\n/g, "<br>")}</div></details>`;
}

/** A character's face, or the first letter of the name where there is no picture. */
function faceHtml(charId, name) {
  if (FACES.has(charId)) return `<img class="face" src="img/face/${encodeURIComponent(charId)}.webp" alt="" loading="lazy">`;
  return `<span class="face none">${escapeHtml([...(name || "?")].find((ch) => ch.trim()) || "?")}</span>`;
}

// A message can end with a note that changes the session's options. It is
// part of what the model reads, and is shown apart from what the user typed.
const NOTE_TAIL = /\n\n(\(연출 지시\. [^\n]*\))$/;
const splitNote = (text) => {
  const m = NOTE_TAIL.exec(text);
  return m ? [text.slice(0, m.index), m[1]] : [text, ""];
};
/** Message `i` as [what the user typed, the note the page added]. Only notes the page added are split off. */
const parts = (s, i) => (s.notes?.[i] ? splitNote(s.messages[i].content) : [s.messages[i].content, ""]);

/** The options a session is running with: those it began with, then every change announced since. */
function appliedOpts(s) {
  let opts = { length: "normal", tone: "standard", ...s.opts };
  for (const key of Object.keys(s.notes || {}).map(Number).sort((a, b) => a - b)) {
    if (key < s.messages.length) opts = { ...opts, ...s.notes[key] };
  }
  return opts;
}

/** `text` with a note added when the settings differ from what the session runs with. Records the change at `index`. */
function withNote(s, text, index) {
  const now = { length: state.settings.length, tone: state.settings.tone };
  delete s.notes?.[index];
  const note = directorNote(appliedOpts(s), now, s.mode === "free");
  if (!note) return text;
  (s.notes ??= {})[index] = now;
  return `${text}\n\n${note}`;
}

const TOOL_LABEL = { search_lore: "설정 검색", read_lore: "설정 읽기", search_lines: "대사 검색", read_scene: "장면 읽기", character_sheet: "인물 자료" };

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
      const [text, note] = parts(session, i);
      out.push({ kind: /^\(.*\)$/s.test(text.trim()) ? "note" : "user", text });
      if (note) out.push({ kind: "note", text: note });
      return;
    }
    if (m.role !== "assistant") return;
    if (!bot) out.push((bot = { kind: "bot", texts: [], tools: [], thoughts: [], end: i }));
    bot.end = i;
    for (const block of m.content) {
      if (block.type === "text" && block.text.trim()) bot.texts.push(block.text);
      if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking.trim()) bot.thoughts.push(block.thinking);
      if (block.type === "tool_use") {
        bot.tools.push({ name: block.name, input: block.input, summary: session.trace?.[block.id] });
      }
    }
  });
  return out;
}

// A paragraph that opens with a name and a colon is that person speaking.
const SPEAKER = /^([^\s:：*(\[][^:：\n*]{0,25}?)\s*[:：]\s+(?=\S)/;
const MAX_CAST = 4;

/** Who a name at the head of a paragraph is: a character, a speaker the scripts know, or nobody. */
function speakerOf(s, label) {
  if (s.mode === "free") {
    // Only the names the user listed for this chat.
    const said = label.normalize("NFC").toLowerCase();
    const name = (s.names || []).find((n) => n.toLowerCase() === said);
    return name ? { key: `name:${name}`, charId: "", name } : null;
  }
  if (!data.store.meta) return null;
  const char = findCharacter(label, true);
  if (char) return { key: char.id, charId: char.id, name: char.ko };
  return data.hasSpeaker(label) ? { key: `name:${label}`, charId: "", name: label } : null;
}

/**
 * Splits a reply into stretches by speaker: [{who: {key, charId, name}, text}].
 * Narration goes with the speech that follows it, as the replies put an
 * action before the line it belongs to.
 */
function speakerParts(s, text) {
  // In a free chat a speaker's key is their name, so the lead's unnamed and named lines fall together.
  const lead = { key: s.mode === "free" ? `name:${s.leadName}` : s.charId, charId: s.charId, name: s.leadName || s.name };
  const solo = !((s.mode === "free" ? s.names : s.cast)?.length > 1);
  const parts = [];
  let waiting = [];
  for (const para of text.trim().split(/\n{2,}/)) {
    if (!para.trim()) continue;
    const m = SPEAKER.exec(para);
    const named = m && speakerOf(s, m[1].trim());
    if (!named && (/^\*[^*]+\*$/.test(para.trim()) || /^\[가림[:：]/.test(para))) {
      waiting.push(para);
      continue;
    }
    // Speech with no name: the lead's in a one-character chat, otherwise whoever was speaking.
    const who = named || (solo ? lead : parts.at(-1)?.who || lead);
    const said = named ? para.slice(m[0].length) : para;
    if (parts.at(-1)?.who.key === who.key) parts.at(-1).paras.push(...waiting, said);
    else parts.push({ who, paras: [...waiting, said] });
    waiting = [];
  }
  if (waiting.length) {
    if (parts.length) parts.at(-1).paras.push(...waiting);
    else parts.push({ who: lead, paras: waiting });
  }
  if (!parts.length) parts.push({ who: lead, paras: [] });
  return parts.map((p) => ({ who: p.who, text: p.paras.join("\n\n") }));
}

// What the listen buttons on screen would say, by the number each one carries.
let sayItems = [];
const voiceOn = () => !!state.settings.xiKey && state.settings.voiceWhen !== "off";
const sameLine = (a, b) => !!a && !!b && a.charId === b.charId && a.text === b.text;
const sayLabel = (on) => (on ? "■" : "🔊");

/** The name a translator knows a character by. */
const speakerName = (charId) => (data.store.meta ? data.characters().find((c) => c.id === charId)?.en : "") || "";
const lineOf = (charId, text) => ({ charId, text: voice.spoken(text), speaker: speakerName(charId) });

/** A reply as what each speaker with a voice says aloud: [{charId, text, speaker}]. */
const sayable = (s, texts) =>
  speakerParts(s, texts.join("\n\n"))
    .map((p) => lineOf(p.who.charId, p.text))
    .filter((item) => voice.voiceFor(state.settings, item.charId) && item.text);

function sayButton(who, text) {
  if (!voiceOn() || !voice.voiceFor(state.settings, who.charId)) return "";
  const item = lineOf(who.charId, text);
  if (!item.text) return "";
  const on = sameLine(voice.speaking(), item);
  sayItems.push(item);
  return ` <button class="say${on ? " on" : ""}" type="button" data-say="${sayItems.length - 1}" title="이 대사 듣기" aria-label="이 대사 듣기">${sayLabel(on)}</button>`;
}

function botHtml(s, texts, tools, extra = "", thoughts = [], voiced = true) {
  const parts = speakerParts(s, texts.join("\n\n"));
  return parts
    .map(
      (p, i) =>
        `<div class="part">${faceHtml(p.who.charId, p.who.name)}<div class="col"><div class="who">${escapeHtml(p.who.name)}${voiced ? sayButton(p.who, p.text) : ""}</div>` +
        `${i ? "" : thoughtHtml(thoughts) + traceHtml(tools)}<div class="body">${p.text ? format(p.text) : ""}</div>` +
        `${i === parts.length - 1 ? extra : ""}</div></div>`,
    )
    .join("");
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
  $("btn-setup").hidden = !s;
  $("empty-key").hidden = !!state.settings.apiKey;
  if (!s) {
    $("chat-title").textContent = "";
    $("chat-sub").textContent = "";
    $("chat-face").innerHTML = "";
    return;
  }
  $("chat-title").textContent = s.name;
  $("chat-face").innerHTML = faceHtml(s.charId, s.leadName || s.name);
  // Sessions from before the user was fixed as Sensei could name another character.
  const who = s.teacherName ? `선생님: ${s.teacherName}` : s.userName && s.userName !== TEACHER ? `상대: ${s.userName}` : "";
  $("chat-sub").textContent = [who, (s.scenario || "").replace(/\s+/g, " ")].filter(Boolean).join(" · ");
  $("chat-sub").title = s.scenario || "";
  const log = $("log");
  log.innerHTML = "";
  sayItems = [];
  for (const t of turns(s)) {
    const el = document.createElement("div");
    el.className = `msg ${t.kind}`;
    if (t.kind === "bot") {
      const u = s.usage?.[t.end];
      const warn = u?.note ? `<div class="warn">${escapeHtml(u.note)}</div>` : "";
      el.innerHTML = botHtml(s, t.texts, t.tools, warn + usageLine(u), t.thoughts);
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
  $("btn-setup").disabled = !s;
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
    li.innerHTML = `${faceHtml(s.charId, s.leadName || s.name)}<div class="name"><b>${escapeHtml(s.name)}</b><span>${when}</span></div><button class="del" title="대화 지우기">✕</button>`;
    li.querySelector(".name").onclick = () => openSession(s);
    li.querySelector(".del").onclick = async (e) => {
      e.stopPropagation();
      if (state.busy || !confirm(`'${s.name}' 대화를 지울까요? 되돌릴 수 없습니다.`)) return;
      await removeSession(s.id);
      state.sessions = state.sessions.filter((x) => x !== s);
      if (state.current === s) {
        voice.stopVoice();
        state.current = null;
      }
      renderSessions();
      renderChat();
    };
    list.append(li);
  }
}

function openSession(s) {
  if (state.busy) return;
  voice.stopVoice();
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
  if (text !== null) s.messages.push({ role: "user", content: withNote(s, text, s.messages.length) });
  voice.stopVoice();
  state.busy = true;
  state.abort = new AbortController();
  renderChat();

  const live = document.createElement("div");
  live.className = "msg bot";
  $("log").append(live);
  const tools = [];
  let thought = "";
  let shown = "";
  let status = "생각하는 중…";
  const draw = () => {
    live.innerHTML = botHtml(s, shown ? [shown] : [], tools, `<div class="status">${status}</div>`, thought ? [thought] : [], false);
    $("log").scrollTop = $("log").scrollHeight;
  };
  draw();

  try {
    if (s.mode !== "free") await data.loadAll();
    const result = await runTurn({
      ...(s.mode === "free" ? { tools: [] } : {}),
      client: makeClient(state.settings),
      model: state.settings.model,
      effort: state.settings.effort,
      fallbacks: state.settings.fallbacks,
      showThinking: state.settings.showThinking,
      system: s.system,
      messages: s.messages,
      signal: state.abort.signal,
      on: {
        round: (n) => {
          status = n ? "찾은 자료를 읽는 중…" : "생각하는 중…";
          draw();
        },
        thinking: (delta) => {
          thought += delta;
        },
        text: (delta) => {
          shown += delta;
          status = "";
          draw();
        },
        reset: () => {
          shown = "";
          thought = "";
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
    // The new reply is said aloud as it arrives, each speaker in their own voice.
    if (voiceOn() && state.settings.voiceWhen === "auto" && state.current === s) {
      const last = turns(s).at(-1);
      if (last?.kind === "bot") voice.say(state.settings, sayable(s, last.texts));
    }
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
function dropNotesFrom(s, index) {
  for (const key of Object.keys(s.notes || {})) if (Number(key) >= index) delete s.notes[key];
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

function fillMyVoices() {
  const mine = Array.isArray(state.settings.myVoices) ? state.settings.myVoices : [];
  const option = (v) => `<option value="${escapeHtml(v.id)}">${escapeHtml(v.name)}${v.about ? ` (${escapeHtml(v.about)})` : ""}</option>`;
  const all = state.settings.voiceAll || "";
  const list = !all || mine.some((v) => v.id === all) ? mine : [{ id: all, name: state.settings.voiceAllName || all }, ...mine];
  $("set-voice-all").innerHTML = `<option value="">캐릭터별 지정 음성 (ElevenLabs 유료 플랜 필요)</option>` + list.map(option).join("");
  $("set-voice-all").value = all;
  $("voice-mine").innerHTML =
    `<option value="">${mine.length ? "내 계정 음성에서 고르기…" : "설정에서 '내 음성 불러오기'를 먼저 눌러 주세요"}</option>` + mine.map(option).join("");
}

function fillVoiceModels() {
  const sel = $("set-voice-model");
  const models = state.settings.voiceModels?.length ? state.settings.voiceModels : voice.VOICE_MODELS;
  const now = state.settings.voiceModel || voice.DEFAULT_VOICE_MODEL;
  const list = models.some((m) => m.id === now) ? models : [{ id: now, name: now }, ...models];
  sel.innerHTML = list.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)} (${escapeHtml(m.id)})</option>`).join("");
  sel.value = now;
}

function openSettings() {
  $("set-key").value = state.settings.apiKey;
  $("set-effort").value = state.settings.effort;
  $("set-length").value = state.settings.length;
  $("set-tone").value = state.settings.tone;
  // A stored value the list does not have leaves the box empty.
  if (!$("set-length").value) $("set-length").value = "normal";
  if (!$("set-tone").value) $("set-tone").value = "standard";
  $("set-thinking").checked = !!state.settings.showThinking;
  $("set-fallback").checked = state.settings.fallbacks;
  $("set-base").value = state.settings.baseURL;
  $("set-models-note").textContent = "Claude Opus 5.6은 계정의 데이터 보존 기간이 30일이어야 쓸 수 있습니다.";
  fillModels();
  $("set-xi-key").value = state.settings.xiKey || "";
  $("set-voice-when").value = state.settings.voiceWhen;
  if (!$("set-voice-when").value) $("set-voice-when").value = "auto";
  $("set-xi-base").value = state.settings.xiBase || "";
  fillMyVoices();
  $("set-voice-lang").value = state.settings.voiceLanguage ?? "ja";
  if ($("set-voice-lang").selectedIndex < 0) $("set-voice-lang").value = "";
  const chat = state.settings.models?.length ? state.settings.models : DEFAULT_MODELS;
  $("set-voice-translator").innerHTML =
    `<option value="">대화 모델과 같게</option>` + chat.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)}</option>`).join("");
  $("set-voice-translator").value = state.settings.translationModel || "";
  if ($("set-voice-translator").selectedIndex < 0) $("set-voice-translator").value = "";
  $("set-voice-cue").value = state.settings.voiceCue || "short";
  if ($("set-voice-cue").selectedIndex < 0) $("set-voice-cue").value = "short";
  const sent = voice.sentThisMonth();
  $("set-voice-used").textContent = `이 브라우저에서 이번 달에 음성으로 보낸 글자: ${sent.toLocaleString("ko-KR")}자 (Eleven v3·v4 정가로 약 $${(sent * 0.00008).toFixed(2)}).`;
  $("set-voice-note").textContent = `음성이 지정된 캐릭터는 ${voice.presetCount}명입니다. 한 번 만든 음성은 이 브라우저에 보관해서, 다시 들을 때는 사용량이 들지 않습니다.`;
  $("set-voice-forget-note").textContent = "";
  fillVoiceModels();
  $("dlg-settings").showModal();
}

function drawCharList() {
  const q = $("char-filter").value.trim().toLowerCase();
  const school = $("char-school").value;
  const list = $("char-list");
  list.innerHTML = "";
  // The user is always Sensei, so Sensei is not on the list.
  const chars = data.characters().filter(
    (c) => c.id !== "sensei" && (!school || c.school === school) && (!q || c.ko.toLowerCase().includes(q) || c.en.toLowerCase().includes(q)),
  );
  chars.sort((a, b) => b.lines + b.sheets.length * 50 - (a.lines + a.sheets.length * 50));
  for (const c of chars) {
    const el = document.createElement("div");
    const order = state.picks.indexOf(c);
    el.className = `item${order >= 0 ? " on" : ""}`;
    el.innerHTML =
      `${faceHtml(c.id, c.ko)}<span>${escapeHtml(c.ko)}</span>${order >= 0 ? `<b class="ord">${order ? order + 1 : "주인공"}</b>` : ""}` +
      `<small>${escapeHtml(c.school)} · 대사 ${c.lines.toLocaleString()}줄</small>`;
    el.onclick = () => {
      // A tap adds the character to the cast, a second tap takes them out.
      if (order >= 0) state.picks.splice(order, 1);
      else if (state.picks.length < MAX_CAST) state.picks.push(c);
      else return ($("char-picked").textContent = `한 번에 ${MAX_CAST}명까지 고를 수 있습니다. 나머지는 대화 중에 등장시킬 수 있습니다.`);
      describePicks();
      drawCharList();
    };
    list.append(el);
  }
}

function describePicks() {
  const picks = state.picks;
  $("new-create").disabled = !picks.length;
  if (!picks.length) return ($("char-picked").textContent = "");
  if (picks.length === 1) {
    const c = picks[0];
    return ($("char-picked").textContent = c.lines + c.sheets.length
      ? `${c.ko}: 스토리 대사 ${c.lines.toLocaleString()}줄, 음성 대사 묶음 ${c.sheets.length}개`
      : `${c.ko}: 수록된 대사가 없어 설정 문서만으로 말투를 잡습니다. 정확도가 낮을 수 있습니다.`);
  }
  const thin = picks.filter((c) => !(c.lines + c.sheets.length)).map((c) => c.ko);
  $("char-picked").textContent =
    `${picks.length}명: ${picks.map((c) => c.ko).join(", ")}. 처음 보내는 자료가 인원수만큼 늘어납니다.` +
    (thin.length ? ` 수록된 대사가 없는 인물: ${thin.join(", ")}.` : "");
}

function openNewFree() {
  $("new-title").value = "";
  $("new-names").value = "";
  $("new-scene").value = "";
  $("new-create").disabled = true;
  $("new-scene-last").hidden = !state.settings.lastFree;
  $("dlg-new").showModal();
}

async function createFreeSession() {
  const setup = $("new-scene").value.trim();
  if (!setup) return;
  // Names as the reply will carry them: no colon or asterisk, short enough to read as a name.
  const clean = (n) => n.normalize("NFC").replace(/[:：*()[\]]/g, "").trim().slice(0, 24);
  const names = [...new Set($("new-names").value.split(/[,，、]/).map(clean).filter(Boolean))].slice(0, 12);
  const opts = { length: state.settings.length, tone: state.settings.tone };
  state.settings.lastFree = setup;
  saveSettings();
  const s = {
    id: crypto.randomUUID(),
    mode: "free",
    charId: "",
    // Speech with no name on it is shown under this name.
    leadName: names[0] || "상대",
    name: $("new-title").value.trim() || names.join(", ") || setup.replace(/\s+/g, " ").slice(0, 24),
    names,
    scenario: setup,
    opts,
    // Built once: the same text is sent on every turn of this session.
    system: buildFreeSystem(setup, { names, ...opts }),
    messages: [],
    notes: {},
    trace: {},
    usage: {},
    created: Date.now(),
    updated: Date.now(),
  };
  state.sessions.unshift(s);
  await saveSession(s);
  $("dlg-new").close();
  openSession(s);
  if ($("new-first").checked) send("(장면 시작. 설정에 적힌 상황에서 상대 쪽이 먼저 시작한다.)");
}

function openSetup() {
  const s = state.current;
  if (!s) return;
  $("setup-text").textContent = s.scenario || "(적은 내용 없음)";
  $("setup-system").textContent = s.system;
  $("dlg-setup").showModal();
}

async function openNew() {
  await data.loadMeta();
  const schools = [...new Set(data.characters().map((c) => c.school))].sort();
  $("char-school").innerHTML = `<option value="">전체</option>${schools.map((s) => `<option>${escapeHtml(s)}</option>`).join("")}`;
  state.picks = [];
  describePicks();
  $("new-teacher").value = state.settings.teacherName || "";
  // A setup written for one chat does not ride along into the next unasked.
  $("new-scene").value = "";
  $("new-scene-last").hidden = !state.settings.lastScenario;
  drawCharList();
  $("dlg-new").showModal();
}

async function createSession() {
  const cast = state.picks.slice();
  const c = cast[0];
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
  const teacherName = $("new-teacher").value.trim();
  const scenario = $("new-scene").value.trim();
  const opts = { length: state.settings.length, tone: state.settings.tone };
  state.settings.teacherName = teacherName;
  if (scenario) state.settings.lastScenario = scenario;
  saveSettings();
  const s = {
    id: crypto.randomUUID(),
    charId: c.id,
    // The lead's name, and the title of the chat.
    leadName: c.ko,
    name: cast.length > 1 ? cast.map((x) => x.given || x.ko).join(", ") : c.ko,
    cast: cast.map((x) => x.id),
    teacherName,
    scenario,
    opts,
    // Built once: the same text is sent on every turn of this session.
    system: buildSystem(cast, { teacherName, scenario, ...opts }),
    messages: [],
    notes: {},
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

$("new-cancel").onclick = () => $("dlg-new").close();
$("btn-setup").onclick = openSetup;
if (FREE) {
  $("btn-new").onclick = openNewFree;
  $("new-create").onclick = createFreeSession;
  $("new-scene").oninput = () => ($("new-create").disabled = !$("new-scene").value.trim());
  $("new-scene-last").onclick = () => {
    $("new-scene").value = state.settings.lastFree || "";
    $("new-create").disabled = !$("new-scene").value.trim();
  };
} else {
  $("btn-new").onclick = openNew;
  $("new-create").onclick = createSession;
  $("new-scene-last").onclick = () => {
    $("new-scene").value = state.settings.lastScenario || "";
  };
  $("char-filter").oninput = drawCharList;
  $("char-school").onchange = drawCharList;
  $("set-forget").onclick = () => {
    data.forgetKey();
    $("set-forget-note").textContent = "지웠습니다. 다음에 열 때 비밀번호를 다시 묻습니다.";
  };
}
$("btn-settings").onclick = openSettings;
$("btn-key").onclick = openSettings;
$("set-cancel").onclick = () => $("dlg-settings").close();
$("btn-about").onclick = () => $("dlg-about").showModal();
$("btn-menu").onclick = () => $("app").classList.toggle("menu");
// On a phone the list lies over the chat: a tap anywhere outside it puts it away, and does nothing else.
$("main").addEventListener(
  "click",
  (e) => {
    if (!$("app").classList.contains("menu") || e.target.closest("#btn-menu")) return;
    e.preventDefault();
    e.stopPropagation();
    $("app").classList.remove("menu");
  },
  true,
);
$("btn-stop").onclick = () => state.abort?.abort();

$("set-save").onclick = () => {
  Object.assign(state.settings, {
    apiKey: $("set-key").value.trim(),
    model: $("set-model").value || DEFAULT_MODEL,
    effort: $("set-effort").value,
    length: $("set-length").value,
    tone: $("set-tone").value,
    showThinking: $("set-thinking").checked,
    fallbacks: $("set-fallback").checked,
    baseURL: $("set-base").value.trim(),
    xiKey: $("set-xi-key").value.trim(),
    voiceWhen: $("set-voice-when").value || "auto",
    voiceModel: $("set-voice-model").value || voice.DEFAULT_VOICE_MODEL,
    voiceLanguage: $("set-voice-lang").value,
    voiceCue: $("set-voice-cue").value,
    voiceAll: $("set-voice-all").value,
    voiceAllName: $("set-voice-all").value ? $("set-voice-all").selectedOptions[0]?.textContent.replace(/ \([^()]*\)$/, "") || "" : "",
    translationModel: $("set-voice-translator").value,
    xiBase: $("set-xi-base").value.trim(),
  });
  if (!voiceOn()) voice.stopVoice();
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

$("set-voice-mine").onclick = async () => {
  const note = $("set-voice-all-note");
  const xiKey = $("set-xi-key").value.trim();
  if (!xiKey) return (note.textContent = "ElevenLabs 키를 먼저 넣어 주세요.");
  note.textContent = "불러오는 중…";
  try {
    const mine = await voice.listMyVoices({ xiKey, xiBase: $("set-xi-base").value.trim() });
    if (!mine.length) throw new Error("계정에 음성이 없습니다.");
    const picked = $("set-voice-all").value;
    state.settings.myVoices = mine;
    fillMyVoices();
    $("set-voice-all").value = picked;
    if ($("set-voice-all").selectedIndex < 0) $("set-voice-all").value = "";
    note.textContent = `내 계정의 음성 ${mine.length}개를 불러왔습니다. 하나를 고르고 저장하면 모든 캐릭터가 그 음성으로 말합니다.`;
  } catch (err) {
    note.textContent = err instanceof TypeError ? "ElevenLabs에 연결하지 못했습니다." : err.message;
  }
};

$("set-voice-models").onclick = async () => {
  const note = $("set-voice-note");
  const xiKey = $("set-xi-key").value.trim();
  if (!xiKey) return (note.textContent = "ElevenLabs 키를 먼저 넣어 주세요.");
  note.textContent = "불러오는 중…";
  try {
    const models = await voice.listVoiceModels({ xiKey, xiBase: $("set-xi-base").value.trim() });
    if (!models.length) throw new Error("목록이 비어 있습니다.");
    state.settings.voiceModels = models;
    state.settings.voiceModel = $("set-voice-model").value || state.settings.voiceModel;
    fillVoiceModels();
    note.textContent = `음성 모델 ${models.length}개를 불러왔습니다. 키가 정상입니다.`;
    const plan = await voice.subscription({ xiKey, xiBase: $("set-xi-base").value.trim() });
    if (plan) note.textContent += ` 이번 기간 크레딧: ${plan.used.toLocaleString("ko-KR")} / ${plan.limit.toLocaleString("ko-KR")} 사용${plan.tier ? ` (${plan.tier} 플랜)` : ""}.`;
  } catch (err) {
    note.textContent = err instanceof TypeError ? "ElevenLabs에 연결하지 못했습니다." : err.message;
  }
};
$("set-voice-forget").onclick = async () => {
  voice.stopVoice();
  const had = await voice.keptClips();
  await voice.forgetClips();
  $("set-voice-forget-note").textContent = `보관한 음성 ${had}개를 지웠습니다.`;
};

// A listen button says its line; pressed while that line is being said, it stops it.
$("log").addEventListener("click", (e) => {
  const button = e.target.closest?.("[data-say]");
  const item = button && sayItems[Number(button.dataset.say)];
  if (!item) return;
  if (sameLine(voice.speaking(), item)) voice.stopVoice();
  else voice.say(state.settings, [item]);
});
// --- each character's voice: the pick, the speaking style, a line to hear it with ---

const voiceNote = (text) => ($("voice-note").textContent = text);

function drawVoice() {
  const id = $("voice-char").value;
  const own = Object.hasOwn(state.settings.voices || {}, id) ? state.settings.voices[id] : null;
  const now = voice.voiceFor(state.settings, id);
  $("voice-now").textContent = own?.off
    ? "지금: 음성 없음으로 꺼 둠"
    : !now
      ? "지금: 지정된 음성이 없습니다. 아래에 음성 ID를 넣으면 이 캐릭터도 말합니다."
      : now.from === "own"
        ? `지금: ${now.name} (직접 고른 음성)`
        : now.from === "all"
          ? `지금: ${now.name} (설정의 기본 음성, 모든 캐릭터 공통)`
          : `지금: 캐릭터별 지정 음성 (${now.id})`;
  $("voice-mine").value = "";
  $("voice-style").value = now?.style ?? (typeof own?.style === "string" ? own.style : "");
  const cue = now ? voice.cueFor(state.settings, now, $("voice-mood").value || undefined) : "";
  $("voice-cue-now").textContent = now ? (cue ? `지금 대사 앞에 붙는 지시: ${cue} (${cue.length + 1}자)` : "지금 대사 앞에 붙는 지시: 없음") : "";
  $("voice-reset").disabled = !own;
  $("voice-off").disabled = !!own?.off || (!now && !own);
  $("voice-test").disabled = !now || !state.settings.xiKey;
}

/** Changes one character's own settings; with nothing left of them, the table's voice is theirs again. */
function setVoice(id, change) {
  const voices = { ...(state.settings.voices || {}) };
  const next = change ? { ...(Object.hasOwn(voices, id) ? voices[id] : {}), ...change } : {};
  for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
  if (Object.keys(next).length) voices[id] = next;
  else delete voices[id];
  state.settings.voices = voices;
  saveSettings();
  voice.stopVoice();
  drawVoice();
  renderChat();
}

async function openVoices() {
  await data.loadMeta();
  const cast = new Set(state.current?.cast || (state.current?.charId ? [state.current.charId] : []));
  const option = (c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.ko)}${voice.voiceFor(state.settings, c.id) ? "" : " (음성 없음)"}</option>`;
  const all = data.characters().filter((c) => c.id !== "sensei").sort((a, b) => a.ko.localeCompare(b.ko, "ko"));
  const here = all.filter((c) => cast.has(c.id));
  $("voice-char").innerHTML =
    (here.length ? `<optgroup label="이 대화">${here.map(option).join("")}</optgroup>` : "") +
    `<optgroup label="전체">${all.filter((c) => !cast.has(c.id)).map(option).join("")}</optgroup>`;
  if (state.current?.charId && cast.has(state.current.charId)) $("voice-char").value = state.current.charId;
  $("voice-paste").value = "";
  voiceNote(state.settings.xiKey ? "" : "설정에 ElevenLabs API 키를 넣어야 들을 수 있습니다.");
  drawVoice();
  $("dlg-voice").showModal();
}

$("set-voices").onclick = () => {
  // What is typed in the settings box is kept first, so the key in it can be used at once.
  $("set-save").onclick();
  openVoices();
};
$("voice-char").onchange = () => {
  voice.stopVoice();
  voiceNote("");
  drawVoice();
};
$("voice-pick").onclick = async () => {
  const charId = $("voice-char").value;
  const id = voice.voiceIdIn($("voice-paste").value);
  if (!id) return voiceNote("ElevenLabs 음성 ID(영문과 숫자 20자)나 음성 라이브러리의 링크를 넣어 주세요.");
  voiceNote("음성을 확인하는 중…");
  let name = "";
  try {
    if (state.settings.xiKey) name = await voice.voiceName(state.settings, id);
  } catch (err) {
    return voiceNote(err instanceof TypeError ? "ElevenLabs에 연결하지 못했습니다." : err.message);
  }
  setVoice(charId, { id, name: name || id, off: undefined });
  $("voice-paste").value = "";
  voiceNote(name ? `'${name}' 음성으로 바꿨습니다.` : "음성을 바꿨습니다. 이름은 확인하지 못했으니 들어 보기로 확인해 주세요.");
};
$("voice-mine").onchange = () => {
  const id = $("voice-mine").value;
  const picked = (state.settings.myVoices || []).find((v) => v.id === id);
  if (!picked) return;
  setVoice($("voice-char").value, { id, name: picked.name, off: undefined });
  voiceNote(`'${picked.name}' 음성으로 바꿨습니다.`);
};
$("voice-mood").onchange = () => drawVoice();

// The Voice Library, searched from here: a sample of each voice to hear for nothing, and one press to give it to the character.
let found = [];
function drawFound() {
  const now = voice.speaking()?.preview;
  $("voice-found").innerHTML = found
    .map(
      (v, i) =>
        `<li><div><b>${escapeHtml(v.name)}</b>${v.about ? ` <small>${escapeHtml(v.about)}</small>` : ""}${v.description ? `<small class="desc">${escapeHtml(v.description)}</small>` : ""}</div>` +
        `<div class="row">${v.preview ? `<button type="button" data-preview="${i}" aria-label="미리 듣기">${now === v.preview ? "■" : "▶"}</button>` : ""}<button type="button" data-apply="${i}">적용</button></div></li>`,
    )
    .join("");
}
$("voice-find-go").onclick = async () => {
  if (!state.settings.xiKey) return voiceNote("설정에 ElevenLabs API 키를 넣어야 찾을 수 있습니다.");
  voiceNote("라이브러리에서 찾는 중…");
  try {
    found = await voice.searchLibrary(state.settings, $("voice-find").value, $("voice-find-lang").value);
    voiceNote(found.length ? `${found.length}개를 찾았습니다. ▶ 미리 듣기는 크레딧이 들지 않습니다.` : "맞는 음성이 없습니다. 영어 단어로, 또는 언어를 '전체'로 바꿔서 찾아 보세요.");
  } catch (err) {
    found = [];
    voiceNote(err instanceof TypeError ? "ElevenLabs에 연결하지 못했습니다." : err.message);
  }
  drawFound();
};
$("voice-found").addEventListener("click", (e) => {
  const hearIt = e.target.closest("[data-preview]");
  const apply = e.target.closest("[data-apply]");
  if (hearIt) {
    const url = found[Number(hearIt.dataset.preview)]?.preview;
    if (voice.speaking()?.preview === url) voice.stopVoice();
    else voice.hear(url);
  } else if (apply) {
    const picked = found[Number(apply.dataset.apply)];
    if (!picked) return;
    setVoice($("voice-char").value, { id: picked.id, name: picked.name, off: undefined });
    voiceNote(`'${picked.name}' 음성으로 바꿨습니다. 아래 들어 보기로 대사를 확인해 보세요.`);
  }
});
// A new voice from a description of the character. Candidates cost credits to make and are heard here; one is kept on the account when chosen.
let designed = [];
let designedFor = "";
function drawDesigned() {
  const now = voice.speaking()?.preview;
  $("voice-designed").innerHTML = designed
    .map(
      (v, i) =>
        `<li><div><b>후보 ${i + 1}</b>${v.seconds ? ` <small>${v.seconds.toFixed(1)}초</small>` : ""}</div>` +
        `<div class="row"><button type="button" data-preview="${i}" aria-label="후보 듣기">${now === v.url ? "■" : "▶"}</button><button type="button" data-keep="${i}">이 음성으로</button></div></li>`,
    )
    .join("");
}
const designText = () => $("voice-design").value.replace(/\s+/g, " ").trim();
$("voice-design-draft").onclick = () => {
  const id = $("voice-char").value;
  $("voice-design").value = voice.designDraft(id, data.characters().find((c) => c.id === id)?.summary);
  voiceNote("초안을 채웠습니다. 캐릭터의 톤, 높낮이, 말하는 속도에 맞게 고친 뒤 후보를 만드세요.");
};
$("voice-design-go").onclick = async () => {
  const description = designText();
  if (!state.settings.xiKey) return voiceNote("설정에 ElevenLabs API 키를 넣어야 만들 수 있습니다.");
  if (description.length < voice.DESIGN_MIN) return voiceNote(`묘사를 ${voice.DESIGN_MIN}자 이상 적어 주세요. '초안 채우기'로 시작할 수 있습니다.`);
  if (description.length > voice.DESIGN_MAX) return voiceNote(`묘사는 ${voice.DESIGN_MAX}자까지입니다.`);
  if (voice.asksForAPerson(description)) return voiceNote("실존 인물이나 성우의 목소리를 따라 하라는 묘사로는 만들지 않습니다. 캐릭터의 톤과 말투만 적어 주세요.");
  $("voice-design-go").disabled = true;
  voiceNote("후보를 만드는 중… 20초쯤 걸릴 수 있습니다.");
  try {
    voice.stopVoice();
    designed = await voice.designVoices(state.settings, description);
    designedFor = description;
    voiceNote(designed.length ? `후보 ${designed.length}개를 만들었습니다. 들어 보고 하나를 고르면 내 계정에 저장되고 이 캐릭터의 음성이 됩니다.` : "후보가 만들어지지 않았습니다. 묘사를 바꿔 다시 해 보세요.");
  } catch (err) {
    designed = [];
    voiceNote(err instanceof TypeError ? "ElevenLabs에 연결하지 못했습니다." : err.message);
  } finally {
    $("voice-design-go").disabled = false;
  }
  drawDesigned();
};
$("voice-designed").addEventListener("click", async (e) => {
  const hearIt = e.target.closest("[data-preview]");
  const keep = e.target.closest("[data-keep]");
  if (hearIt) {
    const url = designed[Number(hearIt.dataset.preview)]?.url;
    if (voice.speaking()?.preview === url) voice.stopVoice();
    else voice.hear(url);
  } else if (keep && !keep.disabled) {
    const picked = designed[Number(keep.dataset.keep)];
    const charId = $("voice-char").value;
    const who = data.characters().find((c) => c.id === charId);
    if (!picked || !who) return;
    for (const button of $("voice-designed").querySelectorAll("[data-keep]")) button.disabled = true;
    voiceNote("음성을 저장하는 중…");
    try {
      const made = await voice.saveDesigned(state.settings, picked.id, `BA ${who.en}`.slice(0, 60), designedFor);
      state.settings.myVoices = [{ id: made.id, name: made.name, about: "디자인" }, ...(state.settings.myVoices || []).filter((v) => v.id !== made.id)];
      designed = [];
      setVoice(charId, { id: made.id, name: made.name, off: undefined });
      fillMyVoices();
      voiceNote(`'${made.name}' 음성을 내 계정에 저장하고 이 캐릭터에 적용했습니다. 아래 들어 보기로 대사를 확인해 보세요.`);
    } catch (err) {
      voiceNote(err instanceof TypeError ? "ElevenLabs에 연결하지 못했습니다." : err.message);
    }
    drawDesigned();
  }
});

// Enter in a field of this box does that field's work, and does not close the box.
for (const [field, button] of [["voice-find", "voice-find-go"], ["voice-paste", "voice-pick"], ["voice-line", "voice-test"]]) {
  $(field).addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    $(button).click();
  });
}
$("voice-style-save").onclick = () => {
  setVoice($("voice-char").value, { style: $("voice-style").value.replace(/\s+/g, " ").trim() });
  voiceNote("말투 지시를 저장했습니다.");
};
$("voice-reset").onclick = () => {
  setVoice($("voice-char").value, null);
  voiceNote("기본값으로 되돌렸습니다.");
};
$("voice-off").onclick = () => {
  setVoice($("voice-char").value, { off: true });
  voiceNote("이 캐릭터는 소리 없이 글만 나옵니다.");
};
$("voice-test").onclick = () => {
  const charId = $("voice-char").value;
  const item = { ...lineOf(charId, $("voice-line").value.trim() || $("voice-line").placeholder), mood: $("voice-mood").value || undefined };
  if (sameLine(voice.speaking(), item)) return voice.stopVoice();
  voiceNote("");
  voice.say(state.settings, [item]);
};
$("dlg-voice").addEventListener("close", () => voice.stopVoice());

voice.watchVoice(
  (now) => {
    $("voice-test").textContent = now && !now.preview && $("dlg-voice").open ? "■" : "▶";
    if ($("dlg-voice").open) {
      drawFound();
      drawDesigned();
    }
    for (const button of $("log").querySelectorAll("[data-say]")) {
      const on = sameLine(now, sayItems[Number(button.dataset.say)]);
      button.classList.toggle("on", on);
      button.textContent = sayLabel(on);
    }
  },
  (message) => ($("dlg-voice").open ? voiceNote(message) : showError(`음성: ${message}`)),
);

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
  dropNotesFrom(s, i + 1);
  // The last typed message is the end of the history again, so it can take a changed setting.
  s.messages[i].content = withNote(s, parts(s, i)[0], i);
  send(null);
};
$("btn-undo").onclick = async () => {
  const s = state.current;
  if (!s || state.busy) return;
  const i = lastUserIndex(s);
  if (i < 0) return;
  const text = parts(s, i)[0];
  voice.stopVoice();
  s.messages.length = i;
  dropUsageFrom(s, i);
  dropNotesFrom(s, i);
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
  if (FREE) {
    status.textContent = "자료 없이, 직접 쓴 설정으로 대화합니다";
    return;
  }
  try {
    if ((await data.init()).locked) await askPassphrase();
    const meta = await data.loadMeta();
    // Speakers' names in the log can be matched to faces now.
    if (state.current) renderChat();
    $("about-counts").textContent = `수록: 스토리 ${meta.counts.lines.toLocaleString()}줄, 음성 대사 ${meta.counts.voices.toLocaleString()}줄, 설정 문서 ${meta.counts.pages.toLocaleString()}쪽.`;
    await data.loadAll((done, total) => (status.textContent = `자료 받는 중 ${done}/${total}`));
    status.textContent = `자료 준비됨 · 캐릭터 ${meta.chars.length}명`;
  } catch (err) {
    status.textContent = `자료를 받지 못했습니다: ${err.message}. 새로고침해 주세요.`;
  }
}
start();
