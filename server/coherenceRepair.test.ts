import { describe, it, expect, vi } from "vitest";

/**
 * 2026-12-16 夜間整備 acc37 #9004：健康の断定のガードが1文目を落とし、
 * 「首の可動域の制限や、…として出てくることも少なくありません。」が何の話か分からないまま先頭に残った。
 * 保証パスの最後の1本は枠を消さないため、意味の関門が見つけても承認カードで届き、✕で見送られた。
 * → 出す前にその1文だけを直す。直した文が関門を通らなければ使わない。
 */
const llm = vi.hoisted(() => ({ answers: [] as string[] }));
vi.mock("./_core/llm", () => ({
  invokeLLM: vi.fn(async (req: any) => {
    if (req?.purpose === "coherence_review") {
      return { choices: [{ message: { content: JSON.stringify({ sentences: [{ text: "x", ok: true, problem: "" }] }) } }] };
    }
    return { choices: [{ message: { content: llm.answers.shift() ?? "" } }] };
  }),
}));

import { coherenceRepairPrompt, repairIncoherentLine } from "./coherenceReview";

const LINE = "首の可動域の制限や、慢性的な肩こり、頭痛、腰の違和感として出てくることも少なくありません。";
const TEXT = `${LINE}\n\n八潮市にあるどい接骨院では、事故後の状態をしっかりと見極めて対応いたします😊`;
const CO = { ok: false, line: LINE, problem: "前に説明がなく何が出てくるか分からない" };

describe("意味が通りにくい1文の直し（#9004）", () => {
  it("指示に、何の話かを入れる・効果や数字を足さない、が入っている", () => {
    const p = coherenceRepairPrompt(LINE, CO.problem, TEXT);
    expect(p).toContain("何の話か");
    expect(p).toMatch(/効果・改善・治る・痛みが消える/);
    expect(p).toContain(LINE);
  });

  it("その1文だけを差し替え、ほかの文は変えない", async () => {
    llm.answers.push("交通事故による不調は、首の可動域の制限や、慢性的な肩こり、頭痛、腰の違和感として出てくることも少なくありません。");
    const fixed = await repairIncoherentLine(TEXT, CO, { businessType: "接骨院" });
    expect(fixed).toMatch(/^交通事故による不調は、首の可動域/);
    expect(fixed).toContain("八潮市にあるどい接骨院では、事故後の状態をしっかりと見極めて対応いたします😊");
  });

  it("本文に無い文・使えない答え（空・複数行）は直さない", async () => {
    expect(await repairIncoherentLine(TEXT, { ...CO, line: "本文に無い文です。" })).toBeNull();
    llm.answers.push("");
    expect(await repairIncoherentLine(TEXT, CO)).toBeNull();
    llm.answers.push("1行目。\n2行目。");
    expect(await repairIncoherentLine(TEXT, CO)).toBeNull();
  });
});
