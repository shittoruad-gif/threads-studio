/**
 * 募集の投稿フォーム（2026-11-29 三上様指示・server/offerPost.ts）。
 * LINEで届いたリンク（/boshu?t=…）から、ログインせずに入力できる。スマホ前提。
 * 入れていただいた時間・金額だけで文を作り、出来上がった文を見てから予約する。
 */
import { useEffect, useMemo, useState } from 'react';
import { Loader2, CheckCircle2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { trpc } from '@/lib/trpc';
import { toast } from 'sonner';

const KINDS = [
  { v: 'menu', label: 'いつものメニューを知らせたい' },
  { v: 'monitor', label: 'モニターさんを募集したい' },
] as const;
const AUDIENCES = [
  { v: 'anyone', label: 'どなたでも' },
  { v: 'women', label: '女性の方' },
  { v: 'first', label: '初めての方' },
] as const;
const EMOJI_CHOICES = [
  { v: 'yes', label: '付ける' },
  { v: 'no', label: '付けない' },
] as const;
const APPLIES = [
  { v: 'comment', label: '投稿へのコメント' },
  { v: 'dm', label: 'DM（メッセージ）' },
] as const;

function Section({ no, title, note, children }: { no: number; title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border bg-white p-4 space-y-3">
      <div>
        <p className="text-xs font-semibold text-muted-foreground">質問 {no}</p>
        <h2 className="text-base font-bold leading-snug">{title}</h2>
        {note ? <p className="mt-1 text-sm text-muted-foreground leading-relaxed">{note}</p> : null}
      </div>
      {children}
    </section>
  );
}

function Choice<T extends string>({ name, options, value, onChange }: { name: string; options: readonly { v: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="space-y-2">
      {options.map((o) => (
        <label key={o.v} className="flex items-center gap-3 rounded-lg border p-3 text-sm">
          <input type="radio" name={name} className="h-5 w-5 shrink-0" checked={value === o.v} onChange={() => onChange(o.v)} />
          <span>{o.label}</span>
        </label>
      ))}
    </div>
  );
}

const md = (ymd: string) => { const [, m, d] = ymd.split('-').map(Number); return `${m}月${d}日`; };
const onlyDigits = (s: string) => s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[^0-9]/g, '');

function Drafts({ drafts }: { drafts: { ymd: string; text: string }[] }) {
  return (
    <div className="space-y-3">
      {drafts.map((d, i) => (
        <div key={i} className="rounded-lg border bg-slate-50 p-3">
          <p className="text-xs font-semibold text-muted-foreground">{md(d.ymd)} 15時ごろ</p>
          <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed">{d.text}</p>
        </div>
      ))}
    </div>
  );
}

export default function OfferForm() {
  const token = useMemo(() => new URLSearchParams(window.location.search).get('t') || '', []);
  const info = trpc.offerForm.get.useQuery({ t: token }, { enabled: !!token, retry: false });
  const preview = trpc.offerForm.preview.useMutation();
  const submit = trpc.offerForm.submit.useMutation();
  const stop = trpc.offerForm.stop.useMutation();

  const [kind, setKind] = useState<'menu' | 'monitor'>('menu');
  const [menu, setMenu] = useState('');
  const [minutes, setMinutes] = useState('');
  const [price, setPrice] = useState('');
  const [areas, setAreas] = useState(['', '', '']);
  const [audience, setAudience] = useState<'anyone' | 'women' | 'first'>('anyone');
  const [seats, setSeats] = useState('');
  const [until, setUntil] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [wish, setWish] = useState('');
  const [emoji, setEmoji] = useState<'yes' | 'no'>('yes');
  const [apply, setApply] = useState<'comment' | 'dm'>('comment');
  const [confirmed, setConfirmed] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<{ ymd: string; text: string }[] | null>(null);

  // 地域の初期値は、ご登録の地域
  useEffect(() => {
    if (info.data?.ok && info.data.areas.length > 0) setAreas((cur) => (cur.some((a) => a.trim()) ? cur : [0, 1, 2].map((i) => info.data.ok ? info.data.areas[i] ?? '' : '')));
  }, [info.data]);

  const offer = () => ({
    kind, menu: menu.trim(), minutes: Number(minutes || 0), priceYen: Number(price || 0),
    areas: areas.map((a) => a.trim()).filter(Boolean), audience, apply,
    seats: seats ? Number(seats) : null, until: until || null,
    reason: reason.trim() || null, note: note.trim() || null, wish: wish.trim() || null, emoji: emoji === 'yes', confirmed,
  });

  if (!token || info.data?.ok === false || info.isError) {
    return (
      <main className="min-h-screen bg-slate-50 px-4 py-10">
        <div className="mx-auto max-w-lg rounded-xl border bg-white p-6 text-center space-y-2">
          <h1 className="text-lg font-bold">このリンクは使えません</h1>
          <p className="text-sm text-muted-foreground leading-relaxed">有効期限が切れているか、リンクの一部が欠けています。お手数ですが、公式LINEで「募集の投稿のリンク」とお送りください。</p>
        </div>
      </main>
    );
  }
  if (info.isLoading) {
    return <main className="min-h-screen grid place-items-center bg-slate-50"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></main>;
  }

  if (submit.data?.ok) {
    return (
      <main className="min-h-screen bg-slate-50 px-4 py-10">
        <div className="mx-auto max-w-lg rounded-xl border bg-white p-6 space-y-4">
          <div className="flex items-center gap-2"><CheckCircle2 className="h-6 w-6 shrink-0 text-emerald-600" /><h1 className="text-lg font-bold">予約しました</h1></div>
          <p className="text-sm leading-relaxed">
            {submit.data.requireApproval
              ? '下の投稿を予約しました。いつもどおり、公式LINEに届く確認でOKを押した分だけ公開されます。'
              : '下の投稿を予約しました。それぞれの日に公開されます。'}
          </p>
          {submit.data.replaced > 0 ? <p className="text-sm rounded-lg bg-slate-50 p-3">前の募集で、まだ出ていなかった投稿 {submit.data.replaced}本は取り消しました。</p> : null}
          <Drafts drafts={submit.data.drafts} />
          <ul className="text-sm leading-relaxed list-disc pl-5 space-y-1">
            <li>コメントやDMが届いたら、その日のうちにお返事をお願いします。</li>
            <li>金額や時間が変わったとき・募集を終えるときは、同じリンクから入れ直すか、止めてください。</li>
          </ul>
        </div>
      </main>
    );
  }

  const store = info.data?.ok ? info.data.storeName : '';
  const active = info.data?.ok ? info.data.active : null;

  const onPreview = async () => {
    setErrors([]);
    try {
      const r = await preview.mutateAsync({ t: token, offer: offer() });
      if (!r.ok) { setErrors(r.errors); setDrafts(null); window.scrollTo({ top: 0 }); return; }
      setDrafts(r.drafts);
      window.scrollTo({ top: 0 });
    } catch (e: any) { toast.error(e?.message || '確認できませんでした。時間をおいてもう一度お試しください。'); }
  };
  const onSubmit = async () => {
    try { await submit.mutateAsync({ t: token, offer: offer() }); window.scrollTo({ top: 0 }); }
    catch (e: any) { toast.error(e?.message || '予約できませんでした。時間をおいてもう一度お試しください。'); }
  };
  const onStop = async () => {
    if (!window.confirm('いまの募集を止めて、まだ出ていない投稿を取り消します。よろしいですか。')) return;
    try { const r = await stop.mutateAsync({ t: token }); toast.success(`募集を止めました（取り消した投稿 ${r.canceledPosts}本）`); await info.refetch(); }
    catch (e: any) { toast.error(e?.message || '止められませんでした。公式LINEからご連絡ください。'); }
  };

  // ── 確認の画面：出来上がった文そのものを見てから予約する ──
  if (drafts) {
    return (
      <main className="min-h-screen bg-slate-50 px-4 py-6">
        <div className="mx-auto max-w-lg space-y-4">
          <header className="space-y-2">
            <h1 className="text-xl font-bold leading-snug">この内容で予約しますか</h1>
            <p className="text-sm text-muted-foreground leading-relaxed">下の文が、そのまま投稿されます。時間・金額・人数・期限が実際のとおりか、もう一度ご確認ください。</p>
          </header>
          <Drafts drafts={drafts} />
          {active && active.waiting.length > 0 ? <p className="text-sm rounded-lg border bg-white p-3 leading-relaxed">いまの募集で、まだ出ていない投稿 {active.waiting.length}本は取り消して、上の内容に入れ替えます。</p> : null}
          <Button className="w-full h-12 text-base" disabled={submit.isPending} onClick={onSubmit}>
            {submit.isPending ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />予約しています</> : 'この内容で予約する'}
          </Button>
          <Button variant="outline" className="w-full h-12 text-base" disabled={submit.isPending} onClick={() => setDrafts(null)}>直す</Button>
          <p className="pb-8 text-center text-xs text-muted-foreground">予約したあとも、同じリンクから入れ直し・停止ができます。</p>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-6">
      <div className="mx-auto max-w-lg space-y-4">
        <header className="space-y-2">
          <h1 className="text-xl font-bold leading-snug">{store ? `${store}様の` : ''}募集の投稿</h1>
          <p className="text-sm text-muted-foreground leading-relaxed">
            「地域・メニュー・時間・金額」を入れた短い投稿を作ります。入れていただいた数字を、そのまま使います。
            次の画面で、出来上がった文を見てから予約できます（2分ほど）。
          </p>
        </header>

        {active ? (
          <section className="rounded-xl border bg-white p-4 space-y-3">
            <h2 className="text-base font-bold">いまの募集</h2>
            <p className="text-sm leading-relaxed break-words">
              {active.facts.menu}／{active.facts.minutes}分／{active.facts.priceYen.toLocaleString('ja-JP')}円（税込）
            </p>
            <p className="text-sm text-muted-foreground">出た投稿 {active.posted}本・これから出る投稿 {active.waiting.length}本</p>
            <Button variant="outline" className="w-full h-11" disabled={stop.isPending} onClick={onStop}>
              {stop.isPending ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />止めています</> : '募集を止める'}
            </Button>
            <p className="text-xs text-muted-foreground leading-relaxed">下から入れ直すと、まだ出ていない投稿は新しい内容に入れ替わります。</p>
          </section>
        ) : null}

        {errors.length > 0 ? (
          <section className="rounded-xl border border-red-300 bg-red-50 p-4 space-y-1">
            <h2 className="text-sm font-bold text-red-800">直していただきたい所があります</h2>
            <ul className="list-disc pl-5 text-sm text-red-800 leading-relaxed">{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
          </section>
        ) : null}

        <Section no={1} title="どちらの投稿ですか">
          <Choice name="kind" options={KINDS} value={kind} onChange={setKind} />
        </Section>

        <Section no={2} title="メニューの名前を教えてください" note="お店でお客様に伝えている名前のまま、短く。">
          <Input value={menu} maxLength={30} onChange={(e) => setMenu(e.target.value)} placeholder="例：ヘッドスパ" />
        </Section>

        <Section no={3} title="時間と金額を教えてください" note="実際にお客様からいただく金額を、税込で入れてください。この数字がそのまま投稿に出ます。">
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1 text-sm"><span className="font-medium">時間（分）</span>
              <Input inputMode="numeric" value={minutes} maxLength={3} onChange={(e) => setMinutes(onlyDigits(e.target.value))} placeholder="例：45" /></label>
            <label className="space-y-1 text-sm"><span className="font-medium">金額（税込・円）</span>
              <Input inputMode="numeric" value={price} maxLength={6} onChange={(e) => setPrice(onlyDigits(e.target.value))} placeholder="例：1980" /></label>
          </div>
        </Section>

        <Section no={4} title="どの地域の方に来てほしいですか" note="市や町の名前を、3つまで。">
          {areas.map((v, i) => (
            <Input key={i} value={v} maxLength={12} onChange={(e) => setAreas((cur) => cur.map((x, j) => (j === i ? e.target.value : x)))}
              placeholder={i === 0 ? '例：岡山' : `地域 ${i + 1}（あれば）`} />
          ))}
        </Section>

        <Section no={5} title="どんな方に来てほしいですか" note="「〜したい」「〜して欲しい」の形で、ひとつだけ。投稿では「（ここに書いた言葉）方を探しています」という文になります。体の結果を言い切る言葉は入れられません。空のままでも大丈夫です。">
          <Input value={wish} maxLength={30} onChange={(e) => setWish(e.target.value)} placeholder="例：肩と首をしっかりほぐして欲しい" />
        </Section>

        <Section no={6} title="どなたが対象ですか">
          <Choice name="audience" options={AUDIENCES} value={audience} onChange={setAudience} />
        </Section>

        <Section no={7} title="人数や期限はありますか" note="決まっているときだけ入れてください。空のままで大丈夫です。">
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1 text-sm"><span className="font-medium">人数（名）</span>
              <Input inputMode="numeric" value={seats} maxLength={3} onChange={(e) => setSeats(onlyDigits(e.target.value))} placeholder="例：5" /></label>
            <label className="space-y-1 text-sm min-w-0"><span className="font-medium">いつまで</span>
              <Input type="date" className="min-w-0" value={until} onChange={(e) => setUntil(e.target.value)} /></label>
          </div>
        </Section>

        <Section no={8} title="何のための募集ですか" note="無ければ空のままで大丈夫です。モニターさんの募集のときに「〜のためです。」という文になります。数字や値引きの言葉は入れられません。">
          <Input value={reason} maxLength={50} onChange={(e) => setReason(e.target.value)} placeholder="例：オープンに向けた練習" />
        </Section>

        <Section no={9} title="注意書きがあれば教えてください" note="無ければ空のままで大丈夫です。">
          <Input value={note} maxLength={50} onChange={(e) => setNote(e.target.value)} placeholder="例：予約制です" />
        </Section>

        <Section no={10} title="気になった方には、どこで声をかけてもらいますか">
          <Choice name="apply" options={APPLIES} value={apply} onChange={setApply} />
        </Section>

        <Section no={11} title="文の終わりに、絵文字を1つ付けますか">
          <Choice name="emoji" options={EMOJI_CHOICES} value={emoji} onChange={setEmoji} />
        </Section>

        <label className="flex items-start gap-3 rounded-xl border bg-white p-4 text-sm leading-relaxed">
          <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          <span>時間と金額は、実際のとおりです。この金額で、実際に受けていただけます。</span>
        </label>

        <Button className="w-full h-12 text-base" disabled={preview.isPending} onClick={onPreview}>
          {preview.isPending ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />文を作っています</> : '投稿の文を見る'}
        </Button>
        <p className="pb-8 text-center text-xs text-muted-foreground">この時点では、まだ予約されません。</p>
      </div>
    </main>
  );
}
