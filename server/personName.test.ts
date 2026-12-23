import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { mentionsPersonName } from "../shared/personName";
import { dropPersonNames } from "./declineFollowup";

// 2026-12-23 夜間整備：acc35 の「足す案」に、口コミを書いた方の名前が入っていた（ここでは名前を架空のものに置き換えた）
describe("個人の名前が入った材料を足さない", () => {
  it("名前＋さん・様・くん（漢字・ローマ字・イニシャル・ニックネーム）は当たる", () => {
    for (const t of [
      "ダイエットのために山本花子さんが来た", "ダイエットでRi Kさんが来た", "産後の育児のためにm nさんが腰痛と肩こりで来た",
      "Yamada Hanako様がダイエット目的で来店した", "たろうくんままが腰の痛みで来た", "たろうくんまま様が1歳児を連れて来店した",
      "C・Tさん（入社8年目）が入社した", "田中様から紹介",
    ]) expect(mentionsPersonName(t), t).toBe(true);
  });
  it("個人を指さない呼び方は当たらない", () => {
    for (const t of [
      "患者様の施術目標を旅行の目的地と考える", "お子様から年配の方まで幅広いお客様が来店", "妊婦さんやママさんも安心して来院できますか？",
      "赤ちゃんの頭の形について相談したくて通い始めた方", "4か月の子どもを連れて初めて来院した患者さん", "施術中は先生の奥さんが赤ちゃんに付きっきりで相手",
      "呉服屋さんにお願いしている", "身体の様子を見ながら調整", "様々なお悩みに対応", "皆様のお声", "たくさんの方が来院", "48歳女性が全身のお悩みで来た", "", null,
    ]) expect(mentionsPersonName(t as any), String(t)).toBe(false);
  });
  it("案から名前の項目だけを外し、ほかは残す（作るとき・足すときの両方で通す）", () => {
    const r = dropPersonNames({ strength: ["女性スタッフの笑顔"], realEpisodes: ["山本花子さんが来た", "産後の方が腰痛で来た"], faq: [], menu: ["Inbody"], realProofs: [], discrepancies: ["登録：A／ページ：B"] });
    expect(r.dropped).toBe(1);
    expect(r.proposal.realEpisodes).toEqual(["産後の方が腰痛で来た"]);
    expect(r.proposal.menu).toEqual(["Inbody"]);
    expect(r.proposal.discrepancies).toHaveLength(1);
    const src = readFileSync("server/declineFollowup.ts", "utf8");
    expect(src.match(/= dropPersonNames\(proposal\)/g)).toHaveLength(2);
  });
});
