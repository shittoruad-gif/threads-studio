/**
 * LINEに届いた文章が「ご質問」なのか「ご依頼・投稿の材料」なのかの仕分け。
 *
 * ここで「ご依頼」と分かったものは、担当者への自動通知の対象から外す
 * （お客様が投稿文や実績を送ってこられただけで運営に通知が飛ぶと、
 *  本当に困っている方のご連絡が埋もれるため）。
 *
 * 判定を変えるときは server/requestKind.test.ts の実例も合わせて直すこと。
 */

/**
 * 投稿用の文章をそのまま貼られたか。
 * ★長文・改行あり・疑問符なし（＋絵文字やハッシュタグが混じる）は、ご質問ではなく
 *   「投稿文の貼り付け」であることがほとんど。ご質問扱いにすると自動応答が的外れな
 *   返事をし、担当者にも「質問」として上がってくる（2026-09-03 に2件発生）。
 */
/**
 * 困りごと・操作のお尋ねに出てくる言葉。
 * これが入っていれば、長くて飾りがあっても「ご質問」として扱う（投稿文とみなさない）。
 */
const SUPPORT_QUESTION_RE =
  /(できません|できない|エラー|不具合|届かない|届きません|入れません|ログイン|連携|解約|請求|お支払|支払い|料金|プラン|やり方|どうすれば|どうしたら|どうやって|方法を|教えてください|反映されない|表示されない|直し方|止め方)/;

/**
 * 引用の前に置かれた、短いお尋ねの一行。
 * ★お客様は、届いたご案内をまるごと引用して、その上に一言だけ書いて送られる。
 *   本文が長いので投稿文の貼り付けと判定され、
 *   「文章をお送りいただき、ありがとうございます」という的外れな返事になっていた
 *   （2026-09-06 ご質問 #13「このやり方がよくわかりません」＋Meta AI呼びかけの案内文まるごと）。
 */
const LEADING_ASK_RE = /(わかりません|分かりません|わからない|分からない|できません|できない|教えて|どうすれば|どうしたら|やり方|[?？])/;

const LEADING_ASK_WORD_RE = /(わかりません|分かりません|わからない|分からない|できません|できない|教えて|どうすれば|どうしたら|やり方)/;
const LEADING_APP_RE = /(投稿|アプリ|設定|アカウント|プラン|ログイン|通知|自動|予約|承認|固定|ピン|Threads|スレッズ|LINE|ライン|画面|ボタン|メニュー|操作|連携|解約|請求|料金)/i;

/** 1行目だけが短いお尋ねで、その下は引用（＝ご依頼ではなくご質問）か。 */
export function hasLeadingAsk(t: string): boolean {
  const rows = t.split(/\r?\n/).filter((l) => l.trim());
  if (rows.length < 2) return false;
  const first = rows[0].trim();
  // ★「急なケガで、困る時ありますよね？」のような、読み手への共感の書き出しはお尋ねではない（投稿文の1行目）。
  //   アプリのことに触れていない「〜よね？」だけの行は外す（2026-11-13 ご質問 #75）。
  if (/よね[?？]$/.test(first) && !LEADING_ASK_WORD_RE.test(first) && !LEADING_APP_RE.test(first)) return false;
  // ★「🚗 交通事故によるケガ、接骨院でも施術を受けられることをご存じですか？」も投稿文の1行目（読み手への呼びかけ）。
  //   ここでお尋ね扱いになり、ご自身の投稿文に自動応答が「実績として登録できます」と返していた（2026-12-01 ご質問 #77）。
  //   読み手に呼びかける形（ご存じですか・知っていますか・〜ませんか）か、絵文字で始まる行で、
  //   アプリのことにも困りごとの言葉にも触れていないものは外す。
  const readerAddress = /(ご存じですか|ご存知ですか|知っていますか|知ってますか|ませんか)[?？]$/.test(first);
  const emojiLead = /^[\uD83C-\uDBFF][\uDC00-\uDFFF]|^[☀-➿]/.test(first);
  if ((readerAddress || emojiLead) && !LEADING_ASK_WORD_RE.test(first) && !LEADING_APP_RE.test(first)) return false;
  return Array.from(first).length <= 40 && LEADING_ASK_RE.test(first);
}

