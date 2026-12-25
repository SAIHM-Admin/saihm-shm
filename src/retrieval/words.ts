const GENERIC = new Set(("id ids count counts level status request requests response responses retry retries attempt attempts session sessions trace traces span tenant duration msg message method path host port url src test tests spec lib libs dist build app apps packages package pkg crates dags cmd internal modules plugins components pages routes utils helpers shared common core docs scripts config configs services service clients "
  + "client server servers index node modules home users user srv opt var usr bin tmp etc workspace code dev prod staging local js ts tsx jsx mjs py rs go rb java kt php json yaml yml toml md txt html css com org net io www "
  + "http https run npm npx pnpm yarn docker git github gitlab master head origin v1 v2 utf get post put delete type name version image tag deploy deployment pod pods svc statefulset job jobs release namespace").split(" "));
const EVERYDAY = new Set(("the me and for with not this that from into your you are was has have can cannot in on at of to is it no or be by when what where who whom which why how did does done will would could should may must but so then than its their "
  + "them they he she his her our there here also only just again still after before over under up out off about as an do if we my us all any new old error errors warn warning info debug trace fail failed failing passed start stop "
  + "fix feat example latest default ok main above across actually afternoon against almost alone along already although always am another answer answers anybody anyone anything aren around ask asked asking asks away back bad "
  + "because been began begin begins behind being below beside best better between big bigger bit both bring brings brought call called calls came case cases change changed changes clear closed come comes coming couldn day days "
  + "dear didn different doesn doing don dont down during each early easy eight either else empty end ended ends enough evening ever every everybody everyone everything false far feel few file files find finding finds fine first "
  + "five found four full gave gets getting give given gives giving goes going gone good got great hadn happen happened happens hard hasn haven having hello help helped helps hers herself hey hi high him himself hour hours however "
  + "idea im important instead isn itself keep keeps kept kind knew know knowing known knows large larger last late least leave leaves left less let lets like liked likes line lines list little ll long longer look looked looking "
  + "looks lot lots low made make makes making man many maybe mean means meant might mine minute minutes month months more morning most much myself near need needed needing needs neither never next nice night nine nobody nothing "
  + "now number numbers often okay older once one open other others otherwise ours ourselves own page part parts people per perhaps person place places please point possible probably problem problems puts question questions quite "
  + "rather re read reads ready really reason regards right said same saw say saying says second see seeing seem seemed seems seen sees set sets seven several shall short shorter shouldn show showed shown shows side simply since "
  + "six small smaller somebody someone something sometimes sort started starts such sure take taken takes taking tell telling tells ten thank thanks theirs themselves therefore thing things think thinking thinks third though "
  + "thought three through time times today together told tomorrow tonight too took tried tries true try trying turn turned turns twice two until use used uses using usually ve versus very via want wanted wanting wants wasn way "
  + "ways week weeks went weren wherever whether while within without woman won word words work worked working works worse worst wouldn write writes written wrong wrote year years yes yesterday yet yours yourself").split(" "));
const SMALL = new Set(("de il der die das den dem des ein eine einen einem einer eines und oder aber denn weil dass daß ob wenn als wie so doch noch schon nur auch nicht kein keine keinen keinem keiner ist sind war waren sein bin bist wird werden wurde wurden worden hat haben habe hatte hatten hast kann können könnte konnte muss "
  + "müssen musste soll sollen sollte will wollen wollte darf dürfen möchte ich du er sie es wir ihr mich mir dich ihm ihn ihnen uns euch mein meine meinen meinem meiner dein deine seine seinen seinem seiner ihre ihren ihrem ihrer unser unsere unseren wer wo wann warum wieso welche welcher welches "
  + "welchen im am auf aus bei beim von vom vor nach mit ohne zu zum zur für gegen über unter zwischen durch um bis seit während hier da dort dann jetzt heute immer nie mehr weniger sehr viel viele alle alles allen aller jede jeder jedes man selbst etwas nichts bitte danke ja nein mal wieder le la les un "
  + "une au aux et ou où mais donc ni que qui quoi dont ce cet cette ces ça cela il elle ils elles nous vous je tu te se lui leur leurs mon mes ton ta tes sa ses notre nos votre vos est sont était étaient être suis sommes êtes sera seront été avons avez ont avait avaient avoir peut peuvent pouvez doit "
  + "doivent dans en sur sous avec sans pour par chez vers entre depuis pendant avant après comme si ne pas plus moins très trop aussi encore déjà toujours jamais ici là quand comment pourquoi quel quelle quels quelles tout tous toute toutes même autre autres merci bonjour el los las una unos unas lo al "
  + "del pero quien quién cual cuál cuales donde dónde cuando cuándo como cómo por porque para con sin sobre hasta desde hacia son ser soy está están estaba estaban estar estoy fue fueron ha han hay hemos había habían haber tiene tienen tengo tener puede pueden puedo debe deben hace hacer yo tú él ella "
  + "ellos ellas nosotros usted ustedes mi mis tus su sus nuestro nuestra este esta estos estas ese esa esos esas eso esto sí ya más menos muy mucho muchos también tampoco sólo aún todavía siempre nunca ahora aquí allí todo toda todos todas otro otra otros otras mismo misma cada algo nada gracias hola "
  + "gli uno dei degli delle della dello dell di per tra fra allo alla agli dal dalla nel nella nelle sul sulla ed ma però che chi cui quale quali dove perché non né sono erano essere siamo siete stato stata hanno abbiamo avete aveva avere può possono deve devono io lei noi voi loro mio mia miei tuo tua "
  + "suo sua suoi nostro nostra vostro questo questa questi queste quello quella quelli più meno molto molti anche ancora già sempre mai adesso tutto tutta tutti tutte altro altra altri altre stesso ogni qualche niente grazie ciao os uma umas em ao aos às pelo pela com sem sob até mas porém quem qual "
  + "quais onde não são eram sou estão estava foi foram tem têm tenho ter tinha há pode podem posso devem faz fazer eu ele eles elas nós você vocês lhe meu minha meus seu seus suas nosso nossa estes esse essa esses essas isso isto aquele muito muitos também já ainda agora ali tudo outro outra mesmo mesma "
  + "obrigado obrigada olá het een maar dat dit deze wat waar wanneer waarom hoe welke welk toen nu niet geen wel ook nog zijn bent wordt werd heeft hebben heb hadden kan kunnen kon moet moeten mogen zal zullen zou zouden wil willen ik jij hij zij ze wij jullie mij haar hun ons onze mijn jouw op aan bij "
  + "van voor na met zonder tot tegen onder tussen om uit naar daar meer minder veel heel zeer altijd nooit iets niets graag bedankt hallo").split(" "));
