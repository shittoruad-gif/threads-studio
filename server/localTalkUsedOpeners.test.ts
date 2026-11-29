import { describe, it, expect } from "vitest";
import { usedLocalTalkOpeners, recentLocalTalks, localTalkNote, pickFreshLocalTopic, LOCAL_TALK_FRESH_TOPICS } from "../shared/localTalk";
import { repeatedTopic } from "../shared/accountStyle";

// 2026-11-29 夜間整備：自社のアカウントで、地元の問いかけの作り直しが3回とも前に出した1行目に戻り、枠が欠けていた。
// 検査（1行目の重なり・60日）は変えず、検査が見るのと同じ期間の書き出しを生成へ先に渡す。
describe("地元の会話：この2か月に出した書き出しを先に渡す", () => {
  const past = [
    "倉敷市玉島でスーパーに行くなら、\nどこが一番落ち着きますか？",
    "年末の買い出し、\n玉島の人はどこまで行く派ですか？",
    "小さい頃によく遊んだ場所、\n玉島の人はどこでしたか？",
    "猫背や反り腰、気になります。\n姿勢を良くしようと意識するだけでは、なかなか続きません。倉敷市で姿勢が気になる方へ。体の使い方から見直すのがおすすめです。長い文の投稿は地元の会話ではないので数えません。そのため、ここでは拾われないことを確かめます。こういうことはありませんか？",
    "倉敷の人に聞きたいんですけど、秋といえば何ですか？",
    "玉島で、肌寒い日に食べたくなるものって何ですか？🍲",
    "玉島中央町で、最近お気に入りの散歩コースありますか？",
  ];
  it("直近の「もう使った話」に入っていない、前の書き出しを拾う（実際に落ちた3つ）", () => {
    const named = recentLocalTalks(past.slice(0, 3));
    const used = usedLocalTalkOpeners(past, named).recent;
    expect(used).toContain("倉敷の人に聞きたいんですけど、秋といえば何ですか？");
    expect(used.some((u) => u.startsWith("玉島で、肌寒い日に食べたくなるもの"))).toBe(true);
    expect(used.some((u) => u.startsWith("玉島中央町で、最近お気に入りの散歩コース"))).toBe(true);
    // 直近の分は二重に出さない・長いお店の投稿は入れない
    expect(used.some((u) => u.includes("スーパー"))).toBe(false);
    expect(used.some((u) => u.includes("猫背"))).toBe(false);
  });
  it("最大本数で止まる・同じ書き出しは1回だけ", () => {
    const many = Array.from({ length: 30 }, (_, i) => `玉島の人に聞きたい話その${i}、どう思いますか？`);
    expect(usedLocalTalkOpeners([...many, ...many], [], 12).recent).toHaveLength(12);
  });
  it("何度も使った頭（3回以上）を多い順に拾う。1〜2回のものは入れない", () => {
    const p2 = [
      "玉島中央町を歩いていると、少しずつ冬の気配を感じますね。どこが好きですか？",
      "玉島中央町を歩くとき、ふと立ち止まる場所はありますか？",
      "玉島中央町を歩いていて、つい寄ってしまうお店はどこですか？",
      "玉島中央町を歩いていると、パンの匂いがしませんか？",
      "年末の買い出し、玉島の人はどこまで行く派ですか？",
    ];
    const f = usedLocalTalkOpeners(p2).frequent;
    expect(f).toEqual(["玉島中央町を歩い"]);
  });
  it("決まりの文に名指しで入る。無ければ何も足さない", () => {
    const note = localTalkNote({ places: ["玉島"], allowEmoji: false, usedOpeners: { recent: ["倉敷の人に聞きたいんですけど、秋といえば何ですか？"], frequent: ["玉島中央町を歩い"] } });
    expect(note).toContain("「玉島中央町を歩い…」");
    expect(note).toContain("地名や「〜の人に聞きたいんですけど」から書き出さず");
    expect(note).toContain("今回の話題は「");
    expect(note).toContain("季節・天気・気温・食べ物・味覚・景色の話にしない");
    // 書き出しが出尽くしていないアカウント（frequent なし）には話題の指定を入れない
    expect(localTalkNote({ places: ["玉島"], allowEmoji: false, usedOpeners: { recent: ["年末の買い出し、玉島の人はどこまで行く派ですか？"], frequent: [] } })).not.toContain("今回の話題は「");
    expect(note).toContain("この2か月にもう出した");
    expect(note).toContain("倉敷の人に聞きたいんですけど、秋といえば何ですか？");
    expect(localTalkNote({ places: ["玉島"], allowEmoji: false })).not.toContain("この2か月にもう出した");
  });
  it("検査は変えていない：前と同じ1行目は今までどおり重なりとして拾う", () => {
    expect(repeatedTopic("倉敷の人に聞きたいんですけど、秋といえば何ですか？\n教えてください。", past)).not.toBeNull();
  });
  it("話題の指定は端の値でも表の中から選ぶ", () => {
    expect(pickFreshLocalTopic(0)).toBe(LOCAL_TALK_FRESH_TOPICS[0]);
    expect(pickFreshLocalTopic(0.9999)).toBe(LOCAL_TALK_FRESH_TOPICS[LOCAL_TALK_FRESH_TOPICS.length - 1]);
    expect(pickFreshLocalTopic(1)).toBe(LOCAL_TALK_FRESH_TOPICS[LOCAL_TALK_FRESH_TOPICS.length - 1]);
  });
});