export function isPastedContent(t: string): boolean {
  const lines = t.split(/\r?\n/).filter((l) => l.trim()).length;
  if (hasLeadingAsk(t)) return false;
  // 絵文字（サロゲートペア）・記号・ハッシュタグ（サーバーのビルド対象がES5のため u フラグは使わない）
  const decorated = /[#＃]|[\uD83C-\uDBFF][\uDC00-\uDFFF]|[\u2600-\u27BF]|‼|⁉/.test(t);
  if (/[?？]/.test(t)) {
    // ★以前は「？が1つでもあれば投稿文ではない」としていた。しかし投稿文は
    //   読み手への問いかけで締めることが多い（「皆さんはどんな時に着てみたいと
    //   思われますか？」）。そのため呉服店様がご自身の投稿文を送り返されたとき、
    //   それがご質問として自動応答に回り、文中の「感じてほしい」に反応して
    //   「ご要望として承りました。夜の更新で反映します」と的外れな返事をしていた
    //   （2026-09-08 ご質問 #21）。
    //   飾りつき・複数行・60字以上のときだけ、？があっても投稿文とみなす。
    if (!(decorated && lines >= 3 && t.length >= 60)) return false;
    // 困りごとの言葉が入っていれば、投稿文ではなくご質問として扱う。
    // ★かぎかっこの中は、読み手の気持ちを書いた投稿文のせりふ（「大会が近いのにどうしたらいいんだろう…」）。
    //   ここの「どうしたら」でご質問扱いになり、ご自身で書いた投稿文に「お答えできないご質問でした」と返していた
    //   （2026-11-13 ご質問 #75）。かぎかっこの外だけで見る。
    if (SUPPORT_QUESTION_RE.test(t.replace(/「[^」]*」|『[^』]*』/g, ""))) return false;
  }
  // ★3つ目の条件は、短めの投稿文が「ご質問」に紛れていたため足した。
  //   例：「富山市から10代から慢性肩こりの20代👩／“こんなに軽くなったことない〜！！”／
  //   全身ユルユルに…🥺／📍滑川市の…」＝約85字・4行・絵文字つき。
  //   これを質問として扱うと的外れな返事になり、担当者にも「質問」として上がる。
  return (t.length >= 150 && lines >= 3) || (t.length >= 120 && decorated) || (t.length >= 60 && lines >= 3 && decorated);
}

/** アプリのことをお尋ねのときに出てくる言葉（これが入っていれば投稿の材料ではない） */
const APP_TOPIC_RE =
  /(投稿|アプリ|設定|アカウント|プラン|ログイン|通知|自動|予約|承認|固定|ピン留め|ピン止め|Threads|スレッズ|LINE|ライン|画面|ボタン|メニュー|操作)/i;

/**
 * ご登録の「地域」「店名」から、その方ご自身のお店だと分かる目印を取り出す。
 * 例：「富山県滑川市上小泉1818-1」→ ["富山県", "滑川市"]
 *     「よくなる整体院｜ 富山 自律神経・慢性腰痛専門」→ ["よくなる整体院"]
 * 3文字以上のものだけを返す（2文字だと、ふつうの文にも当たってしまう）。
 */
export function ownPlaceMarkers(facts: { area?: string | null; storeName?: string | null }): string[] {
  const out: string[] = [];
  const area = String(facts.area || "").trim();
  if (area) {
    const pref = area.match(/^(東京都|北海道|京都府|大阪府|[^\s]{2,3}県)/);
    if (pref) out.push(pref[1]);
    const rest = pref ? area.slice(pref[1].length) : area;
    const city = rest.match(/^[^\s0-9０-９]{1,6}?[市区町村]/);
    if (city) out.push(city[0]);
  }
  const store = String(facts.storeName || "").trim().split(/[｜|/／\s　]/)[0];
  if (store) out.push(store);
  return Array.from(new Set(out.filter((w) => Array.from(w).length >= 3)));
}

/**
 * その方ご自身の投稿の材料か（ご登録の内容と突き合わせて判断する）。
 *
 * ★お客様は、ご自身のお店を紹介する文章をそのまま送ってこられる。
 *   投稿文は読み手への問いかけで締めることが多く「？」で終わるため、
 *   飾り・行数・長さで見る isPastedContent では拾えない短いものがある。
 *   （2026-09-15 ご質問 #34 氷見様「滑川市では、お子様から90代まで触れるだけの
 *    小波津式でケアしています😊／施術で不安なことはありますか？」＝2行・約52字。
 *    自動応答は「こちらはどのようなご質問でしょうか？」としか返せなかった）
 *   ご登録の地域・店名が入っていて、アプリのことに触れていなければ、
 *   それはこちらへのご質問ではなく、ご自身のお店の紹介文。
 */
export function looksLikeOwnPostMaterial(
  t: string,
  facts: { area?: string | null; storeName?: string | null },
): boolean {
  const s = String(t || "").trim();
  if (!s || Array.from(s).length < 15) return false;
  if (hasLeadingAsk(s)) return false;
  if (SUPPORT_QUESTION_RE.test(s)) return false;
  if (APP_TOPIC_RE.test(s)) return false;
  const markers = ownPlaceMarkers(facts);
  if (markers.length === 0) return false;
  return markers.some((w) => s.includes(w));
}

/**
 * 「ご質問」ではなく「ご依頼」のとき、その種類を返す。
 *
 * ★お客様が投稿の材料（実績・お客様のエピソード）を送ってこられたり、
 *   「こう投稿してほしい」と書かれることがある。これは質問ではないので、
 *   「お答えできないご質問でした」と返すと的外れになる。
 *   （2026-09-02、お客様が症例を3件送られたのに担当者送りになっていた）
 */
export function classifyRequestKind(t: string): "post" | "material" | "pasted" | null {
  if (isPastedContent(t)) return "pasted";
  // ★引用の上に「よくわかりません」と書かれたお尋ねは、引用の中の「投稿してください」に
  //   引かれて「投稿のご依頼」と判定されていた（2026-09-06 ご質問 #13）。
  if (hasLeadingAsk(t)) return null;
  // 「投稿してほしい」「告知したい」「ネタを作ってほしい」など
  if (/(投稿|告知|発信|ポスト|ネタ)[^。！？\n]{0,12}(したい|して|作|つくっ|つくり|書い|書き|出し|載せ|上げ|流し)/.test(t)
      || /(作っ|つくっ|書い|流し|載せ)[^。！？\n]{0,6}(ほしい|欲しい|ください|下さい|たい)/.test(t) && /(投稿|告知|発信|ポスト|ネタ)/.test(t)) return "post";
  // 実績・症例・お客様のエピソードらしい文章（体験の記述で、依頼の形をしていない）
  if (t.length >= 25 && /(来院|来店|患者|お客様|お客さん|施術|症状|改善|回復|復帰|卒業|通われ|いらっしゃ)/.test(t)
      && !/[?？]$/.test(t)) return "material";
  return null;
}

/**
 * 「どう見ても投稿の材料（実績・お客様のエピソード）でしかない」文章か。
 *
 * ★自動応答（autoAnswer）は 12字以上の文章をすべてご質問として受け取るため、
 *   材料をお送りいただいても、AIが自信をもって
 *   「はじめの設定からご自身でご登録ください」と案内して終わっていた。
 *   その場合 `aiConfident=1` なので担当者への通知も飛ばず、
 *   せっかく書いてくださった材料は**どこにも残らない**
 *   （2026-09-18 夜間整備でローカルQAにて実測。
 *    9/18 にプレステージ様へ材料のご依頼をお送りしており、
 *    お返事がそのまま消える恐れがあった）。
 *
 *   そこで、自動応答より先に「材料でしかない文章」を受け止め、
 *   その場で「実績として登録」できるようにする。
 *
 * 取りこぼしよりも横取りのほうが害が大きいので、条件は厳しくしてある。
 *  - classifyRequestKind が "material" と見たもの
 *  - 困りごと・操作のお尋ねの言葉が無い（SUPPORT_QUESTION_RE）
 *  - アプリのことに触れていない（APP_TOPIC_RE）
 *  - 文中に「？」が1つも無い（お尋ねの形をしていない）
 */
export function looksLikeMaterialOnly(t: string): boolean {
  const s = String(t || "").trim();
  if (!s || Array.from(s).length < 25) return false;
  if (/[?？]/.test(s)) return false;
  if (SUPPORT_QUESTION_RE.test(s)) return false;
  if (APP_TOPIC_RE.test(s)) return false;
  if (classifyRequestKind(s) === "material") return true;
  return isMaterialList(s);
}

/**
 * 投稿の締めに使いたい「呼びかけの一言」だけを送ってこられたか。
 *
 * ★2026-10-12 ご質問 #55（juria様）：「初めての方も、安心してどうぞ」の一言が
 *   12字以上のため自動応答に回り、AIが「このトークに表示される『実績として登録』ボタンを」と
 *   **画面に無いボタン**を案内していた（自動応答には「担当者に聞く」しか付かない）。
 *   ご質問ではなく投稿に入れたい言葉なので、材料として受け、登録ボタンをその場で出す。
 */
export function looksLikeInvitationPhrase(t: string): boolean {
  const s = String(t || "").trim();
  const n = Array.from(s).length;
  if (n < 6 || n > 40 || /\n/.test(s)) return false;
  if (/[?？]/.test(s)) return false;
  if (SUPPORT_QUESTION_RE.test(s)) return false;
  // 予約は締めの言葉によく入るので、APP_TOPIC_RE ではなくアプリの操作の言葉だけで外す
  if (/(投稿|アプリ|設定|アカウント|ログイン|通知|承認|固定|ピン留め|ピン止め|Threads|スレッズ|LINE|ライン|画面|ボタン|メニュー|操作)/i.test(s)) return false;
  return /(どうぞ|お待ちしてお?ります|お待ちしています|お待ちしてます|大?歓迎(です|します)?|お越しください|ご来店ください|ご相談ください)[。．.！!〜～]*$/.test(s);
}

/**
 * お尋ねでもアプリの操作の話でもない、ふつうの言い切りの一文か。
 *
 * ★自動応答が「『お店の情報』に登録できます」と答えたときに、登録ボタンを付けてよいかを見る
 *   （2026-10-12 ご質問 #56「運動療法、リハサクをお勧めしたい」：ボタンが無く、AIは「担当者が登録します」と答えていた）。
 *   「お店の情報を直したい」のようなお尋ねの文を、材料として預からないための門。
 */
export function isPlainStatement(t: string): boolean {
  const s = String(t || "").trim();
  if (!s || Array.from(s).length > 200) return false;
  if (/[?？]/.test(s)) return false;
  if (SUPPORT_QUESTION_RE.test(s)) return false;
  if (APP_TOPIC_RE.test(s)) return false;
  return !/(お店の情報|はじめの設定|登録|変更|直し|修正|消し|削除)/.test(s);
}

/**
 * 「〇〇をお勧めしたい」＝投稿で取り上げてほしい話題を、短く送ってこられたか。
 *
 * ★2026-10-13 ご質問 #56（どい接骨院様「運動療法、リハサクをお勧めしたい」）：
 *   12字以上のため自動応答に回り、AIが「担当者が責任をもって登録させていただきます」と答えたが、
 *   aiConfident=1 のため担当者には何も届かず、どこにも登録されなかった（守れない約束）。
 *   ご質問ではなく「書いてほしい話題」なので、ネタ帳（shared/materialLedger.ts の topic）へ
 *   その場で足せるようにする。
 */
export function wantsTopicPost(t: string): boolean {
  const s = String(t || "").trim();
  const n = Array.from(s).length;
  if (n < 6 || n > 60 || /\n/.test(s)) return false;
  if (/[?？]/.test(s)) return false;
  if (hasLeadingAsk(s)) return false;
  if (SUPPORT_QUESTION_RE.test(s)) return false;
  // アプリの操作のお話（「固定投稿を紹介したい」「アプリをおすすめしたい」）は横取りしない
  if (/(アプリ|設定|アカウント|ログイン|通知|承認|固定|ピン留め|ピン止め|Threads|スレッズ|LINE|ライン|画面|ボタン|メニューから|操作|友だち|友達|知り合い|紹介コード|紹介制度)/i.test(s)) return false;
  return /((お勧め|おすすめ|オススメ|お薦め|紹介|宣伝|アピール|PR|ＰＲ)(し(たい|ていきたい)|して(ほしい|欲しい|ください|下さい))|(推し|広め|知らせ|伝え)(たい|ていきたい|てほしい|て欲しい|てください|て下さい)|知ってもらいたい)(です|と思います|と思っています)?[。．.！!〜～]*$/i.test(s);
}

/**
 * 箇条書き・番号つき・かぎかっこの引用が並ぶ「材料の並び」か。
 *
 * ★プレステージ様へお願いした形（「入社された方のお話を2〜3」）は、
 *   来院・施術といった治療院の言葉が1つも入らないため上の判定に当たらず、
 *   自動応答が **自信をもって取り違えていた**
 *   （実測：「理想の投稿を貼る から登録してください」＝文体のお手本のご案内。
 *    お手本に入れても中身は投稿に使われないので、書いてくださった内容が活きない）。
 *   材料は「並び方」で見分けられるので、形で拾う。
 */
function isMaterialList(s: string): boolean {
  const lines = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const numbered = lines.filter((l) => /^([0-9０-９]{1,2}[.．、)）]|[・･\-–—•*]|[①-⑳])\s*\S/.test(l)).length;
  const quoted = (s.match(/[「『][^」』]{4,}[」』]/g) || []).length;
  return numbered >= 3 || quoted >= 2;
}

