import { describe, it, expect } from "vitest";
import { repeatedTopic, accountStyleNote, topicLine } from "../shared/accountStyle";
import { findAccountBannedWord, accountBannedNote, scrubProjectForAccount } from "../shared/accountBannedWords";
import { treeDesignFor } from "../shared/treeDesign";

const at = (ymd: string) => Date.parse(`${ymd}T12:00:00+09:00`);

describe("金光の書き方の決まり（2026-11-24）", () => {
  it("決めゼリフと「〇〇市でも〜よくいらっしゃいます」の決まり文句を止める", () => {
    const hits = [
      "床に座って作業する。\nカラダが動くと、ココロも弾みます。",
      "浅口市でも、この姿勢で悩む方がよくいらっしゃいますよ",
      "浅口市でも、腰の悩みを抱える方は多いです。",
      "浅口市でも、同じお悩みの方が多くいらっしゃいます。",
      "浅口市でも、この感覚を抱える方からよく聞きます。",
    ];
    for (const t of hits) expect(findAccountBannedWord(12, t)).not.toBeNull();
    const ok = [
      "金光町で、この時期おすすめの食べたいもの、何かありますか？",
      "金光・鴨方あたりで、子ども連れで行きやすいとこってどこですか？",
      "夕方になると、首と肩の境目がカチカチになる。",
      "浅口市で整体を探すとき、完全予約制ってどう感じますか？",
    ];
    for (const t of ok) expect(findAccountBannedWord(12, t)).toBeNull();
    // ほかのアカウントは変わらない
    expect(findAccountBannedWord(36, hits[1])).toBeNull();
    // 玉島も同じ（マシンの決まりはそのまま）
    for (const t of hits) expect(findAccountBannedWord(10, t)).not.toBeNull();
    expect(findAccountBannedWord(10, "倉敷市でも、肩こりの方がよくいらっしゃいます。")).not.toBeNull();
    expect(findAccountBannedWord(10, "マシンピラティス")).toBe("マシン");
    for (const t of ok) expect(findAccountBannedWord(10, t)).toBeNull();
  });

  it("登録の決めゼリフは生成に渡す前に外す（DBは変えない）", () => {
    const p = scrubProjectForAccount(12, { id: 1, catchphrase: "カラダが動くと、ココロも弾みます。", area: "浅口市" } as any);
    expect(p.catchphrase).not.toMatch(/ココロ/);
    expect(p.area).toBe("浅口市");
  });

  it("決めゼリフは文ごと外す（「カラダが動けば、む」を残さない・2026-12-24）", () => {
    const p = scrubProjectForAccount(12, { id: 1, usp: "カラダが動けば、ココロも弾む", strength: "完全予約制\nカラダが動けば、ココロも弾む\n駐車場あり", belief: "丁寧に見ます。カラダが動けば、ココロも弾む。予約制です。" } as any);
    expect(p.usp).toBe("");
    expect(p.strength).toBe("完全予約制\n駐車場あり");
    expect(p.belief).toBe("丁寧に見ます。予約制です。");
    // 語だけ外す決まり（マシン）は今までどおり
    expect(scrubProjectForAccount(10, { id: 1, usp: "マシンピラティス完備\nカラダが動けば、ココロも弾む" } as any).usp).toBe("ピラティス完備");
  });

  it("指示文：玉島はマシンの言い換え、金光は決まり文句の言い換えを書く", () => {
    expect(accountBannedNote(10)).toMatch(/機械・器具/);
    expect(accountBannedNote(12)).not.toMatch(/機械/);
    expect(accountBannedNote(12)).toMatch(/この辺りでも/);
    expect(accountStyleNote(12)).toMatch(/絵文字を付けない/);
    expect(accountStyleNote(10)).toBe(accountStyleNote(12));
    expect(accountBannedNote(10)).toMatch(/ココロ/);
    expect(accountStyleNote(36)).toBe("");
  });

  it("1行目が前の投稿と10字以上重なったら作り直し", () => {
    const past = ["猫背を悪化させる習慣、意外と3つあります。\n\nスマホ長時間見る", "金光町の道、最近よく渋滞してますよね。"];
    expect(repeatedTopic("猫背を悪化させる習慣、実は日常に潜んでいます。\n気づきにくい", past)).toMatch(/^猫背を悪化させる習慣/);
    expect(repeatedTopic("朝、布団から起きる時に腰が重いと感じませんか？", past)).toBeNull();
    expect(topicLine("😅 猫背、つらいですよね…。")).toBe("猫背つらいですよね");
  });

  it("Moveact 2店のツリーの試しは BEST3 を使わない（しっとるは日替わりのまま）", () => {
    const seen12 = new Set<string>(), seen10 = new Set<string>();
    for (let d = 0; d < 9; d++) {
      const day = at("2026-11-26") + d * 86400_000;
      seen12.add(treeDesignFor(12, day).key);
      seen10.add(treeDesignFor(10, day).key);
    }
    expect(seen12.has("tree_rank")).toBe(false);
    expect(seen12.size).toBe(2);
    expect(seen10.has("tree_rank")).toBe(false);
    expect(seen10.size).toBe(2);
    const seen36 = new Set<string>();
    for (let d = 0; d < 9; d++) seen36.add(treeDesignFor(36, at("2026-11-26") + d * 86400_000).key);
    expect(seen36.has("tree_rank")).toBe(true);
  });
});

