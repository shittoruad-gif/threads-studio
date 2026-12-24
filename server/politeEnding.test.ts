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