/**
 * 「今日の投稿をもう一度見たい」というご依頼か。
 *
 * ★以前は「投稿」と「見たい」の間を4字までしか見ておらず、ひらがなの「みたい」も
 *   拾えていなかった。そのため「今日の投稿をもう一度みたい」が自動応答に回り、
 *   「メニューから『今日の投稿』などをお選びください」とあいまいに答えるだけで、
 *   その場では見られなかった（2026-09-08 ご質問 #22）。
 *   投稿文の貼り付けを巻き込まないよう、短い一言のときだけ受ける。
 */
export function wantsTodayPosts(t: string): boolean {
  if (Array.from(t).length > 30) return false;
  return /^今日の投稿$/.test(t)
    || /(投稿|承認).{0,8}(確認|見たい|みたい|見る|みる|見せ|みせ|表示|もう一度)/.test(t);
}

/**
 * 「先ほどの3件全て取り消す」＝承認した（まだ公開前の）投稿を取り消したい、というご連絡か（2027-01-02 ご質問 #86）。
 *
 * ★自動応答に回ると、公開前なのに「公開された投稿は取り消せません」と答えていた。
 *   どの投稿のことかは予約の実物を見ないと分からないため、ここでは言い方だけを見る。
 * 返り値：all＝全部の意思がはっきりしている／count＝件数が書かれている。違うご用件なら null。
 */
