import { describe, it, expect } from "vitest";
import { LOCAL_TALK_ANGLE_ID, LOCAL_TALK_ACCOUNT_PLAN, localTalkPlanFor, localTalkDue, localTalkNote, localTalkCapped, offTopicLocalTalk, mentionsTownList, bodyTalk, LOCAL_TALK } from "../shared/localTalk";
import { nudgeAwayFromOccupied } from "../shared/fixedPostHours";

describe("地元の会話の入れ方を決めてあるアカウント（2026-11-28）", () => {
  it("表に無いアカウントは今までどおり（何も決めない）", () => {
    expect(localTalkPlanFor(999999)).toBeNull();
    expect(localTalkPlanFor(null)).toBeNull();
    expect(localTalkDue(null, [])).toBe(false);
  });

  it("直近 everyN-1 本に地元の会話が無ければ、次の1本を地元の会話にする", () => {
    const plan = { everyN: 3 };
    expect(localTalkDue(plan, ["lesson", "qa", LOCAL_TALK_ANGLE_ID])).toBe(true);
    expect(localTalkDue(plan, ["lesson", LOCAL_TALK_ANGLE_ID, "qa"])).toBe(false);
    expect(localTalkDue(plan, [LOCAL_TALK_ANGLE_ID, "qa", "lesson"])).toBe(false);
    expect(localTalkDue(plan, [])).toBe(true);
  });

  it("3本続けて作ると、地元の会話は1本だけ入る", () => {
    const plan = { everyN: 3 };
    const recent: string[] = ["lesson", "qa", "seasonal"];
    const made: string[] = [];
    for (let i = 0; i < 6; i++) {
      const a = localTalkDue(plan, recent) ? LOCAL_TALK_ANGLE_ID : "lesson";
      made.push(a);
      recent.unshift(a);
    }
    expect(made.filter((a) => a === LOCAL_TALK_ANGLE_ID)).toHaveLength(2);
    expect(made.slice(0, 3).filter((a) => a === LOCAL_TALK_ANGLE_ID)).toHaveLength(1);
  });

  it("寄せ方は、その回の指示に入る（決めていなければ入らない）", () => {
    const base = localTalkNote({ places: ["岡山"], allowEmoji: true });
    expect(base).not.toContain("寄せ方");
    const plan = LOCAL_TALK_ACCOUNT_PLAN[25]!;
    const note = localTalkNote({ places: ["岡山"], allowEmoji: true, focus: plan.focus });
    expect(note).toContain("このお店の「地元の会話」の寄せ方");
    expect(note).toContain("天気・気温");
    expect(note).toContain("必ず質問で終える");
  });
});

describe("すでにある投稿から離して置く（2026-11-28）", () => {
  const at = (h: number, m: number) => new Date(Date.UTC(2026, 10, 28, h - 9, m));
  it("離れていれば元のまま", () => {
    expect(nudgeAwayFromOccupied(at(21, 15), [at(15, 0)], 25).getTime()).toBe(at(21, 15).getTime());
    expect(nudgeAwayFromOccupied(at(21, 15), [], 25).getTime()).toBe(at(21, 15).getTime());
  });
  it("11分差なら、25分以上あくまで後ろへ", () => {
    const out = nudgeAwayFromOccupied(at(21, 15), [at(21, 26)], 25);
    expect(out.getTime()).toBe(at(21, 55).getTime());
  });
  it("後ろに空きが無ければ前へ（その日のうちに置く）", () => {
    const out = nudgeAwayFromOccupied(at(23, 40), [at(23, 45)], 25);
    expect(out.getTime()).toBe(at(23, 20).getTime());
  });
  it("先に置いた枠どうしも離れる", () => {
    const occupied = [at(21, 26)];
    const a = nudgeAwayFromOccupied(at(21, 15), occupied, 25);
    const b = nudgeAwayFromOccupied(at(21, 40), [...occupied, a], 25);
    expect(Math.abs(b.getTime() - a.getTime())).toBeGreaterThanOrEqual(25 * 60_000);
    expect(Math.abs(b.getTime() - at(21, 26).getTime())).toBeGreaterThanOrEqual(25 * 60_000);
  });
});

