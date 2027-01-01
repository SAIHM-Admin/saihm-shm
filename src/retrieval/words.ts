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
  + "had some these were even ways week weeks went weren wherever whether while within without woman won word words work worked working works worse worst wouldn write writes written wrong wrote year years yes yesterday yet yours yourself").split(" "));
export const SMALL: ReadonlySet<string> = new Set(("de il der die das den dem des ein eine einen einem einer eines und oder aber denn weil dass daß ob wenn als wie so doch noch schon nur auch nicht kein keine keinen keinem keiner ist sind war waren sein bin bist wird werden wurde wurden worden hat haben habe hatte hatten hast kann können könnte konnte muss "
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
const HAPPENED_WORDS = "noted note notes wrote write written go went going get got do done did met meet see saw seen visited visit busy happening occurred planned diary journal logged recorded entry entries recap summary summarize summarise remind show finish finished achieve achieved manage managed summarizing told spend spent "
  + "gemacht getan passiert geschehen gab gibt gabs stand steht liegt los notiert hab habn getroffen gesehen gearbeitet lief gelaufen geschafft erledigt unternommen geplant eingetragen aufgeschrieben festgehalten geschrieben besucht ging gegangen gewesen kam kamen gekommen wen woran beschäftigt tagebuch notizen einträge zusammenfassung zeig zeige erzähl sonst eigentlich genau insgesamt monat sagen zeigen kannst erzähl erzähle erzählen zusammenfassen fasse erlebt verbracht unternahm "
  + "qu fait faits faite faire passé passée arrivé eu ai avais avait avions étais était étions noté notée notais écrit vu vus travaillé rencontré allé allés allée venu venus venue prévu prévue neuf occupé résumé résume résumez résumer montre montrer rappelle rappeler raconte racontez raconter dire mois moi peux peut pouvez exactement truc trucs gros vécu passait "
  + "cosa cos cose successo accaduto capitato fatto fatta fatti fatte facciamo facevo facevamo ho ero era eravamo visto visti lavorato incontrato andato andata andati venuto venuti dov scritto segnato annotato previsto diario appunti riassunto mostrami dimmi ricordami mostrarmi dirmi ricordarmi puoi racconta raccontami raccontarmi riassumi riassumere mese passato combinato succedeva accadeva stavo stavamo rivisto "
  + "qué que pasó pasado pasaba hicimos hice hizo hecho hacía haciendo hubo estuve estuvimos vi vimos trabajé trabajamos fui fuimos vino vinieron iba tuve tuvimos tenía anoté apunté apuntado anotado escribí escrito conocí resumen notas apuntes muéstrame dime recuérdame cuéntame mostrarme decirme recordarme puedes contarme resume resumir mes tal adónde algo andaba andábamos estado "
  + "aconteceu aconteceram passou fizemos fiz fez feito feita fazia houve havia estive estivemos trabalhei trabalhamos fomos veio vieram gente tive tivemos tinha anotei escrevi encontrei diário resumo notas mostra conta lembra mostrar contar lembrar dizer resume mês coisas andava andei andámos "
  + "gebeurde gebeurd gebeuren deden deed gedaan doen gezien gewerkt ontmoet gingen gegaan geweest kwam kwamen gekomen had stond stonden staat schreef geschreven opgeschreven genoteerd gepland vertel toon dagboek notities aantekeningen samenvatting precies allemaal eigenlijk dingen maand eens kun geef overzicht vertellen samenvatten beleefd meegemaakt";
const apart = (text: string): string[] => text.replace(/(?<=\p{Ll}|\d)(?=\p{Lu})/gu, " ").toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u);
const isWord = (w: string): boolean => w.length > 1 && !/^\d+$/.test(w);
export const wordsOf = (text: string): string[] => apart(text).filter(isWord);
export const saysLittle = (text: string): boolean => wordsOf(text).every((w) => EVERYDAY.has(w) || SMALL.has(w));
const isTelling = (w: string): boolean => !GENERIC.has(w) && !EVERYDAY.has(w) && !SMALL.has(w);
export const PART = new Set(("web api app site website landing backend frontend front back end server client worker db database postgres postgresql mysql mariadb mongo mongodb redis rabbitmq kafka nginx caddy traefik proxy gateway cache queue scheduler cron "
  + "mail mailer auth admin portal ui mobile desktop dashboard storage registry cdn static production staging preview development test macos linux windows ios android ubuntu debian chrome firefox safari").split(" "));
const BETWEEN = /[^\p{L}\p{M}\p{N}_-]+/u;
const ROW = 40;
const SEAM = /(?<=[\p{sc=Latin}\d])(?=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\p{sc=Thai}])|(?<=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\p{sc=Thai}])(?=[\p{sc=Latin}\d])/gu;
const ONE: Readonly<Record<string, string>> = { ß: "ss", æ: "ae", œ: "oe", ø: "o", ł: "l", đ: "d", ð: "d", þ: "th", ı: "i" }, TWO: Readonly<Record<string, string>> = { ä: "ae", ö: "oe", ü: "ue", å: "aa", ø: "oe" };
const ASCII = /^[\x00-\x7f]*$/;
export const plain = (w: string): string => w.replace(/[ßæœøłđðþı]/g, (c) => ONE[c]!).normalize("NFD").replace(/(?<=\p{sc=Latin})\p{M}+/gu, "").normalize("NFC");
const HAPPENED: ReadonlySet<string> = new Set(HAPPENED_WORDS.split(" ").flatMap((w) => [w, plain(w)]));
const inLetters = (w: string): readonly [string, string] => (ASCII.test(w) ? [w, w] : [plain(w), plain(w.replace(/[äöüåø]/g, (c) => TWO[c]!))]);