export function wantsCancelApproved(t: string): { all: boolean; count: number | null } | null {
  const s = String(t || "").trim();
  if (!s || Array.from(s).length > 30 || /\n/.test(s)) return null;
  if (/(解約|退会|契約|プラン|決済|支払|請求|申込|申し込み|連携|レッスン|来店)/.test(s)) return null;
  if (/予約/.test(s) && !/投稿/.test(s)) return null; // お店のご予約の話と混ぜない
  if (!/(取り消|取消|とりけ|キャンセル)/.test(s)) return null;
  // 「取り消さないで」「取り消しを取り消したい」は逆の意味になる
  if (/(取り消さな|取消さな|キャンセルしな|(取り消し|取消|キャンセル)を[^。]{0,4}(取り消|取消|やめ))/.test(s)) return null;
  const bare = /^(取り消し?す?る?|取消し?す?|キャンセル)(したい|してください|お願いします)?(です)?[。！!]?$/.test(s);
  if (!bare && !/(投稿|承認|件|本|全部|全て|すべて|さっき|先ほど|先程|今日の)/.test(s)) return null;
  const m = s.normalize("NFKC").match(/(\d{1,2})\s*(件|本|つ)/);
  return { all: /(全部|全て|すべて|ぜんぶ)/.test(s), count: m ? Number(m[1]) : null };
}

