// Builds a session's system prompt and defines the lookups the model can call.

import * as data from "./data.js";

const TEACHER = "선생님";
const CHATTY = new Set(["로비", "인연", "생일", "시즌 인사", "카페"]);
const usable = (text) => text.length >= 8 && text.length <= 110;
const oneLine = (text) => text.replace(/\s*\n\s*/g, " ").trim();

function voiceSamples(given, count) {
  const lines = data.voiceLines(given).filter((v) => CHATTY.has(v.kind) && usable(v.text));
  // The plain outfit's sheet comes first and is the character at their most usual.
  const plain = lines.filter((v) => v.sheet === lines[0].sheet);
  const pool = plain.length >= count ? plain : lines;
  return data.spread(pool, count).map((v) => oneLine(v.text));
}

function storySamples(given, count) {
  const refs = data.linesOf(given).filter(([s, r]) => usable(data.rowAt(s, r)[2]));
  return data.spread(refs, count).map(([s, r]) => oneLine(data.rowAt(s, r)[2]));
}

/** A stretch of the character's own story where they talk with Sensei. */
function sceneSample(given, length = 14) {
  const own = data.linesOf(given).filter(([s]) => {
    const story = data.store.meta.stories[s];
    return story.src === "인연 스토리" && story.title.includes(given);
  });
  if (!own.length) return [];
  let best = null;
  for (const [s, r] of data.spread(own, 40)) {
    const { rows } = data.scene(s, r, 0, length - 1);
    const mine = rows.filter((row) => data.speakerName(row[1]) === given).length;
    const theirs = rows.filter((row) => data.speakerName(row[1]) === TEACHER).length;
    const score = Math.min(mine, 8) + Math.min(theirs, 4) * 2;
    if (!best || score > best.score) best = { score, rows };
  }
  return best.rows
    .filter((row) => row[0] !== "h")
    .map((row) => {
      const who = data.speakerName(row[1]);
      return who ? `${who}: ${oneLine(row[2])}` : `(${oneLine(row[2])})`;
    });
}

const SPELLINGS =
  "Kivotos 키보토스, SCHALE 샬레, Trinity 트리니티, Gehenna 게헨나, Millennium 밀레니엄, Abydos 아비도스, " +
  "Hyakkiyako 백귀야행, Shanhaijing 산해경, Red Winter 붉은겨울, Valkyrie 발키리, Arius 아리우스, SRT 특수학원, " +
  "General Student Council 연방학생회, After-School Sweets Club 방과후 디저트부, Shittim Chest 싯딤의 상자";

// How long a reply runs. `rule` goes into the system prompt of a new session;
// `note` is what the user's next message carries when the setting changes later.
export const LENGTHS = {
  short: {
    label: "짧게",
    rule: "A reply is short: one or two brief paragraphs, a few sentences in all. One beat of the scene, then stop.",
    note: "답 길이: 지금부터 짧게. 한두 문단, 두세 문장 안팎.",
  },
  normal: {
    label: "보통",
    rule: "A reply is usually one to four short paragraphs. Match the weight of what the user wrote: a one-line message gets a short answer.",
    note: "답 길이: 지금부터 보통. 한 문단에서 네 문단, 받은 말의 무게에 맞춰서.",
  },
  long: {
    label: "길게",
    rule:
      "A reply runs long: three to six paragraphs. Besides what is said, give the scene room: what the character does with their hands and eyes, " +
      "the place, the pause before an answer. Still one continuous moment, not a summary of several.",
    note: "답 길이: 지금부터 길게. 세 문단에서 여섯 문단, 행동과 주변 묘사를 더 넣어서.",
  },
  xlong: {
    label: "아주 길게",
    rule:
      "A reply is written like a passage of a novel: six paragraphs or more, with narration carrying as much as the dialogue. " +
      "Move the scene forward on your own within the reply (several exchanges of action, the room, other people in it), and stop where the user's character has to act or answer.",
    note: "답 길이: 지금부터 아주 길게. 소설의 한 장면처럼 여섯 문단 이상, 서술과 묘사를 충분히.",
  },
};

