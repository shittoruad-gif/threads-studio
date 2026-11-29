import { describe, it, expect } from "vitest";
import { checkOfferInput, renderOffer, offerFactsOk, planOfferSlots, buildOfferDrafts, templatesFor, areaDefaults, limitLine, OFFER_RULES, type OfferFacts } from "../shared/offerPost";

const NOW = Date.parse("2026-11-29T03:00:00Z"); // JST 11/29 12:00
const base = { menu: "ヘッドスパ", minutes: 45, priceYen: 1980, areas: ["岡山", "総社"], kind: "menu", audience: "anyone", apply: "comment", confirmed: true };
const facts = (over: Partial<OfferFacts> = {}): OfferFacts => ({ ...(checkOfferInput(base, NOW).facts as OfferFacts), ...over });

describe("募集の投稿：入力の検査", () => {
  it("そろっていれば通る", () => {
    const r = checkOfferInput(base, NOW);
    expect(r.ok).toBe(true);
    expect(r.facts?.priceYen).toBe(1980);
  });
  it("確認のチェックが無ければ通さない", () => {
    expect(checkOfferInput({ ...base, confirmed: false }, NOW).ok).toBe(false);
  });
  it("金額・時間が数字でなければ通さない", () => {
    expect(checkOfferInput({ ...base, priceYen: "1980円くらい" }, NOW).ok).toBe(false);
    expect(checkOfferInput({ ...base, minutes: 0 }, NOW).ok).toBe(false);
    expect(checkOfferInput({ ...base, priceYen: 0 }, NOW).ok).toBe(false);
  });
  it("自由記入に数字・URL・値引きの言葉・体の言い切りがあれば通さない", () => {
    expect(checkOfferInput({ ...base, note: "通常は5000円です" }, NOW).ok).toBe(false);
    expect(checkOfferInput({ ...base, note: "くわしくは https://example.com" }, NOW).ok).toBe(false);
    expect(checkOfferInput({ ...base, reason: "今だけ半額にします" }, NOW).ok).toBe(false);
    expect(checkOfferInput({ ...base, menu: "ヘッドスパ @someone" }, NOW).ok).toBe(false);
    expect(checkOfferInput({ ...base, note: "腰痛が必ず治ります" }, NOW).ok).toBe(false);
  });
  it("指示のような文を入れても、1行の文字として扱い、改行や絵文字は落ちる", () => {
    const r = checkOfferInput({ ...base, reason: "オープンに向けた\n練習😊。" }, NOW);
    expect(r.ok).toBe(true);
    expect(r.facts?.reason).toBe("オープンに向けた 練習");
  });
  it("期限は明日より後だけ", () => {
    expect(checkOfferInput({ ...base, until: "2026-11-29" }, NOW).ok).toBe(false);
    expect(checkOfferInput({ ...base, until: "2026-12-20" }, NOW).ok).toBe(true);
  });
});