/**
 * 「投稿を止めてください」＝しばらく自動投稿をお休みしたい、というご相談か。
 *
 * ★これまでは「停止」という言葉だけを見て、ご解約の案内に落としていた。
 *   お休みしたいだけの方に解約手続きの説明が届くのは、いちばん困る取り違えなので
 *   （2026-09-12 夜間整備のLINE全ボタン確認で検出）、投稿の話だと分かるものは
 *   設定（自動投稿を止める）へお通しする。
 *   ご本人が「解約」「退会」と書かれているときは、これまでどおり解約の案内に回す。
 */
export function wantsPausePosting(t: string): boolean {
  if (/(解約|退会)/.test(t)) return false;
  if (Array.from(t).length > 40) return false;
  return /(投稿|配信|自動投稿|ポスト)[^。！？\n]{0,8}(止め|止めて|停止|やめ|お休み|休ませ|ストップ)/.test(t);
}

/**
 * 「〇〇という言い方はやめてほしい」＝NGワードのご登録で解決するご要望か。
 *
 * ★以前は自動応答が「設定メニューから登録できます」と説明するだけで、
 *   お客様がもう一度メニューをたどる必要があった（2026-09-06 ご質問 #10）。
 *   その場で言葉の入力までお通しするために使う。
 */
export function wantsNgWord(t: string): boolean {
  return /(言い方|言葉|表現|ワード|フレーズ|話|ネタ)[^。！？\n]{0,10}(やめて|使わないで|書かないで|出さないで|入れないで|避けて|控えて)/.test(t);
}

