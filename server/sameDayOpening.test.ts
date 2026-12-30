/** 2026-12-30 夜間整備：同じ日に、同じ1文目の投稿が2本公開されていた（acc45 #9951・#9953） */
import { describe, expect, it } from "vitest";
import { dropFirstSentence, sameDayOpening } from "../shared/repetitionGuard";

const A = "これまでに相談件数300名を超える更年期世代の女性たちとお話ししてきました。\n\n何をやっても痩せられないと悩む方は、オリジナル養生茶を日々の水分補給に取り入れることで内側から整えていくことができます🌿\n\nオンラインで全国からのご相談を受け付けています😊";
const B = "これまでに相談件数300名を超える更年期世代の女性たちとお話ししてきました。\n\n何をやっても痩せられないと悩む更年期世代の女性たちは、体質に合わせた食事を見直すことから始めています。\n\nオンラインで全国からのご相談を受け付けています😊";

describe("同じ日の、同じ1文目", () => {
  it("見つけて、その1文だけを外す", () => {
    expect(sameDayOpening(B, [A])).toContain("300名を超える");
    const cut = dropFirstSentence(B)!;
    expect(cut.startsWith("何をやっても痩せられない")).toBe(true);
    expect(cut).toContain("オンラインで全国から");
    expect(sameDayOpening(cut, [A])).toBeNull();
  });
  it("空白・記号の違いは同じとみなす", () => {
    expect(sameDayOpening("女性専用　腸活✕漢方ダイエット専門店をしています。\n\nお茶の話です。", ["女性専用 腸活✕漢方ダイエット専門店をしています！\n\n食事の話です。"])).not.toBeNull();
  });
  it("結びの文だけが同じ・1文目が違う・短い・ご本人の文は止めない", () => {
    expect(sameDayOpening("寒い季節は温かいお茶を選ぶ方が増えています。\n\nオンラインで全国からのご相談を受け付けています😊", [A])).toBeNull();
    expect(sameDayOpening("おはようございます。\n\n今日も開いています。", ["おはようございます。\n\n寒いですね。"])).toBeNull();
    expect(sameDayOpening(B, [A], { openings: new Set(["これまでに相談件数300"]) })).toBeNull();
    expect(sameDayOpening(B, [])).toBeNull();
  });
  it("外すと短くなる・前の文を受ける言葉で始まるときは外さない", () => {
    expect(dropFirstSentence("のべ60万人以上のお客様の体に向き合ってきた。\n国家資格を持っています。")).toBeNull();
    expect(dropFirstSentence("のべ60万人以上のお客様の体に向き合ってきた。\nその経験から、専用の器具を使った矯正で一人ひとりの状態に合わせて整えていきます。今日もお待ちしています。")).toBeNull();
  });
});
