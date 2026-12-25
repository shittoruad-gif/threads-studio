import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { sameDayRetryHint, retrySameDayTopic, SAME_DAY_ALLOWED_MARK, SAME_DAY_GUARD } from '../shared/sameDayTopic';
import { TopicRejectCounter, TOPIC_REJECT_LIMIT } from '../shared/topicRejects';
import { planFreshTopic } from '../shared/freshTopic';
import { checkHealthClaims } from '../shared/healthClaimGuard';

// 2026-12-25 acc36：ほぼ同じ文が同じ日に公開された（#9611・#9614）
const a = 'LINEの友だちが増えても、どこから登録されたのか分からないときは不安になります。\n株式会社しっとるでは、流入経路を1人ずつ計測できる仕組みを作りました。';
const b = '広告とホームページの雰囲気が違うと、ページを開いた瞬間に離れてしまう。';

describe('同じ日の同じ話', () => {
  it('書き直しの指示に、同じだった話と今日の投稿が入る', () => {
    const h = sameDayRetryHint('LINEの流入経路の計測', [a, b]);
    expect(h).toContain('LINEの流入経路の計測');
    expect(h).toContain('広告とホームページの雰囲気');
  });
  const run = (results: boolean[], guard: string = SAME_DAY_GUARD) => {
    const generate = vi.fn(async (_h: string) => results.shift() ?? false);
    return { generate, p: retrySameDayTopic({ lastGuard: () => guard, lastReason: () => '理由', lastHint: '- ★最後の1本。', generate }) };
  };
  it('別の話で書ければ1回で終わる', async () => {
    const { generate, p } = run([true]);
    expect(await p).toBe(true);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0][0]).toContain('理由');
    expect(generate.mock.calls[0][0]).not.toContain(SAME_DAY_ALLOWED_MARK);
  });
  it('書けなければ、最後は印を付けて今までどおり出す（枠を消さない）', async () => {
    const { generate, p } = run([false, true]);
    expect(await p).toBe(true);
    expect(generate.mock.calls[1][0]).toContain(SAME_DAY_ALLOWED_MARK);
    expect(generate.mock.calls[1][0]).toContain('★最後の1本。');
  });
  it('ほかの理由で落ちた枠では動かない', async () => {
    const { generate, p } = run([true], 'healthClaimGuard');
    expect(await p).toBe(false);
    expect(generate).not.toHaveBeenCalled();
  });
  it('通常の枠と「代わりを作る」の両方に入っている', () => {
    const src = readFileSync(new URL('./autoPostScheduler.ts', import.meta.url), 'utf8');
    expect(src.split('await retrySameDayTopic({').length - 1).toBe(2);
    // 今日の投稿だけを相手に、1本からでも見る（1本しか返らない判定が古い投稿を指すことがあるため）
    expect(src).toMatch(/reviewSamePoint\(naturalMain, todayPosts, \{[^}]*\}, 1\)/);
    expect(src.indexOf('if (spToday?.same)')).toBeGreaterThan(0);
    expect(src.indexOf('if (spToday?.same)')).toBeLessThan(src.indexOf('保証パスの最後の回のため、同じ話'));
  });
});

describe('落ち続ける主題は今日は選ばない（acc35「徹底サポート」）', () => {
  const now = new Date('2026-12-25T00:00:00Z');
  it('上限に達したアカウントの、その主題だけを外し、翌日は戻す', () => {
    const c = new TopicRejectCounter();
    for (let i = 1; i < TOPIC_REJECT_LIMIT; i++) c.note(35, '徹底サポート', now);
    expect(c.skipTopics(35, now)).toEqual([]);
    c.note(35, '徹底サポート', now);
    expect(c.skipTopics(35, now)).toEqual(['徹底サポート']);
    expect(c.skipTopics(34, now)).toEqual([]);
    expect(c.skipTopics(35, new Date('2026-12-25T15:00:00Z'))).toEqual([]);
  });
  it('外した主題は planFreshTopic で選ばれず、別の材料になる', () => {
    const recentPosts = Array.from({ length: 6 }, (_, i) => `遺伝子検査の結果を確認できます。その${i}回目のお話です`);
    const base = { recentPosts, materials: ['徹底サポート', 'セルライトゼロ導入'], protect: [] };
    const picks = (avoid: string[]) => new Set([0, 1, 2, 3].map((index) => planFreshTopic({ ...base, index, avoid }).topic));
    expect(picks([]).has('徹底サポート')).toBe(true);
    expect(Array.from(picks(['徹底サポート']))).toEqual(['セルライトゼロ導入']);
  });
});

describe('「これだけで〜」の約束（12/25 に公開されていた文）', () => {
  it.each(['これだけで肩の力がふっと抜けます。', 'これだけで縮こまった肋骨まわりが広がる。', 'これだけで丸まった背中が伸びやすくなる。', 'これだけでふっと息がしやすくなる。'])('止める：%s', (t) => {
    expect(checkHealthClaims(t).hits).toContain('これだけで楽になる約束');
  });
  it.each(['これだけでお腹に力が入りやすくなります。', '息を吐くだけでは肩の力は抜けません。', 'これだけで肩の力が抜けるという方もいます。', '短い文で改行するだけで、スマホでも読みやすくなりますね。', 'グラスを冷やすだけで家で作るお酒の味が変わる。'])('止めない：%s', (t) => {
    expect(checkHealthClaims(t).hits).not.toContain('これだけで楽になる約束');
  });
});
