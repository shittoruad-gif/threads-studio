import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { samePointCandidates, samePointPrompt, parseSamePoint, samePointRetryHint, samePointAvoidNote } from './samePointReview';
import { REPETITION_RULES as R } from '../shared/repetitionRules';

// 2026-12-02 三上様「同じような内容ばかりとのクレームが何回も上がっているので、そろそろ改善して」：R7 同じ話の繰り返し
const tip1 = '朝、布団から出ようとすると腰が重い。\n\nそんな時、起き上がる前に布団の中で数回寝返りをしてみましょう。';
const tip2 = '朝晩の冷え込みで、腰に違和感を感じる方が増えています。\n起き上がる前に布団の中で数回寝返りをしてみましょう。';
const other = '交通事故に遭って何をすればいいか分からない。そんな不安を抱えて来院された方がいました。';

describe('R7 比べる相手', () => {
  it('同じ本文・短すぎる文・下書きそのものを外し、最大本数で切る', () => {
    const c = samePointCandidates([tip1, tip1, 'みじかい', other, tip2], tip2);
    expect(c).toEqual([tip1, other]);
    const many = Array.from({ length: 50 }, (_, i) => `投稿${i}の本文です。中身はそれぞれ違う話を書いています。`);
    expect(samePointCandidates(many, '').length).toBe(R.samePoint.maxPosts);
  });
  it('プロンプトに番号つきで過去の投稿と下書きが入る', () => {
    const p = samePointPrompt(tip2, [tip1, other], { businessType: '整骨院' });
    expect(p).toContain('[1] 朝、布団から出ようとすると');
    expect(p).toContain('[2] 交通事故に遭って');
    expect(p).toContain('【新しい下書き】');
    expect(p).toContain('締めの案内が共通なだけ');
  });
});

describe('R7 判定の読み取り', () => {
  const past = [tip1, other];
  it('同じなら番号の投稿を返す・範囲外の番号や false は同じにしない', () => {
    const r = parseSamePoint(JSON.stringify({ same: true, index: 1, point: '布団の中で寝返りのコツ' }), past)!;
    expect(r.same).toBe(true);
    expect(r.matched).toBe(tip1);
    expect(samePointRetryHint(r)).toContain('布団の中で寝返りのコツ');
    expect(parseSamePoint(JSON.stringify({ same: true, index: 9, point: 'x' }), past)!.same).toBe(false);
    expect(parseSamePoint(JSON.stringify({ same: false, index: 0, point: '' }), past)!.same).toBe(false);
  });
  it('読めない答えは null（止めずに進める）', () => {
    expect(parseSamePoint('not json', past)).toBeNull();
    expect(parseSamePoint('', past)).toBeNull();
  });
});

describe('R7 生成の指示に足す「最近書いた話」', () => {
  it('比べる相手が少なければ足さない・多ければ書き出しを並べる', () => {
    expect(samePointAvoidNote([tip1])).toBe('');
    const note = samePointAvoidNote([tip1, other, tip2]);
    expect(note).toContain('最近14日に書いた話');
    expect(note).toContain('- 交通事故に遭って');
  });
});

describe('R7 生成への組み込み', () => {
  const src = readFileSync(new URL('./autoPostScheduler.ts', import.meta.url), 'utf8');
  it('自然さの採点より前で判定し、保証パスの最後の1回だけは出す', () => {
    const gate = src.indexOf("noteReject('samePoint'");
    const nat = src.indexOf('const { reviewNaturalness, NATURALNESS_MIN_SCORE }');
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(nat);
    expect(src).toContain("const finalGuarantee = guarantee && String(retryHint || '').includes('★最後の1本。')");
    expect(src).toContain("'- ★最後の1本。登録されているお店の情報");
    expect(src).toContain('samePointAvoidNote([...recentPosts, ...(await older14Posts())])');
  });
});
