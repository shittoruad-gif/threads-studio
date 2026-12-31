import { describe, expect, it } from "vitest";
import { checkHealthClaims, healthClaimRetryHint, isHealthBusiness } from "../shared/healthClaimGuard";
import { findEmptyTip, findNewYearOpenPhrase } from "../shared/jpQualityGuard";

describe("2026-12-31 健康の言い切り", () => {
  it("公開された2本を止める", () => {
    expect(checkHealthClaims("食事制限や運動をしていても、骨盤や背骨の歪みが残っていると、代謝が下がってしまい効果が出にくくなります。").hits).toEqual(["原因の断定"]);
    expect(checkHealthClaims("何をやっても痩せられないと悩む更年期世代の女性たちは、食事の選び方を変えるだけで身体が変わっていきます。").hits).toEqual(["これだけで楽になる約束"]);
    expect(healthClaimRetryHint(["原因の断定"], "short")).toContain("代謝が下がる");
  });
  it("季節の話・和らげた形・否定は止めない", () => {
    for (const t of ["冬の寒さで体が冷え、代謝が落ちたと感じやすい季節です。", "年齢を重ねると代謝が落ちて痩せないと感じる方もいます。",
      "揉むだけでは骨格の歪み自体は変わりません。", "体質に合わせた食材の選び方を知るだけで、毎日の食事が変わります。", "食べ方を変えるだけで体が変わるのでしょうか？"])
      expect(checkHealthClaims(t).ok, t).toBe(true);
  });
  it("コツの文を落としたら、それを指す次の文も落とす（acc11 #9982）", () => {
    const r = checkHealthClaims("胸を開く意識だけで肩こりが楽になります。\n\n鍼灸を担当している私自身も、日々の施術や生活の中で大切にしているポイントです。\n\n呼吸が浅くなると感じるときは、ぜひ試してみてくださいね。");
    expect(r.ok).toBe(false);
    expect(r.text).not.toContain("ポイントです");
  });
  it("何も落としていなければ、結びの文は残す", () => {
    const t = "手のひらを外側に向けてみてください。\nMoveact金光店でお伝えしているコツです。";
    expect(checkHealthClaims(t).text).toBe(t);
  });
});

describe("中身の無いコツ", () => {
  it("#9982・#10033 を見つける", () => {
    expect(findEmptyTip("スポーツの現場でも大切にしている股関節をスムーズに動かすコツです。\n\n浅口市のMoveact金光店では日常の動かし方から体を整えています。")).toBeTruthy();
    expect(findEmptyTip("私自身も、日々の施術や生活の中で大切にしているポイントです。\n\n呼吸が浅くなると感じるときは、ぜひ試してみてくださいね。")).toBeTruthy();
  });
  it("中身のある投稿は止めない", () => {
    expect(findEmptyTip("歩くときは、足の裏全体で床を押す意識をひとつ。\n\nMoveact金光店でお伝えしているコツです。")).toBeNull();
    expect(findEmptyTip("伝えたいことは、一つに絞るのがコツです。")).toBeNull();
    expect(findEmptyTip("レッスンで大切にしているコツです。\n息をゆっくり吐きながら背中を伸ばします。")).toBeNull();
  });
});

describe("年末年始の営業", () => {
  const ng = ["Moveact金光店は21時まで灯りがついているので、夜の静かな時間に整体で体を整えられます。", "福山市津之郷町加屋で土日も診療しています。",
    "夜九時まで開いています。", "平日は19:30まで受付しています。", "夜遅くまで営業しているので、仕事帰りに整えられる。", "夜は19:30までお越しいただけます。"];
  it("12/29〜1/3 だけ止める", () => {
    for (const t of ng) { expect(findNewYearOpenPhrase(t, 12, 31), t).toBeTruthy(); expect(findNewYearOpenPhrase(t, 1, 3), t).toBeTruthy(); expect(findNewYearOpenPhrase(t, 1, 4), t).toBeNull(); expect(findNewYearOpenPhrase(t, 12, 28), t).toBeNull(); }
  });
  it("相談の受付・お休みの知らせ・ゲームの時刻は止めない", () => {
    for (const t of ["不調の相談はLINEで受け付けています。", "オンラインで全国からのご相談を受け付けています😊", "12月30日から1月3日まで休業しています。", "深夜3時まで、楽しく話しながら遊べる人いるかな？", "予約制でゆったり過ごせます。"])
      expect(findNewYearOpenPhrase(t, 1, 1), t).toBeNull();
  });
});

it("漢方薬店は健康系として見る", () => expect(isHealthBusiness("漢方薬店", "つぐみ漢方堂")).toBe(true));
