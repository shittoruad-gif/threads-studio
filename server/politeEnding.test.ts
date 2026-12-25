import { describe, it, expect } from 'vitest';
import { finishPunctuation, findPlainEndings, samplesArePlain } from '../shared/politeEnding';

describe('文末のととのえ', () => {
  it('言い切りが混ざる文を見つける', () => {
    const t = '肩が重いときは、耳たぶを軽く引っ張る。\nこれだけで首まわりが緩む\nお店では整体を行う。';
    expect(findPlainEndings(t).length).toBe(3);
    expect(findPlainEndings('椅子から立ち上がるとき、お腹に軽く力を入れる\n姿勢が崩れにくくなる。').length).toBe(2);
    expect(findPlainEndings('導線の見直しは本当に大切だと感じる。').length).toBe(1);
  });
  it('です・ます、体言止め、質問、引用は当てない', () => {
    const ok = '朝の体が重い日。\nそんな日は深呼吸がおすすめです😊\n「腰がつらい」\nみなさんはどうですか？\n冬の朝のからだ。\nコツはひとつ。\nお気軽にどうぞ';
    expect(findPlainEndings(ok)).toEqual([]);
  });
  it('「？」と句点を補う', () => {
    expect(finishPunctuation('今日はどのような朝を過ごしましたか')).toBe('今日はどのような朝を過ごしましたか？');
    expect(finishPunctuation('背中がラクになります\n次の行です。')).toBe('背中がラクになります。\n次の行です。');
    expect(finishPunctuation('うれしいです😊')).toBe('うれしいです😊');
  });
  it('お手本が言い切りの方は対象外と分かる', () => {
    expect(samplesArePlain('今日も走る。\n明日も走る。')).toBe(true);
    expect(samplesArePlain('今日も走ります。')).toBe(false);
  });
});

describe("言い切りの文末だけを直す（2026-12-25）", () => {
  it("文末だけ変わった直しは入れ替える", async () => {
    const { applyPlainEndingRepair, findPlainEndings } = await import("../shared/politeEnding");
    const text = "朝、腰が重い。\n骨の歪みが原因のこともある。\n今日の体調に目を向ける。";
    const found = findPlainEndings(text, { skipFirstLine: true });
    const out = applyPlainEndingRepair(text, found, "骨の歪みが原因のこともあります。\n今日の体調に目を向けます。");
    expect(out).toBe("朝、腰が重い。\n骨の歪みが原因のこともあります。\n今日の体調に目を向けます。");
  });
  it("「あるです」「行うます」・直っていない・数が合わない・文末以外が変わった直しは使わない", async () => {
    const { applyPlainEndingRepair } = await import("../shared/politeEnding");
    const text = "朝です。\n無理なく整える方法もある。";
    const found = ["無理なく整える方法もある。"];
    expect(applyPlainEndingRepair(text, found, "無理なく整える方法もあるです。")).toBeNull();
    expect(applyPlainEndingRepair(text, found, "無理なく整える方法もある。")).toBeNull();
    expect(applyPlainEndingRepair(text, found, "無理なく整える方法もあります。\nもう1行")).toBeNull();
    expect(applyPlainEndingRepair(text, found, "どなたでも無理なく整える方法があります。")).toBeNull();
    expect(applyPlainEndingRepair("整体を行う。", ["整体を行う。"], "整体を行うます。")).toBeNull();
  });
  it("句点の無い行は、句点を付けて直す", async () => {
    const { applyPlainEndingRepair } = await import("../shared/politeEnding");
    expect(applyPlainEndingRepair("朝です。\nこれだけで背中が伸びやすくなる\n", ["これだけで背中が伸びやすくなる"], "これだけで背中が伸びやすくなります")).toContain("伸びやすくなります。");
  });
});
