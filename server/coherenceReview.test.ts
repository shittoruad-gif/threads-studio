import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { coherencePrompt, parseCoherence, coherenceRetryHint } from './coherenceReview';

// 2026-12-03 三上様「全体的に日本語が不自然すぎる」「二度と同じミスは、繰り返さないように全て確認して」
const draft = '募集のお知らせです。\n初めての方も、自分のペースで大丈夫ですよ。\nカラオケの音が気になる時もありますか？';

describe('意味が通るかの検査：指示', () => {
  it('見る形（指す先・つながり・地名の付け足し・答えようのない問い）と、見ないもの（好み）が入る', () => {
    const p = coherencePrompt(draft, { businessType: '飲食店' });
    expect(p).toContain('指す先が無い');
    expect(p).toContain('地名の付け足し');
    expect(p).toContain('（地名）の施術');
    expect(p).toContain('好みの問題');
    expect(p).toContain('カラオケの音が気になる時もありますか？');
  });
});

describe('意味が通るかの検査：答えの読み取り', () => {
  const ans = (items: any[]) => JSON.stringify({ sentences: items });
  it('おかしい文が1つでもあれば、その文と理由を返す', () => {
    const r = parseCoherence(ans([
      { text: '募集のお知らせです。', ok: true, problem: '' },
      { text: 'カラオケの音が気になる時もありますか？', ok: false, problem: '前の文とつながらない' },
    ]), draft)!;
    expect(r.ok).toBe(false);
    expect(r.line).toContain('カラオケ');
    expect(coherenceRetryHint(r)).toContain('前の文とつながらない');
  });
  it('本文に無い文・理由の無い指摘は数えない（AIの作り話で止めない）', () => {
    expect(parseCoherence(ans([{ text: '本文に無い文を指摘しています。', ok: false, problem: 'おかしい' }]), draft)!.ok).toBe(true);
    expect(parseCoherence(ans([{ text: '募集のお知らせです。', ok: false, problem: '' }]), draft)!.ok).toBe(true);
    expect(parseCoherence(ans([{ text: '募集のお知らせです。', ok: true, problem: '' }]), draft)!.ok).toBe(true);
  });
  it('読めない答えは null（止めずに進める）', () => {
    expect(parseCoherence('not json', draft)).toBeNull();
    expect(parseCoherence(JSON.stringify({ ok: false }), draft)).toBeNull();
    expect(parseCoherence('', draft)).toBeNull();
  });
});

describe('意味が通るかの検査：生成への組み込み', () => {
  const src = readFileSync(new URL('./autoPostScheduler.ts', import.meta.url), 'utf8');
  it('自然さの採点より前で見て、保証パスの最後の1回だけは出して記録する（枠を消さない）', () => {
    const gate = src.indexOf("noteReject('coherence'");
    const nat = src.indexOf('const { reviewNaturalness, NATURALNESS_MIN_SCORE }');
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(nat);
    expect(src).toContain("guard: 'coherenceShipped'");
    // 文を1つ外す直し（作り話・繰り返し）のあと、保存の直前にももう一度見る
    const save = src.indexOf('opts.collect({ content: fullContent');
    //   12/17 acc27 #9064：外したあとに残った切れた文は、保存する本文（fullContent）で1文だけ直す。
    //   直した本文は、長さ・書かない言葉・別地域の地名を確かめてから使う
    const last = src.lastIndexOf("coherenceGate(mainText, '保存の直前', fullContent, saveStageOk)");
    expect(last).toBeGreaterThan(nat);
    expect(last).toBeLessThan(save);
    const useFixed = src.indexOf('if (coherenceRepairedText) fullContent = coherenceRepairedText;');
    expect(useFixed).toBeGreaterThan(last);
    expect(useFixed).toBeLessThan(save);
    expect(src).toContain('repairedTextFits(fullContent, fixed, SAFETY_LIMIT)');
    expect(src).toContain('!findAccountBannedWord(threadsAccountId, fixed)');
    expect(src).toContain("const finalGuaranteeTry = guarantee && String(retryHint || '').includes('★最後の1本。')");
  });
  it('3回目が意味の検査で落ちた枠は、保証パスの前に別の話題で2回作り直す', () => {
    const extra = src.indexOf("lastRejectGuard.get(rk) === 'coherence'");
    const guaranteePass = src.indexOf('// ★契約本数の保証（2026-09-18');
    expect(extra).toBeGreaterThan(0);
    expect(extra).toBeLessThan(guaranteePass);
    expect(src).toContain('別の話題で作り直し ${k}/2');
  });
  it('見るだけで動かせる（GUARD_SHADOW=coherence,placeGreeting）', async () => {
    expect(src).toContain("if (guardShadow('coherence')) {");
    expect(src).toContain("guard: 'coherenceShadow'");
    expect(src).toContain("if (greet && guardShadow('placeGreeting')) {");
    const { guardShadow } = await import('./autoPostScheduler');
    const before = process.env.GUARD_SHADOW;
    process.env.GUARD_SHADOW = 'coherence, placeGreeting';
    expect(guardShadow('coherence')).toBe(true);
    expect(guardShadow('placeGreeting')).toBe(true);
    expect(guardShadow('samePoint')).toBe(false);
    if (before === undefined) delete process.env.GUARD_SHADOW; else process.env.GUARD_SHADOW = before;
  });
  it('止める手段がある（COHERENCE_REVIEW_OFF=1）', () => {
    expect(readFileSync(new URL('./coherenceReview.ts', import.meta.url), 'utf8')).toContain('process.env.COHERENCE_REVIEW_OFF === "1"');
  });
});
