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

// ==================== 文の型（自前の言い回し。お店の事実をはめるだけ） ====================
//
// ★2026-11-29 三上様「全然参考元の文章と違う」：最初の型は、事実を1行ずつ並べた案内文になっていた。
//   問い合わせにつながっている投稿は、①話しかける口調 ②2〜4行で短い ③読む人の「こうして欲しい」が入っている
//   ④金額はさらっと一言 ⑤最後は小さなお願い、でできている。型をこの5つに合わせて作り直した。
//   言い回しそのものは自前（他のアカウントの文をなぞらない）。

export const priceText = (yen: number) => `${yen.toLocaleString("ja-JP")}円`;

export function untilText(ymd: string): string {
  const [, m, d] = ymd.split("-").map(Number);
  return `${m}月${d}日まで`;
}

const EMOJIS = ["😊", "🙌", "🙏", "😊"] as const;

interface Parts {
  A: string; menu: string; wish: string; who: string;
  /** 「45分で2,980円です。」（初めての方が対象なら「初めての方は、45分で2,980円です。」） */
  priceLine: string;
  /** 「ピラティス、45分で2,980円です。」（初めての方が対象なら「ピラティス、初めての方は45分で2,980円です。」） */
  menuPrice: string;
  /** 人数・期限・女性の方が対象（型の文に入らなかったとき）・注意書き。無ければ空 */
  extra: string[];
  reason: string; monitor: string;
  /** コメント／DM */
  via: string; e: string;
}

type Template = { key: string; when?: (f: OfferFacts) => boolean; lines: (p: Parts) => string[] };

const hasWish = (f: OfferFacts) => Boolean(f.wish);

/**
 * 型は7つ。どれも「地域・メニュー・時間・金額」が入り、話しかける口調で、2〜5行。
 */
export const OFFER_TEMPLATES: readonly Template[] = [
  { key: "ask",
    lines: (p) => [`${p.A}あたりで、${p.menu}を受けてみたい${p.who}いませんか？`, p.monitor, p.priceLine.replace(/。$/, "") + (p.e || "。"), ...p.extra, p.via === "DM" ? "気になる方は、DMください。" : ""] },
  { key: "shy", when: hasWish,
    lines: (p) => ["あの、ひとつお願いがあって。", `${p.A}で、${p.wish}${p.who}を探しています。`, p.monitor, p.menuPrice, ...p.extra, `気になったら、ひと言だけ${p.via}もらえるとうれしいです${p.e}`] },
  { key: "monitor", when: (f) => f.kind === "monitor",
    lines: (p) => [`${p.A}で、${p.menu}のモニターさんを探しています。`, p.reason, p.priceLine, ...p.extra, `協力してもいいよという${p.who}、${p.via}ください${p.e}`] },
  { key: "entrust", when: hasWish,
    lines: (p) => [`${p.A}に住んでいる方へ。`, `「${p.wish}」と思っている${p.who}、一度まかせてもらえませんか。`, p.monitor, p.menuPrice, ...p.extra, `${p.via}で声をかけてください${p.e}`] },
  { key: "plain",
    lines: (p) => [p.menuPrice, `${p.A}でやっています。`, p.monitor, ...p.extra, `受けてみたい${p.who}、${p.via}で教えてください${p.e}`] },
  { key: "request",
    lines: (p) => [`${p.A}の方に、お願いです。`, `${p.menu}を受けてくださる${p.who}を探しています。`, p.monitor, p.priceLine, ...p.extra, `「気になる」だけでも、${p.via}もらえたらうれしいです${p.e}`] },
  { key: "resident",
    lines: (p) => [`${p.A}の${p.who}、${p.menu}に興味ありませんか？`, p.monitor, p.priceLine, ...p.extra, `質問だけでも大丈夫です。${p.via}待っています${p.e}`] },
];

/** 注意書きを1文にする（「予約制」→「予約制です。」） */
export function noteLine(note: string | null | undefined): string {
  const n = String(note ?? "").trim();
  if (!n) return "";
  return /(です|ます|ません|ください|下さい)$/.test(n) ? `${n}。` : `${n}です。`;
}

/** 人数・期限を1行にまとめる（どれも無ければ空） */
export function limitLine(f: OfferFacts): string {
  const tail = [f.seats ? `${f.seats}名さままで` : "", f.until ? untilText(f.until) : ""].filter(Boolean);
  return tail.length > 0 ? `${tail.join("、")}です。` : "";
}

/** その登録で使える型（順番は固定。i 本目は i 番目の型） */
export function templatesFor(f: OfferFacts): readonly Template[] {
  const usable = OFFER_TEMPLATES.filter((t) => !t.when || t.when(f));
  // モニターの募集は、モニターの型を1本目にする
  return f.kind === "monitor" ? [...usable.filter((t) => t.key === "monitor"), ...usable.filter((t) => t.key !== "monitor")] : usable;
}

/** i 本目の投稿の文を作る */
export function renderOffer(f: OfferFacts, i: number): string {
  const list = templatesFor(f);
  const n = ((i % list.length) + list.length) % list.length;
  const t = list[n];
  const base = `${f.minutes}分で${priceText(f.priceYen)}です。`;
  const p: Parts = {
    A: f.areas.join("、"),
    menu: f.menu,
    wish: String(f.wish ?? ""),
    who: f.audience === "women" ? "女性の方" : "方",
    priceLine: f.audience === "first" ? `初めての方は、${base}` : base,
    menuPrice: `${f.menu}、${f.audience === "first" ? "初めての方は" : ""}${base}`,
    extra: [limitLine(f), noteLine(f.note)].filter(Boolean),
    reason: f.reason ? `${f.reason.replace(/のため$/, "")}のためです。` : "",
    monitor: f.kind === "monitor" && t.key !== "monitor" ? "モニターさんの募集です。" : "",
    via: f.apply === "dm" ? "DM" : "コメント",
    e: f.emoji ? EMOJIS[n % EMOJIS.length] : "",
  };
  return t.lines(p).filter(Boolean).join("\n");
}

// ==================== 出来上がった文の検査（登録と違う数字を1つも通さない） ====================

const toHalf = (s: string) => s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/(\d)[,，](?=\d)/g, "$1");

/**
 * 文の中の数字が、登録された 時間・金額・人数・期限 と全部一致しているか。
 * 登録に無い数字が1つでもあれば false（その文は使わない）。
 */
export function offerFactsOk(text: string, f: OfferFacts): boolean {
  const t = toHalf(String(text ?? ""));
  if (!t.includes(`${f.minutes}分`) || !t.includes(`${f.priceYen}円`)) return false;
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
  const slots = planOfferSlots(nowMs, f.until);
  if (slots.length === 0) return { drafts: [], error: "期限までに出せる日がありません。期限を先の日付にしてください。" };
  const drafts = slots.map((s) => ({ index: s.index, ymd: s.ymd, scheduledAt: s.scheduledAt, text: renderOffer(f, s.index) }));
  for (const d of drafts) {
    if (!offerFactsOk(d.text, f)) return { drafts: [], error: "入力された内容から、時間・金額の正しい文を作れませんでした。数字はそれぞれの欄にだけ入れてください。" };
    if (checkHealthClaims(d.text, { allowPrice: true }).hits.length > 0) return { drafts: [], error: "体の結果を言い切る表現が入っています。メニューの名前・理由・注意書きを見直してください。" };
    if (d.text.length > 480) return { drafts: [], error: "文が長くなりすぎます。理由・注意書きを短くしてください。" };
  }
  return { drafts, error: null };
}
