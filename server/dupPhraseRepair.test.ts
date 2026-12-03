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
    expect(src).toContain('if (fixed && !findRepeatedPhraseExcept(fixed, recentPosts, dupOpts) && !findBannedTic(fixed))');
    expect(src).toContain("guard: 'duplicatePhraseRepaired'");
    expect(src).toContain('const storeNameParts = String((project as any).storeName');
    expect(src.indexOf("guard: 'duplicatePhraseRepaired'")).toBeLessThan(src.indexOf("coherenceGate(naturalMain, '採点の前')"));
  });
});
