import { describe, expect, it } from "vitest";
import { checkHealthClaims, healthClaimRetryHint, scrubSettingText } from "../shared/healthClaimGuard";
import { collapseDoubledParticle, findNewYearOpenPhrase } from "../shared/jpQualityGuard";
import { wantsCancelApproved } from "../shared/requestKind";

describe("2027-01-02 文章での取り消し（ご質問 #86）", () => {
  it("お客様の文面をそのまま受ける", () => {
    expect(wantsCancelApproved("先ほどの3件全て取り消す")).toEqual({ all: true, count: 3 });
  });
  it.each(["全部取り消して", "さっき承認した投稿を取り消したい", "今日の投稿をキャンセルしてください", "取り消す", "取り消し", "取り消したいです", "３件とも取り消してください"])("取り消しとして扱う: %s", (t) => {
    expect(wantsCancelApproved(t)).not.toBeNull();
  });
  it.each(["解約を取り消したい", "予約をキャンセルしたい", "プランの申し込みを全部取り消したい", "投稿を取り消さないで", "今日の投稿", "レッスンを1件キャンセル", "取り消しを全部取り消したい", "急なキャンセルが出たので、今日の15時から空きがあります。ご希望の方はご連絡ください。"])("違うご用件: %s", (t) => {
    expect(wantsCancelApproved(t)).toBeNull();
  });
  it("件数は全角でも読む", () => expect(wantsCancelApproved("３件とも取り消してください")?.count).toBe(3));
});

describe("年末年始（#10180）", () => {
  it("「朝から…準備をしています」を止める・1/4からは止めない", () => {
    const t = "新倉敷駅から車で少し走った玉島中央町です。\n朝からピラティスの準備をしています。";
    expect(findNewYearOpenPhrase(t, 1, 2)).toBeTruthy();
    expect(findNewYearOpenPhrase(t, 1, 4)).toBeNull();
    expect(findNewYearOpenPhrase("朝から頭が重いと、その日が億劫になります。", 1, 2)).toBeNull();
  });
});

describe("健康の言い切り（acc44）", () => {
  it.each(["整形外科で変化がなかった痛みもご相談ください。", "整形外科では改善しなかった痛みを改善に導く施術です。", "すっとスムーズに立てる朝を取り戻します。"])("止める: %s", (t) => expect(checkHealthClaims(t).ok).toBe(false));
  it.each(["病院では異常なしと言われたのに首や肩のつらさが続く。", "あなたの体の軽やかさを一緒に取り戻しましょう。", "その方にとっての本来の軽やかさを取り戻すことが大切だと実感しています。", "病院を紹介した上で施術を行っています。", "病院に通いながらでも、変わらず来られる方がいます。"])("止めない: %s", (t) => expect(checkHealthClaims(t).ok, t).toBe(true));
  it("登録の強みは空にせず、比較の部分だけ外す", () => {
    const r = scrubSettingText("特殊な専用台や器具を用いた矯正で、整形外科では改善しなかった痛みを改善に導きます");
    expect(r.text).toBe("特殊な専用台や器具を用いた矯正");
    expect(r.hits).toEqual(["ほかの医療機関との比較"]);
    expect(scrubSettingText("国家資格を4つ取得しています").text).toBe("国家資格を4つ取得しています");
  });
  it("作り直しの理由が伝わる", () => expect(healthClaimRetryHint(["ほかの医療機関との比較"], "short")).toContain("引き合いに出さない"));
});

describe("「な」の書き落とし（#10137）", () => {
  it("直す", () => expect(collapseDoubledParticle("強く引っ張らずに丁寧アプローチ。")).toBe("強く引っ張らずに丁寧なアプローチ。"));
  it.each(["丁寧なアプローチ。", "#丁寧施術", "丁寧に施術を行います。", "超丁寧施術院です"])("変えない: %s", (t) => expect(collapseDoubledParticle(t)).toBe(t));
});
