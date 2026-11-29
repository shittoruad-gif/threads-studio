/**
 * 募集の投稿（2026-11-29 三上様指示）。
 *
 * 「地域＋メニュー＋時間＋金額＋ひと声かけてください」という短い投稿は、問い合わせにつながりやすい。
 * ただし金額と時間を1つでも間違えると、そのままお客様とのトラブルになる。そこで：
 *
 *  - 金額・時間・人数・期限は、お店の方がフォーム（/boshu）で入れた数字だけを使う。
 *  - 文はAIに書かせない。下の型（自前の言い回し）に、入れていただいた事実をはめるだけ。
 *  - 出来上がった文に、登録と違う数字が1つでもあれば使わない（offerFactsOk）。
 *  - お店の方が、出来上がった文そのものを見て「この内容で予約する」を押してから予約する。
 *
 * ここは判断だけ（DBなし）。DB側は server/offerPost.ts。
 */
import { checkHealthClaims } from "./healthClaimGuard";

export type OfferKind = "menu" | "monitor";
export type OfferApply = "comment" | "dm";
export type OfferAudience = "anyone" | "women" | "first";

export interface OfferFacts {
  /** メニューの名前（例：ヘッドスパ） */
  menu: string;
  /** 施術・サービスの時間（分） */
  minutes: number;
  /** 金額（税込・円） */
  priceYen: number;
  /** 地域の名前（1〜3つ） */
  areas: string[];
  kind: OfferKind;
  audience: OfferAudience;
  apply: OfferApply;
  /** 募集する人数（無ければ null） */
  seats?: number | null;
  /** いつまで（JST の YYYY-MM-DD。無ければ null） */
  until?: string | null;
  /** 何のための募集か（例：オープンに向けた練習）。文では「〜のための募集です。」になる */
  reason?: string | null;
  /** 注意書き（例：予約制です） */
  note?: string | null;
  /** 読む人の「こうしたい・こうして欲しい」（例：肩と首をしっかりほぐして欲しい）。文では「〜方」に続く */
  wish?: string | null;
  /** 文の終わりに絵文字を1つ付けるか */
  emoji?: boolean;
}

/** 1回の登録で予約する本数・間隔・時刻（docs/scaling-thresholds.md にも同じ数字を書く） */
export const OFFER_RULES = {
  /** 1回の登録で作る投稿の最大数 */
  maxPosts: 4,
  /** 投稿と投稿の間（日）。ふだんの投稿5本に1本ほどの割合にとどめる */
  everyDays: 5,
  /** 最初の1本は登録の翌日 */
  firstAfterDays: 1,
  /** 投稿する時刻（JST） */
  hourJst: 15,
  /** 同じお店が1日に登録し直せる回数 */
  maxSubmitsPerDay: 3,
  priceMin: 100,
  priceMax: 300000,
  minutesMin: 5,
  minutesMax: 600,
  seatsMax: 100,
} as const;

// ==================== 入力の検査（外から来た文章はデータとして扱う） ====================

// 絵文字・飾りの記号（u フラグなしで書く：サロゲートペアと記号の範囲）
const PICTO = /[\uD83C-\uDBFF][\uDC00-\uDFFF]|[\u2190-\u21FF\u2300-\u23FF\u2600-\u27BF\u2B00-\u2BFF\u3030\u303D\u3297\u3299\uFE0F\u200D]/g;

/** 自由記入の欄を、1行の短い文にそろえる（改行・絵文字・前後の句点を落とす） */
export function cleanOfferText(v: unknown, max: number): string {
  return String(v ?? "")
    .normalize("NFKC")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(PICTO, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[。.!！]+$/, "")
    .slice(0, max)
    .trim();
}