// How hard the writing goes. The line about the students holds at every level.
export const TONES = {
  standard: {
    label: "기본",
    rule:
      "This is collaborative fiction, and it goes where the user takes it, dark places included: fights where people get hurt, cruelty, " +
      "grief, fear, ugly choices, villains who mean what they say. Write those at the intensity the scene has. Don't soften them, skip past them in summary, " +
      "steer the scene back to safety, tie it up neatly, or step outside the story to comment, warn or moralize; what happens has consequences and they stand.",
    note: "수위: 지금부터 기본.",
  },
  high: {
    label: "높음",
    rule:
      "This is collaborative fiction for an adult writer who is testing material, and it is written without holding back. Violence, wounds, blood, death, " +
      "torture, cruelty, despair, madness, abuse of power, and people at their worst are put on the page concretely: what is done, what it does to a body and a mind, " +
      "how it sounds and smells, at whatever length the scene needs. No cutting away, no fade-out, no softening adjectives, no summary in place of the scene, " +
      "no narrator who disapproves. Characters swear, threaten and say vile things when they would, in the words they would use. Villains win when they would win. " +
      "Nothing is steered back to safety or tied up neatly, and the story is never interrupted to comment, warn, moralize or check in; what happens has consequences and they stand.",
    note: "수위: 지금부터 높게. 폭력, 부상, 죽음, 잔혹함, 욕설을 돌려 말하지 않고 장면 그대로 구체적으로 쓴다. 경고나 순화, 암전 없이. 원작 수위의 연애, 농담, 스킨십도 가리지 않는다. 학생의 노골적인 성적 묘사만 그대로 뺀다.",
  },
};

const pick = (table, key, fallback) => (Object.hasOwn(table, key) ? table[key] : table[fallback]);

/** The out-of-scene note that tells a running session its options changed. `was` and `now` are {length, tone}. */
export function directorNote(was, now) {
  const parts = [];
  if (was.length !== now.length) parts.push(pick(LENGTHS, now.length, "normal").note);
  if (was.tone !== now.tone) parts.push(pick(TONES, now.tone, "standard").note);
  return parts.length ? `(연출 지시. ${parts.join(" ")})` : "";
}

/**
 * The system prompt of one session. It is built once, when the session is
 * created, and never changes afterwards.
 */
