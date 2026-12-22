// Loads the data files and answers the lookups the chat needs.
// Everything is held in memory: about 20 MB of text, searched by plain scans.

const BASE = new URL("../data/", import.meta.url);

export const store = {
  meta: null,
  wiki: null,
  voices: null,
  stories: {},
  loaded: false,
};

const index = {
  speakerId: new Map(),
  bySpeaker: new Map(), // speaker id -> [[story, row], ...]
  pageById: new Map(),
  hay: [], // per wiki page: lowercased name+aliases, summary, body
};

// The published data is encrypted: pack.json lists the files and how the key
// is made from the passphrase. Without pack.json the files are plain JSON
// (a local build).
let pack = null;
let key = null;
const KEY_SLOT = "barp.datakey";
const CHECK = "kivotos";

const fromB64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const toB64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));

async function open(sealed) {
  return crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.slice(0, 12) }, key, sealed.slice(12));
}

async function keyFits(candidate) {
  const before = key;
  key = candidate;
  try {
    const plain = new TextDecoder().decode(await open(fromB64(pack.check)));
    if (plain === CHECK) return true;
  } catch {
    // Wrong key: AES-GCM refuses to decrypt.
  }
  key = before;
  return false;
}

/** Finds out whether the data is locked. -> {locked} */
export async function init() {
  if (!globalThis.crypto?.subtle) throw new Error("이 주소에서는 자료를 풀 수 없습니다 (https 주소로 열어 주세요)");
  const res = await fetch(new URL("pack.json", BASE));
  if (res.status === 404) return { locked: false };
  if (!res.ok) throw new Error(`pack.json: ${res.status}`);
  pack = await res.json();
  if (!pack.wrap) throw new Error("비밀번호가 아직 정해지지 않았습니다");
  const saved = localStorage.getItem(KEY_SLOT);
  if (saved) {
    try {
      const candidate = await crypto.subtle.importKey("raw", fromB64(saved), "AES-GCM", true, ["decrypt"]);
      if (await keyFits(candidate)) return { locked: false };
    } catch {
      // A key saved for an older pack.
    }
    localStorage.removeItem(KEY_SLOT);
  }
  return { locked: true };
}

/** Tries a passphrase. `remember` keeps the derived key in this browser. -> true when it opens the data. */
export async function unlock(passphrase, remember) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase.normalize("NFC")), "PBKDF2", false, ["deriveKey"]);
  // The passphrase opens the wrapped data key; the data key opens the files.
  const kek = await crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: fromB64(pack.wrap.salt), iterations: pack.wrap.rounds },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
  let candidate;
  try {
    const sealed = fromB64(pack.wrap.key);
    const raw = await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.slice(0, 12) }, kek, sealed.slice(12));
    candidate = await crypto.subtle.importKey("raw", raw, "AES-GCM", true, ["decrypt"]);
  } catch {
    return false;
  }
  if (!(await keyFits(candidate))) return false;
  if (remember) localStorage.setItem(KEY_SLOT, toB64(await crypto.subtle.exportKey("raw", candidate)));
  return true;
}

export function forgetKey() {
  localStorage.removeItem(KEY_SLOT);
}

async function getJson(name) {
  const res = await fetch(new URL(pack ? pack.files[name] : name, BASE));
  if (!res.ok) throw new Error(`${name}: ${res.status}`);
  if (!pack) return res.json();
  const packed = await open(new Uint8Array(await res.arrayBuffer()));
  const text = new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(text).json();
}

let metaPromise;
export function loadMeta() {
  metaPromise ??= getJson("meta.json").then((meta) => {
    store.meta = meta;
    meta.speakers.forEach((name, i) => index.speakerId.set(name, i));
    return meta;
  });
  metaPromise.catch(() => (metaPromise = undefined));
  return metaPromise;
}

let allPromise;
/** Loads every data file once. onProgress(done, total) is called as files arrive. */
export function loadAll(onProgress = () => {}) {
  allPromise ??= (async () => {
    const meta = await loadMeta();
    const names = ["voices.json", "wiki.json"];
    for (let i = 0; i < meta.chunks; i++) names.push(`lines-${i}.json`);
    let done = 0;
    onProgress(done, names.length);
    const parts = await Promise.all(
      names.map((name) =>
        getJson(name).then((json) => {
          onProgress(++done, names.length);
          return json;
        }),
      ),
    );
    store.voices = parts[0];
    store.wiki = parts[1];
    for (const chunk of parts.slice(2)) Object.assign(store.stories, chunk);
    for (const page of store.wiki) {
      index.pageById.set(page.id, page);
      index.hay.push({
        names: [page.name, page.ko || "", page.given || "", ...page.aliases].filter(Boolean).map((n) => n.toLowerCase()),
        id: page.id.toLowerCase(),
        summary: page.summary.toLowerCase(),
        body: page.body.toLowerCase(),
      });
    }
    for (const [story, rows] of Object.entries(store.stories)) {
      rows.forEach((row, r) => {
        if (row[1] < 0) return;
        let list = index.bySpeaker.get(row[1]);
        if (!list) index.bySpeaker.set(row[1], (list = []));
        list.push([Number(story), r]);
      });
    }
    store.loaded = true;
  })();
  allPromise.catch(() => (allPromise = undefined));
  return allPromise;
}

