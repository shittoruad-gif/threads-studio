import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { findDupSentence, applyDupRepair, dupRepairPrompt, splitSentences } from '../shared/dupPhraseRepair';

// 2026-12-03 三上様「残っている課題も全部直して」：同じ言い回しが1文にあるだけなら、その1文だけ言い換える
const text = 'スタッフさんを募集しています。\n未経験の方も歓迎です。質問だけでもお気軽にDMください😊';

describe('同じ言い回しの1文だけ言い換える', () => {
  it('同じ言い回しをいちばん多く含む1文を選ぶ（文をまたいだ一致でも）', () => {
    expect(findDupSentence(text, 'です質問だけでもお気軽にDMください')).toBe('質問だけでもお気軽にDMください😊');
    expect(findDupSentence(text, '短い')).toBeNull();
    expect(findDupSentence(text, '本文に無い言い回しがここにあります')).toBeNull();
    expect(splitSentences(text)).toContain('未経験の方も歓迎です。');
  });
  it('言い換えた1文を当てはめる・使えない答えは null', () => {
    const fixed = applyDupRepair(text, '質問だけでもお気軽にDMください😊', '気になることは、DMでひとこと送ってくださいね😊')!;
    expect(fixed).toContain('未経験の方も歓迎です。気になることは、DMでひとこと送ってくださいね😊');
    expect(fixed).toContain('スタッフさんを募集しています。\n');
    expect(applyDupRepair(text, '質問だけでもお気軽にDMください😊', '')).toBeNull();
    expect(applyDupRepair(text, '質問だけでもお気軽にDMください😊', '1行目\n2行目')).toBeNull();
    expect(applyDupRepair(text, '質問だけでもお気軽にDMください😊', '質問だけでもお気軽にDMください')).toBeNull();
    expect(applyDupRepair(text, '質問だけでもお気軽にDMください😊', 'あ'.repeat(80))).toBeNull();
  });
  it('指示に、事実を足さない・同じ並びを使わないが入る', () => {
    const p = dupRepairPrompt('質問だけでもお気軽にDMください😊', '質問だけでもお気軽にDMください', text);
    expect(p).toContain('足さない、変えない');
    expect(p).toContain('同じ並びの言葉を使わない');
  });
  it('生成の流れ：言い換えたあとも同じ検査にかけ、重なっていれば今までどおり作り直す・店名は行ごとにも外す', () => {
    const src = readFileSync(new URL('./autoPostScheduler.ts', import.meta.url), 'utf8');
    expect(src).toContain('if (fixed && !findRepeatedPhraseExcept(fixed, recentPosts, dupOpts) && !findBannedTic(fixed) && !introducesTic(naturalMain, fixed) && (await repairKeepsHealthOk(naturalMain, fixed)))'); // 健康の断定も見る（2026-12-26 acc38 #9665）
    expect(src).toContain("guard: 'duplicatePhraseRepaired'");
    expect(src).toContain('const storeNameParts = String((project as any).storeName');
    expect(src.indexOf("guard: 'duplicatePhraseRepaired'")).toBeLessThan(src.indexOf("coherenceGate(naturalMain, '採点の前')"));
  });
});

describe("言い換えで事実を変えない・行の途中を言い換えない（2026-12-05 夜間整備）", () => {
  it("文の途中で改行した行は言い換えの対象にしない（作り直しに任せる）", async () => {
    const m = await import("../shared/dupPhraseRepair");
    const text = "ゴールド・プラチナ・ダイヤ帯の方と\n一緒に楽しくApexできる仲間を探してます。\n夜21時以降にワイワイ遊びたいな😊";
    expect(m.isLineFragment("ゴールド・プラチナ・ダイヤ帯の方と\n")).toBe(true);
    expect(m.findDupSentence(text, "ゴールドプラチナダイヤ帯の方と")).toBeNull();
    expect(m.isLineFragment("夜21時以降にワイワイ遊びたいな😊")).toBe(false);
    expect(m.dupRepairPrompt("腰痛に向き合ってきました。", "に向き合ってきました", text)).toContain("結果を言い切る言葉を新しく足さない");
    expect(m.isLineFragment("質問だけでもお気軽にDMください。")).toBe(false);
  });
  it("カタカナの名前・数字が消えた言い換えは使わない", async () => {
    const m = await import("../shared/dupPhraseRepair");
    const s = "ゴールド・プラチナ・ダイヤ帯で、夜21時から遊んでいます。";
    expect(m.applyDupRepair(s, s, "中位〜上位ランクのロビーで、夜から遊んでいます。")).toBeNull();
    expect(m.applyDupRepair(s, s, "該当するランク帯で、夜21時から遊んでいます。")).toBeNull();
    expect(m.applyDupRepair(s, s, "夜21時からは、ゴールド・プラチナ・ダイヤ帯にいます。")).toBe("夜21時からは、ゴールド・プラチナ・ダイヤ帯にいます。");
  });
  it("名前の無い締めの1文は今までどおり言い換えられる", async () => {
    const m = await import("../shared/dupPhraseRepair");
    const text = "今日は雨ですね。\n質問だけでもお気軽にご連絡ください。";
    const bad = m.findDupSentence(text, "質問だけでもお気軽にご連絡ください");
    expect(bad).toBeTruthy();
    expect(m.applyDupRepair(text, bad!, "気になることは、ひとことからでも送ってください。")).toContain("ひとことからでも");
  });
});
