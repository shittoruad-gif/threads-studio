/**
 * 閲覧の回復期間（自社の学習用アカウントだけ・お客様のアカウントには入れない）。
 *
 * 2026-11-23 実測：acc10 は 1本あたりの表示が 10月 200〜350 → 11/04 から急落 → 11/11〜 15前後 → 11/18〜 5前後。
 * 同じ仕組みで動いている acc12 は 100〜250 のまま＝投稿の仕組み全体ではなく、そのアカウントへの配信が絞られている。
 * 1日30本の学習（10/14〜11/10）を続けたあとに急落し、11/17 には投稿が1件 Threads 側で消された。
 * 1日1本に落としても戻っていない（11/18〜11/22）＝本数だけでなく「機械的に見える動き」と「似た投稿の続き」も止める。
 * 11/10〜11/22 の本文別：地元への問いかけ（冬の味覚・秋といえば・朝食のパン）が 55〜129 で上位、
 * 「〇〇店では、国家資格者が…」の宣伝の文が 1〜13 で最下位。消された1件は地名＋問いかけ＋絵文字。
 *
 * 回復期間中は：
 *  - 1日の本数を perDay まで（冷却の1日1件が先に効く）。学習・当たり型の上乗せも乗せない
 *  - アンケート・クイズ・自分の投稿の再投稿・1か所だけ変えた投稿・ツリーの試し・トピックタグの試しを入れない
 *  - 本文の書き方を変える（RECOVERY_NOTE）
 * 期間が過ぎたら自動で元に戻る。延ばす・縮めるときは until を直す。
 */

export interface RecoveryPlan {
  from: string; // JST の日付（含む）
  until: string; // JST の日付（含む）
  /** 1日の本数の上限。null＝本数は抑えない（試しから外す・書き方を変えるだけ） */
  perDay: number | null;
  /** 自動で見つけた落ち込み（お客様のアカウントを含む）。宣伝の文は止めない（集客の案内まで消さない）・指示は AUTO_RECOVERY_NOTE */
  auto?: boolean;
}

export const ACCOUNT_RECOVERY: Readonly<Record<number, RecoveryPlan>> = {
  // 11/23 三上様「一旦玉島店も増やしてみて、そこから考えて」→本数は抑えず、下の ACCOUNT_STEP_UP で増やす。試しから外す・書き方の指示は残す
  10: { from: "2026-11-23", until: "2026-12-07", perDay: null },
  // ★2026-11-29 三上様「両方反応が悪すぎるので、もっと施策を考えて、リーチを伸ばすように」（user 4667 の2アカウント）。
  //   お客様のアカウントなので auto 扱い（本数は変えない・宣伝の文や予約の案内は止めない）。入るのは「60字前後で短く」などの指示と、試しから外すことだけ。
  //   acc22：10/21 まで1本あたり100前後 → 10/22 から0〜数回のまま5週間（日付の段差がある＝配信が絞られている）。
  //   acc33：始めから伸びていない（地元の会話でも平均30。ほかのお客様は200〜700）。60字未満は平均23・60〜119字は13。
  //   自動の判定（server/autoRecovery.ts）は「良かった週」と比べるので、始めから低い acc33 は拾えない。
  22: { from: "2026-11-30", until: "2026-12-20", perDay: null, auto: true },
  33: { from: "2026-11-30", until: "2026-12-20", perDay: null, auto: true },
};

const JST = 9 * 3600_000;
const jstYmd = (now: number) => new Date(now + JST).toISOString().slice(0, 10);

/**
 * ★閲覧の落ち込みを自動で見つけたアカウント（2026-11-26 三上様「解約が続出します。責任もってリーチを伸ばして」）。
 * 玉島（acc10）と同じ急落が、お客様のアカウントでも起きていた（例：acc16 39→7・acc38 15→5、1本あたり中央値）。
 * server/autoRecovery.ts が生成の前に毎回数え直して入れる（落ち込みが戻れば外れる）。本数は変えない（契約の本数）。
 */
const AUTO_RECOVERY = new Map<number, RecoveryPlan>();
export function setAutoRecovery(plans: ReadonlyMap<number, RecoveryPlan>): void {
  AUTO_RECOVERY.clear();
  plans.forEach((v, k) => AUTO_RECOVERY.set(Number(k), v));
}
export function autoRecoveryIds(): number[] {
  return Array.from(AUTO_RECOVERY.keys());
}

