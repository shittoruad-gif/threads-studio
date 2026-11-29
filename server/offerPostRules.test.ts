import { describe, it, expect } from "vitest";
import { checkOfferInput, renderOffer, offerFactsOk, planOfferSlots, buildOfferDrafts, templatesFor, areaDefaults, noteLine, limitLine, OFFER_RULES, type OfferFacts } from "../shared/offerPost";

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

describe("募集の投稿：文と数字の照合", () => {
  it("どの型でも、地域・メニュー・時間・金額・声のかけ先が入り、数字は登録どおり", () => {
    const f = facts({ kind: "monitor", seats: 5, until: "2026-12-20", reason: "オープンに向けた練習", note: "予約制", audience: "women", wish: "肩と首をしっかりほぐして欲しい" });
    const n = templatesFor(f).length;
    expect(n).toBe(7);
    for (let i = 0; i < n; i++) {
      const t = renderOffer(f, i);
      expect(t).toContain("岡山、総社");
      expect(t).toContain("ヘッドスパ");
      expect(t).toContain("45分で1,980円です");
      expect(t).toContain("女性の方");
      expect(t).toContain("5名さままで、12月20日までです。");
      expect(t).toContain("予約制です。");
      expect(t).toMatch(/コメント|いませんか/);
      expect(t).toMatch(/モニター/);
      expect(offerFactsOk(t, f)).toBe(true);
    }
  });
  it("何も足していない登録は、2〜4行の短い文になる", () => {
    const f = facts();
    for (let i = 0; i < templatesFor(f).length; i++) {
      const lines = renderOffer(f, i).split("\n");
      expect(lines.length).toBeGreaterThanOrEqual(2);
      expect(lines.length).toBeLessThanOrEqual(4);
    }
    expect(renderOffer(f, 0)).toBe("岡山、総社あたりで、ヘッドスパを受けてみたい方いませんか？\n45分で1,980円です。");
  });
  it("「こうして欲しい」があるときだけ、その型が使われる", () => {
    expect(templatesFor(facts()).map((t) => t.key)).toEqual(["ask", "plain", "request", "resident"]);
    const f = facts({ wish: "姿勢を整えたい" });
    expect(templatesFor(f).map((t) => t.key)).toEqual(["ask", "shy", "entrust", "plain", "request", "resident"]);
    expect(renderOffer(f, 1)).toContain("岡山、総社で、姿勢を整えたい方を探しています。");
  });
  it("初めての方が対象なら、金額の文に入る", () => {
    expect(renderOffer(facts({ audience: "first" }), 0)).toContain("初めての方は、45分で1,980円です。");
  });
  it("登録と違う金額・時間・人数・日付が入った文は通さない", () => {
    const f = facts({ seats: 5, until: "2026-12-20" });
    const t = renderOffer(f, 1);
    expect(offerFactsOk(t.replace("1,980円", "1,650円"), f)).toBe(false);
    expect(offerFactsOk(t.replace("45分", "60分"), f)).toBe(false);
    expect(offerFactsOk(t.replace("5名", "3名"), f)).toBe(false);
    expect(offerFactsOk(t.replace("12月20日", "12月25日"), f)).toBe(false);
    expect(offerFactsOk(`${t}\n通常は5000円です。`, f)).toBe(false);
    expect(offerFactsOk(`${t}\n残り3枠です。`, f)).toBe(false);
  });
  it("モニターでない登録には、モニターの言葉が出ない", () => {
    const f = facts();
    for (let i = 0; i < 6; i++) expect(renderOffer(f, i)).not.toMatch(/モニター/);
  });
  it("DMを選んだら、コメントではなくDMで声をかける文になる", () => {
    const f = facts({ apply: "dm" });
    for (let i = 0; i < 4; i++) { expect(renderOffer(f, i)).toMatch(/DM/); expect(renderOffer(f, i)).not.toMatch(/コメント/); }
  });
  it("リンク・ハッシュタグは入らない。絵文字は、選んだときだけ1つ", () => {
    const f = facts({ wish: "姿勢を整えたい" });
    for (let i = 0; i < 6; i++) expect(renderOffer(f, i)).not.toMatch(/https?:|#|＃|\p{Extended_Pictographic}/u);
    for (let i = 0; i < 6; i++) expect((renderOffer({ ...f, emoji: true }, i).match(/\p{Extended_Pictographic}/gu) ?? []).length).toBe(1);
  });
  it("注意書きは1文にそろえる", () => {
    expect(noteLine("予約制")).toBe("予約制です。");
    expect(noteLine("予約制です")).toBe("予約制です。");
    expect(noteLine("お子さま連れでも来られます")).toBe("お子さま連れでも来られます。");
    expect(noteLine("")).toBe("");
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
    const { drafts, error } = buildOfferDrafts(facts(), NOW);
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
