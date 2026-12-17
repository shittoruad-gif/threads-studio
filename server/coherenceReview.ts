/**
 * 「日本語として意味が通るか」だけをAIに見させる関門（2026-12-03 三上様「全体的に日本語が不自然すぎる」「二度と同じミスは、繰り返さないように全て確認して」）。
 *
 * きっかけ（12/3 朝の生成・公開または承認待ちになった文）：
 *  - 「自律神経の乱れを診てきた私がそう感じます。」で始まる（「そう」が指す文が無い）
 *  - 「『スタッフが優しく、サロンの雰囲気も良かった』からすぐ安心に変わった。」（文がつながらない）
 *  - 募集の文の最後に「カラオケの音が気になる時もありますか？」（前の文と関係がない問いかけ）
 *  - 「足の重さがそのままになっている。（住所）の施術で整えます」（地名の施術、になっている）
 *  - 「（駅名）のまわりを『〜だわさ』って言います？」（問いかけの意味が通らない）
 *  - 「倉敷市玉島で、ふと気づくと腰が重いなと感じる瞬間。笑」（地名の付け足し・「笑」が合わない）
 * 自然さの採点（naturalnessReview）は「店主が打った文に見えるか」を見ており、上の文に4〜5点を付けていた
 * （12/3 かけ直し：意味の通らない問いかけ2本が 4/5・5/5）。ここでは書きぶりは見ず、意味が通るかだけを見る。
 * 判定できないとき（API障害）は止めない。止める手段：本番の環境変数 COHERENCE_REVIEW_OFF=1。
 */
import { invokeLLM } from "./_core/llm";

export interface CoherenceResult {
  ok: boolean;
  /** 意味が通らない文（本文からそのまま抜き出したもの）。ok なら空 */
  line: string;
  /** 何がおかしいか（短く・作り直しの指示に使う）。ok なら空 */
  problem: string;
}

const SCHEMA = {
  name: "coherence_review",
  schema: {
    type: "object",
    properties: {
      sentences: {
        type: "array",
        description: "本文を1文ずつ、上から順に全部並べる（改行・「。」「？」で区切る）",
        items: {
          type: "object",
          properties: {
            text: { type: "string", description: "その文を本文からそのまま" },
            ok: { type: "boolean", description: "その文だけ読んで意味が取れ、前の文ともつながっていれば true。【おかしい文】のどれかに当たれば false" },
            problem: { type: "string", description: "ok=false のとき、何がおかしいかを30字ほどで。ok=true なら空" },
          },
          required: ["text", "ok", "problem"],
          additionalProperties: false,
        },
      },
    },
    required: ["sentences"],
    additionalProperties: false,
  },
  strict: true,
} as const;

const clip = (s: string, n: number) => Array.from(String(s || "").trim()).slice(0, n).join("");

export function coherencePrompt(draft: string, ctx: { businessType?: string | null } = {}): string {
  return `あなたは日本語の校正者です。${ctx.businessType || "お店"}がSNS（Threads）に出す短い投稿を読み、「日本語として意味が通るか」だけを判定してください。
書きぶりの好み・宣伝っぽさ・ありきたりかどうか・絵文字・改行・口調は見ません。意味が通るかだけを見ます。

【おかしい文（1つでもあれば ok=false）】
- 指す先が無い：「そう感じます」「その方は」「あの通り」「アレ」のように、前に出ていないもの・名前を伏せたものを指している
- つながらない：前の文と関係のない文・問いかけが急に出てくる（例：スタッフ募集の話の最後に「カラオケの音が気になる時もありますか？」）
- 文として成り立たない：主語と述語が合わない、助詞がおかしい、途中で切れている（例：「『雰囲気も良かった』からすぐ安心に変わった。」「夜にかけて投稿しても、でした。」）
- 言葉の組み合わせがおかしい：「（住所・地名）の施術で整えます」「（駅名）のまわりを『〜だわさ』って言います？」のように、そのまま読むと意味が取れない
- 地名の付け足し：土地と関係のない話（家事・朝の習慣・体の感覚など）に「（地名）で、」「（地名）でも」と地名だけを付けている（例：「倉敷市玉島で、ふと気づくと腰が重いなと感じる瞬間。」「玉島中央町でタオルを干すとき」）
- 答えようのない問いかけ：何を聞いているのか分からない、だれも答えられない質問で終わっている
- 文字の間違い：日本語に無い漢字（簡体字など）・明らかな誤字

【おかしいとしないもの】
- 話し言葉の崩し（「〜ですよね」「笑」「…」）、体言止め、短い文、改行の多さ
- 店名・地名・営業時間・予約の案内が入っていること（意味が通っていればよい）
- 地元の食べ物・場所・方言・季節の話に地名が入っていること（土地の話なので自然）
- 内容がありきたり・宣伝っぽい・前にも読んだ気がする（ここでは見ない）

【投稿】
${clip(draft, 800)}

1文ずつ、次の3つを確かめてください。①その文の「そう・その・あの・これ」が指すものは、前の文に書いてあるか（1文目にあれば指す先が無い）。②地名のすぐ後ろの言葉とつなげて読んで意味が通るか（「（地名）の施術」「（地名）でタオルを干す」「（地名）でもやめられない」は通らない）。③問いかけは、前の文の話の続きになっていて、読んだ人が一言で答えられるか。\n好みの問題（ありきたり・宣伝っぽい）では ok=false にしません。`;
}