/**
 * 「〇〇の話題はいらない」から、投稿に出してほしくない言葉（〇〇）を取り出す。当たらなければ null。
 *
 * ★2026-10-15 ご質問 #57（「〇〇の話題はいらない」）：自動応答が「設定からNGワードを登録してください」と
 *   説明するだけで、ご登録は行われず、翌朝もその話題の投稿が作られるところだった。
 *   言葉はもう書いてくださっているので、聞き直さずに「この言葉を登録する」ボタンをお出しする。
 * 「承認はいらない」「通知はいらない」のような設定のご希望は拾わない（話題・投稿の言葉がある文だけ）。
 */
export function unwantedTopicWord(t: string): string | null {
  const s = String(t ?? "").trim();
  if (Array.from(s).length > 40 || /[?？]/.test(s)) return null;
  const m = s.match(/^(.{2,20}?)(?:の|に関する|関係の|系の)?(?:話題|話|ネタ|投稿|内容)(?:は|も)?(?:もう)?(?:いらない|要らない|いりません|要りません|不要|なしで|無しで|やめてほしい|やめて欲しい|やめてください|出さないで|書かないで)(?:です|でお願いします|にしてください)?[。！!ｗw]*$/);
  if (!m) return null;
  const word = m[1].replace(/^(もう|あの|その|この)/, "").replace(/(っていう|という|みたいな|とか|など)$/, "").trim();
  if (Array.from(word).length < 2) return null;
  // アプリ・お知らせの言葉は、話題ではなく設定のご希望
  if (/(確認|承認|通知|案内|お知らせ|メール|LINE|ライン|読み物|朝のまとめ|カード|自動|宣伝|同じ)/i.test(word)) return null;
  return word;
}

/**
 * 「明日は臨時休診です」のような、お店のお知らせをそのまま送ってくださった場合か。
 *
 * ★2026-09-11 に香取様へ「出してほしい話題はそのまま送ってください」とお伝えしているのに、
 *   短い言い切りの文はご質問にもご依頼にも当たらず、「ご用件を下から選んでください」という
 *   何も受け取っていない返事に落ちていた（2026-09-13 夜間整備で実測）。
 *   受け取ったことと、いまできること・できないことをはっきりお返しするために使う。
 *
 * ご依頼の形（「〜を投稿してほしい」）は既存の classifyRequestKind が拾うので、
 * ここでは「予定・お知らせを伝えているだけ」の文に絞る。
 */