export interface Word {
  readonly w: string;
  readonly or?: string;
  readonly as?: string;
  readonly one?: string;
  readonly tells: boolean;
  readonly on: boolean;
  readonly big: boolean;
}
const LETTER = /^\p{L}$/u, CAPITAL = /^\p{Lu}/u;
export function read(text: string): readonly Word[] {
  const out: Word[] = [], names = text.normalize("NFC").replace(SEAM, " ").split(BETWEEN);
  const letter = (name: string | undefined, beside: string): string => (name !== undefined && LETTER.test(name) && CAPITAL.test(name) && CAPITAL.test(beside) ? name.toLowerCase() : "");
  for (const [k, name] of names.entries()) {
    const all = apart(name), words = all.filter(isWord);
    if (words.length > ROW) continue;
    const big = CAPITAL.test(name);
    let on = false;
    for (const [i, as] of all.entries()) {
      if (!isWord(as)) continue;
      const before = i > 0 ? all[i - 1]! : letter(names[k - 1], name), after = i < all.length - 1 ? all[i + 1]! : letter(names[k + 1], name);
      const one = LETTER.test(before) ? `${before} ${as}` : LETTER.test(after) ? `${as} ${after}` : "", tells = isTelling(as);
      if (ASCII.test(as)) out.push({ w: as, tells, on, big, ...(one !== "" ? { one } : {}) });
      else {
        const [w, or] = inLetters(as);
        out.push({ w, tells, on, big, ...(or !== w ? { or } : {}), ...(as !== w ? { as } : {}), ...(one !== "" ? { one } : {}) });
      }
      on = true;
    }
  }
  return out;
}

function telling(words: readonly Word[]): readonly Word[] {
  const out: Word[] = [];
  let on = false;
  for (const x of words) {
    on &&= x.on;
    if (!x.tells) continue;
    out.push(x.on === on ? x : { ...x, on });
    on = true;
  }
  return out;
}

const WHICH = /\b(?:who|whom|whose|where|when|how (?:long|many|much|often)|what time)\b/i;
const VERSION = /(?<![\p{L}\p{N}.,:/-])v?\d+(?:\.\d+){2,}(?![\p{L}\p{N}]|[.,:/-]\d)/iu;
const LONG_NUMBER = /\d{3}/;
const OF_IT = new RegExp(`(?<![\\p{L}\\p{N}])(?:what(?! (?:about|if)(?!\\p{L}))|who|whom|where|how (?:did|was|were|has|have)|anything|something|anybody|anyone|somebody|someone|show|list|remind|recap|summary|summari[sz]e|summarise|diary|journal|notes|log`
  + "|was(?! (?:it|he|she|there|that|this|the|i|my|your|our|we|they|any)(?!\\p{L}))|wer|wen|wem|wo|wohin|woran|womit|wie (?:war|lief|ging|liefen|kwam|kwamen|heb|hebben|was|waren|is|zag|zagen)|etwas|irgendwas|jemand|zeig|zeige|zusammenfassung|tagebuch|notizen|erzähl|erzähle|fasse|quoi|que|qu|qui|où|comment|quelque chose|montre|montrez|raconte|racontez|raconter|résume|résumez|résumé|rappelle|rappeler|cosa|che|chi|dove|dov|com|come|qualcosa|qualcuno|mostrami|dimmi|racconta|raccontami|riassumi|riassunto|diario"
  + "|cos|qué|quién|quien|quiénes|dónde|donde|adónde|cómo|algo|alguien|muéstrame|cuéntame|dime|resume|resumen|quem|onde|como|alguém|mostra|resumo|diário|wat|waar|waarheen|hoe (?:was|ging|liep)|iets|iemand|toon|vertel|overzicht|samenvatting|dagboek)(?![\\p{L}\\p{N}])", "iu");