export const wordsOf = (text: string): string[] => text.replace(/(?<=\p{Ll}|\d)(?=\p{Lu})/gu, " ").toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w.length > 1 && !/^\d+$/.test(w));
const isTelling = (w: string): boolean => !GENERIC.has(w) && !EVERYDAY.has(w) && !SMALL.has(w);
const BETWEEN = /[^\p{L}\p{M}\p{N}_-]+/u;
const ROW = 40;
const SEAM = /(?<=[\p{sc=Latin}\d])(?=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\p{sc=Thai}])|(?<=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\p{sc=Thai}])(?=[\p{sc=Latin}\d])/gu;
const ONE: Readonly<Record<string, string>> = { ß: "ss", æ: "ae", œ: "oe", ø: "o", ł: "l", đ: "d", ð: "d", þ: "th", ı: "i" }, TWO: Readonly<Record<string, string>> = { ä: "ae", ö: "oe", ü: "ue", å: "aa", ø: "oe" };
const ASCII = /^[\x00-\x7f]*$/;
const plain = (w: string): string => w.replace(/[ßæœøłđðþı]/g, (c) => ONE[c]!).normalize("NFD").replace(/(?<=\p{sc=Latin})\p{M}+/gu, "").normalize("NFC");

export interface Word {
  readonly w: string;
  readonly or?: string;
  readonly as?: string;
  readonly tells: boolean;
  readonly on: boolean;
}
export function read(text: string): readonly Word[] {
  const out: Word[] = [];
  for (const name of text.normalize("NFC").replace(SEAM, " ").split(BETWEEN)) {
    const words = wordsOf(name);
    if (words.length <= ROW) for (const [i, as] of words.entries()) {
      const tells = isTelling(as), on = i > 0;
      if (ASCII.test(as)) out.push({ w: as, tells, on });
      else {
        const w = plain(as), or = plain(as.replace(/[äöüåø]/g, (c) => TWO[c]!));
        out.push({ w, tells, on, ...(or !== w ? { or } : {}), ...(as !== w ? { as } : {}) });
      }
    }
  }
  return out;
}

const WHICH = /\b(?:who|whom|whose|where|when|how (?:long|many|much|often)|what time)\b/i;
export const asks = (text: string): boolean => WHICH.test(text) || wordsOf(text).some((w) => !EVERYDAY.has(w) && !SMALL.has(w));

function* runs(words: readonly Word[]): Generator<readonly [from: number, to: number]> {
  for (let i = 0; i < words.length; i++) {
    for (let to = i + 2; to <= Math.min(i + 3, words.length); to++) yield [i, to];
    if (words[i]!.on) continue;
    let end = i + 1;
    while (words[end]?.on) end++;
    if (end - i > 3 && end - i <= 8) yield [i, end];
  }
}