describe("自社アカウントは過去のNGを呼び戻さない（2026-11-26）", () => {
  it("玉島は「体が硬いからピラティスは無理」の題を当分使わない（ほかのアカウントは変わらない）", async () => {
    const { bannedTopicHit, strictAccount, STRICT_BLOCKED_HIT_PATTERNS } = await import("../shared/accountStyle");
    expect(bannedTopicHit(10, "「体が硬いからピラティスは無理」\nそう思われがちです。")).not.toBeNull();
    expect(bannedTopicHit(10, "体が硬いから、ピラティスなんて無理。")).not.toBeNull();
    expect(bannedTopicHit(10, "玉島で好きな冬の味覚、何ですか？")).toBeNull();
    expect(bannedTopicHit(12, "体が硬いからピラティスは無理")).toBeNull();
    expect(bannedTopicHit(36, "体が硬いからピラティスは無理")).toBeNull();
    expect(strictAccount(10)).toBe(true);
    expect(strictAccount(12)).toBe(true);
    expect(strictAccount(36)).toBe(false);
    expect(strictAccount(43)).toBe(false);
    expect([...STRICT_BLOCKED_HIT_PATTERNS].sort((a, b) => a - b)).toEqual([21, 59, 105]);
  });
});

describe("金光（account 12）：広告のガイドラインに当たる言葉（2026-12-26）", () => {
  it("資格・矯正・症状・効き目・料金を止める", async () => {
    const { findAccountBannedWord } = await import("../shared/accountBannedWords");
    for (const t of ["国家資格者が整体を行っています。", "骨盤矯正で正しい位置に戻していく", "一人ひとりの症状に合わせた整体", "腰痛がつらい朝", "初回は3,000円です", "肩の重さが改善します", "鍼灸院です"]) expect(findAccountBannedWord(12, t)).not.toBeNull();
  });
  it("ふつうの整体の文は止めない（逆効果・姿勢・整える）。玉島には掛けない", async () => {
    const { findAccountBannedWord } = await import("../shared/accountBannedWords");
    for (const t of ["肩が重いときに力いっぱい揉むのは逆効果です。", "座るときは骨盤を立てると姿勢が整います。", "Moveact金光店では、整体で体の使い方をお伝えしています。"]) expect(findAccountBannedWord(12, t)).toBeNull();
    expect(findAccountBannedWord(10, "国家資格者が教えます")).toBeNull();
  });
  it("お店の情報からは語だけを外し、ほかの強みは残す", async () => {
    const { scrubProjectForAccount } = await import("../shared/accountBannedWords");
    const out: any = scrubProjectForAccount(12, { id: "x", strengths: "国家資格者が担当、骨盤矯正、完全個室、駐車場あり" } as any);
    expect(out.strengths).not.toMatch(/国家資格|矯正/);
    expect(out.strengths).toContain("完全個室");
  });
});