export const characters = () => store.meta.chars;
export const characterById = (id) => store.meta.chars.find((c) => c.id === id);
export const page = (id) => index.pageById.get(id);
// The words speaker labels are made of, with a trailing A / B / 2 taken off: every word, and the last word of each label.
let labelWords = null;
const NOT_PEOPLE = new Set(["시간", "장소", "날짜", "제목", "메모", "자막"]);
const bare = (word) => word.replace(/[A-Z0-9]{1,2}$/, "") || word;
/**
 * True when `name` reads as someone the scripts could have speaking: a speaker
 * label as it stands, or a short name built from the words of such labels and
 * ending the way one ends (헬멧단 불량배, 불량배 A). An ordinary word that only
 * begins some label (하나, 문제, 학생 수) is not a speaker.
 */
export function hasSpeaker(name) {
  // Labels the scripts use for captions, not people.
  if (NOT_PEOPLE.has(name)) return false;
  if (index.speakerId.has(name)) return true;
  if (name.length > 14 || !/^[가-힣A-Za-z0-9 ]+$/.test(name)) return false;
  if (!labelWords) {
    labelWords = { any: new Set(), last: new Set() };
    for (const label of store.meta.speakers) {
      const words = label.split(/\s+/).map(bare);
      words.forEach((w) => labelWords.any.add(w));
      labelWords.last.add(words.at(-1));
    }
  }
  const words = name.split(/\s+/).map(bare).filter(Boolean);
  const said = words.filter((w) => !/^[A-Z0-9]{1,2}$/.test(w));
  return said.length > 0 && said.every((w) => w.length >= 2 && labelWords.any.has(w)) && labelWords.last.has(said.at(-1));
}
export const speakerName = (id) => (id < 0 ? null : store.meta.speakers[id]);
export const storyTitle = (story) => {
  const s = store.meta.stories[story];
  return s ? `${s.src} / ${s.title}` : "";
};
export const refOf = (story, row) => `S${story}:${row}`;

/** "S12:345" -> [12, 345], or null. */
export function parseRef(ref) {
  const m = /^S?(\d+):(\d+)$/i.exec(String(ref).trim());
  if (!m) return null;
  const story = Number(m[1]);
  const row = Number(m[2]);
  return store.stories[story]?.[row] ? [story, row] : null;
}

/** The name the scripts use for whoever `who` means (a given name, a full name, an English name). */
export function resolveSpeakers(who) {
  const q = who.trim();
  if (!q) return [];
  if (index.speakerId.has(q)) return [index.speakerId.get(q)];
  const lower = q.toLowerCase();
  const chars = store.meta.chars;
  // A character named outright is that character, lines or no lines: a
  // character with no lines must not turn into someone whose name contains theirs.
  let char = chars.find((c) => c.ko === q || c.given === q || c.en.toLowerCase() === lower || c.id === lower);
  if (!char) {
    // One word of an English name counts only when it points at one person.
    const byWord = chars.filter((c) => c.en.toLowerCase().split(" ").includes(lower));
    if (byWord.length === 1) char = byWord[0];
  }
  if (char) {
    // The scripts label most characters by given name, a few by the whole name.
    const label = [char.given, char.ko, char.en].find((n) => n && index.speakerId.has(n));
    return label ? [index.speakerId.get(label)] : [];
  }
  // Not a character: a mob or a group, matched as a whole word of the label (불량배 -> 불량배A, 불량배 B).
  const ids = [];
  store.meta.speakers.forEach((name, i) => {
    if (name.startsWith(q) && !/[가-힣A-Za-z]/.test(name.charAt(q.length))) ids.push(i);
  });
  return ids.slice(0, 20);
}

const SPOKEN = new Set(["d", "m"]);

/** Every spoken line of one speaker, as [story, row] pairs in script order. */
export function linesOf(given) {
  const id = index.speakerId.get(given);
  if (id === undefined) return [];
  return (index.bySpeaker.get(id) || []).filter(([s, r]) => SPOKEN.has(store.stories[s][r][0]));
}

export const rowAt = (story, row) => store.stories[story][row];

/** Picks `count` items spread evenly over a list. */
export function spread(list, count) {
  if (list.length <= count) return list.slice();
  const out = [];
  for (let i = 0; i < count; i++) out.push(list[Math.floor(((i + 0.5) * list.length) / count)]);
  return out;
}

const terms = (query) => query.toLowerCase().split(/\s+/).filter(Boolean);

/**
 * Finds script lines. With a query: lines holding every word, then lines
 * holding most of them. With only a speaker: a spread of that speaker's lines.
 */