describe("自社の店の地元の会話は1日1本まで・町か体の話だけ（2026-12-04）", () => {
  const LT = LOCAL_TALK_ANGLE_ID;
  it("玉島・金光は3本に1本まで（2026-12-21 表示10万の目標で 5本に1本・10本に1本から変更）", () => {
    expect(localTalkCapped(localTalkPlanFor(10), ["qa", LT, "lesson"])).toBe(true);
    expect(localTalkCapped(localTalkPlanFor(10), ["qa", "a", LT])).toBe(false);
    expect(localTalkCapped(localTalkPlanFor(12), [LT, "a"])).toBe(true);
    expect(localTalkCapped(localTalkPlanFor(12), ["a", "b", LT])).toBe(false);
  });
  it("上限はお客様のアカウントには掛からない（表に無い・acc25 は上限なし）", () => {
    expect(localTalkCapped(localTalkPlanFor(999999), [LT])).toBe(false);
    expect(localTalkCapped(localTalkPlanFor(25), [LT])).toBe(false);
    expect(LOCAL_TALK.share).toBe(0.1); // 12/14 0.4→0.1（週2本の上限は shared/businessIdentity.ts）
  });
  it("続けて作っても、玉島は3本に1本まで", () => {
    const plan = localTalkPlanFor(10)!;
    const recent: string[] = ["a", "b", "c", "d"];
    const made: string[] = [];
    for (let i = 0; i < 15; i++) {
      // 重みの選択が毎回地元の会話を選ぶ最悪の場合でも、上限で止まる
      const a = localTalkCapped(plan, recent) ? "lesson" : LT;
      made.push(a); recent.unshift(a);
    }
    expect(made.filter((a) => a === LT)).toHaveLength(5);
  });
  it("町とも体とも関係のない話は作り直し（実際に出た投稿）", () => {
    const places = ["倉敷市", "玉島", "玉島中央町"];
    expect(offTopicLocalTalk("目玉焼き、しょうゆとソースのどちらをかけることが多いですか？", places)).toBe(true);
    expect(offTopicLocalTalk("車で移動するとき、ラジオを流すことが多いですか？ それともお気に入りの音楽を流す派ですか？", places)).toBe(true);
    expect(offTopicLocalTalk("寝るとき横向き派の人、朝どっちの肩が固まってます？", places)).toBe(false);
    expect(offTopicLocalTalk("玉島の名物といえば何ですか？", places)).toBe(false);
  });
  it("渡している町の名前・岡山の言い方を使った話は、町の話として数える（2026-12-26・1日13回落ちていた実例）", () => {
    for (const t of ["岡山弁で「しわい」って聞くと、どんな意味だと思いますか？😊", "岡山弁で「たう」って言われたら、みなさんはすぐに分かりますか？笑"]) {
      expect(offTopicLocalTalk(t, ["倉敷", "玉島"])).toBe(true); // 登録の地名だけでは町の話と分からない
      expect(mentionsTownList(10, t)).toBe(true);
    }
    expect(mentionsTownList(12, "寄島の牡蠣って、家ではどうやって食べるのが一番好きですか？😊")).toBe(true);
    // 関係のない話・ふつうの「みてる」・ほかのお店は今までどおり
    expect(mentionsTownList(10, "目玉焼き、しょうゆとソースのどちらをかけることが多いですか？")).toBe(false);
    expect(mentionsTownList(10, "夜にテレビをみてる人、何の番組が好きですか？")).toBe(false);
    expect(mentionsTownList(99, "岡山弁で「しわい」って聞くと？")).toBe(false);
  });
  it("自社の店は、書き出しが重なっても「土地と関係のない暮らしの話・地名なし・体の話なし」へ寄せない", () => {
    const used = { recent: [], frequent: ["玉島中央町で"] };
    const own = localTalkNote({ places: ["玉島"], allowEmoji: false, focus: localTalkPlanFor(10)!.focus, usedOpeners: used, relevantOnly: true });
    expect(own).not.toContain("土地と関係のない暮らしの話なので");
    expect(own).toContain("この頭で始めない");
    expect(own).toContain("町とも体とも関係のない話はしない");
    const other = localTalkNote({ places: ["玉島"], allowEmoji: false, usedOpeners: used });
    expect(other).toContain("土地と関係のない暮らしの話なので");
  });
  it("体の話か町の話かを分ける（体の話に地名を付けたら作り直し・町の話は地名が主役でよい）", () => {
    expect(bodyTalk("玉島中央町を走っているとき、ハンドルをぎゅっと握って肩に力が入る")).toBe(true);
    expect(bodyTalk("玉島で車の運転中、新幹線をくぐるアンダーパス、初めて通るときドキドキしませんでしたか？")).toBe(false);
  });
});