const LINKISH = /https?:|www\.|:\/\/|\.(com|jp|net|co|me|ee)\b|[@＠#＃<>＜＞{}`$\\]/i;
const DIGIT = /[0-9０-９〇一二三四五六七八九十百千万]\s*(円|分|名|人|回|%|％|割)|[0-9０-９]/;
/** 値引き・比べる言葉・言い切りは、型の文に混ざると景品表示・広告の決まりに触れやすいので受け付けない */
const RISKY = /無料|タダ|半額|割引|値引|OFF|オフ|通常|定価|最安|格安|激安|日本一|地域一|ナンバーワン|No\.?\s*1|必ず|絶対|保証|今だけ|限定|残りわずか|先着/i;

export interface OfferCheck {
  ok: boolean;
  /** 画面にそのまま出す、直してほしい所 */
  errors: string[];
  facts: OfferFacts | null;
}

function checkFree(label: string, text: string, errors: string[]) {
  if (!text) return;
  if (LINKISH.test(text)) errors.push(`「${label}」に、URL・記号（@ # など）は入れられません。`);
  if (DIGIT.test(text)) errors.push(`「${label}」に数字は入れられません。時間・金額・人数は、それぞれの欄に入れてください。`);
  if (RISKY.test(text)) errors.push(`「${label}」に、値引きや比べる言葉（無料・割引・通常・限定・必ず など）は入れられません。`);
  const claim = checkHealthClaims(text, { allowPrice: true });
  if (claim.hits.length > 0) errors.push(`「${label}」に、体の結果を言い切る表現（${claim.hits.slice(0, 2).join("・")}）は入れられません。`);
}

const isYmd = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00+09:00`));

/** JSTの今日（YYYY-MM-DD） */
export function jstYmd(nowMs: number): string {
  return new Date(nowMs + 9 * 3600_000).toISOString().slice(0, 10);
}

/** フォームの入力を検査して、投稿に使える事実にそろえる */
export function checkOfferInput(raw: any, nowMs: number): OfferCheck {
  const errors: string[] = [];
  const menu = cleanOfferText(raw?.menu, 30);
  const reason = cleanOfferText(raw?.reason, 50);
  const note = cleanOfferText(raw?.note, 50);
  const wish = cleanOfferText(raw?.wish, 30).replace(/(方|人)$/, "");
  const areas = (Array.isArray(raw?.areas) ? raw.areas : [])
    .map((a: unknown) => cleanOfferText(a, 12)).filter(Boolean).slice(0, 3) as string[];
  const minutes = Number(raw?.minutes);
  const priceYen = Number(raw?.priceYen);
  const seats = raw?.seats == null || raw?.seats === "" ? null : Number(raw.seats);
  const until = raw?.until ? String(raw.until) : null;
  const kind: OfferKind = raw?.kind === "monitor" ? "monitor" : "menu";
  const apply: OfferApply = raw?.apply === "dm" ? "dm" : "comment";
  const audience: OfferAudience = raw?.audience === "women" ? "women" : raw?.audience === "first" ? "first" : "anyone";

  if (menu.length < 2) errors.push("メニューの名前を入れてください。");
  if (areas.length === 0) errors.push("地域の名前を1つ以上入れてください。");
  if (!Number.isInteger(minutes) || minutes < OFFER_RULES.minutesMin || minutes > OFFER_RULES.minutesMax) {
    errors.push(`時間は ${OFFER_RULES.minutesMin}〜${OFFER_RULES.minutesMax} 分の数字で入れてください。`);
  }
  if (!Number.isInteger(priceYen) || priceYen < OFFER_RULES.priceMin || priceYen > OFFER_RULES.priceMax) {
    errors.push(`金額は ${OFFER_RULES.priceMin.toLocaleString("ja-JP")}〜${OFFER_RULES.priceMax.toLocaleString("ja-JP")} 円の数字で入れてください（無料の募集は、この入口では受け付けていません）。`);
  }
  if (seats != null && (!Number.isInteger(seats) || seats < 1 || seats > OFFER_RULES.seatsMax)) {
    errors.push(`人数は 1〜${OFFER_RULES.seatsMax} の数字で入れてください。`);
  }
  if (until != null) {
    if (!isYmd(until)) errors.push("期限の日付を選び直してください。");
    else if (until <= jstYmd(nowMs)) errors.push("期限は、明日より後の日付にしてください。");
  }
  checkFree("メニューの名前", menu, errors);
  areas.forEach((a) => checkFree("地域", a, errors));
  checkFree("何のための募集か", reason, errors);
  checkFree("注意書き", note, errors);
  checkFree("どんな方に来てほしいか", wish, errors);
  if (raw?.confirmed !== true) errors.push("「時間と金額は、実際のとおりです」にチェックを入れてください。");

  const uniq = Array.from(new Set(errors));
  if (uniq.length > 0) return { ok: false, errors: uniq, facts: null };
  return { ok: true, errors: [], facts: { menu, minutes, priceYen, areas, kind, audience, apply, seats, until, reason: reason || null, note: note || null, wish: wish || null, emoji: raw?.emoji === true } };
}

/**
 * ご登録の地域（「岡山県倉敷市玉島」「浅口市金光町占見新田283-1」など）から、フォームの初期値にする短い地名を作る。
 * 県名と番地を落とし、市区町村の名前だけにする（お店の方が、フォームで自由に直せる）。
 */
export function areaDefaults(area: string | null | undefined): string[] {
  const out: string[] = [];
  for (const part of String(area ?? "").normalize("NFKC").split(/[、,・\/\s]+/)) {
    const noPref = part.replace(/^(東京都|北海道|(?:京都|大阪)府|.{2,3}県)/, "");
    const m = noPref.match(/^([^0-9市区町村]{1,8})[市区町村]/);
    const name = m ? m[1] : (/[0-9]/.test(noPref) ? "" : noPref.slice(0, 12));
    if (name && !out.includes(name)) out.push(name);
  }
  return out.slice(0, 3);
}

// ==================== 文の型（構造だけ借りて、言葉は自前） ====================
//
// ★2026-11-29 三上様：問い合わせにつながっている他店の投稿4本を参考に、「コピーせず、構造だけ借りて」作った4つの型
//   （最初は事実を並べた案内文で「全然参考元と違う」、次の7つの型も差し替え。「この4つの構造でフォームの型を入れ替えて」）。
//   ① 問いかけ：地域と人への問いかけ → 時間と金額をひと言
//   ② 腕だめし：地域の人へ → こうしたい方へ呼びかけ → 腕だめしのお願い（体の結果は約束しない）
//   ③ ためらい：ためらいの書き出し → 地域 → してほしいこと → 対象 → 金額 → そっと声をかけて
//   ④ 募集：場所 → 何の募集か → ご相談 → 中身 → 手を挙げて
//   ②③は「どんな方に来てほしいか（〜したい）」が入ったときだけ使う。

export const priceText = (yen: number) => `${yen.toLocaleString("ja-JP")}円`;

export function untilText(ymd: string): string {
  const [, m, d] = ymd.split("-").map(Number);
  return `${m}月${d}日まで`;
}

interface Parts {
  /** 地域（「、」でつなぐ）／最初の地域だけ／「・」でつなぐ */
  A: string; A1: string; Adot: string;
  menu: string; wish: string; min: string; price: string;
  /** 初めての方が対象のときだけ「初めての方は、」 */
  firstPre: string;
  /** 「初めての方」「女性の方」「方」 */
  who: string;
  /** 人数・期限。無ければ空 */
  extra: string[];
  reason: string;
  /** モニターの募集のときだけ「モニターさんとしての募集です。」 */
  monitor: string;
  isDm: boolean; isMonitor: boolean; audience: OfferAudience;
  /** 絵文字（付けないときは空） */
  e: (s: string) => string;
}

type Template = { key: string; when?: (f: OfferFacts) => boolean; lines: (p: Parts) => string[] };

const hasWish = (f: OfferFacts) => Boolean(f.wish);

/** 段落の区切り（空の行）。空の欄（""）は行ごと落とし、これだけを空の行として残す */
const BR = "\u0000";

export const OFFER_TEMPLATES: readonly Template[] = [
  // ① 問いかけ
  { key: "ask",
    lines: (p) => [
      `${p.A}で、${p.menu}をやってみたい${p.who}はいますか？`, BR,
      `${p.firstPre}${p.min}${p.price}で受けられます${p.e("😊") || "。"}`,
      p.monitor, ...p.extra,
      p.isDm ? "気になる方は、DMください。" : "",
    ] },
  // ② 腕だめし
  { key: "challenge", when: hasWish,
    lines: (p) => [
      `${p.A1}のあたりで、${p.wish}${p.who}。`, BR,
      `${p.min}の${p.menu}で、一緒に取り組んでみませんか？`,
      p.monitor, ...p.extra, BR,
      `腕だめしさせてください。${p.isDm ? "DMで" : ""}手を挙げてくれる方を待っています${p.e("🙋‍♀️")}`,
    ] },
  // ③ ためらい
  { key: "shy", when: hasWish,
    lines: (p) => [
      "えっと、、", "ひとつ聞いてもいいですか、、",
      `${p.Adot}で`, `${p.menu}で${p.wish}、、`,
      `${p.who === "方" ? "そんな方" : p.who}、いらっしゃいますか？`,
      `${p.min}【${p.price}】です。`,
      p.monitor, ...p.extra,
      "ちょっと行ってみたいかも、と思ったら",
      `${p.isDm ? "DM" : "コメント"}でこっそり教えてください${p.e("🙌")}`,
    ] },
  // ④ 募集
  { key: "boshu",
    lines: (p) => [
      p.e("📍") ? `📍${p.Adot}` : `【${p.Adot}】`, BR,
      `${p.menu} ${p.isMonitor ? "モニターさん" : p.audience === "first" ? "はじめての方" : p.audience === "women" ? "女性の方" : "受けてくださる方"}を募集中`, BR,
      "ご相談です！",
      p.reason,
      `${p.audience === "first" ? "初めての方に、" : ""}${p.min}${p.price}で${p.menu}を${p.audience === "first" ? "体験して" : "受けて"}いただけます。`,
      ...p.extra, BR,
      `一度やってみたい方、${p.isDm ? "DMで" : ""}手を挙げてください${p.e("🙋‍♀️")}`,
    ] },
];

/** 人数・期限を1行にまとめる（どれも無ければ空） */
export function limitLine(f: OfferFacts): string {
  const tail = [f.seats ? `${f.seats}名さままで` : "", f.until ? untilText(f.until) : ""].filter(Boolean);
  return tail.length > 0 ? `${tail.join("、")}です。` : "";
}

/** その登録で使える型（順番は固定。i 本目は i 番目の型） */
export function templatesFor(f: OfferFacts): readonly Template[] {
  return OFFER_TEMPLATES.filter((t) => !t.when || t.when(f));
}

/** i 本目の投稿の文を作る */
export function renderOffer(f: OfferFacts, i: number): string {
  const list = templatesFor(f);
  const t = list[((i % list.length) + list.length) % list.length];
  const p: Parts = {
    A: f.areas.join("、"), A1: f.areas[0] ?? "", Adot: f.areas.join("・"),
    menu: f.menu, wish: String(f.wish ?? ""),
    min: `${f.minutes}分`, price: priceText(f.priceYen),
    firstPre: f.audience === "first" ? "初めての方は、" : "",
    who: f.audience === "women" ? "女性の方" : f.audience === "first" && t.key === "shy" ? "初めての方" : "方",
    // ★注意書き（「予約制です」など）は文に入れない（2026-11-29 三上様「予約制ですと言う言葉は要らない」）
    extra: [limitLine(f)].filter(Boolean),
    reason: f.kind === "monitor" && f.reason ? `${f.reason.replace(/のため$/, "")}のためです。` : "",
    monitor: f.kind === "monitor" && t.key !== "boshu" ? "モニターさんとしての募集です。" : "",
    isDm: f.apply === "dm", isMonitor: f.kind === "monitor", audience: f.audience,
    e: (s: string) => (f.emoji ? s : ""),
  };
  const lines = t.lines(p).filter((l) => Boolean(l)).map((l) => (l === BR ? "" : l));
  // 空の行が続く・端に残るのを整える（空の行は段落の区切りにだけ使う）
  const out: string[] = [];
  for (const l of lines) {
    if (l === "" && (out.length === 0 || out[out.length - 1] === "")) continue;
    out.push(l);
  }
  while (out.length && out[out.length - 1] === "") out.pop();
  return out.join("\n");
}

// ==================== 出来上がった文の検査（登録と違う数字を1つも通さない） ====================

const toHalf = (s: string) => s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/(\d)[,，](?=\d)/g, "$1");

/**
 * 文の中の数字が、登録された 時間・金額・人数・期限 と全部一致しているか。
 * 登録に無い数字が1つでもあれば false（その文は使わない）。
 */
export function offerFactsOk(text: string, f: OfferFacts): boolean {
  const t = toHalf(String(text ?? ""));
  // 時間は必ず入れる。金額は、型によって入れない（腕だめしの型）ので、入っているなら登録どおりかだけを見る
  if (!t.includes(`${f.minutes}分`)) return false;
  let rest = t;
  const take = (re: RegExp, okFn: (m: RegExpMatchArray) => boolean): boolean => {
    for (const m of Array.from(rest.matchAll(re))) if (!okFn(m)) return false;
    rest = rest.replace(re, " ");
    return true;
  };
  const md = f.until ? f.until.split("-").map(Number) : null;
  if (!take(/(\d+)月(\d+)日/g, (m) => !!md && Number(m[1]) === md[1] && Number(m[2]) === md[2])) return false;
  if (!take(/(\d+)円/g, (m) => Number(m[1]) === f.priceYen)) return false;
  if (!take(/(\d+)分/g, (m) => Number(m[1]) === f.minutes)) return false;
  if (!take(/(\d+)名/g, (m) => f.seats != null && Number(m[1]) === f.seats)) return false;
  return !/\d/.test(rest);
}

// ==================== いつ出すか ====================

export interface OfferSlot { index: number; scheduledAt: Date; ymd: string }

/** 登録の翌日から everyDays 日おき・最大 maxPosts 本。期限があれば、期限の日までの分だけ */
export function planOfferSlots(nowMs: number, until: string | null | undefined): OfferSlot[] {
  const today = Date.parse(`${jstYmd(nowMs)}T00:00:00+09:00`);
  const out: OfferSlot[] = [];
  for (let i = 0; i < OFFER_RULES.maxPosts; i++) {
    const day = today + (OFFER_RULES.firstAfterDays + i * OFFER_RULES.everyDays) * 86400_000;
    const ymd = jstYmd(day);
    if (until && ymd > until) break;
    out.push({ index: i, scheduledAt: new Date(day + OFFER_RULES.hourJst * 3600_000), ymd });
  }
  return out;
}

export interface OfferDraft { index: number; ymd: string; scheduledAt: Date; text: string }

/** 予約する投稿の一覧（文つき）。登録と違う数字の入った文があれば、その理由を返す */
export function buildOfferDrafts(f: OfferFacts, nowMs: number): { drafts: OfferDraft[]; error: string | null } {
  // 同じ文を2回出さない：使える型の数までにする（「どんな方に来てほしいか」が無ければ2本）
  const slots = planOfferSlots(nowMs, f.until).slice(0, templatesFor(f).length);
  if (slots.length === 0) return { drafts: [], error: "期限までに出せる日がありません。期限を先の日付にしてください。" };
  const drafts = slots.map((s) => ({ index: s.index, ymd: s.ymd, scheduledAt: s.scheduledAt, text: renderOffer(f, s.index) }));
  for (const d of drafts) {
    if (!offerFactsOk(d.text, f)) return { drafts: [], error: "入力された内容から、時間・金額の正しい文を作れませんでした。数字はそれぞれの欄にだけ入れてください。" };
    if (checkHealthClaims(d.text, { allowPrice: true }).hits.length > 0) return { drafts: [], error: "体の結果を言い切る表現が入っています。メニューの名前・どんな方に来てほしいか・理由を見直してください。" };
    if (d.text.length > 480) return { drafts: [], error: "文が長くなりすぎます。どんな方に来てほしいか・理由を短くしてください。" };
  }
  return { drafts, error: null };
}