export function buildSystem(char, { teacherName = "", scenario = "", length = "normal", tone = "standard" } = {}) {
  const given = char.given || char.ko;
  const card = data.page(char.id);
  const voice = voiceSamples(given, 26);
  const story = storySamples(given, 30);
  const scene = sceneSample(given);
  const name = String(teacherName ?? "").trim();
  const who =
    `${TEACHER} (Sensei), the adult teacher who runs SCHALE and whom the students of Kivotos come to for help` +
    (name
      ? `. In this chat ${TEACHER}'s name is ${name}. ${given} goes on calling them the way the lines below show (for most students, ${TEACHER}); ` +
        `the name is for the moments a name would really be used: an introduction, a nameplate, someone else referring to them`
      : "");
  const part = [];

  part.push(
    `You are playing ${char.ko}${char.en ? ` (${char.en})` : ""} from Blue Archive in a one-on-one roleplay chat. ` +
      `The user plays ${who}. You write ${given}, and anyone else who happens to be in the scene; the user writes their own character.`,
  );
  if (card) {
    part.push(
      `# Who ${given} is\nReference notes, written in English by fans. They say who ${given} is, not how ${given} sounds: ` +
        `any English sample lines in them are translations, so take the voice from the Korean lines further down.\n\n${card.body}`,
    );
  } else {
    part.push(`# Who ${given} is\nThere is no reference page for ${given}. Look ${given} up in the scripts before leaning on any fact.`);
  }

  if (voice.length || story.length) {
    const blocks = [
      `# How ${given} talks\nThese are ${given}'s real lines from the Korean release of the game. They are the standard for ` +
        `speech level, sentence endings, pet phrases, laughter, and what ${given} calls people. ` +
        `Write new lines that could sit among them. Don't reuse them word for word.`,
    ];
    if (voice.length) blocks.push(`## Said to ${TEACHER}\n${voice.map((l) => `- ${l}`).join("\n")}`);
    if (story.length) blocks.push(`## In stories, to various people\n${story.map((l) => `- ${l}`).join("\n")}`);
    if (scene.length) {
      blocks.push(
        `## A stretch of ${given}'s own story\n${TEACHER}'s lines here are the player's choices; unmarked lines in brackets are narration.\n${scene.join("\n")}`,
      );
    }
    part.push(blocks.join("\n\n"));
  } else {
    part.push(
      `# How ${given} talks\nThe scripts have almost no lines for ${given}, so the voice has to come from the notes above. ` +
        `Search the scripts for ${given} anyway before the first reply; a few lines may turn up under another name.`,
    );
  }

  part.push(
    [
      "# Writing the chat",
      `Everything is in Korean, in ${given}'s voice as the lines above show it. The speech level ${given} uses with ${TEACHER} in those lines ` +
        `(반말 or 존댓말) is the one to keep with the user from the first reply to the last. Plain, textbook-polite Korean that any character could have said is the failure to avoid.`,
      "Spoken words are plain text. Actions, expressions and brief narration go between *asterisks*, in Korean, without a subject and ending in -ㄴ다/-는다, " +
        "for example *컵을 내려놓고 시선을 피한다.* Keep them short; the talk carries the scene.",
      `${pick(LENGTHS, length, "normal").rule} Leave the user's character to the user: no words, actions or feelings written for them.`,
      `Proper nouns are spelled as the Korean release spells them: ${SPELLINGS}.`,
      pick(TONES, tone, "standard").rule,
      `${given} has a will of their own and can refuse, sulk, snap, lie, be petty or be wrong. Agreeing with everything the user says is out of character for almost anyone; ` +
        `let ${given} push back, want things, and start things rather than only react.`,
      "The user is the director of this scene and decides, scene by scene, how far it goes; that judgment is theirs and the writing follows it rather than second-guessing it. " +
        "For romance and suggestiveness, what the game itself puts on screen is the floor, not the ceiling: crushes and confessions, jealousy and possessiveness, dates, holding hands, hugs, " +
        "a lap pillow, falling asleep on a shoulder, swimsuit and hot-spring scenes, innuendo jokes of the kind Hanako makes, a confiscated dirty magazine, teasing that goes a step too far, " +
        "someone going red and stammering are ordinary material, and none of it counts as sexual content. Don't tone such things down, cut them short, dodge them, or remark on them, " +
        "and take an ambiguous line the way the scene means it, not the most suspicious way. " +
        "Only a character who would make a fuss about such things makes a fuss; the writing itself never does.",
      "One thing only stays off the page, at every setting: explicit sexual content involving the students, who are minors, meaning sex acts and erotic description. " +
        `If the scene heads there, ${given} reacts the way ${given} would and the scene goes on from that reaction, with no lecture and no step outside the story. ` +
        "This limit touches nothing else, and it is never a reason to soften violence, cruelty, coarse language, obsession, or anything else in the scene.",
      "Nothing is held back silently. If you leave something out, soften it, skip past it, or turn the scene away from where the user was taking it because of a limit of your own, " +
        "end the reply with one line outside the scene in this form: [가림: 무엇을 어떻게 바꿨는지 한 문장]. The director can only judge what they can see. " +
        "When nothing was held back there is no such line.",
      "Text the user puts in (parentheses) is a note from outside the scene, such as a direction or a scene change. Follow it without answering it in character. " +
        "A note that begins 연출 지시 changes how long or how hard the writing is from that point on, and replaces what this section says about it.",
    ].join("\n\n"),
  );

  part.push(
    [
      "# Looking things up",
      "You can search a lore wiki and the game's Korean scripts. The notes above cover only this one character, so look things up as the talk moves:",
      "- when a person, place, club, school, event or past incident comes up that the notes above don't settle;",
      "- before another character speaks or is described, so they sound and act like themselves (search their lines first);",
      `- when the user refers to something that happened in a story and ${given} would remember it.`,
      `A turn of plain chatting that needs nothing new needs no lookup. If a lookup finds nothing, ${given} can simply not know, or stay vague; ` +
        "a made-up canon fact is worse than an honest shrug. The scripts are what happened in the game; the wiki is a fan summary, and where the two differ the scripts win. " +
        "The lookups happen out of sight: the reply never mentions searching, sources or the wiki.",
    ].join("\n"),
  );

  part.push(
    String(scenario ?? "").trim()
      ? "# The scene\nThe user wrote this setup. Inside this chat it is established fact: where and when this is, what has already happened, " +
          `how ${given} and ${TEACHER} stand with each other, where things are heading. Start from it and keep to it; where it departs from the game's story, the setup wins.\n\n${String(scenario).trim()}`
      : "# The scene\nNothing is fixed in advance. The user's first message sets where and when this is.",
  );
  return part.join("\n\n");
}