export function recoveryPlanFor(accountId: number, now: number = Date.now()): RecoveryPlan | null {
  const p = ACCOUNT_RECOVERY[Number(accountId)] ?? AUTO_RECOVERY.get(Number(accountId));
  if (!p) return null;
  const ymd = jstYmd(now);
  return ymd >= p.from && ymd <= p.until ? p : null;
}

export function inRecovery(accountId: number, now: number = Date.now()): boolean {
  return recoveryPlanFor(accountId, now) !== null;
}

/** 回復期間中の本文の指示（生成の指示の後ろに足す） */
export const RECOVERY_NOTE = `

【このアカウントは今、閲覧の回復期間です。次を必ず守ってください】
- 似た投稿が続いて届きにくくなっています。最近の投稿と「書き出し・締め・話題」が重ならないようにする
- 店の宣伝の文（「〇〇店では」「国家資格者が」「一人ひとりに合わせて」など）を入れない。このアカウントでいちばん読まれなかった形です
- 絵文字は使わない
- 朝晩の冷え込み・季節の変わり目・秋の夜長の書き出しは使わない（何度も使っています）
- 地域名は本文に1回まで
- 地元の人に話しかける話題1つ（食べ物・お店・場所・暮らし）か、体の使い方の具体的なコツ1つを、ふつうの言葉で短く書く。登録に無い出来事・お客様の声・数字は作らない`;

/** 自動で見つけた落ち込みの指示（お客様のアカウントにも入る）。直近45日・お客様2,129本の実測：60字以内 1.46倍・101字以上 0.76倍 */
export const AUTO_RECOVERY_NOTE = `

【このアカウントは今、閲覧が落ちています。次を守ってください】
- 最近の投稿と「書き出し・締め・話題」が重ならないようにする
- 60字前後で短く書く（長い投稿ほど読まれていません）
- 朝晩の冷え込み・季節の変わり目・秋の夜長の書き出しは使わない
- 絵文字は1つまで
- 地域名は本文に1回まで`;

/** 生成の指示に足す回復期間の指示（自社の手動の回復期間＝RECOVERY_NOTE、自動で見つけた落ち込み＝AUTO_RECOVERY_NOTE） */
export function recoveryNoteFor(accountId: number, now: number = Date.now()): string {
  const plan = recoveryPlanFor(accountId, now);
  if (!plan) return "";
  return plan.auto ? AUTO_RECOVERY_NOTE : RECOVERY_NOTE;
}

/**
 * 本数を段階的に戻す（自社の学習用アカウントだけ・お客様のアカウントには入れない）。
 * 2026-11-23 三上様「金光は8本から増やして進めて」：acc12 は配信が絞られていない（1本あたり100〜250）ので、
 * 1日5本→8本（11/24〜）→10本（12/01〜）と1週間ずつ上げる。
 * ★一度でも冷却に入ったら（Threads側で投稿が消されたら）段階はやめて元の本数へ戻す（冷却明けも戻さない）。
 *   続けるかどうかは三上様に決めていただく。
 */
export interface StepUpPlan {
  steps: ReadonlyArray<{ from: string; perDay: number }>;
}

export const ACCOUNT_STEP_UP: Readonly<Record<number, StepUpPlan>> = {
  // ★2026-12-21 三上様「Moveactの両店舗30日間で100,000表示を切らないレベルまで持ち上げて」「全体的なルールは破っても良い・集客につなげる前提は崩さない」。
  //   実測（12/21・直近30日）：玉島 21,911（108本）・金光 24,241（128本）。10万には1日あたり約3,300が要る。
  //   地名の入った投稿は入らない投稿の6〜8倍（玉島 343〜419 対 21〜54）＝本数と「町の話」の割合の両方を上げる（shared/localTalk.ts）。
  //   金光：12/15 に作り話の投稿を手で消したのを仕組みが「消された」と数え、12/23 まで1日1本になっていた（冷却は12/21に解いた）。
  //   11月に週173本でも1本あたり170を保てていたので12本まで。玉島は10〜11月の1日30本のあと配信を絞られた経緯があるので10本まで。
  //   どちらも、Threads側で投稿が消されたら（冷却に入ったら）自動で元の本数へ戻る。
  12: { steps: [{ from: "2026-12-21", perDay: 6 }, { from: "2026-12-23", perDay: 8 }, { from: "2026-12-26", perDay: 10 }, { from: "2026-12-30", perDay: 12 }] },
  // 玉島：11/26〜5本（絞りが解けるまで据え置き）。12/14週に1本あたり526まで戻ったので、8本→10本へ
  10: { steps: [{ from: "2026-11-26", perDay: 5 }, { from: "2026-12-21", perDay: 8 }, { from: "2026-12-26", perDay: 10 }] },
};