export function searchLines({ query = "", speaker = "", limit = 12 }) {
  const words = terms(query);
  const ids = speaker ? resolveSpeakers(speaker) : null;
  if (speaker && !ids.length) return { hits: [], total: 0, unknownSpeaker: true };
  let pool;
  if (ids) {
    pool = ids.flatMap((id) => index.bySpeaker.get(id) || []);
  } else {
    pool = [];
    for (const [story, rows] of Object.entries(store.stories)) {
      for (let r = 0; r < rows.length; r++) if (rows[r][0] !== "h") pool.push([Number(story), r]);
    }
  }
  if (!words.length) {
    const spoken = pool.filter(([s, r]) => {
      const row = store.stories[s][r];
      return SPOKEN.has(row[0]) && row[2].length >= 8;
    });
    return { hits: spread(spoken, limit), total: spoken.length };
  }
  const scored = [];
  for (const ref of pool) {
    const text = store.stories[ref[0]][ref[1]][2].toLowerCase();
    let n = 0;
    for (const w of words) if (text.includes(w)) n++;
    if (n) scored.push([n, ref]);
  }
  const best = Math.max(0, ...scored.map(([n]) => n));
  const all = scored.filter(([n]) => n === best).map(([, ref]) => ref);
  return { hits: spread(all, limit), total: all.length, partial: best < words.length };
}

/** Rows around one line of a story. */
export function scene(story, row, before = 6, after = 10) {
  const rows = store.stories[story];
  const from = Math.max(0, row - before);
  const to = Math.min(rows.length, row + after + 1);
  return { from, to, total: rows.length, rows: rows.slice(from, to) };
}

// The wiki is in English. These let a Korean query still find the page.
const GLOSSARY = {
  키보토스: "kivotos", 샬레: "schale", 트리니티: "trinity", 게헨나: "gehenna", 밀레니엄: "millennium",
  아비도스: "abydos", 백귀야행: "hyakkiyako", 산해경: "shanhaijing", 붉은겨울: "red winter", 발키리: "valkyrie",
  싯딤: "shittim", 데카그라마톤: "decagrammaton", 무명사제: "nameless priests", 총력전: "total assault",
  아리우스: "arius", 하이랜더: "highlander", 와일드헌트: "wild hunt", 연방학생회: "general student council",
  총학생회: "general student council", 선도부: "prefect team", 만마전: "pandemonium society", 티파티: "tea party",
  정의실현부: "justice task force", 시스터후드: "sisterhood", 세미나: "seminar", 대책위원회: "foreclosure task force",
  디저트부: "after-school sweets club", 싯딤의상자: "shittim chest", 흥신소: "problem solver", 게임개발부: "game development", 카이저: "kaiser",
  게마트리아: "gematria", 에덴조약: "eden treaty", 블랙마켓: "black market", 헬멧단: "helmet gang",
};

/** Finds wiki pages. Returns [{page, snippet}], best first. */
export function searchWiki(query, limit = 6) {
  let words = terms(query);
  if (!words.length) return [];
  words = words.flatMap((w) => {
    const extra = Object.entries(GLOSSARY).filter(([ko]) => w.includes(ko)).map(([, en]) => en);
    return [w, ...extra];
  });
  // The query as one phrase, in its own words and in the glossary's.
  const phrases = new Set([query.trim().toLowerCase()]);
  for (const [ko, en] of Object.entries(GLOSSARY)) if (query.replace(/\s+/g, "").includes(ko)) phrases.add(en);
  const scored = [];
  store.wiki.forEach((p, i) => {
    const h = index.hay[i];
    let score = 0;
    let at = -1;
    for (const phrase of phrases) {
      // The page that is the thing asked about, ahead of pages that mention it.
      const slug = phrase.replace(/[ -]/g, "_");
      if (h.names.includes(phrase) || h.id === slug || h.id === `${slug}_school` || h.id === `${slug}_academy`) score += 300;
      else if (h.names.some((n) => n.startsWith(`${phrase} `)) || h.id.startsWith(slug)) score += 120;
    }
    for (const w of words) {
      if (h.names.includes(w)) score += 100;
      else if (h.names.some((n) => n.split(" ").includes(w))) score += h.names[0].split(" ").includes(w) ? 70 : 50;
      else if (h.names.some((n) => n.includes(w))) score += 25;
      if (h.summary.includes(w)) score += 10;
      const pos = h.body.indexOf(w);
      if (pos >= 0) {
        score += 3 + Math.min(5, h.body.split(w).length - 2);
        if (at < 0) at = pos;
      }
    }
    if (score) scored.push([score, p, at]);
  });
  scored.sort((a, b) => b[0] - a[0]);
  return scored.slice(0, limit).map(([, p, at]) => ({
    page: p,
    snippet: at < 0 ? "" : p.body.slice(Math.max(0, at - 120), at + 240).replace(/\s+/g, " ").trim(),
  }));
}

/** Voice lines of a character: [{sheet, kind, text}], the plain outfit first. */
export function voiceLines(given) {
  const char = store.meta.chars.find((c) => c.given === given);
  const out = [];
  for (const sheet of char?.sheets || []) {
    for (const [kind, text] of store.voices[sheet] || []) out.push({ sheet, kind, text });
  }
  return out;
}