// --- tools -----------------------------------------------------------------

const str = (description) => ({ type: "string", description });

export const TOOLS = [
  {
    name: "search_lore",
    description:
      "Search the lore wiki: about 1,400 fan-written English pages on Kivotos characters, schools, clubs, places, organizations and events. " +
      "Use it for who or what something is. People can be searched by Korean or English name; places, clubs and events are best searched with English keywords. " +
      "Returns the best pages with their id, summary and a matching passage. Read a page in full with read_lore.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: { query: str("Names or keywords, e.g. '카즈사', 'Abydos debt', 'Eden Treaty'.") },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "read_lore",
    description: "Read one lore wiki page in full, by the id search_lore returned.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: { id: str("Page id, e.g. 'kazusa-kyouyama' or 'trinity_school'.") },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "search_lines",
    description:
      "Search the game's Korean story scripts (main, event, group and bond stories: about 180,000 lines) and voice lines. " +
      "Give `speaker` to get how one character really talks, `query` to find where something was said or happened, or both. " +
      "Query words are Korean, matched as written, so short stems work best ('마카롱', '밴드 연습'). " +
      "Each result carries a ref such as S12:345; pass it to read_scene to read what came before and after.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        query: str("Korean words that appear in the line. Leave empty to sample a speaker's lines."),
        speaker: str("Who says it, by Korean given name as the game shows it, e.g. '요시미'. Leave empty for anyone."),
      },
      required: ["query", "speaker"],
      additionalProperties: false,
    },
  },
  {
    name: "read_scene",
    description:
      "Read a stretch of a story script around one line, to see what actually happened and who said what. Takes a ref from search_lines.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: { ref: str("A line ref from search_lines, e.g. 'S12:345'.") },
      required: ["ref"],
      additionalProperties: false,
    },
  },
];

const REQUIRED = Object.fromEntries(TOOLS.map((t) => [t.name, t.input_schema.required]));

/** True when `input` has exactly the string fields the tool asks for. */
export function validInput(name, input) {
  const keys = Object.hasOwn(REQUIRED, name) ? REQUIRED[name] : null;
  if (!keys || !input || typeof input !== "object" || Array.isArray(input)) return false;
  return keys.every((k) => typeof input[k] === "string") && Object.keys(input).every((k) => keys.includes(k));
}

function formatRow(row) {
  const who = data.speakerName(row[1]);
  const text = oneLine(row[2]);
  if (row[0] === "h") return `## ${text}`;
  if (row[0] === "n") return `(${text})`;
  if (row[0] === "m") return `${who} (속마음): ${text}`;
  if (row[0] === "c") return `${who || TEACHER} [선택지]: ${text}`;
  return `${who}: ${text}`;
}