/** 今日の目標本数（段階の対象外・開始前・冷却が入ったあとは null） */
export function stepUpPerDay(accountId: number, cooldownUntilJst: string | null | undefined, now: number = Date.now()): number | null {
  const plan = ACCOUNT_STEP_UP[Number(accountId)];
  if (!plan || plan.steps.length === 0) return null;
  const first = plan.steps[0]!.from;
  if (cooldownUntilJst && cooldownUntilJst >= first) return null;
  const ymd = jstYmd(now);
  let n: number | null = null;
  for (const s of plan.steps) if (ymd >= s.from) n = s.perDay;
  return n;
}

/**
 * 回復期間中に使わない切り口（2026-11-26 三上様「それで進めて」）。
 * 11/26 の acc10 は6本中4本が「国家資格者が」「指導実績」の宣伝の文だった。RECOVERY_NOTE は指示だけなので、
 * 宣伝になりやすい切り口（数字・実績／予約への誘導）と他店の当たり型の枠は回復期間中は使わない。
 */
export const RECOVERY_SKIP_ANGLES: readonly string[] = ["number_result", "reservation_funnel"];

/** 回復期間中、宣伝の文として作り直す言葉（このアカウントでいちばん読まれなかった形） */
const RECOVERY_PROMO = /国家資格|指導実績|指導経験|実績があります|甲子園|プロ野球選手|日本代表|一人ひとりに合わせ|ご案内しています|お気軽に|ご予約|向き合います|(店|当店|当院|Moveact|ムーブアクト)[^。\n]{0,6}では、/;
/** 回復期間中、使い古した書き出し（1行目だけ見る） */
const RECOVERY_STALE_OPENER = /冷え込|季節の変わり目|秋の夜長/;

/** 回復期間中に作り直す理由（なければ null）。最後の1回は呼び出し側で通す（枠は空けない） */
export function recoveryReject(accountId: number, text: string, now: number = Date.now()): { kind: "promo" | "opener"; word: string } | null {
  const plan = recoveryPlanFor(accountId, now);
  if (!plan) return null;
  const t = String(text ?? "");
  const first = t.replace(/\r/g, "").split("\n").map((l) => l.trim()).find((l) => l.length > 0) ?? "";
  const o = first.match(RECOVERY_STALE_OPENER);
  if (o) return { kind: "opener", word: o[0] };
  if (plan.auto) return null; // お客様の予約の案内まで消さない
  const m = t.match(RECOVERY_PROMO);
  if (m) return { kind: "promo", word: m[0] };
  return null;
}

/**
 * 落ち込みの判定（純関数・テスト用に分ける）。
 * 直近7日の1本あたり表示の中央値が、その前8週のうち「いちばん良かった週の中央値」（5本以上ある週だけ）の35%未満なら落ち込み。
 * 前の週と比べるだけだと、落ちたまま戻らないアカウント（玉島・ほか2件）を拾えないため、良かった頃と比べる。
 * もともと小さい（良かった週でも20未満）ときは判定しない（ゆらぎで誤判定しない）。
 */
export const AUTO_RECOVERY_RULE = { recentDays: 7, baseWeeks: 8, ratio: 0.35, minRecent: 5, minWeekPosts: 5, minPeak: 20, holdDays: 14 } as const;
export function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
}
export function peakWeekMedian(baseWeeks: ReadonlyArray<readonly number[]>): number {
  let best = 0;
  for (const w of baseWeeks) if (w.length >= AUTO_RECOVERY_RULE.minWeekPosts) best = Math.max(best, median(w));
  return best;
}
export function isSlumping(recent: readonly number[], baseWeeks: ReadonlyArray<readonly number[]>): boolean {
  const R = AUTO_RECOVERY_RULE;
  if (recent.length < R.minRecent) return false;
  const peak = peakWeekMedian(baseWeeks);
  if (peak < R.minPeak) return false;
  return median(recent) < peak * R.ratio;
}