describe("募集の投稿：4つの型（構造だけ借りた型）", () => {
  const wishF = (over: Partial<OfferFacts> = {}) => facts({ wish: "背中や腰まわりをゆっくり動かしたい", audience: "first", ...over });
  it("どの型でも、地域・メニュー・時間が入り、数字は登録どおり。リンク・ハッシュタグ・注意書きは入らない", () => {
    const f = wishF({ kind: "monitor", seats: 5, until: "2026-12-20", reason: "オープンに向けた練習", audience: "women", emoji: true });
    expect(templatesFor(f).map((t) => t.key)).toEqual(["ask", "challenge", "shy", "boshu"]);
    for (let i = 0; i < 4; i++) {
      const t = renderOffer(f, i);
      expect(t).toMatch(/岡山/);
      expect(t).toContain("ヘッドスパ");
      expect(t).toContain("45分");
      expect(t).toContain("5名さままで、12月20日までです。");
      expect(t).toMatch(/モニター/);
      expect(t).not.toMatch(/https?:|#|＃|予約制/);
      expect(offerFactsOk(t, f)).toBe(true);
    }
  });
  it("① 問いかけ：2行（間に空行）", () => {
    expect(renderOffer(wishF({ emoji: true }), 0)).toBe("岡山、総社で、ヘッドスパをやってみたい方はいますか？\n\n初めての方は、45分1,980円で受けられます😊");
    expect(renderOffer(facts(), 0)).toBe("岡山、総社で、ヘッドスパをやってみたい方はいますか？\n\n45分1,980円で受けられます。");
  });
  it("② 腕だめし：金額は入れない・体の結果を約束しない", () => {
    const t = renderOffer(wishF({ emoji: true }), 1);
    expect(t).toBe("岡山のあたりで、背中や腰まわりをゆっくり動かしたい方。\n\n45分のヘッドスパで、一緒に取り組んでみませんか？\n\n腕だめしさせてください。手を挙げてくれる方を待っています🙋‍♀️");
    expect(t).not.toContain("円");
  });
  it("③ ためらい：対象と金額が入る", () => {
    const t = renderOffer(wishF({ emoji: true }), 2);
    expect(t).toContain("えっと、、\nひとつ聞いてもいいですか、、\n岡山・総社で\nヘッドスパで背中や腰まわりをゆっくり動かしたい、、\n初めての方、いらっしゃいますか？\n45分【1,980円】です。");
    expect(t.endsWith("コメントでこっそり教えてください🙌")).toBe(true);
    expect(renderOffer(wishF({ audience: "anyone" }), 2)).toContain("そんな方、いらっしゃいますか？");
  });
  it("④ 募集：場所 → 何の募集か → ご相談 → 中身 → 手を挙げて（空の欄は空行にならない）", () => {
    expect(renderOffer(wishF({ emoji: true }), 3)).toBe("📍岡山・総社\n\nヘッドスパ はじめての方を募集中\n\nご相談です！\n初めての方に、45分1,980円でヘッドスパを体験していただけます。\n\n一度やってみたい方、手を挙げてください🙋‍♀️");
    expect(renderOffer(wishF({ emoji: false, audience: "anyone" }), 3)).toContain("【岡山・総社】\n\nヘッドスパ 受けてくださる方を募集中");
  });
  it("「どんな方に来てほしいか」が無ければ、①と④の2本だけ", () => {
    expect(templatesFor(facts()).map((t) => t.key)).toEqual(["ask", "boshu"]);
    expect(buildOfferDrafts(facts(), NOW).drafts.length).toBe(2);
  });
  it("DMを選んだら、DMで声をかける文になる", () => {
    const f = wishF({ apply: "dm" });
    for (let i = 0; i < 4; i++) { expect(renderOffer(f, i)).toMatch(/DM/); expect(renderOffer(f, i)).not.toMatch(/コメント/); }
  });
  it("絵文字は、選んだときだけ", () => {
    for (let i = 0; i < 4; i++) expect(renderOffer(wishF({ emoji: false }), i)).not.toMatch(/\p{Extended_Pictographic}/u);
    for (let i = 0; i < 4; i++) expect(renderOffer(wishF({ emoji: true }), i)).toMatch(/\p{Extended_Pictographic}/u);
  });
  it("モニターでない登録には、モニターの言葉が出ない", () => {
    for (let i = 0; i < 4; i++) expect(renderOffer(wishF(), i)).not.toMatch(/モニター/);
  });
  it("登録と違う金額・時間・人数・日付が入った文は通さない", () => {
    const f = facts({ seats: 5, until: "2026-12-20" });
    const t = renderOffer(f, 0);
    expect(offerFactsOk(t.replace("1,980円", "1,650円"), f)).toBe(false);
    expect(offerFactsOk(t.replace("45分", "60分"), f)).toBe(false);
    expect(offerFactsOk(t.replace("5名", "3名"), f)).toBe(false);
    expect(offerFactsOk(t.replace("12月20日", "12月25日"), f)).toBe(false);
    expect(offerFactsOk(`${t}\n通常は5000円です。`, f)).toBe(false);
    expect(offerFactsOk(`${t}\n残り3枠です。`, f)).toBe(false);
  });
  it("人数・期限は、あるものだけを1行にまとめる", () => {
    expect(limitLine(facts())).toBe("");
    expect(limitLine(facts({ seats: 5 }))).toBe("5名さままでです。");
    expect(limitLine(facts({ seats: 5, until: "2026-12-20" }))).toBe("5名さままで、12月20日までです。");
  });
});

describe("募集の投稿：出す日", () => {
  it("翌日から5日おきに4本・15時", () => {
    const s = planOfferSlots(NOW, null);
    expect(s.map((x) => x.ymd)).toEqual(["2026-11-30", "2026-12-05", "2026-12-10", "2026-12-15"]);
    expect(s[0].scheduledAt.toISOString()).toBe("2026-11-30T06:00:00.000Z");
    expect(s.length).toBe(OFFER_RULES.maxPosts);
  });
  it("期限より後の日は作らない", () => {
    expect(planOfferSlots(NOW, "2026-12-06").map((x) => x.ymd)).toEqual(["2026-11-30", "2026-12-05"]);
  });
  it("下書きは本数ぶん作られ、1本ずつ型が違う", () => {
    const { drafts, error } = buildOfferDrafts(facts({ wish: "姿勢を整えたい" }), NOW);
    expect(error).toBeNull();
    expect(drafts.length).toBe(4);
    expect(new Set(drafts.map((d) => d.text)).size).toBe(4);
  });
});

describe("募集の投稿：地域の初期値", () => {
  it("県名と番地を落として、市区町村の名前だけにする", () => {
    expect(areaDefaults("岡山県倉敷市玉島")).toEqual(["倉敷"]);
    expect(areaDefaults("浅口市金光町占見新田283-1")).toEqual(["浅口"]);
    expect(areaDefaults("岡山市、総社市")).toEqual(["岡山", "総社"]);
    expect(areaDefaults("")).toEqual([]);
  });
});