const isNamed = (text: string): boolean => [...text.matchAll(/(?<=[\p{L}\p{N},;:]\s{1,3})\p{Lu}\p{Ll}+(?!\p{L})/gu)].some(([name]) => { const w = name.toLowerCase(); return (EVERYDAY.has(w) || SMALL.has(w) || (HAPPENED.has(w) && !NOUNS.has(w))) && !POLITE.has(w); });
const POLITE = new Set("sie ihnen ihr ihre ihren ihrem ihrer du dich dir dein deine deinen deinem deiner euch euer eure".split(" ")), NOUNS = new Set("tagebuch notizen einträge zusammenfassung monat".split(" "));
const TALK = new RegExp("(?<![\\p{L}\\p{N}])(?:(?:can|could|should|shall|would|might|must|will) (?:i|we|he|she|they|it|one|this|that)|(?:have|has|had) to|needs?|needed|wants?|wanted|thinks?|means?|wrong|best|better|way|the one|say to|how (?:was|were|is) (?:that|this|those|these)|(?:the|an?|this|that|these|those|which|any|my|your|our|his|her|their) (?:answer|call|case|change|error|example|file|fix|idea|line|list|look|number|page|part|person|place|point|problem|question|reason|set|show|side|warning|word)s?"
  + "|(?:kann|können|könnte|soll|sollen|sollte|muss|müssen|musste|darf|dürfen|möchte|will|wollen) (?:ich|du|er|sie|es|wir|ihr|man|das)|wie war das|peut-on|on peut|doit|doivent|pued[eo]|pueden|deben?|(?:hay|tengo|tiene|tienen|tem|tenho|têm) que|può|possono|deve|devono|pode|podem|posso|devem"
  + "|(?:kan|kunnen|moet|moeten|mogen|zal|zullen|zou|zouden|wil|willen) (?:ik|je|jij|hij|zij|ze|we|wij|jullie|het|dat|dit)|hoe was dat)(?![\\p{L}\\p{N}])", "iu");
export const asksOfIt = (text: string): boolean => OF_IT.test(text) && !VERSION.test(text) && !LONG_NUMBER.test(text) && !isNamed(text) && !TALK.test(text) && wordsOf(text).every((w) => EVERYDAY.has(w) || SMALL.has(w) || HAPPENED.has(w));
const ONES_OWN = new RegExp("(?<![\\p{L}\\p{N}._/@-])(?:I(?=['’](?:m|ve|d|ll)(?!\\p{L})|\\s+\\p{L})|i(?=['’](?:m|ve|d|ll)(?!\\p{L})| (?:am|was|have|had|do|did|need|want|can|could|should|would|will|must|think|just|still|forgot|lost|put|keep|get|got|use)(?!\\p{L}))|(?<=(?<!\\p{L})(?:do|did|am|was|have|had|can|could|should|would|will|may|must|if|when|that|where|what|before|after|because|since) )i"
  + "|my|myself|we|our|ours|ich|mich|mein(?:e[mnrs]?)?|wir|uns|unser(?:e[mnrs]?)?|unsre[mnrs]?|je|j(?=['’])|mon(?= \\p{L})|(?<=(?<!\\p{L})(?:dans|de|pour|sur|à|avec|chez|est|sans|par|et|sous|vers) )ma|(?<!(?<!\\p{L})(?:el|al|del|este|ese|un|cada|próximo|último|por|mismo|o|do|no|ao|um|neste) )mes(?= \\p{L})|nous|notre|nos"
  + "|io|mi[oae]|miei|noi|nostr[oaie]|ho|abbiamo|avevo|avevamo|devo|dobbiamo|posso|possiamo|yo|mis?(?= \\p{L})|mí[oa]s?|nosotr[oa]s|nuestr[oa]s?|hemos|tengo|tenemos|debo|debemos|puedo|podemos|hice|hicimos|puse|dejé|compré|(?<!(?<!\\p{L})(?:a|ai|as|ont|avez|avons|avait) )eu|meus?|minhas?|nós|noss[oa]s?|tenho|temos|fiz|fizemos|deixei|guardei|comprei"
  + "|ik|mijn|m['’]n|wij|ons|onze(?! (?:h|heures?|ans?|jours?|mois|euros?|personnes)(?!\\p{L})))(?![\\p{L}\\p{N}_/-])", "u");
