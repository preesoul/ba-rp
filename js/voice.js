// Characters' lines heard aloud, through ElevenLabs with the user's own key,
// the way the Kazusa world does it: each character speaks in a voice of
// ElevenLabs' Voice Library picked for them (js/voices.js, or the user's own
// pick), a line may be translated before it is spoken, and a short cue in
// square brackets opens it to say how they speak. Only the words they say are
// read, never actions or narration. Nobody's recorded voice is cloned.

import VOICES from "./voices.js?v=73907de7ed";
import { makeClient, NO_EFFORT } from "./api.js?v=73907de7ed";

const API = "https://api.elevenlabs.io";
export const LIBRARY_URL = "https://elevenlabs.io/app/voice-library";
export const DEFAULT_VOICE_MODEL = "eleven_v4";
export const VOICE_MODELS = [
  { id: "eleven_v4", name: "Eleven v4" },
  { id: "eleven_v3", name: "Eleven v3" },
];
// The languages a line can be translated into before it is spoken. "" is as written.
export const LANGUAGES = { ja: "Japanese", ko: "Korean", en: "English", zh: "Chinese" };
export const MOODS = ["happy", "sad", "angry", "shy", "surprised"];
// Clips kept in this browser, so a line heard once is not paid for twice.
const KEEP = 200;
const TRIM = 50;

/**
 * A character's voice: {id, name, style, from}. Their own pick
 * (settings.voices[charId]: {id, name, style, off}) goes first, then the one
 * voice set for everybody (settings.voiceAll, for an account that cannot use
 * library voices), then the table's. The speaking style is theirs either way.
 */
export function voiceFor(settings, charId) {
  if (!charId) return null;
  const own = Object.hasOwn(settings.voices || {}, charId) ? settings.voices[charId] : null;
  const preset = Object.hasOwn(VOICES, charId) ? VOICES[charId] : null;
  if (own?.off) return null;
  const all = typeof settings.voiceAll === "string" ? settings.voiceAll : "";
  const id = own?.id || all || preset?.[0];
  if (!id) return null;
  return {
    id,
    name: own?.id ? own.name || own.id : all ? settings.voiceAllName || all : "",
    style: typeof own?.style === "string" ? own.style : preset?.[1] || "",
    // A style the user wrote is sent as written; the table's can be shortened.
    styleOwn: typeof own?.style === "string",
    from: own?.id ? "own" : all ? "all" : "preset",
  };
}
export const presetCount = Object.keys(VOICES).length;
export const hasPreset = (charId) => Object.hasOwn(VOICES, charId);