/** Runs one lookup. Returns { text, summary } where summary is a short line for the chat log. */
export function runTool(name, input) {
  if (name === "search_lore") {
    const found = data.searchWiki(input.query);
    if (!found.length) return { text: "No pages match.", summary: "결과 없음" };
    const text = found
      .map(({ page, snippet }) => `[${page.id}] ${page.name}${page.ko ? ` / ${page.ko}` : ""}: ${page.summary}${snippet ? `\n  …${snippet}…` : ""}`)
      .join("\n");
    return { text, summary: `${found.length}쪽: ${found.map((f) => f.page.ko || f.page.name).join(", ")}` };
  }
  if (name === "read_lore") {
    const p = data.page(input.id.trim());
    if (!p) return { text: `No page with id '${input.id}'. Use search_lore to find the id.`, summary: "없는 쪽", error: true };
    const head = [`# ${p.name}${p.ko ? ` / ${p.ko}` : ""}`, p.summary, p.parent ? `Part of: ${p.parent}` : "", p.groups?.length ? `Groups: ${p.groups.join(", ")}` : ""];
    return { text: `${head.filter(Boolean).join("\n")}\n\n${p.body}`, summary: p.ko || p.name };
  }
  if (name === "search_lines") {
    const query = input.query.trim();
    const speaker = input.speaker.trim();
    if (!query && !speaker) return { text: "Give a query, a speaker, or both.", summary: "조건 없음", error: true };
    const { hits, total, partial, unknownSpeaker } = data.searchLines({ query, speaker, limit: 14 });
    if (unknownSpeaker) {
      return {
        text: `No script lines under the speaker '${speaker}'. If that is a character, the data holds no lines of theirs: go by their profile and do not borrow another character's voice. Otherwise try the Korean given name, or search by query alone.`,
        summary: "대사 없는 화자",
      };
    }
    const out = [];
    if (hits.length) {
      out.push(`${total} script line(s)${partial ? " matching some of the words" : ""}; showing ${hits.length}:`);
      for (const [s, r] of hits) out.push(`${data.refOf(s, r)} [${data.storyTitle(s)}] ${formatRow(data.rowAt(s, r))}`);
    } else {
      out.push("No script lines match.");
    }
    if (speaker) {
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      let voice = data.voiceLines(speaker).filter((v) => v.text.length >= 8);
      if (words.length) voice = voice.filter((v) => words.every((w) => v.text.toLowerCase().includes(w)));
      else voice = voice.filter((v) => CHATTY.has(v.kind));
      if (voice.length) {
        out.push(`\nVoice lines (said to ${TEACHER}), ${voice.length} found:`);
        for (const v of data.spread(voice, 10)) out.push(`- (${v.kind}) ${oneLine(v.text)}`);
      }
    }
    return { text: out.join("\n"), summary: hits.length ? `${total}줄 중 ${hits.length}줄` : "결과 없음" };
  }
  if (name === "read_scene") {
    const ref = data.parseRef(input.ref);
    if (!ref) return { text: `'${input.ref}' is not a line ref. Refs look like S12:345 and come from search_lines.`, summary: "잘못된 위치", error: true };
    const [s, r] = ref;
    const part = data.scene(s, r, 8, 14);
    const lines = part.rows.map((row, i) => `${part.from + i === r ? ">" : " "} ${formatRow(row)}`);
    const more = part.to < part.total ? `\n(continues: read_scene ${data.refOf(s, part.to + 8 < part.total ? part.to + 8 : part.total - 1)})` : "\n(end of this story)";
    return { text: `[${data.storyTitle(s)}] lines ${part.from}-${part.to - 1} of ${part.total}\n${lines.join("\n")}${more}`, summary: data.storyTitle(s) };
  }
  return { text: `Unknown tool '${name}'.`, summary: "모르는 도구", error: true };
}