export const asksForOnesOwn = (text: string): boolean => ONES_OWN.test(text) || ONES_OWN.test(text.replace(/(?<=^|[.?!:]\s+|\n)(?!(?:Mia|I)(?!\p{L}))\p{Lu}(?=[\p{Ll}'’])/gu, (c) => c.toLowerCase()));
const ASKING = new RegExp(`(?<![\\p{L}\\p{N}])(?:what(?:['’]s)?|who(?:['’]s|m|se)?|where|anything|anybody|anyone|somebody|someone|(?:show|tell|give|send|remind|read|get) (?:me|us)|show (?:my|our)|remind|recap|summary|summari[sz]e|look (?:up|in(?:to)? (?:my|our))|diary|journal|(?:my|our|the) (?:notes|log)|(?:notes?|log|page|entry|entries) (?:of|for|from|on)|recall|remember|compare|(?:agenda|minutes|schedule) (?:of|for|from)`
  + "|was(?= (?:ich|wir|du|er|sie|es|ihr|man|ist|war|waren|hat|habe|haben|hatte|hatten|gab|gibt|steht|stand|passiert|geschah|am|im|an|mir|uns|lief|los|ging|kam|mache|machen|macht|der|die|das|den|dem|für|auf|bei|mit|alles)(?!\\p{L}))|wer|wen|wem|wo|wohin|woran|womit|wann|welche[mnrs]?|wieviele?|etwas|irgendwas|jemand|zeige?|(?:sag(?:e|t)?|gib) (?:mir|uns)|(?:mir|uns) (?:sagen|zeigen|erzählen|vorlesen)|zusammenfassung|fasse?|tagebuch|notiz(?:en| vom| von)|eintr[aä]ge?|tagesordnung|protokolls?|vergleiche?|erzähle?|erinner\\p{L}*"
  + "|quoi|où|comment|quelque chose|quelqu['’]un|quand|quel(?:le)?s?|combien|(?:dis|dites|donne|montre|montrez|raconte|racontez)(?:-(?:moi|nous))?|rappel\\p{L}*|(?:me|nous) (?:dire|montrer|raconter|lire)|résum\\p{L}*|(?:ce|est-ce) que?|entrées? d(?:e|u)|notes? d(?:e|u)|mon journal|ordre du jour|compte[ -]rendu|compare[zr]?|(?:c['’]est|c['’]était|avec|pour|chez|à|de|et|appelle|sais) qui|qui(?=\\s*(?:[,.;:!)]|$))"
  + "|cosa|chi|dove|qualcosa|qualcuno|(?:mostra|ricorda|racconta|leggi|dam)(?:mi|ci)|(?:di|mostrar|ricordar|raccontar|legger)(?:mi|ci)|dimmi|dicci|riassu\\p{L}*|(?:quello|ciò) che|diario|appunti|nota d(?:el|ell['’])|ordine del giorno|verbale|confronta"
  + "|qué|quién(?:es)?|a?dónde|cómo|cuándo|cuál(?:es)?|cuánt[oa]s?|algo|alguien|(?:muéstra|cuénta|recuérda|enséña|lée|da)(?:me|nos)|dime|dinos|(?:decir|recordar|mostrar|contar|enseñar|leer)(?:me|nos)|resum\\p{L}*|lo que|notas? del?|quien(?:es)?|orden del día|acta|compara"
  + "|quem|onde|o que|alguém|(?:mostra|conta|diz|lembra|lê|dá)(?:-(?:me|nos))|(?:me|nos) (?:mostr|cont|dig|diz|lembr|lê|ler)\\p{L}*|(?:dizer|mostrar|contar|lembrar)-(?:me|nos)|(?:mostre|conte|diga|lembre)-(?:me|nos)|diário|notas? d[eo]|ordem do dia"
  + "|wat|waar|waarheen|wie|wanneer|welke?|hoeveel|iets|iemand|toon|vertel(?:len)?|zeg me|(?:me|ons) (?:zeggen|laten zien|voorlezen)|laat(?: [\\p{L}\\d.]+){1,6} (?:zien|weten)|notities? van|overzicht|samenvat\\p{L}*|dagboek|aantekeningen|notulen|vergelijk|herinner\\p{L}*)(?![\\p{L}\\p{N}])|(?<!\\p{L})(?:(?:(?:ce|est-ce) )?qu|dov|cos|com|quand)['’]", "iu");
const BEGINS_ASKING = /^[^\p{L}\p{N}]*(?:(?:and|und|et|e|y|en|ok|okay|hey|hi|so|also|claude)[ ,:]+)?(?:when|which|how|why|did|do|does|is|are|am|was|were|have|has|had|any|wie|warum|wieso|hat|hatte|hatten|habe|haben|hab|hast|ist|sind|war|waren|gab|gibt|bin|pourquoi|as|ai|avons|avez|ont|était|est|sont|y a|quando|quale|quali|quanto|quanta|perché|ho|hai|ha|abbiamo|avevo|c['’]è|c['’]era|che|cuando|cual|cuanto|por qué|tengo|tuve|tuvimos|hay|hubo|he|hemos|es|fue|q|que|quien|donde|como|qual|quanto|porque|porquê|tenho|tive|há|houve|é|foi|qui|hoe|waarom|heb|hebben|had|hadden|is|was|waren|ben|er was)(?![\p{L}\p{N}])/iu;
const A_REQUEST = /(?<!\p{L})(?:(?:can|could|would|will) you|(?:kannst|könntest|würdest|magst) du|können sie|(?:peux|pourrais|veux)-tu|tu peux|(?:pouvez|pourriez)-vous|puoi|potresti|puedes|podrías|podes|consegues|você pode|pode|kun je|wil je|zou je)(?!\p{L})[^?？]*[?？]/giu;
const A_FEW = 3;
const TO_CHANGE = new RegExp(`(?<!\\p{L})(?:${[
  "(?:add|append|write|put|enter|note)(?: [\\p{L}\\d]+){0,3} (?:to|into|under)", "(?:add|append) to the \\p{L}+ (?:for|of|from|on)", "(?:update|correct|amend|rewrite|cross out)(?: the \\p{L}+ (?:for|of|from|on))?", "(?:move|reschedule|postpone|cancel|shift)(?: [\\p{L}\\d]+){1,6} (?:on|of|from)",
  "(?:ergänze?|trage?|schreibe?|notiere?)(?: [\\p{L}\\d]+){0,3} (?:beim|zum|am|unter(?: dem)?|für den)", "(?:korrigiere?|aktualisiere?|streiche?|lösche?)(?: [\\p{L}\\d]+){0,3} (?:vom|am|beim|den)", "(?:verschiebe?|verlege?|sage?)(?: [\\p{L}\\d]+){1,6} (?:am|vom)",
  "(?:ajoute[zr]?|note[zr]?|écri[st]|inscri[st])(?: [\\p{L}\\d]+){0,3} (?:au|pour le)", "(?:corrige[zr]?|modifie[zr]?|supprime[zr]?|mets? à jour)(?: [\\p{L}\\d]+){0,4} (?:du|au)", "(?:déplace[zr]?|décale[zr]?|reporte[zr]?|annule[zr]?)(?: [\\p{L}\\d]+){1,6} (?:du|le)",
  "(?:añade|agrega|anota|apunta|escribe)(?: [\\p{L}\\d]+){0,3} (?:al|en el|para el)", "(?:corrige|actualiza|modifica|borra)(?: [\\p{L}\\d]+){0,4} (?:del|el|al)", "(?:mueve|cambia|pasa|cancela|aplaza)(?: [\\p{L}\\d]+){1,6} del",
  "(?:aggiungi|annota|scrivi|segna)(?: [\\p{L}\\d]+){0,3} (?:al|nel|per il)", "(?:correggi|aggiorna|modifica|cancella)(?: [\\p{L}\\d]+){0,4} (?:del|il|al)", "(?:sposta|rimanda|annulla)(?: [\\p{L}\\d]+){1,6} del",
  "(?:acrescenta|adiciona|anota|escreve)(?: [\\p{L}\\d]+){0,3} (?:a|ao dia|no dia)", "(?:corrige|atualiza|altera|apaga)(?: [\\p{L}\\d]+){0,4} (?:de|do dia)", "(?:muda|passa|adia|cancela)(?: [\\p{L}\\d]+){1,6} (?:de|do dia)",
  "(?:voeg|schrijf|noteer)(?: [\\p{L}\\d]+){0,3} (?:bij|onder)", "(?:verbeter|wijzig|verwijder)(?: [\\p{L}\\d]+){0,4} (?:van|op|bij)", "(?:verzet|verplaats|verschuif|annuleer)(?: [\\p{L}\\d]+){1,6} (?:van|op)",
].join("|")}) $`, "iu");
export const asksAtAll = (text: string, besides: string = text, days: readonly number[] = []): boolean => days.some((at) => TO_CHANGE.test(text.slice(Math.max(0, at - 90), at))) || text.replace(A_REQUEST, " ").search(/[?？]/) >= 0 || ASKING.test(text) || BEGINS_ASKING.test(text) || (besides.match(/[\p{L}\p{N}]+/gu) ?? []).length <= A_FEW;

export const asks = (text: string): boolean => WHICH.test(text) || VERSION.test(text) || LONG_NUMBER.test(text) || wordsOf(text).some((w) => !EVERYDAY.has(w) && !SMALL.has(w));

function* runs(words: readonly Word[]): Generator<readonly [from: number, to: number]> {
  for (let i = 0; i < words.length; i++) {
    for (let to = i + 2; to <= Math.min(i + 3, words.length); to++) yield [i, to];
    for (const how of ["on", "big"] as const) {
      if (how === "on" ? words[i]!.on : !words[i]!.big || words[i - 1]?.big === true) continue;
      let end = i + 1;
      while (words[end]?.[how] === true) end++;
      if (end - i > 3 && end - i <= 8) yield [i, end];
    }
  }
}

const NUMBER = /^(?=[a-z]{4,}$)(?:.*[^su]s|.*[^s])$/;
const NUMBERED = /^(\p{L}{4,})\d{1,3}$/u;
const DIGIT = /\d$/;
const unnumbered = (w: string): string => (DIGIT.test(w) ? w.replace(NUMBERED, "$1") : w);
const APART = " + ";
export function namesIn(text: string): ReadonlySet<string> {
  const all = read(text), out = new Set<string>();
  const add = (all: readonly Word[]): void => {
    const tell = telling(all);
    const join = (of: readonly Word[], from: number, to: number): void => {
      let name = of[from]!.w, between = " ";
      for (let i = from + 1; i < to; i++) if (!of[i]!.on) between = APART;
      for (let i = from + 1; i < to; i++) name += between + of[i]!.w;
      out.add(name);
    };
    for (const x of tell) {
      out.add(x.w);
      if (x.one !== undefined) for (const one of inLetters(x.one)) out.add(one);
      const other = NUMBER.test(x.w) ? (x.w.endsWith("s") ? x.w.slice(0, -1) : `${x.w}s`) : "";
      if (other !== "") out.add(other);
    }
    for (const [from, to] of runs(tell)) join(tell, from, to);
    if (tell.length < all.length) for (const [from, to] of runs(all)) {
      const run = all.slice(from, to), one = run.every((x, i) => i === 0 || x.on);
      if (run.some((x) => x.tells) ? one || run.every((x) => x.big) : one && !run[0]!.on && all[to]?.on !== true) join(all, from, to);
    }
  };
  add(all);
  if (all.some((x) => x.or !== undefined)) add(all.map((x) => (x.or !== undefined ? { ...x, w: x.or } : x)));
  if (all.some((x) => x.tells && NUMBERED.test(x.w))) add(all.map((x) => ({ ...x, w: x.w.replace(NUMBERED, "$1") })));
  return out;
}

export interface Held {
  readonly weight: number;
  readonly own: readonly string[];
  readonly names: readonly string[];
  readonly words: ReadonlySet<string>;
}
const NONE: Held = { weight: 0, own: [], names: [], words: new Set() };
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
  const numbered = new Set<string>();
  for (const [name, weight] of names) {
    if (!(weight > 0)) continue;
    const apart = name.includes(APART), words = name.split(apart ? APART : " "), one = words.join(""), had = by.get(one), bare = unnumbered(one);
    if (bare !== one) numbered.add(bare);
    const value = weight * (words.length === 1 ? 1 : apart || PARTICLE.has(words.at(-1)!) ? 0 : words.filter(isTelling).length || 1);
    by.set(one, { words: had !== undefined && had.words.length > words.length ? had.words : words, value: Math.max(value, had?.value ?? 0), at: had?.at ?? by.size, key: NUMBER.test(one) && one.endsWith("s") ? one.slice(0, -1) : one });
    if (words.length === 1) for (let k = 2; k <= Math.min(one.length - 2, LETTERS); k++) begins.add(one.slice(0, k));
    else for (let k = 1, some = words[0]!; k < words.length && some.length <= LETTERS; some += words[k++]!) begins.add(some);
  }
  return (text) => {
    const all = typeof text === "string" ? read(text) : text;
    let found: Map<string, readonly [at: number, own: readonly string[], value: number]> | undefined, weight = 0, more = false;
    const words = new Set<string>();
    const hold = (name: Name, own: readonly string[]): void => {
      const [at, had, value] = (found ??= new Map()).get(name.key) ?? [name.at, [], 0];
      weight += Math.max(0, name.value - value);
      found.set(name.key, [at, had.length > 0 ? had : own, Math.max(value, name.value)]);
    };
    const meet = (one: string, or: string, of: readonly Word[], from: number, to: number, written?: readonly string[]): void => {
      const first = by.get(one), other = or !== one ? by.get(or) : undefined, name = (other?.value ?? 0) > (first?.value ?? 0) ? other : first ?? other;
      if (name === undefined) return;
      for (let i = from; i < to; i++) words.add(of[i]!.w);
      const run = of.slice(from, to), own = run.map((x) => x.as ?? x.w), n = name.words.length;
      hold(name, written ?? (run.length > 1 && n === 1 ? own : run.every((x, i) => i === 0 || x.on) ? [own.join("")] : []));
      for (let i = 0; i < n && n > 1; i++) for (let k = i + 1, some = ""; k <= n; k++) {
        const part = by.get((some += name.words[k - 1]!));
        if (part !== undefined && part !== name) hold(part, []);
      }
    };
    for (let i = 0; i < all.length; i++) {
      const { w, or = w, one, tells } = all[i]!;
      const [a, b] = one === undefined ? [w, or] : inLetters(one.replace(" ", "")), whole = one !== undefined && (by.has(a) || by.has(b));
      if (whole) meet(a, b, all, i, i + 1, [one]);
      if (tells) {
        meet(w, or, all, i, i + 1, whole ? [] : undefined);
        const name = unnumbered(w);
        if (name !== w && !numbered.has(name)) meet(name, name, all, i, i + 1);
      }
      more ||= begins.has(w) || begins.has(or);
    }
    const join = (of: readonly Word[]): void => {
      for (let i = 0; i < of.length; i++) {
        let one = of[i]!.w, or = of[i]!.or ?? one, { tells, big } = of[i]!;
        for (let to = i + 1; to < of.length && (begins.has(one) || begins.has(or)); to++) {
          const next = of[to]!;
          one += next.w;
          or += next.or ?? next.w;
          tells ||= next.tells;
          big &&= next.big;
          if ((tells || big || (by.get(one)?.words.length ?? 0) > 1 || (by.get(or)?.words.length ?? 0) > 1) && (to < i + 3 || of[to + 1]?.on !== true)) meet(one, or, of, i, to + 1);
        }
      }
    };
    if (more) {
      join(all);
      if (all.some((x) => !x.tells)) join(telling(all));
    }
    return found === undefined ? NONE : { weight, own: [...new Set([...found.values()].sort(([a], [b]) => a - b).flatMap(([, own]) => own))], names: [...found.keys()], words };
  };
}