export function parseCoherence(content: unknown, draft: string): CoherenceResult | null {
  if (typeof content !== "string" || !content.trim()) return null;
  try {
    const j = JSON.parse(content);
    if (!Array.isArray(j.sentences)) return null;
    const norm = (x: string) => String(x || "").replace(/[\s　「」『』。、！!？?]/g, "");
    const body = norm(draft);
    for (const it of j.sentences) {
      if (it?.ok !== false) continue;
      const line = clip(String(it.text || ""), 80);
      const problem = clip(String(it.problem || ""), 60);
      // 抜き出した文が本文に無い（AIの作り話）・理由が言えないものは数えない
      if (!line || !problem || Array.from(norm(line)).length < 4 || !body.includes(norm(line).slice(0, 8))) continue;
      return { ok: false, line, problem };
    }
    return { ok: true, line: "", problem: "" };
  } catch {
    return null;
  }
}

/** 作り直しの指示 */
export function coherenceRetryHint(r: CoherenceResult): string {
  return `- 「${clip(r.line, 50)}」は日本語として意味が通らない（${r.problem}）。この文は書かない。1文ずつ、前の文とつながっているか・指している物が前に出ているか・地名を付け足していないかを確かめ、声に出して読んで自然な文だけで書く。`;
}

export async function reviewCoherence(draft: string, ctx: { businessType?: string | null } = {}): Promise<CoherenceResult | null> {
  if (process.env.COHERENCE_REVIEW_OFF === "1") return null;
  if (Array.from(String(draft || "").replace(/\s+/g, "")).length < 10) return { ok: true, line: "", problem: "" };
  try {
    const res: any = await invokeLLM({
      purpose: "coherence_review",
      reasoningEffort: "medium",
      temperature: 0,
      messages: [{ role: "user", content: coherencePrompt(draft, ctx) }],
      outputSchema: SCHEMA as any,
    });
    return parseCoherence(res?.choices?.[0]?.message?.content, draft);
  } catch (e) {
    console.warn("[CoherenceReview] 判定できませんでした（止めずに進めます）:", (e as Error)?.message);
    return null;
  }
}

/**
 * ★保証パスの最後の1本で「意味が通りにくい文」が見つかったとき、出す前にその1文だけを直す（2026-12-16 夜間整備 acc37 #9004）。
 *   健康の断定のガードが1文目（事故のあとの痛みの話）を落とし、2文目「首の可動域の制限や、…として出てくることも少なくありません。」が
 *   何の話か分からないまま先頭に残った。関門はこれを見つけていたが、最後の1本は枠を消さないため承認カードで届き、✕で見送られた。
 *   ここでは、その1文に「何の話か」を入れて単独で意味が通る形にする。直した文が意味の関門を通らなければ使わない（今までどおり出す）。
 *   効果・数字・体験談は足させない。健康の断定の検査は呼び出し側でかけ直す。
 */
export function coherenceRepairPrompt(line: string, problem: string, whole: string): string {
  return `次の投稿の中の1文が、日本語として意味が通りにくくなっています（理由：${clip(problem, 40)}）。その1文だけを、前に説明が無くても意味が通る1文に書き直してください。

- 何の話か（何が・誰が）を、その1文の中に入れる。投稿の全体に出てくる言葉だけを使う。
- 効果・改善・治る・痛みが消える・楽になる・数字・お客様の体験談・価格は足さない。
- 店名・地名・連絡の方法（DM・LINE・電話・リンク など）は足さない、変えない。
- 「その」「そう」「あの」のような、前の文を指す言葉を使わない。
- です・ます調か常体か、絵文字の有無は元の文に合わせる。長さは元の文と同じくらい。

【投稿の全体（参考）】
${String(whole || "").trim()}

【書き直す1文】
${String(line || "").trim()}

【出力】書き直した1文だけ。前置き・説明・引用符は不要。`;
}

export async function repairIncoherentLine(
  text: string,
  r: CoherenceResult,
  ctx: { businessType?: string | null } = {},
): Promise<string | null> {
  const line = String(r?.line || "").trim();
  if (!line || !String(text || "").includes(line)) return null;
  try {
    const { applyDupRepair } = await import("../shared/dupPhraseRepair");
    const res: any = await invokeLLM({
      purpose: "coherence_repair",
      temperature: 0.3,
      messages: [{ role: "user", content: coherenceRepairPrompt(line, r.problem, text) }],
    });
    const fixed = applyDupRepair(text, line, String(res?.choices?.[0]?.message?.content ?? ""));
    if (!fixed) {
      console.warn("[CoherenceReview] 1文の直しを使わない：直した文を本文に当てはめられなかった");
      return null;
    }
    const again = await reviewCoherence(fixed, ctx);
    if (again && again.ok) return fixed;
    // なぜ使えなかったかを残す（12/17：2件が理由の分からないまま「でも出す」になっていた）
    console.warn(`[CoherenceReview] 1文を直したが使わない：${again ? `まだ意味が通りにくい「${again.line}」（${again.problem}）` : "直した文を判定できなかった"}`);
    return null;
  } catch (e) {
    console.warn("[CoherenceReview] 1文の直しをとばしました:", (e as Error)?.message);
    return null;
  }
}

/**
 * 保存の直前に1文を直した本文を、そのまま保存してよい長さか（2026-12-17 夜間整備 acc27 #9064）。
 * 保存の直前は長さの切り詰めが済んだあとなので、直しで上限（Threads の安全網）を超えたり、
 * 元より大きく伸びたり（話の付け足し）、ほとんど消えたりしたものは使わない。
 */
export function repairedTextFits(before: string, after: string, limit: number): boolean {
  const b = Array.from(String(before || "")).length;
  const a = Array.from(String(after || "")).length;
  if (!a || a > limit) return false;
  return a <= b + 30 && a >= Math.floor(b * 0.6);
}