/** What of a reply is said aloud: the speech, without *actions*, narration or the page's own lines. */
export function spoken(text) {
  return String(text ?? "")
    .split(/\n{2,}/)
    .map((p) =>
      p
        // An action can run over a line break inside its asterisks.
        .replace(/\*[^*]*\*/g, " ")
        // So is what stands in round brackets: an aside, not something said.
        .replace(/\([^()\n]*\)|（[^（）\n]*）/g, " ")
        .split("\n")
        .filter((line) => !/^\s*\[가림[:：]/.test(line))
        // An asterisk left with no partner: what follows it on the line is an action too.
        .map((line) => line.replace(/\*.*$/, " "))
        .join(" ")
        .replace(/[`#]/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((p) => /[\p{L}\p{N}]/u.test(p))
    .join("\n");
}

// One request carries a few sentences at most: a long speech is said in pieces.
const PIECE = 600;
function pieces(text) {
  const out = [];
  let now = "";
  if (text.length <= PIECE) return [text];
  // Every character lands in a sentence: words up to their closing marks, or the words left at the end.
  for (const sentence of text.match(/[^.!?。！？…\n]*[.!?。！？…\n]+\s*|[^.!?。！？…\n]+$/g) || [text]) {
    if (now && now.length + sentence.length > PIECE) {
      out.push(now.trim());
      now = "";
    }
    now += sentence;
  }
  if (now.trim()) out.push(now.trim());
  return out;
}

// Expressive models read a short cue in square brackets and do not say it;
// older ones would read it aloud, so they are not offered.
export const takesCue = (model) => Number(/^eleven_v(\d+)/.exec(model)?.[1] ?? 0) >= 3;

/** The cue that opens a line: how they speak, then the mood of the moment. `[cheerful, shy]` */
export function speakingCue(style, mood) {
  const words = [style, mood?.replace(/[-_]+/g, " ")]
    .map((part) => part?.replace(/[[\]<>]/g, "").trim())
    .filter(Boolean)
    .join(", ");
  return words ? `[${words}]` : "";
}

// Every character of a request is paid for, the cue included, and the table's
// styles run to 57 characters on average: more than most lines. Shortened, a
// style is its first three words that say how the character sounds; the words
// about pitch stay only when there is nothing else.
const FILLER = new Set(
  "a an and the of in to from with than voice texture normal much pitched pitch range delivery shifting starting bursting".split(" "),
);
const PITCH = new Set("very slightly high higher low lower mid".split(" "));
export function shortStyle(style) {
  const words = [...new Set(String(style ?? "").toLowerCase().match(/[a-z]+/g) || [])].filter((w) => !FILLER.has(w));
  const manner = words.filter((w) => !PITCH.has(w));
  return (manner.length ? manner.slice(0, 3) : words.slice(0, 2)).join(manner.length ? ", " : " ");
}

/** The cue a line of this voice opens with, as the settings have it: settings.voiceCue is "short", "full" or "none". */
export function cueFor(settings, voice, mood) {
  if (!takesCue(settings.voiceModel || DEFAULT_VOICE_MODEL)) return "";
  const how = settings.voiceCue === "full" ? voice.style : settings.voiceCue === "none" ? "" : voice.styleOwn ? voice.style : shortStyle(voice.style);
  return speakingCue(how, mood);
}

// What this browser has sent to be spoken this month, in characters.
const USED = "barp.voice.used";
const month = () => new Date().toISOString().slice(0, 7);
export function sentThisMonth() {
  try {
    const kept = JSON.parse(localStorage.getItem(USED) || "null");
    return kept?.month === month() && Number.isFinite(kept.chars) ? kept.chars : 0;
  } catch {
    return 0;
  }
}
const count = (chars) => {
  try {
    localStorage.setItem(USED, JSON.stringify({ month: month(), chars: sentThisMonth() + chars }));
  } catch {
    // No storage: nothing is counted.
  }
};

const base = (settings) => (settings.xiBase || API).replace(/\/+$/, "");

async function problem(response) {
  const body = await response.text().catch(() => "");
  let said = body.slice(0, 200);
  try {
    const detail = JSON.parse(body).detail;
    // A refused field comes as a list: [{loc, msg, type}].
    said = typeof detail === "string" ? detail : Array.isArray(detail) ? detail.map((one) => one?.msg).filter(Boolean).join("; ") || said : detail?.message || said;
  } catch {
    // Not JSON: the text as it came.
  }
  if (response.status === 401) return "ElevenLabs 키가 거부됐습니다. 설정에서 키를 확인해 주세요.";
  if (response.status === 402)
    return /library/i.test(said)
      ? "ElevenLabs 무료 플랜에서는 라이브러리 음성을 API로 쓸 수 없습니다. 설정의 '기본 음성'에서 내 계정의 음성을 고르거나, ElevenLabs 플랜을 올려야 합니다."
      : `지금 ElevenLabs 플랜으로는 쓸 수 없습니다: ${said}`;
  if (/maximum amount of custom voices|voice_limit/i.test(body))
    return "계정의 음성 칸이 가득 찼습니다. ElevenLabs 사이트의 Voices에서 안 쓰는 음성을 지우거나 플랜을 올려야 저장할 수 있습니다.";
  if (response.status === 429) return "ElevenLabs 요청 한도에 걸렸습니다. 잠시 뒤에 다시 눌러 주세요.";
  return `ElevenLabs 오류 ${response.status}: ${said}`;
}

async function get(settings, path) {
  const response = await fetch(`${base(settings)}${path}`, { headers: { "xi-api-key": settings.xiKey } });
  if (!response.ok) throw Object.assign(new Error(await problem(response)), { status: response.status });
  return await response.json();
}

/** What the account has used and may use this period, in credits: {used, limit, tier}, or null when it does not say. */
export async function subscription(settings) {
  const got = await get(settings, "/v1/user/subscription").catch(() => null);
  return Number.isFinite(got?.character_count) && Number.isFinite(got?.character_limit)
    ? { used: got.character_count, limit: got.character_limit, tier: typeof got.tier === "string" ? got.tier : "" }
    : null;
}

/** The models that speak and take a cue, as ElevenLabs lists them now. */
export async function listVoiceModels(settings) {
  const listed = await get(settings, "/v1/models");
  return (Array.isArray(listed) ? listed : [])
    .filter((m) => m && m.can_do_text_to_speech === true && typeof m.model_id === "string" && takesCue(m.model_id))
    .map((m) => ({ id: m.model_id, name: typeof m.name === "string" && m.name ? m.name : m.model_id }));
}

const KINDS = { premade: "기본", generated: "디자인", cloned: "복제", professional: "전문" };

/** The voices of the account, the ones it can speak with: [{id, name, about}]. */
export async function listMyVoices(settings) {
  const out = [];
  let token = "";
  for (let page = 0; page < 5; page++) {
    const got = await get(settings, `/v2/voices?page_size=100&include_total_count=false${token ? `&next_page_token=${encodeURIComponent(token)}` : ""}`);
    for (const one of Array.isArray(got?.voices) ? got.voices : []) {
      if (typeof one?.voice_id !== "string" || out.some((had) => had.id === one.voice_id)) continue;
      const labels = one.labels && typeof one.labels === "object" ? one.labels : {};
      const about = [KINDS[one.category] ?? one.category, labels.gender, labels.age, labels.accent].filter((x) => typeof x === "string" && x).join(", ");
      out.push({ id: one.voice_id, name: typeof one.name === "string" && one.name ? one.name : one.voice_id, about });
    }
    token = got?.has_more && typeof got.next_page_token === "string" ? got.next_page_token : "";
    if (!token) break;
  }
  return out;
}

/**
 * The Voice Library's most used voices that match `query` (words of a name or
 * description) in `language`: one page of them, [{id, name, about, description, preview}].
 * `preview` is the sample ElevenLabs keeps of the voice, which costs nothing to hear.
 */
export async function searchLibrary(settings, query, language) {
  const params = new URLSearchParams({
    page_size: "15",
    sort: "cloned_by_count",
    ...(query.trim() ? { search: query.trim() } : {}),
    ...(language ? { language } : {}),
  });
  const found = await get(settings, `/v1/shared-voices?${params}`);
  const word = (x) => (typeof x === "string" && x.trim() ? x.trim() : "");
  return (Array.isArray(found?.voices) ? found.voices : [])
    .filter((one) => typeof one?.voice_id === "string" && /^[A-Za-z0-9]{20}$/.test(one.voice_id))
    .map((one) => ({
      id: one.voice_id,
      name: word(one.name) || one.voice_id,
      about: [one.gender, one.age, one.accent, one.language].map(word).filter(Boolean).join(", "),
      description: word(one.description).slice(0, 140),
      preview: /^https?:\/\//.test(word(one.preview_url)) ? one.preview_url : "",
    }));
}

// --- a voice made from a description -------------------------------------------
// ElevenLabs' Voice Design makes a new voice from words about how it sounds. It
// is nobody's voice: the description is of the character, never of a person.

// The design model of the same generation as the model that speaks.
export const designModel = (settings) => (/^eleven_v4/.test(settings.voiceModel || DEFAULT_VOICE_MODEL) ? "eleven_ttv_v4" : "eleven_ttv_v3");
export const DESIGN_MIN = 20;
export const DESIGN_MAX = 1000;
// What a candidate says, in the language the lines are spoken in. Each is over the 100 characters a sample needs.
const SAMPLES = {
  ja: "先生、おはようございます。今日もいい天気ですね。えっと、少しだけお時間いいですか？実は相談したいことがあって……あ、でも急ぎじゃないので、お仕事が終わってからで大丈夫です。それじゃあ、またあとで。楽しみにしていますね。",
  ko: "선생님, 안녕하세요. 오늘도 날씨가 좋네요. 저기, 잠깐 시간 괜찮으세요? 사실 상담하고 싶은 게 있어서요. 아, 그래도 급한 건 아니니까 일이 끝난 다음에 해도 괜찮아요. 그럼 이따가 봬요. 기다리고 있을게요.",
  en: "Good morning, Sensei. The weather is lovely again today, is it not? Um, do you have a moment? There is something I wanted to ask you about. Oh, but it is not urgent, so after work is fine. See you later, then.",
};

/** Words that ask for a real person's voice. A description with them is not sent. */
const A_PERSON = /성우|목소리\s*연기|voice\s*actor|voice\s*actress|seiyuu|\bCV\b|声優|sounds?\s+like|in the voice of|impression of|imitat|clone|똑같|흉내/i;
export const asksForAPerson = (description) => A_PERSON.test(description);

/** A description to start from: what the table says of how the character sounds. */
export function designDraft(charId, summary) {
  // In the order ElevenLabs' guide gives: language, who, quality, persona, emotion, then how it sounds.
  const style = Object.hasOwn(VOICES, charId) ? VOICES[charId][1] : "";
  const male = /\b(he|his|him|man|boy)\b/i.test(summary || "");
  const feel = shortStyle(style);
  return [
    "Native Japanese.",
    male ? "Male, adult." : "Female, late teens.",
    "Studio quality.",
    `Persona: ${male ? "a character of an anime-style game" : "a high-school girl of an anime-style game"}.`,
    feel ? `Emotion: ${feel}.` : "",
    style ? `${style[0].toUpperCase()}${style.slice(1)}.` : "Describe the timbre, pitch and pacing of the voice here.",
  ]
    .filter(Boolean)
    .join(" ");
}

const samples = new Set();
/**
 * Candidate voices for a description: [{id, url, seconds}], each with a sample to
 * hear. Nothing is kept on the account until one is saved.
 */
export async function designVoices(settings, description) {
  for (const url of samples) URL.revokeObjectURL(url);
  samples.clear();
  const text = SAMPLES[settings.voiceLanguage] ?? null;
  const response = await fetch(`${base(settings)}/v1/text-to-voice/design`, {
    method: "POST",
    headers: { "xi-api-key": settings.xiKey, "content-type": "application/json" },
    body: JSON.stringify({ voice_description: description, model_id: designModel(settings), ...(text ? { text } : { auto_generate_text: true }) }),
  });
  if (!response.ok) throw new Error(await problem(response));
  const got = await response.json();
  return (Array.isArray(got?.previews) ? got.previews : [])
    .filter((one) => typeof one?.generated_voice_id === "string" && typeof one.audio_base_64 === "string")
    .map((one) => {
      const bytes = Uint8Array.from(atob(one.audio_base_64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: typeof one.media_type === "string" ? one.media_type : "audio/mpeg" }));
      samples.add(url);
      return { id: one.generated_voice_id, url, seconds: Number.isFinite(one.duration_secs) ? one.duration_secs : 0 };
    });
}

/** Keeps a candidate as a voice of the account: {id, name}. */
export async function saveDesigned(settings, candidateId, name, description) {
  const response = await fetch(`${base(settings)}/v1/text-to-voice`, {
    method: "POST",
    headers: { "xi-api-key": settings.xiKey, "content-type": "application/json" },
    body: JSON.stringify({ voice_name: name, voice_description: description, generated_voice_id: candidateId }),
  });
  if (!response.ok) throw new Error(await problem(response));
  const made = await response.json();
  if (typeof made?.voice_id !== "string") throw new Error("ElevenLabs가 만든 음성의 ID를 알려 주지 않았습니다.");
  return { id: made.voice_id, name: typeof made.name === "string" && made.name ? made.name : name };
}

/** The voice id in what someone pasted: the id itself, or a Voice Library link with one. */
export function voiceIdIn(pasted) {
  const trimmed = String(pasted ?? "").trim();
  const fromLink = /[?&]voiceId=([A-Za-z0-9]{20})\b/.exec(trimmed)?.[1] ?? /\/voices?\/([A-Za-z0-9]{20})\b/.exec(trimmed)?.[1];
  if (fromLink) return fromLink;
  return /^[A-Za-z0-9]{20}$/.test(trimmed) ? trimmed : undefined;
}

/**
 * The name of a voice by id: the account's, else the library's (only the
 * library search finds a library voice not yet used here). "" when neither knows it.
 */
export async function voiceName(settings, id) {
  const own = await get(settings, `/v1/voices/${encodeURIComponent(id)}`).catch((err) => {
    if (err.status === 401) throw err;
    return null;
  });
  if (typeof own?.name === "string" && own.name) return own.name;
  const found = await get(settings, `/v1/shared-voices?page_size=5&search=${encodeURIComponent(id)}`).catch(() => null);
  const voice = (Array.isArray(found?.voices) ? found.voices : []).find((one) => one?.voice_id === id);
  return typeof voice?.name === "string" ? voice.name : "";
}

// --- translation ---------------------------------------------------------------

const translationPrompt = (language, speaker) =>
  `Translate the line you are given into ${language}, the way the character would say it aloud in a scene: natural spoken ${language} ` +
  "that keeps their tone, their level of politeness, their habits of speech and every name. Laughter and sound effects stay as sounds a voice can make. " +
  `A line that is already in ${language} comes back unchanged.` +
  (speaker
    ? `\n\nThe speaker is ${speaker}, a character of the game Blue Archive. Where you know how they talk in ${language} ` +
      "(what they call themselves, how their sentences end, what they call the teacher), use it."
    : "") +
  "\n\nAnswer with the translated line alone: no quotation marks, notes, romanisation or explanation.";

/** `line` in `into`, by the translation model, else the chat model. */
async function translate(settings, line, into, speaker, signal) {
  const model = settings.translationModel || settings.model;
  const message = await makeClient(settings).messages.create(
    {
      model,
      max_tokens: 4000,
      system: translationPrompt(LANGUAGES[into] ?? into, speaker),
      messages: [{ role: "user", content: line }],
      ...(NO_EFFORT.test(model) ? {} : { output_config: { effort: "low" } }),
    },
    { signal },
  );
  if (message.stop_reason === "refusal") throw new Error("번역 모델이 이 대사를 옮기지 않았습니다.");
  const text = (Array.isArray(message.content) ? message.content : [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
  return text || line;
}

// --- kept clips ---------------------------------------------------------------

const urls = new Map();
const making = new Map();
const db = new Promise((resolve) => {
  try {
    const open = indexedDB.open("barp-voice", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("clips", { keyPath: "key" });
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => resolve(null);
  } catch {
    resolve(null);
  }
});
const store = async (mode, run) => {
  const opened = await db;
  if (!opened) return undefined;
  return new Promise((resolve) => {
    try {
      const req = run(opened.transaction("clips", mode).objectStore("clips"));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
};

async function keyOf(parts) {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function keep(key, blob, said) {
  await store("readwrite", (clips) => clips.put({ key, blob, said, at: Date.now() }));
  const keys = (await store("readonly", (clips) => clips.getAllKeys())) || [];
  if (keys.length <= KEEP) return;
  const all = (await store("readonly", (clips) => clips.getAll())) || [];
  all.sort((a, b) => a.at - b.at);
  for (const old of all.slice(0, all.length - KEEP + TRIM)) await store("readwrite", (clips) => clips.delete(old.key));
}

/** How many clips this browser keeps. */
export const keptClips = async () => (await store("readonly", (clips) => clips.count())) ?? 0;
/** A clip that would not play is not kept: the next press makes it again. */
async function drop(url) {
  for (const [key, kept] of urls) {
    if (kept !== url) continue;
    urls.delete(key);
    URL.revokeObjectURL(url);
    await store("readwrite", (clips) => clips.delete(key));
  }
}
export async function forgetClips() {
  for (const url of urls.values()) URL.revokeObjectURL(url);
  urls.clear();
  await store("readwrite", (clips) => clips.clear());
}

/**
 * A URL that plays `item` ({charId, text, mood?, speaker?}): the kept clip, or
 * one made now. A clip is kept by model, voice, line, cue and the language it
 * was translated into, so a line is translated and spoken once.
 */
async function clipUrl(settings, item, signal) {
  const voice = voiceFor(settings, item.charId);
  if (!voice) throw new Error("이 캐릭터에는 지정된 음성이 없습니다.");
  const model = settings.voiceModel || DEFAULT_VOICE_MODEL;
  const cue = cueFor(settings, voice, item.mood);
  const into = Object.hasOwn(LANGUAGES, settings.voiceLanguage) ? settings.voiceLanguage : "";
  const key = await keyOf([model, voice.id, item.text, cue, into]);
  if (urls.has(key)) return urls.get(key);
  if (making.has(key)) return await making.get(key);
  const work = (async () => {
    let blob = (await store("readonly", (clips) => clips.get(key)))?.blob;
    if (!blob) {
      const words = into
        ? await translate(settings, item.text, into, item.speaker, signal).catch((err) => {
            if (signal?.aborted) throw err;
            throw new Error(
              err?.status === 401
                ? "대사 번역: Anthropic 키가 거부됐습니다."
                : err?.status
                  ? `대사 번역에 실패했습니다 (Anthropic 오류 ${err.status}).`
                  : /번역 모델/.test(err?.message || "")
                    ? err.message
                    : "대사 번역 요청이 연결되지 않았습니다. 네트워크를 확인해 주세요.",
            );
          })
        : item.text;
      const said = cue ? `${cue} ${words}` : words;
      const response = await fetch(`${base(settings)}/v1/text-to-speech/${encodeURIComponent(voice.id)}?output_format=mp3_44100_128`, {
        method: "POST",
        headers: { "xi-api-key": settings.xiKey, "content-type": "application/json", accept: "audio/mpeg" },
        // A language the model does not take is ignored there, not refused.
        body: JSON.stringify({ text: said, model_id: model, ...(into ? { language_code: into } : {}) }),
        signal,
      });
      if (!response.ok) throw new Error(await problem(response));
      blob = await response.blob();
      if (!blob.size) throw new Error("ElevenLabs가 빈 음성을 보냈습니다.");
      count(said.length);
      keep(key, blob, said);
    }
    const url = URL.createObjectURL(blob);
    urls.set(key, url);
    return url;
  })();
  making.set(key, work);
  try {
    return await work;
  } finally {
    making.delete(key);
  }
}

// --- playing: one voice at a time ---------------------------------------------

const audio = typeof Audio === "function" ? new Audio() : null;
let run = 0;
let abort = null;
let current = null;
let onChange = () => {};
let onError = () => {};

/** `change(item | null)` when what is being said changes; `error(message)` when a line cannot be said. */
export function watchVoice(change, error) {
  onChange = change;
  onError = error;
}
export const speaking = () => current;

export function stopVoice() {
  run++;
  abort?.abort();
  abort = null;
  if (audio) {
    audio.pause();
    audio.removeAttribute("src");
  }
  if (current) {
    current = null;
    onChange(null);
  }
}

/** Plays a voice's sample, in place of whatever was being said. What is "being said" is then {preview: url}. */
export async function hear(url) {
  stopVoice();
  if (!audio || !url) return;
  const mine = ++run;
  current = { preview: url };
  onChange(current);
  try {
    audio.src = url;
    const done = ended();
    done.catch(() => {});
    await audio.play();
    await done;
  } catch (err) {
    if (mine === run) onError(err?.name === "NotAllowedError" ? "브라우저가 재생을 막았습니다. 한 번 더 눌러 주세요." : "이 미리 듣기를 재생하지 못했습니다.");
  } finally {
    if (mine === run) {
      current = null;
      onChange(null);
    }
  }
}

const ended = () =>
  new Promise((resolve, reject) => {
    audio.onended = () => resolve();
    audio.onerror = () => reject(new Error("이 브라우저가 음성 파일을 재생하지 못했습니다."));
    audio.onpause = () => resolve();
  });

/**
 * Says `items` one after another, in place of whatever was being said. While
 * one line is heard the next is being made, and no further ahead than that.
 */
export async function say(settings, items) {
  stopVoice();
  // Each piece knows the line it is part of, which is what is shown as being said.
  const lines = items
    .filter((item) => item.text && voiceFor(settings, item.charId))
    .flatMap((item) => pieces(item.text).map((text) => ({ ...item, text, whole: item })));
  if (!audio || !settings.xiKey || !lines.length) return;
  const mine = ++run;
  abort = new AbortController();
  const { signal } = abort;
  const ready = lines.map(() => null);
  const make = (i) => (ready[i] ??= clipUrl(settings, lines[i], signal));
  try {
    for (let i = 0; i < lines.length; i++) {
      if (current !== lines[i].whole) {
        current = lines[i].whole;
        onChange(current);
      }
      const url = await make(i);
      if (mine !== run) return;
      if (i + 1 < lines.length) make(i + 1).catch(() => {});
      audio.src = url;
      const done = ended();
      done.catch(() => drop(url));
      // Heard below; a clip that cannot be decoded must not also be an unhandled rejection.
      done.catch(() => {});
      await audio.play();
      await done;
      if (mine !== run) return;
    }
  } catch (err) {
    if (mine !== run || signal.aborted) return;
    onError(
      err?.name === "NotAllowedError"
        ? "브라우저가 자동 재생을 막았습니다. 답 옆의 🔊 버튼을 눌러 주세요."
        : err?.name === "NotSupportedError"
          ? "이 브라우저가 음성 파일을 재생하지 못했습니다."
          : err instanceof TypeError
            ? "음성 서버에 연결하지 못했습니다. 네트워크를 확인해 주세요."
            : err?.message || String(err),
    );
  } finally {
    if (mine === run) {
      current = null;
      abort = null;
      onChange(null);
    }
  }
}