export function looksLikeAnnouncement(t: string): boolean {
  if (Array.from(t).length > 120) return false;
  // ご依頼・ご質問の形は、それぞれの受け皿に任せる
  if (/[?？]$/.test(t)) return false;
  if (/(してほしい|して下さい|してください|お願いします|作って|投稿して)/.test(t)) return false;
  const 予定 = /(休診|臨時休業|休業|お休み|休み|定休|営業時間|年末年始|お盆|GW|ゴールデンウィーク|キャンペーン|イベント|セミナー|説明会|体験会|空き|受付|新メニュー|値上げ|移転)/;
  const 時 = /(今日|本日|明日|明後日|今週|来週|今月|来月|\d{1,2}\s*[\/月]\s*\d{0,2}|月曜|火曜|水曜|木曜|金曜|土曜|日曜)/;
  return 予定.test(t) && (時.test(t) || /(です|でした|になります|いたします|します)/.test(t));
}

/**
 * お礼・あいさつ「だけ」の短い一言か。
 *
 * ★「ありがとうございます」に「ご用件を下から選んでください」と返すのは、そっけない。
 *   AIは呼ばない（お待たせしない）まま、短くお返しするために使う（2026-09-14 夜間整備の通し確認）。
 *
 * 「ありがとうございます。ところで◯◯は…」のように続きがあるものはここで拾わない
 * （ご用件が埋もれてしまうため、長さで切り分ける）。
 */
export function isThanksOrGreeting(text: string): boolean {
  const t = String(text || "").trim().replace(/[。．！!、\s]+$/g, "");
  if (Array.from(t).length > 14) return false;
  return /^(ありがとう(ございます|ございました|です)?|あざす|感謝します|助かりました|了解(です|しました)?|承知(です|しました)?|わかりました|分かりました|おはよう(ございます)?|こんにちは|こんばんは|よろしく(お願いします|お願いいたします)?|お疲れ(様|さま)(です|でした)?)$/.test(t);
}

/**
 * お礼・あいさつの一言への最初の一文。
 * ★以前は何にでも「こちらこそ、ありがとうございます。」と返し、「こんにちは」「了解しました」にも
 *   お礼で返していた（2026-10-14 夜間整備の通し確認で実測）。言われた言葉に合わせて返す。
 */
export function greetingOpener(text: string): string {
  const t = String(text || "").trim().replace(/[。．！!、\s]+$/g, "");
  if (/^おはよう/.test(t)) return "おはようございます。";
  if (/^こんにちは/.test(t)) return "こんにちは。";
  if (/^こんばんは/.test(t)) return "こんばんは。";
  if (/^よろしく/.test(t)) return "こちらこそ、よろしくお願いいたします。";
  if (/^お疲れ/.test(t)) return "お疲れさまです。";
  if (/^(了解|承知|わかりました|分かりました)/.test(t)) return "ありがとうございます。";
  return "こちらこそ、ありがとうございます。";
}

/**
 * 「担当者に聞きたい」＝人にお願いしたい、というご意思か。
 *
 * ★ボタンには「担当者に聞く」があるのに、同じことを文章で打つと何も起きず
 *   「ご用件を下から選んでください」で終わっていた（2026-09-18 夜間整備の通し確認で実測）。
 *   お電話は承っていないが（productKnowledge）、「電話で相談したい」も
 *   人にお願いしたいご意思には違いないので、担当者へお通しする。
 */
export function wantsHuman(t: string): boolean {
  return /(担当者|担当の方|オペレーター|人(に|と)(話|聞|相談)|電話|問い合わ|問合せ)/.test(t);
}

/**
 * 「〇〇したい」で終わる、短いご要望か。
 *
 * ★「投稿の時間を変えたい」「スタッフにも触らせたい」は、知識に答えが載っているのに
 *   疑問の形でも12字以上でもないため自動応答に回らず、
 *   「ご用件を下から選んでください」で終わっていた（2026-09-18 夜間整備の通し確認で実測）。
 *
 * 呼ぶ場所は、ご依頼（classifyRequestKind）・料金・解約・連携・使い方など
 * はっきりした行き先をすべて外れたあと。長い文は looksLikeQuestion（12字以上）が
 * すでに拾っているので、ここは短い一言だけを対象にする。
 */
export function isShortWish(text: string): boolean {
  const t = String(text || "").trim();
  if (Array.from(t).length > 40) return false;
  return /(たい|ほしい|欲しい)(です|んです)?[。．！!？?]?$/.test(t);
}
