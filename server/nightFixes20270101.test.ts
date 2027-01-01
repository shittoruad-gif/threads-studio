import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkHealthClaims, healthClaimRetryHint } from "../shared/healthClaimGuard";
import { dropOffSeasonSamples, findNewYearOpenPhrase } from "../shared/jpQualityGuard";
import { findPhotoCaptionCopy, mediaPostNote } from "../shared/mediaPosts";

describe("2027-01-01 年末年始の言い方", () => {
  it("休業中に公開された2本の言い方を止める（1/4からは止めない）", () => {
    for (const t of ["夜21時までの整体で体を整えましょう。", "Moveact玉島店では、今日も落ち着いた雰囲気の中で準備を進めています。"]) {
      expect(findNewYearOpenPhrase(t, 1, 1), t).toBeTruthy();
      expect(findNewYearOpenPhrase(t, 1, 4), t).toBeNull();
    }
  });
  it("店と関係ない話は止めない", () => {
    for (const t of ["今日も寒いですね。", "深夜3時までの時間が好き。", "今日も一日おつかれさまでした。"]) expect(findNewYearOpenPhrase(t, 1, 1), t).toBeNull();
  });
});

describe("写真の説明の写し", () => {
  const desc = "人が写っており、顔の横に数本の緑色の鍼が刺さっています。ストライプのシャツを着て、タオルケットのようなものに横たわっています。";
  it("#10116 を見つける", () => {
    expect(findPhotoCaptionCopy("ストライプのシャツを着て横になっています。\n顔の横に緑色のものが並んでいます。\nどんなときにこうして休みますか？", desc)).toBeTruthy();
  });
  it("感想・問いかけ・説明なしは止めない", () => {
    expect(findPhotoCaptionCopy("顔に鍼を打っているところです。\nこの細さ、近くで見ると少しびっくりしますよね", desc)).toBeNull();
    expect(findPhotoCaptionCopy("鍼の施術後、顔に少し赤みが出ることがあります。", "人が写っており、顔に複数の鍼が刺さっている。鍼を支える手が見える。")).toBeNull();
    expect(findPhotoCaptionCopy("ストライプのシャツを着ています。", null)).toBeNull();
  });
  it("指示にも写さないことを書く", () => expect(mediaPostNote("image", desc)).toContain("言い回しを写さない"));
});

describe("ほかの施術の否定", () => {
  it("#10118・#9572 の文だけ落とす", () => {
    const r = checkHealthClaims("揉むほど良いは間違いです。\nMoveact金光店では痛みの少ない施術を行っています。");
    expect(r.hits).toEqual(["ほかの施術の否定"]);
    expect(r.text).toBe("Moveact金光店では痛みの少ない施術を行っています。");
    expect(checkHealthClaims("肩こりを強く揉むのは間違いです。").ok).toBe(false);
    expect(healthClaimRetryHint(r.hits, "short")).toContain("ほかの施術・手当てを否定しない");
  });
  it("受け方・別の話は止めない", () => {
    for (const t of ["無理に胸を張ることは間違いだと考えられがちです。", "腰が痛いときに温めるのは逆効果になることがあります。", "予約時間を間違いやすいのでご注意ください。"])
      expect(checkHealthClaims(t).ok, t).toBe(true);
  });
});

describe("お手本の季節", () => {
  const s = "秋の講演会、お着物選びに迷う方もいるでしょう。お気軽にご相談ください、いつでもお待ちしています。\n---\n冬の寒さで体が縮こまりやすい時期ですね。";
  it("1月は秋の文だけ外す・10月は秋を残して冬を外す", () => {
    expect(dropOffSeasonSamples(s, 1)).not.toContain("秋の講演会");
    expect(dropOffSeasonSamples(s, 1)).toContain("冬の寒さ");
    expect(dropOffSeasonSamples(s, 10)).toContain("秋の講演会");
  });
  it("全部なくなるとき・季節の話が無いときは元のまま", () => {
    expect(dropOffSeasonSamples("夏の疲れをリセットしましょう。", 1)).toBe("夏の疲れをリセットしましょう。");
    expect(dropOffSeasonSamples("いつもありがとうございます。", 1)).toBe("いつもありがとうございます。");
  });
});

it("はじめの設定の選択肢に「約は必要ですか？」（予の抜け）が無い", () => {
  const src = readFileSync(new URL("../shared/industryProfiles.ts", import.meta.url), "utf8");
  expect(src).not.toMatch(/['"「]約は必要/);
});