const NUMBER = /^(?=[a-z]{4,}$)(?:.*[^su]s|.*[^s])$/;
const NUMBERED = /^(\p{L}{4,})\d{1,3}$/u;
const APART = " + ";
export function namesIn(text: string): ReadonlySet<string> {
  const all = read(text), out = new Set<string>();
  const add = (all: readonly Word[]): void => {
    const tell = all.filter((x) => x.tells);
    const join = (of: readonly Word[], from: number, to: number): void => {
      let name = of[from]!.w, between = " ";
      for (let i = from + 1; i < to; i++) if (!of[i]!.on) between = APART;
      for (let i = from + 1; i < to; i++) name += between + of[i]!.w;
      out.add(name);
    };
    for (const x of tell) {
      out.add(x.w);
      const other = NUMBER.test(x.w) ? (x.w.endsWith("s") ? x.w.slice(0, -1) : `${x.w}s`) : "";
      if (other !== "") out.add(other);
    }
    for (const [from, to] of runs(tell)) join(tell, from, to);
    if (tell.length < all.length) for (const [from, to] of runs(all)) if (all.slice(from + 1, to).every((x) => x.on) && (all.slice(from, to).some((x) => x.tells) || (!all[from]!.on && all[to]?.on !== true))) join(all, from, to);
  };
  add(all);
  if (all.some((x) => x.or !== undefined)) add(all.map((x) => (x.or !== undefined ? { ...x, w: x.or } : x)));
  if (all.some((x) => x.tells && NUMBERED.test(x.w))) add(all.map((x) => ({ ...x, w: x.w.replace(NUMBERED, "$1") })));
  return out;
}

export interface Held {
  readonly weight: number;
  readonly own: readonly string[];
}
const NONE: Held = { weight: 0, own: [] };
const PARTICLE = new Set("in on out up down off over back by to away through around along".split(" "));
const LETTERS = 60;
interface Name {
  readonly words: readonly string[];
  readonly value: number;
  readonly at: number;
  readonly key: string;
}
export function holding(names: ReadonlyMap<string, number>): (text: string | readonly Word[]) => Held {
  const by = new Map<string, Name>();
  const begins = new Set<string>();
  for (const [name, weight] of names) {
    if (!(weight > 0)) continue;
    const apart = name.includes(APART), words = name.split(apart ? APART : " "), one = words.join(""), had = by.get(one);
    const value = weight * (words.length === 1 ? 1 : apart || PARTICLE.has(words.at(-1)!) ? 0 : words.filter(isTelling).length || 1);
    by.set(one, { words: had !== undefined && had.words.length > words.length ? had.words : words, value: Math.max(value, had?.value ?? 0), at: had?.at ?? by.size, key: NUMBER.test(one) && one.endsWith("s") ? one.slice(0, -1) : one });
    if (words.length === 1) for (let k = 2; k <= Math.min(one.length - 2, LETTERS); k++) begins.add(one.slice(0, k));
    else for (let k = 1, some = words[0]!; k < words.length && some.length <= LETTERS; some += words[k++]!) begins.add(some);
  }
  return (text) => {
    const all = typeof text === "string" ? read(text) : text;
    let found: Map<string, readonly [at: number, own: readonly string[], value: number]> | undefined, weight = 0, more = false;
    const hold = (name: Name, own: readonly string[]): void => {
      const [at, had, value] = (found ??= new Map()).get(name.key) ?? [name.at, [], 0];
      weight += Math.max(0, name.value - value);
      found.set(name.key, [at, had.length > 0 ? had : own, Math.max(value, name.value)]);
    };
    const meet = (one: string, or: string, of: readonly Word[], from: number, to: number): void => {
      const first = by.get(one), other = or !== one ? by.get(or) : undefined, name = (other?.value ?? 0) > (first?.value ?? 0) ? other : first ?? other;
      if (name === undefined) return;
      const run = of.slice(from, to), own = run.map((x) => x.as ?? x.w), n = name.words.length;
      hold(name, run.length > 1 && n === 1 ? own : run.every((x, i) => i === 0 || x.on) ? [own.join("")] : []);
      for (let i = 0; i < n && n > 1; i++) for (let k = i + 1, some = ""; k <= n; k++) {
        const part = by.get((some += name.words[k - 1]!));
        if (part !== undefined && part !== name) hold(part, []);
      }
    };
    for (let i = 0; i < all.length; i++) {
      const { w, or = w, tells } = all[i]!;
      if (tells) meet(w, or, all, i, i + 1);
      more ||= begins.has(w) || begins.has(or);
    }
    const join = (of: readonly Word[]): void => {
      for (let i = 0; i < of.length; i++) {
        let one = of[i]!.w, or = of[i]!.or ?? one, tells = of[i]!.tells;
        for (let to = i + 1; to < of.length && (begins.has(one) || begins.has(or)) && (to < i + 3 || (of[to]!.on && !of[i]!.on)); to++) {
          const next = of[to]!;
          one += next.w;
          or += next.or ?? next.w;
          tells ||= next.tells;
          if ((tells || (by.get(one)?.words.length ?? 0) > 1 || (by.get(or)?.words.length ?? 0) > 1) && (to < i + 3 || of[to + 1]?.on !== true)) meet(one, or, of, i, to + 1);
        }
      }
    };
    if (more) {
      join(all);
      if (all.some((x) => !x.tells)) join(all.filter((x) => x.tells));
    }
    return found === undefined ? NONE : { weight, own: [...new Set([...found.values()].sort(([a], [b]) => a - b).flatMap(([, own]) => own))] };
  };
}
