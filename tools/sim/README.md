# Simulatore di battaglia (fase 4)

Motore: **simulatore di Pokémon Showdown** (licenza MIT, `LICENSE-showdown.txt`), commit `71f3f31` del 16/12/2026,
formato `[Gen 9 Champions] VGC 2026 Reg M-D` (mod `champions`: statistiche SP, paralisi 1/8, sonno 2-3 turni,
congelamento massimo 3 turni, mosse ribilanciate, una Mega per partita).

| File | Cosa fa |
|---|---|
| `showdown-sim.js` | simulatore impacchettato per il browser (~1,9 MB): dati gen 9 + mod champions, **senza learnset**. Globale `PS` = `{Battle, Dex, Teams, PRNG, toID, COMMIT}`. **Generato: non modificarlo a mano** |
| `build-sim.mjs` | lo genera con esbuild; scarica il commit fissato in `tools/.cache/showdown` se manca |
| `ai.js` | IA delle scelte (`window.VGCAI`): team preview, mosse e bersagli, cambi forzati. Due modi: **ricerca** (predefinito, «IA che prevede», versione 2) ed **euristico** (`{mode:'heuristic'}`, «IA veloce», versione 1) |
| `runner.js` | `window.VGCSim.run(...)`: gioca N partite (opzione `ai`: un oggetto per entrambi i lati o `[latoA, latoB]`, unito a `VGCAI.SEARCH_DEFAULTS`) e riassume vittorie, lead, Pokémon portati, partite tipo con log in italiano |
| `worker.js` | Web Worker della pagina (sezione «Matchup sfavorevoli»): importa i tre file sopra, gioca le partite che la pagina gli manda (`job.ai`: 'smart' = ricerca, altrimenti euristica; anche le partite rigiocate per log e flowchart usano la stessa IA) e riassume vittorie, lead, Pokémon portati e due partite col log, una vinta e una persa (`pickLoss`). Le partite che il motore non finisce sono scartate e contate |
| `notes.js` | `window.VGCNotes`: traduce in ordini per l'IA la nota scritta dal giocatore («Il tuo piano»). Lo carica la pagina, non il worker |
| `teams/` | team di esempio in formato Showdown (EVs = SP) |
| `bench/` | **Node, solo sviluppo**: `ab.cjs` misura una nuova `ai.js` contro una copia precedente (coppie di top team a lati invertiti, `--check` per lo stato prima e dopo ogni scelta), `metrics.cjs` le metriche di comportamento. Non si pubblica |
| `package.json` | dipendenze di build (esbuild, ts-chacha20): `node_modules/` non va pubblicato |

## Uso
```powershell
& ".\tools\simulate.ps1" -A tools\sim\teams\sun-lpz.txt -B tools\sim\teams\lorcy.txt -N 300
& ".\tools\simulate.ps1" -MetaA 1 -MetaB 3 -N 500 -Samples 2      # team di data/meta.json (indice da 1)
```
Gira in Edge headless come il calcolo danni: **Node non serve per simulare**, solo per ricostruire `showdown-sim.js`.
Con lo stesso seed il risultato è identico. Velocità per thread: circa 12 partite al secondo con l'IA veloce, circa 1,3 con l'IA che prevede (in Node; nel browser con 4 worker circa 45 e 5 al secondo).

Nella pagina: `index.html` avvia fino a 4 `new Worker('tools/sim/worker.js')` (vedi CLAUDE.md, «Matchup sfavorevoli»). I quattro file sono pubblicati con l'artefatto e copiati da `pages.yml`.

Difetto di Showdown aggirato nel runner (2026-12-17): quando gli ultimi Pokémon di entrambi i lati vanno KO nella stessa
fase di fine turno (Perish Song del perish trap di Mega Gengar, team «Kotori» di meta.json), Showdown dichiara il vincitore
ma poi esegue comunque `endTurn` → `makeRequest('move')`, che lancia «Choices are done immediately after a request».
`playOne` in `runner.js` ignora un'eccezione di `commitChoices` solo se `battle.ended` è già vero (il risultato è valido);
le altre eccezioni passano. Verifica: 0 eccezioni su 300 partite contro Kotori (prima circa 1 su 50), 600 contro le altre
tre varianti perish trap e 600 di controllo contro tutti i 200 top team, senza `fallbacks`. Il worker continua a scartare
e contare le partite che il motore non finisce, nel caso emergano altri difetti.

## Aggiornare Showdown
`build-sim.mjs` impacchetta con `keepNames: true`: la ricerca copia le partite con `toJSON`/`fromJSON`, che scrivono i riferimenti col nome della classe (`[Pokemon:p1a]`); con i nomi minificati la copia non si rilegge.
1. Cambia `COMMIT` in `build-sim.mjs`.
2. `cd tools\sim; npm install` (solo la prima volta), poi `node tools/sim/build-sim.mjs`.
3. Ripeti le verifiche qui sotto.

## IA con ricerca (versione 2, predefinita dal 17/12/2026)
L'idea viene dalla ricerca a un turno del bot «mikumiku» (pikapro-engine, MIT): il codice è nostro, senza rete neurale.
Il bot usa una rete addestrata con 330 milioni di partite, i cui pesi non sono pubblici. Al posto della rete qui c'è la valutazione euristica.
1. **Candidati**: per ogni lato le migliori coppie di azioni dell'IA euristica (`width` 5: le 1-2 migliori coppie più
   una con Protect e una con un cambio per ciascun Pokémon). I cambi volontari tengono conto di chi entra (Intimidate contro
   attaccanti fisici senza Clear Body/Defiant ecc., resistenze, velocità).
2. **Tabella dei risultati**: ogni coppia mia contro ogni coppia avversaria (fino a 5×5) si gioca davvero sul motore di
   Showdown, su una copia della partita (`Battle.toJSON` / `fromJSON`). La copia riceve un seed nuovo, preso dal generatore
   dell'IA e uguale per tutte le celle: l'IA non conosce i numeri casuali della partita vera. Così Protect, Fake Out,
   Intimidate, Tailwind, Trick Room, meteo, abilità, strumenti e brutti colpi si contano esattamente come nel gioco.
3. **Valutazione** di ogni cella: Pokémon vivi e PS rimasti, più una **corsa ai danni di 2 turni** (`race`) calcolata coi
   danni stimati, l'ordine di velocità (Tailwind, Trick Room, priorità, paralisi, sonno). È lo «sguardo» 2-3 turni avanti:
   un turno giocato sul motore più due stimati.
4. **Scelta**: la tabella è un gioco a somma zero e si risolve con *regret matching+* (400 iterazioni). L'IA estrae la
   sua mossa dalla strategia mista: protegge quando l'avversario ha un colpo forte, ma non sempre, così non è prevedibile.
5. Cambi forzati: ogni sostituto possibile si prova su una copia e si valuta come sopra.
La tabella di un turno serve a entrambi i lati solo quando non c'è più niente di nascosto; altrimenti ogni lato fa la sua (sezione «I back dell'avversario»).

### Piani di gioco (win condition), dal 18/12/2026
Prima l'IA sceglieva i 4 Pokémon solo per matchup uno contro uno, con le Mega valutate nella forma base: un team pioggia
portava Pelipper circa 7 volte su 10, Kotori portava Politoed 1 volta su 10, i team sabbia Tyranitar quasi mai.
Ora `ai.js` legge dai set (open team sheet) il piano del team:
- **meteo**: chi lo porta (abilità, anche della Mega: Charizard Mega Y con Drought; oppure la mossa) e chi ne
  approfitta (`wxBenefit`): Swift Swim / Chlorophyll / Sand Rush / Slush Rush, STAB Acqua in pioggia e Fuoco al sole,
  Thunder, Hurricane, Electro Shot, Solar Beam, Weather Ball, Blizzard, Roccia in sabbia e Ghiaccio in neve. Valori negativi per
  chi ne soffre (STAB Fuoco in pioggia, danni della sabbia);
- **Trick Room**: chi la usa e quanti avversari i miei Pokémon superano solo con lei; **Tailwind**: lo stesso col
  doppio della velocità; **Aurora Veil** con chi porta la neve; **perish trap** (Perish Song + Shadow Tag / Arena Trap).

Dove si usa:
1. **Team preview** (vale per le due IA): prima si estraggono i 4, poi la coppia di lead, con softmax come prima. Ai 4 si
   aggiunge il bonus del piano migliore, al lead il bonus di chi lo avvia (chi porta il meteo con chi ne approfitta,
   chi usa Trick Room con Fake Out o Follow Me accanto). Le Mega si valutano come Mega (`withMegas`, che ripristina
   tutto dopo). Con due Megapietre si portano entrambe, ma una sola conta come Mega.
2. **Valutazione della ricerca** (`evaluate`, termine `planTerm`, parametro `plan: 1`): turni rimasti di meteo,
   Tailwind e Trick Room per il lato che ne approfitta (fino a 4), più un piccolo valore per chi può ancora riportare il
   proprio meteo. Così l'IA protegge chi porta il meteo, lo fa rientrare e prende tempo con Protect contro Tailwind e
   Trick Room avversari.
3. **Punteggi dell'IA veloce** (usati anche per i candidati della ricerca): le mosse meteo valgono quanto il meteo
   aiuta il mio lato rispetto all'avversario; chi porta il meteo vale di più quando rientra; la mossa del piano
   (Tailwind, Trick Room, meteo) è sempre tra i candidati se il punteggio dice che aiuta.
4. Le **mosse a due turni** (Electro Shot senza pioggia, Solar Beam senza sole, Meteor Beam, Fly...) valgono metà danno
   nelle stime, a meno che la mossa sia già in carica o ci sia la Power Herb: così l'IA vede perché Archaludon vuole la pioggia.

Effetto sul team preview (40 team preview per team, contro lo stesso avversario): Pelipper 90-100% e quasi sempre in
lead (prima 60-95%); Farigiraf 100% nei team Trick Room; Tyranitar nei team sabbia 40-80% (prima 0-5%); Ninetales-Alola
con Aurora Veil fino al 93% (prima 10-13%); Charizard Mega Y fino al 100% nei team sole (prima 15-28%); Kotori porta Mega
Gengar quasi sempre e Politoed (secondo Perish Song e pioggia) nel 40-53% (prima 3-18%).
Nel simulatore i team pioggia vincono un po' meno della media con qualunque IA: con la vecchia IA 46,3%, con la nuova 44,5%
e senza piano al preview 42,3%, su 560 partite ciascuna (± 4,1).

Forza (top team distinti di `data/meta.json`, ogni coppia a lati invertiti, nuova IA contro quella del 17/12):
- versione completa: **52,1%** su 1400 partite (± 2,6) e, dopo gli ultimi ritocchi (perish trap, Electro Shot), **52,9%** su 840 (± 3,4). Porta i piani senza giocare peggio;
- solo la nuova IA in battaglia, preview vecchio: 55,0% su 560 (± 4,1); senza il termine `planTerm`: 53,8%;
- solo il nuovo preview, battaglia vecchia: 47,5-49,8% su 560 a seconda della variante (± 4,1), entro il margine.
Il preview con il piano non rende l'IA più forte contro un'altra IA, ma la rende più realistica: i giocatori veri
portano il loro piano. È per questo che è stato fatto.

### Mega o abilità della forma base (dal 18/12/2026)
Prima l'IA megaevolveva sempre il primo Pokémon che poteva, al primo turno, e al team preview contava ogni portatore di
Megapietra come Mega. A volte però vale di più la forma base. Esempio: in un mirror pioggia Raichu con Lightning Rod
devia l'Electro Shot avversario lontano da Pelipper, mentre Mega Raichu X ha Electric Surge e Mega Raichu Y No Guard.
Altri esempi sono l'Intimidate di Gyarados e di Salamence base.
- **Redirect nelle stime**: Lightning Rod e Storm Drain in campo (anche quello del compagno dell'attaccante) deviano le
  mosse a bersaglio singolo del loro tipo, salvo Mold Breaker, Stalwart, Propeller Tail e Snipe Shot. Valgono nelle minacce
  (`bestHit`), nei matchup e nella corsa ai danni di `evaluate` (`redirector`).
  Se chi devia può ancora megaevolvere in una forma senza quell'abilità, l'attacco «aperto solo dalla sua Mega» vale metà
  invece di essere scartato. Nella ricerca è sempre tra le risposte provate, così la tabella vede quanto costa la Mega.
- **In battaglia** (`megaSlot`, entrambe le IA): ogni turno confronta per ogni Pokémon in campo che può megaevolvere il
  matchup contro gli avversari in campo come Mega e in forma base. Il confronto include il valore del redirect per il
  compagno (`shieldValue`) e il meteo che porterebbe l'abilità della Mega (Charizard Mega Y).
  Megaevolve chi guadagna di più, se guadagna. A parità la Mega è un po' favorita (+0,03), e la scelta del team preview
  pesa ±0,1. La possibilità resta aperta: Raichu resta base accanto a Pelipper e megaevolve dopo, accanto ad Archaludon.
  La ricerca prova anche le altre opzioni Mega (nessuna, o l'altro Pokémon) per le 2 migliori coppie di azioni, al
  massimo 3 candidati in più.
- **Team preview**: per ogni scelta di 4 conta la migliore tra «megaevolve X» e «nessuna Mega». La forma base usa abilità
  e piano della forma base (`withNoMega`). Per Lightning Rod e Storm Drain si aggiunge il danno che il redirect toglie ai
  due compagni più colpiti, nel meteo del mio team (`shieldPreview`, peso `SHIELD_W` 1).
- Correzione: `megaOf` non dà più la Mega a un portatore quando il team ha già usato la sua Mega (`canMegaEvo === false`).

Effetto (Scarlett01, pioggia con Raichu Mega Y e Golisopod Mega, contro Tantomisso, pioggia con Archaludon):
- IA veloce, 300 partite: Raichu portato 109 volte (prima 66). Resta in forma base con la Mega disponibile per 170 turni
  (prima 1).
- IA che prevede, 60 partite: Raichu portato 25 volte (prima 14). Resta base per 12 turni (prima 2), poi di solito
  megaevolve quando gli avversari elettrici non ci sono più o quando esce con Volt Switch.
- Lightning Rod non assorbe quasi mai: gli avversari evitano l'Electro Shot sul compagno, come farebbe un giocatore.

Forza (nuova IA contro quella di prima, coppie di top team distinti a lati invertiti):
- IA che prevede: 51,2% su 840 partite (± 3,4);
- IA veloce: 51,4% su 2000 partite (± 2,2);
- solo team con Lightning Rod o Storm Drain (40 team distinti), IA veloce, 2000 partite: 51,1% con `SHIELD_W` 1, 51,5% con
  0,5, 51,4% con 0.

Quindi non gioca peggio, ma gioca in modo più realistico. Verifiche: le prove delle Mega «per finta» (`withMegas` su Pokémon
in campo) non cambiano la partita. Su 335 controlli dello stato prima e dopo ogni scelta, con le due IA e tolti i campi
`target`, non ci sono differenze. Stesso seed, stesso risultato. 0 scelte rifiutate dalla nuova IA.

Parametri (`VGCAI.SEARCH_DEFAULTS`): `depth 1, race 2, width 5, iters 400, seeds 1, alive 0.35, blend 0.65, plan 1`. Provate
anche altre scelte, 280 partite ciascuna contro i parametri predefiniti (± 5,9 punti). Nessuna gioca meglio in modo misurabile:
- `depth 2` (un turno in più giocato sul motore): 50,0%, due volte più lenta;
- `seeds 2`: 50,0%;
- `race 3`: 51,4%;
- `alive 0.6`: 49,6%;
- `blend 0.35`: 45,4%;
- `width 4`: 45,4%;
- `width 3`: 44,6%.

**Forza misurata** (top team di `data/meta.json`, ogni coppia giocata a lati invertiti): l'IA che prevede batte l'IA veloce
nel **65,7%** di 560 partite (± 4,1). Costa circa 8 volte di più: 0,6-0,8 s a partita contro 0,08.

Nella pagina:
- «Tutti i team del meta» fa due fasi. Prima tutti i team con l'IA veloce (40 partite per team). Poi l'IA che prevede
  rigioca i 10 peggiori e gli 8 migliori. Altri giri finché tra i 5 peggiori e i 5 migliori non resta una stima veloce (al
  massimo 6 giri). Ogni scheda dice con quale IA è stata giocata.
- «Top 20 team del meta» e «Matchup specifici» usano solo l'IA che prevede.
- Nella pagina l'IA veloce si chiama **Fast-Sim** e l'IA che prevede **Deep-Sim**.

Limiti: conosce gli spread dell'avversario (open team sheet più le spread più giocate); una Mega non ancora fatta conta
al 75% (`MEGA_P`). Non prevede più di un turno sul motore, e la tabella copre al massimo 5 coppie per lato (più fino a 3 opzioni Mega e
l'attacco aperto dalla Mega avversaria).

### Mega avversaria che megaevolve nel turno (dal 19/12/2026)
La Mega avviene all'inizio del turno, prima delle mosse, ma l'IA stimava i colpi sulla forma base. Esempio da una partita:
Rillaboom usava High Horsepower su Delphox (Blaze) che diventava Mega Delphox (Levitate) e la mossa andava a vuoto.
- **Attacchi** (`scoreDamaging`): su un avversario in campo che può ancora megaevolvere (`megaOf`), danno e precisione
  sono la media tra Mega (peso `MEGA_P` 0,75) e forma base, con `withMegas`. Conta l'abilità della Mega (Levitate,
  Magic Bounce, Filter, Thick Fat...), i suoi tipi e le statistiche.
- **Mosse di stato** (`foeStatusBlocked`, Yawn e stati): scartate anche se le blocca la Mega (Magic Bounce, Purifying Salt...).
- **Minaccia** (`threatOn`): il colpo migliore di un avversario che può megaevolvere è la stessa media (Pixilate, Drought,
  statistiche della Mega), quindi Protect e il pericolo di andare KO prima la vedono.
- Abilità delle 88 Mega controllate: stessa abilità e stessa Megapietra in `data/champions.json` e nel motore.

Effetto: team con Rillaboom (High Horsepower, Fake Out, U-turn, Protect) contro Delphox con la Megapietra in lead, IA veloce,
60 partite: High Horsepower su Delphox al turno 1 da 33 (tutte a vuoto) a 0.
Forza, IA veloce, top team a lati invertiti: 49,6% su 2000 partite (± 2,2) e 50,4% su 6000 (± 1,3); IA che prevede 46,3% su
80 partite (± 11,2, solo controllo). 0 differenze di stato con `--check`, 0 crash. Nuova metrica `imm:single` / `imm:spread`
di `metrics.cjs` (attacchi su un'immunità; `DBG=imm` stampa le righe): quasi tutti cambi di bersaglio dopo un KO o
Pokémon bloccati da uno strumento Choice, non scelte sbagliate.

### Mosse di stato e attacchi con effetto (dal 18/12/2026)
Prima molte mosse avevano il punteggio generico di `scoreStatus` (5 o 6) e gli stati valevano 16 su qualunque bersaglio.
Cinque cambi, uno alla volta, ognuno misurato contro la copia precedente di `ai.js`:
1. **Immunità agli stati** (`statusBlocked`, `statusValue`): bersaglio con già uno stato, Thunder Wave su Terra,
   Elettro contro paralisi, Fuoco contro scottatura, Veleno / Acciaio contro veleno (salvo Corrosion), polveri su Erba /
   Overcoat / Safety Goggles, abilità (Limber, Water Veil, Insomnia, Vital Spirit, Sweet Veil e Pastel Veil anche per il
   compagno, Purifying Salt, Comatose, Leaf Guard al sole, Good as Gold, Magic Bounce, Flower Veil), Misty Terrain ed
   Electric Terrain (sonno, anche Yawn) sui Pokémon a terra, Safeguard, Substitute, Prankster su Buio. Covert Cloak non
   ferma le mosse di stato, solo gli effetti secondari degli attacchi (vale nel punto 5). Will-O-Wisp vale 10 + 26 × il
   danno fisico che il bersaglio fa al mio lato; Thunder Wave 10 + 9 per ogni confronto di velocità che cambia (niente
   sotto Trick Room); Guts / Quick Feet / Magic Guard / Poison Heal riducono il valore.
2. **Wide Guard e Quick Guard** (`guardValue`): per ogni avversario in campo il suo miglior attacco spread (Wide Guard)
   o con priorità (Quick Guard: Fake Out al primo turno con il valore del tentennamento, Sucker Punch, Grassy Glide in
   Grassy Terrain...) sui miei due Pokémon, come per Protect; condividono il contatore di Protect. Senza mosse da
   fermare valgono −6.
3. **Reflect, Light Screen, Aurora Veil** (`screenValue`): i colpi della categoria coperta che gli avversari in campo
   sceglierebbero sui miei due Pokémon; Light Clay +30%; −30 se lo schermo c'è già o Aurora Veil senza neve (prima Aurora
   Veil entrava sempre tra i candidati come «mossa del piano» anche senza neve).
4. **Haze** (`hazeValue`: boost avversari meno i miei, i cali contano metà), **Trick / Switcheroo** (`trickValue`:
   strumenti Choice su chi usa mosse di stato, Flame / Toxic Orb, Iron Ball, Lagging Tail; mai con Megapietre, Sticky
   Hold, Substitute), **Coaching** (compagno fisico non ancora potenziato), **Taunt** (`tauntValue`: Trick Room e
   Tailwind non ancora attivi, redirect, schermi, sonno; Oblivious, Aroma Veil, Mental Herb), **Yawn** (10 + 14 × la
   minaccia del bersaglio, con le immunità del punto 1).
5. **Attacchi con un calo sicuro** (`dropValue`): Icy Wind, Electroweb, Rock Tomb, Bulldoze: +9 per ogni confronto di
   velocità con i miei Pokémon in campo che cambia (niente sotto Trick Room); Snarl e cali di Attacco: +12 × il danno di
   quella categoria che il bersaglio fa al mio lato. Bloccati da Covert Cloak, Shield Dust, Clear Body e simili, Sheer
   Force di chi attacca; Defiant / Competitive −12. **U-turn, Volt Switch, Flip Turn** (`pivotValue`): 0,4 × quanto il
   migliore in panchina è meglio di chi esce, +10 se chi esce è in pericolo e muove per primo (massimo 30).

Misure (coppie di top team distinti a lati invertiti; «team con la mossa» = team con quella mossa contro team qualsiasi):

| Cambio | Forza, IA veloce, 2000 partite (± 2,2) | Team con la mossa, 2000 partite | Comportamento (nuova / vecchia) |
|---|---|---|---|
| 1 Immunità agli stati | 50,0% | 50,0% | mosse di stato a vuoto 25% / 39% (Toxic 4 / 19, Yawn 27 / 62); Will-O-Wisp su fisici 34 / 16, su speciali 15 / 44 |
| 2 Wide / Quick Guard | 49,9% | 50,5% | Wide Guard 244 / 53, mosse bloccate 268 / 34, con mosse spread avversarie in campo 239 / 42; Quick Guard 3 / 0 (2 set) |
| 3 Schermi | 50,0% | 50,4% | Aurora Veil 88 / 3, Light Screen 28 / 2, Reflect 19 / 3 |
| 4 Haze, Trick, Coaching, Taunt, Yawn | 50,0% | 50,6% | Yawn 302 / 183; Haze con boost avversari 3 / 0, senza 11 / 22; Trick 3 / 0 |
| 5 Cali di velocità, U-turn | 50,6% | 50,4% | attacchi di velocità che cambiano l'ordine 39 / 28; U-turn 309 / 274, Volt Switch 13 / 4 |

### Precisione con i livelli di precisione ed elusione (dal 18/12/2026)
`accuracyOf` moltiplica la precisione per il livello di precisione di chi attacca meno l'elusione del bersaglio
(−6..+6, tabella di Showdown: +1 = 4/3, −1 = 3/4, −2 = 3/5), con tetto al 100%. Keen Eye / Mind's Eye / Illuminate
ignorano l'elusione alzata del bersaglio, Unaware ignora i livelli dell'altro; le mosse OHKO restano escluse. Il danno
(`estimateRaw` → `getDamage`) contava già i livelli di Atk / Def / SpA / SpD: verificato (Atk −1 ×0,68, Def −1 del
bersaglio ×1,5, come in NCP). Misura: IA veloce, 2000 partite contro la copia precedente: **50,0%** (± 2,2), nessun crash,
0 differenze di stato su 36.253 controlli; queste mosse sono rare nel meta, quindi cambia poco.

Tutti e cinque insieme contro la versione di prima, **IA che prevede: 49,4% su 840 partite (± 3,5)**, entro il margine.
Wide Guard 26 / 6 con 40 mosse bloccate contro 2, Toxic a vuoto 1 / 8, Aurora Veil a vuoto 2 / 6. Quindi non gioca peggio
e sceglie in modo più realistico. Verifiche: 0 differenze nello stato della partita prima e dopo ogni scelta su
36.000 controlli per cambio (IA veloce) e 19.290 (IA che prevede), tolti i campi `target`; stesso seed stesso risultato
con le due IA; 0 scelte rifiutate; 0 partite interrotte.
Banco di prova (metriche anche per abilità -ate, Weather Ball, Expanding Force e setter del meteo portati: `ate:`, `wb:`, `xf:`, `wxbr:`): `node tools/sim/bench/ab.cjs --old <copia di ai.js> --new tools/sim/ai.js --ai fast --pairs 50 --games 20 --check`
(le due versioni nello stesso processo, tabella della ricerca separata per lato, metriche dalle scelte e dal log;
`--teams wideguard --mix` per i team con una mossa contro team qualsiasi).

### Stime come nel motore, meteo e fine turno (dal 18/12/2026)
Domanda di partenza: il simulatore conta i boost «impliciti» del meteo, come la Difesa Speciale ×1,5 dei tipi Roccia in
sabbia? **Il motore sì, sempre. L'IA sì quando il meteo è in campo**: le stime chiamano `getDamage` del motore, che
applica sabbia (SpD ×1,5 Roccia), neve (Def ×1,5 Ghiaccio), pioggia e sole. Prova: Moonblast di Sylveon su Tyranitar 174
→ 116 in sabbia; Iron Head di Excadrill su Abomasnow 194 → 132 in neve. Mancavano invece altri casi, corretti così:

| # | Caso non contemplato | Correzione | Dove |
|---|---|---|---|
| 1 | `getDamage` non esegue gli eventi che il motore fa prima del colpo (`ModifyType` / `ModifyMove` in `useMoveInner`): Hyper Voice di Pixilate stimata Normale (20 invece di 146 su Tyranitar), Weather Ball sempre Normale da 50, Mold Breaker che non ignora Levitate / Multiscale, Infiltrator, Liquid Voice, Dragonize | la stima esegue i quattro eventi come il motore; le immunità da abilità guardano il tipo finale e `move.ignoreAbility`; Stance Change (Aegislash) rimesso a posto dopo; `battle.effectOrder` salvato e ripristinato | `estimateRaw`, `saveForm` |
| 2 | Focus Sash (109 set nei top team) e Sturdy: un colpo da KO a PS pieni lascia 1 PS, ma l'IA contava il KO | colpo singolo a PS pieni limitato a PS − 1 (non con mosse a più colpi, Klutz, Mold Breaker su Sturdy); il secondo colpo o la fine del turno chiudono | `estimateRaw` |
| 3 | la corsa ai danni di 2 turni ignorava la fine del turno | danno della sabbia (anche sulla Sash), scottatura, veleno e tossina, Salt Cure (1/16, 1/8 su Acqua / Acciaio come in Champions), Leech Seed, Leftovers, Grassy Terrain, Poison Heal, Magic Guard | `residualOf`, `evaluate` |
| 4 | Earthquake, Surf, Discharge... nella corsa non colpivano il compagno | il compagno subisce il colpo e conta contro (×1,3) nella scelta della mossa | `evaluate` |
| 5 | al team preview i matchup erano calcolati senza meteo (solo il bonus fisso di `wxBenefit`) | i matchup si ricalcolano nel meteo che il team porta con l'abilità (anche della Mega); una scelta di 4 con quel setter li usa, a metà se gli avversari possono portare un altro meteo | `chooseTeam` |
| 6 | Expanding Force in Psychic Terrain (14 set) stimata a bersaglio singolo | da un Pokémon a terra in Psychic Terrain conta come mossa spread (bersagli, Wide Guard, corsa) | `isSpread` |
| 7 | **difetto**: `speedOf` → `getStat` → evento `ModifySpe`, il cui `speedSort` mescola gli effetti a pari priorità con il generatore **della partita vera**: l'IA cambiava a volte i numeri casuali della partita (22 differenze di stato su 34.000 controlli con i team Expanding Force, presenti anche nella versione del 18/12 mattina) | `speedOf` usa un generatore di scorta durante `getStat` | `speedOf` |

Misure (coppie di top team distinti a lati invertiti, ogni passo contro il precedente):

| Passo | Forza | Comportamento (nuova / vecchia) |
|---|---|---|
| 1 eventi del motore | IA veloce 52,1% su 2000 (± 2,2) | Hyper Voice con abilità -ate 475 / 195; Weather Ball in pioggia 376 / 91, al sole 93 / 15 (team con meteo o -ate contro team qualsiasi, 2000 partite) |
| 2 Sash / Sturdy | IA veloce 50,0% e 49,8% su 2000 e 1000 | |
| 3+4 corsa ai danni | IA che prevede 49,2% su 840 (± 3,5) | (l'IA veloce non usa la corsa) |
| 5 meteo al preview | IA che prevede 50,5% su 840 | portano il setter di neve 20 volte su 13 (prima 11), di sole 40 su 36 (prima 36) |
| 6 Expanding Force | IA veloce 50,2% su 2000 (team con la mossa) | Expanding Force in Psychic Terrain 680 / 446 |
| tutto, contro la versione di prima | IA che prevede 48,8% su 840 (seed 1) e 51,8% su 840 (seed 101): insieme **50,3% su 1680** (± 2,4); IA veloce 51,5% su 2000 (team meteo e -ate) | IA che prevede, seed 101: Hyper Voice con -ate 293 / 193, Weather Ball in pioggia 60 / 4, al sole 31 / 14; setter di sole portato 39 / 26 |

Verifiche: 0 differenze di stato prima e dopo ogni scelta della nuova IA (35.362 controlli su tutti i team, 34.452 sui
team Expanding Force, 18.519 con l'IA che prevede); stesso seed, stesso risultato, 0 scelte rifiutate, 0 partite interrotte.

### Meteo in battaglia dai danni, Protect per prendere tempo (dal 18/12/2026, sera)
Due buchi rimasti dalla sezione precedente:

| Caso | Prima | Ora | Dove |
|---|---|---|---|
| mosse meteo (Rain Dance, Sunny Day, Sandstorm, Snowscape, Chilly Reception), rientro di chi porta il meteo, Mega con Drought, turni di meteo nella valutazione | bonus fisso per Pokémon (`wxBenefit`: STAB +0,5, Roccia in sabbia +0,25...) | per ogni coppia di Pokémon, il miglior colpo di ciascuno sull'altro **coi danni del motore** nel meteo nuovo meno senza meteo (pioggia / sole ×1,5 / ×0,5, SpD Roccia in sabbia, Def Ghiaccio in neve, Weather Ball, Solar Power, Sand Force, Solar Beam / Electro Shot senza carica, precisione di Thunder / Hurricane / Blizzard); in più le abilità che il danno non mostra (Swift Swim e simili, Rain Dish, Dry Skin, Protosynthesis), le mosse di stato del meteo e il danno della sabbia. Cache per partita per coppia (forma, abilità, strumento, stato, boost, meteo, campo); Cloud Nine / Air Lock = 0 | `pairWx`, `wxValue`, `weatherSwing`, `weatherTerm` |
| Protect e il fine turno | valeva solo per la minaccia del turno | `stallValue`: un avversario che va KO a fine turno (sabbia, veleno, tossina, scottatura, Salt Cure, Leech Seed) spreca su Protect il suo ultimo attacco (+5 … +30 secondo la sua minaccia); altro danno di fine turno sugli avversari poco; il mio danno di fine turno conta contro, e se mi manda KO Protect vale −40; un turno di Tailwind, Trick Room o meteo avversari che passa +6 / +6 / fino a +8 (il mio, sprecato, al contrario) | `stallValue` in `scoreStatus` |

Al team preview resta il bonus di `wxBenefit` in `planBonus`, insieme ai matchup ricalcolati nel meteo (caso 5 sopra).

Misure contro la versione precedente (coppie di top team distinti a lati invertiti):

| | Forza | Comportamento (nuova / vecchia) |
|---|---|---|
| IA veloce, tutti i team | 50,0% su 2000 (± 2,2) | Protect quando un avversario va KO a fine turno 5 / 2 (su 36 e 32 occasioni); quando vado KO io a fine turno 2 / 4; contro la Tailwind avversaria 24 / 18 |
| IA veloce, team meteo contro team qualsiasi | 50,7% su 2000 | Protect con avversario KO a fine turno 7 / 2 (su 41 e 44); con me KO a fine turno 1 / 5 |
| IA che prevede, tutti i team (seed 1) | 49,2% su 840 (± 3,5) | chi porta il meteo rientra per riportarlo 42 / 39 |
| IA che prevede, team meteo (seed 101) | 49,9% su 840 | rientro di chi porta il meteo 115 / 105; Protect con avversario KO a fine turno 18 / 13, con me KO 7 / 11 |
| insieme, IA che prevede | **49,6% su 1680** (± 2,4) | |

Le mosse meteo usate in battaglia restano rare (1-5 su 840 partite: pochi set nei top team le portano). Tempo della
ricerca invariato (248 s contro 246 s per 840 partite). Verifiche: 0 differenze di stato (35.040 controlli con l'IA
veloce, 18.270 con l'IA che prevede: il meteo cambiato per la stima si rimette a posto), 0 scelte rifiutate, 0 partite
interrotte. Metriche del banco: `opp:` / `prot:` (occasioni e Protect scelto: `foeDies`, `selfDies`, `foeTW`,
`foeResid`), `wxin:` (cambi verso chi porta il meteo).

### Strategia di partenza dai replay vinti (dal 18/12/2026)
Il giocatore importa i suoi replay nella sezione Replay della pagina. Quando simula il suo team contro un avversario
(ogni avversario della linguetta «Simulazione»; nei «Matchup specifici» solo se i suoi 4 non sono già scelti), la pagina cerca le **partite vinte** con un team
simile contro un avversario simile e passa al worker la loro scelta di partenza.

- **Stesso matchup** (`VGC_RP_PLANS` in `index.html`, sezione Replay): il mio lato del replay ha almeno 4 specie del team
  simulato (se le hanno entrambi i lati, quello col nome «Tu» del PASRS) e l'avversario almeno 4 delle 6 specie simulate.
  La Mega conta come forma base. Ogni partita vinta conta, anche dentro un Bo3. Al massimo 3 strategie, la più vinta prima.
- **Strategia**: i due lead (ordine dei primi ingressi, quindi anche lo slot), chi è entrato dopo (il back può mancare se
  non è mai entrato: i posti liberi li riempie l'IA), la Mega se nel replay ha megaevoluto.
- **Peso** (scelta dell'utente: preferenza forte, non obbligo): la partita i segue una strategia se `i % 10 < 8` (80%; 70% fino al 29/12/2026),
  le strategie a turno secondo il numero di replay vinti (al massimo 5 a testa); le altre partite le sceglie l'IA. Stesso
  seed, stesso risultato. «Chi porti» pieno ha la precedenza e spegne le strategie dei replay.
- **IA**: `chooseTeam(battle, side, rnd, want)` con `want = {lead, must, mega}` sceglie solo tra le scelte di 4 che
  contengono lead e must, con quella Mega, e mette in lead la coppia del replay. Il resto (chi riempie i posti liberi, la
  Mega se il replay non la dice) resta il calcolo normale. `runner.playOne` accetta l'oggetto al posto della stringa.
- **Risultato** (`r.rp` del worker): partite e vittorie con la strategia e con la scelta dell'IA. La pagina lo mostra nei
  «Dettagli» della scheda («Dai tuoi replay vinti, lead …») e nella nota dei «Matchup specifici».

Verifiche (18/12/2026): senza replay il risultato è identico alla versione precedente (200 partite con l'IA veloce e 20 con
l'IA che prevede, sun-lpz contro lorcy: stessi lead, stesse vittorie, stessi turni); con due strategie (pesi 2 e 1) lo
stesso seed dà lo stesso risultato, 140 partite su 200 seguono le strategie (94 e 46), 0 scelte rifiutate, 0 partite
interrotte. Nella pagina, Psyspam contro AKImain (Mega Tyranitar, Excadrill, Gholdengo, Mega Staraptor...): trova la gara 2
vinta contro Firefly Afterflare (4 specie in comune), 35 partite su 50 con Sneasler + Indeedee-F in lead e Heatran +
Kingambit in back; nessuna strategia contro i team dei replay persi o con solo 3 specie in comune.

Non è una modifica del gioco dell'IA (nessuna misura di forza da fare): cambia solo chi porta in alcune partite.
Le mosse del primo turno dei replay non si usano: il riassunto salvato non ha il log.

### Seed e piano imparato (dal 29/12/2026)
- **Seed**: la pagina manda al worker un `seed` casuale per ogni matchup e ogni simulazione (`newSeed`); la partita i usa `seed + i`. Prima era sempre 1.
  Script e prove continuano a passarlo fisso. `VGCAdvisor.search` somma `x.seed` ai suoi `CFG.seeds`: stesse partite per tutte le versioni, nuove a ogni ricerca.
- **Piano imparato** (`noteLearn`, `noteSeed` in `index.html`): dal matchup segnato più somigliante (`muNear`) che ha una nota. La nota si rilegge nel **suo**
  matchup, con le sue correzioni, poi `VGCNotes.adapt` la adatta: toglie i Pokémon assenti dagli elenchi, fa cadere gli ordini la cui condizione non può
  avverarsi e tiene quelli con «se non c'è X». `VGCNotes.write` la riscrive in frasi e le rilegge per controllo: su 90 ordini delle prove, 89 tornano
  identici, 1 con una correzione automatica, 0 persi. I 4 fissati di allora diventano le righe Lead e Back.
- **Contro il meta** (`noteLearnJob`): `orders.share` 0,8, cioè le partite con `i % 10 < 8`; se il piano dice chi portare, i replay vinti non si usano. `r.led` conta
  le partite col piano e le vittorie. Nel record salvato `note.sh`, `pg`, `pw`; «Risimula» tiene la quota, «Riapri nei matchup specifici» no (lì vale sempre).

### Strategia di partenza dai matchup salvati (dal 25/12/2026)
Un matchup salvato con «Fai imparare l'IA» (`learn`) dà una strategia come i replay vinti, con in più il **piano partita**.

- **Quali** (`muPrefer` in `index.html`): almeno 4 specie in comune da entrambi i lati, Mega = forma base; al massimo 3, il più
  somigliante prima, poi l'ultimo segnato; le strategie uguali contano una volta.
- **Cosa**: `item.four[0]` (i 4 della scheda, fissati o più portati, con la Mega più usata) e `item.plan[0].a`. Manca un lead:
  non si usa. Manca un back: lo riempie l'IA. Manca un Pokémon del piano, o il matchup è vecchio e non ha il piano: solo i 4.
- **Turni** (`worker.js`): replay e matchup (`src: 'mu'`) si alternano nell'80% delle partite; con una sola fonte il giro è quello di prima.
- **Piano** (`want.plan`, `takePlan` in `ai.js`): si cerca tra i piani di quei 4 contro l'avversario di adesso quello con lo stesso Pokémon
  che chiude, velocità, setup, meteo e Aurora Veil. Se c'è diventa il piano del lato (il Pokémon che chiude viene protetto, come quando
  il piano lo sceglie l'IA); se non c'è si legge dai 4 (`planOf`), come per i replay. Le mosse restano libere.
- **Risultato**: `r.rp.plans[].src`; nei «Dettagli» una riga per fonte, contro le partite in cui sceglie l'IA.

Verifiche: `node --test tools/sim/bench/learn.test.cjs` (piano, turni, scelta dei matchup). Senza matchup segnati i risultati sono identici
alla versione prima (stesso hash dell'intero risultato in 7 casi: Fast-Sim e Deep-Sim, con replay, con i 4 fissati), quindi `AI_V` non cambia.
Misura (Deep-Sim, 40 coppie di top team, 560 partite con gli stessi seed): con i 4 del piano migliore 260 vittorie, con gli stessi 4 e il
piano richiesto 258 (15 partite meglio, 17 peggio: -0,4 punti, margine +-2), piano preso 560 volte su 560, 0 scelte rifiutate. Il piano
richiesto era quello migliore secondo l'IA: un piano salvato peggiore può costare vittorie, e lo dice la riga nei «Dettagli».

### Le note del giocatore: «Il tuo piano» (dal 27/12/2026)
In «Matchup specifici» il giocatore scrive a parole come vuole giocare contro un avversario. Tre passi separati:
1. **`notes.js`** (nella pagina) legge il testo italiano e ne ricava ordini. È a regole, senza rete e senza modelli: nomi e soprannomi dei
   Pokémon dei due team, mosse (anche in gergo: tw, tr), errori di battitura, turni, negazioni. **Regola: meglio «non l'ho capito» che capire
   male.** Pokémon, mosse e numeri devono finire tutti nell'ordine. Una parola non letta che può cambiare il senso (`GRAVE`: «tranne», «forse»,
   «entro», verbi, negazioni, elementi di un elenco) fa cadere la frase, con il motivo in giallo; le altre si ignorano e la pagina le scrive sotto
   l'ordine («Parola ignorata», campo `skip`). Nelle condizioni si ignorano solo quelle di `EASY`. Lo stesso per una
   condizione non letta e per un pezzo che correggeva quello prima («attacca X, non Y»). In un mirror, se non è chiaro di chi si parla, la pagina
   chiede «il tuo o il suo?».
   **Modi di dire** (`retell`, `RULES`): prima della grammatica ogni frase diventa una riga di segni (`@a3` mio, `@b3` suo, `@c3` in entrambi i team, `@v3` mossa,
   `@o3` altro) e le regole la riscrivono nella forma che la grammatica conosce («Archaludon lo deve buttare giù Staraptor con Close Combat» → «Staraptor usa
   Close Combat su Archaludon»). Un modo di dire nuovo è una riga lì, con la frase aggiunta ai casi di prova. Un commento senza Pokémon, mosse né verbi di gioco
   («serve a poco») va in grigio. Se la nota non dice chi usa una mossa: «non usare M» vale per tutti quelli che ce l'hanno, «M su X» per il primo in campo che può
   (`one`: uno solo, mai due nello stesso turno), una mossa di stato chiede «Chi usa M?».
   `parse(testo, ctx)` → ordini e pezzi non letti; `say` → la frase a schermo; `fields`/`set` → i menu di correzione; `job` → ciò che va al worker.
   In `index.html`: `noteBox` (casella e correzioni), `noteAuto` (suggerimenti: i Pokémon dei due team e le loro mosse), `noteAsk` (avviso prima di
   «Simula» sui pezzi non letti). Solo in «Matchup specifici».
2. **`worker.js`** (`job.orders = {list, want}`): `want` sono i 4 (lead, back, chi resta a casa, chi megaevolve) e passa per `chooseTeam`;
   con `want` non si usano né replay vinti né matchup «Impara»; un `pick` pieno («Scelta lead») vince su `want`. Vale in **tutte** le partite.
3. **`ai.js`** (`setOrders`, `ordersNow`): a ogni turno gli ordini in vigore restringono i candidati (`ordered`, `focusPairs`, `orderedSwitches`) o
   pesano (`orderWeights`). La ricerca sceglie il meglio **tra le mosse che li rispettano**; se nessuna li rispetta l'ordine si ignora per quel turno.

Ordini: `mega` (must / may / never), `attack` (niente mosse di stato tranne Protect; con `not` niente attacchi), `move`, `avoid`, `focus`, `spare`, `keep`, `in`, `leave`, `stay`. Condizioni (`when`, `until`): KO, turno, in campo,
visto, Mega fatta, Pokémon persi, meteo / Tailwind / Trick Room (anche «quando finisce»), PS sotto una soglia, `used` (una mossa già usata, mia o sua, `n` volte: «coil, poi hypnosis», «dopo due Calm Mind»), `ko` con `left` («quando restano solo X e Y»),
`safe` (chi è in campo non rischia il KO: danno stimato dei due avversari sotto i suoi PS, `threatOn`), `or` (ne basta una; un elenco `[...]` = servono tutte).
- Una mossa ordinata si usa una volta, salvo «sempre»; se quel turno sarebbe sprecata (bersaglio immune, Encore senza una mossa prima, Trick Room
  già attiva) si rimanda. `focus` lascia libero l'altro slot se il compagno basta per il KO. «Fai entrare X» senza un quando: al primo cambio utile.
- `focus` con `any`: un gruppo di bersagli **senza classifica** («X per eliminare A, B e C», «attacca A e B»): X attacca uno di quelli in campo, quale lo sceglie
  la ricerca. La classifica vale solo con «prima», «poi», «priorità», «ordine». Due `focus` di Pokémon diversi valgono insieme.
- Una condizione su un Pokémon avversario non portato decade quando i suoi 4 si sono visti tutti.
- L'altra IA **non conosce** gli ordini: nella ricerca risponde alle mie mosse libere, non a quelle ordinate.
- Una mossa si rimanda anche se il parafulmine avversario (Lightning Rod, Storm Drain) la attirerebbe o se lo stato non può attecchire. «Protect al turno N»
  si salta se l'IA si è già protetta al turno N-1 (due di fila falliscono): vietarglielo la faceva cadere al turno 1 in 38 partite su 40 invece di 15,
  provato e scartato. `spare` cade quando resta un solo avversario vivo.
- Due ordini che vogliono lo stesso sostituto: vale quello scritto prima. Tra due ordini di Mega attivi vale il primo; `never` vince sempre.
- `r.orders` = per ogni ordine `{g, w}`, partite in cui è capitato e vinte; per una Mega `g` = partite in cui era possibile con lui in campo, `e` = fatta in un turno
  in cui valeva quell'ordine.
- Con gli ordini una partita costa circa 1,3 volte tanto (non si usa la tabella condivisa della ricerca). Non valgono in «Ottimizzazione».

**Misure** (Deep-Sim, mirror di pioggia, la nota d'esempio dell'utente, 60 partite per parte): senza nota Raichu megaevolve prima del KO in 55
partite su 60, con la nota in **0 su 60**; vittorie 24 e 23, nessuna scelta rifiutata. Su 108 partite controllate a parte, dopo la condizione la
Mega era possibile solo in circa 1 su 20: spesso Raichu cade prima. È l'effetto del piano, non un difetto, e la scheda lo mostra.
**Senza nota i risultati sono identici** a prima (5 confronti su 5, Fast e Deep): per questo `AI_V` non cambia.
**Quanto capisce** (27/12/2026): frasi scritte da chi non aveva visto il codice, lette **per intero** al primo tentativo, prima e dopo: terzo gruppo 15 → 17 su 60 (solo
regole sui modi di dire), quarto gruppo 18 → 24 su 60 (dopo le correzioni generali). Corrette le regole su quelle stesse frasi si arriva a 83/120, 66/100, 34/60 e 40/60: numeri
che non valgono per frasi nuove. Aggiungere regole frase per frase rende poco; rende di più trattare bene i commenti e «chi usa la mossa».
Prove: `node --test tools/sim/bench/notes.test.cjs` (frasi e letture attese, più quelle di `notes-cases.json`) e `orders.test.cjs` (gli ordini in partita; `PART=1/5` ne fa una parte).

### Effetti secondari casuali e seed delle partite (dal 22/12/2026)
**Motore**: applica gli effetti secondari con la probabilità giusta. Prova: 51 mosse dei top team con effetto secondario,
1500 turni l'una (scottatura, veleno, paralisi, gelo, sonno di Dire Claw, tentennamento, confusione, cali e aumenti): le
percentuali misurate corrispondono a quelle attese. Serene Grace le raddoppia, Sheer Force, Covert Cloak e Shield Dust le azzerano,
Inner Focus ferma solo il tentennamento, Stench lo aggiunge. Non misurati: Throat Chop, Psychic Noise, Stone Axe, Upper Hand.

**Difetto dei seed, corretto** (`VGCAI.gameSeed`, usato da `runner.js` e `ab.cjs`): la partita n usava il seed
`[n, 1, 0x1234, 0x5678]`. Il generatore è lineare, quindi con seed che differiscono in una sola parola i tiri si
muovono insieme da una partita all'altra: «la mossa colpisce» e «l'effetto scatta» erano legati. Al turno 1 Hurricane e
Thunder davano l'effetto nel 37,5% dei colpi e Gunk Shot nel 37,4%, invece del 30%. Ora le quattro parole sono mescolate: 29-30%.
Scarto quadratico medio dei tiri (atteso 1): vecchi seed 5,1, nuovi 1,05, seed casuali 1,1.
Effetto sulle vittorie: 7 matchup, 1200 partite l'uno con l'IA veloce, vecchi contro nuovi seed: differenze da 0,3 a 3,2
punti, tutte entro il margine (± 4 tra due serie). Stesso seed, stesso risultato vale ancora, ma le partite
non sono le stesse di prima del 22/12.

**IA**: gli attacchi contavano solo i cali sicuri al 100%. Ora `scoreDamaging` aggiunge il valore atteso (probabilità ×
precisione × valore dell'effetto; Serene Grace, Sheer Force, Covert Cloak, Shield Dust, Substitute, colpi multipli; niente
su un bersaglio che va KO):
- `dropValue`: anche i cali possibili (Moonblast, Earth Power, Shadow Ball...), e i cali di Def / SpD e precisione;
- `secondaryValue`: stati (`statusValue` con le immunità di `statusBlocked`; anche quelli sicuri, come Zap Cannon),
  tentennamento 25 + 30 × la minaccia del bersaglio solo se chi attacca muove prima, confusione 14, aumenti propri 9 per livello;
- `evaluate`: un Pokémon confuso fa il 67% del danno nella corsa.

Misure contro la versione precedente: IA veloce 50,0% su 2000 (± 2,2) e 50,2% su 2000 con team che hanno queste mosse;
IA che prevede **50,5% su 840** (± 3,5). Attacchi con stato, tentennamento o confusione scelti dall'IA che prevede
(nuova / vecchia): sicuri 148 / 128, 20-99% 770 / 731, 10% 1242 / 1216, senza effetto 7118 / 7178 (metriche `sec:`). A parità di potenza (Headbutt e Facade) sceglie
quella col tentennamento contro un bersaglio più lento; con Covert Cloak o un bersaglio più veloce non cambia nulla.
0 differenze di stato (9.176 controlli con l'IA veloce, 1.290 con l'IA che prevede), 0 partite interrotte.
2 scelte rifiutate per versione su 2000 partite con l'IA veloce (Froslass, «Protect is disabled»): c'erano già prima.

Limite: la ricerca gioca ogni cella con un solo seed (`seeds: 1`), quindi nel singolo turno vede un solo esito possibile
dell'effetto; la probabilità giusta la danno i punteggi dei candidati e la media su molti turni.

### Lead provati sul motore (dal 22/12/2026)
Prima il lead era la somma di due voti singoli piu punti fissi per i supporti: due supporti insieme uscivano spesso (Indeedee-F +
Whimsicott nel 60% dei preview di LpZ), anche se quel lead rende 42,9% contro il 60,8% di Regidrago + Whimsicott (240 partite Deep-Sim
per coppia, 40 avversari).

**Nessun voto statico riconosce un buon lead.** Tabelle con tutte le coppie forzate, 21 team, 80 partite Fast-Sim per coppia (240 per LpZ).
Su 10 team tenuti da parte il voto vecchio rende quanto un lead a caso (0,0 punti) e i voti di coppia provati tra -1,1 e +0,4; in partita il voto
di coppia perdeva (47,1% su 2000). La posizione dopo **due turni giocati** invece prevede la resa: correlazione 0,54 sui primi 11 team e
0,42 sui 10 mai visti, dove il lead migliore rende circa 8 punti sopra il caso.

Come funziona (`leadTable`, `leadTrial`, `trialLead` in `ai.js`, parametri `LEAD`):
1. una volta per matchup, ogni coppia di lead candidata dei due team (sezione «Piano partita») gioca 8 prove di 2 turni con l'IA veloce contro coppie avversarie diverse;
2. la posizione si valuta con `evaluate`; il valore della coppia e la media, corretta per la forza delle coppie incontrate;
3. si aggiunge 0,4 x cio che il lead da al piano del team (`planBonus`): Trick Room e meteo rendono dopo i turni provati;
4. il lead si estrae con softmax, gli altri due sono quelli del piano (`chooseTeam` con `want.lead` e `want.must`).

Lead fissati a mano e replay vinti hanno la precedenza e non fanno prove. Le prove usano seed propri e dipendono solo dai due team: stesso
seed, stesso risultato, qualunque partita sia stata giocata prima. **Costo**: 1,5-2 secondi per matchup e per worker, una volta
sola (3-4 prima del piano partita); pesa su «Tutti i team del meta», dove i matchup sono centinaia.

Misure contro la versione del commit `7764f23`:

| | Forza | Comportamento (nuova / vecchia) |
|---|---|---|
| IA veloce, 100 coppie di team | **57,3% su 2000** (+-2,2) | due supporti in lead 10 / 158; miglior attaccante vivo alla fine 686 / 391 |
| IA che prevede, 56 coppie | **54,8% su 560** (+-4,2) | due supporti in lead 3 / 22; miglior attaccante vivo alla fine 181 / 126 |

35.304 controlli di stato senza differenze, 0 scelte rifiutate. I doppi supporti restano possibili (Farigiraf + Incineroar nei team Trick Room).
Trick Room e Tailwind attive si vedono meno di prima (turni-Pokemon 503 / 718 e 198 / 318): da ricontrollare con il pianificatore.

### Lead pesati sui lead avversari più probabili (26/12/2026)
Dal video «VGC 101 - Position better Win more»: coprire i lead pericolosi, non tutti. In `leadTable` metà del peso di una prova è la probabilità che
l'avversario scelga quella coppia (lo stesso softmax di `trialLead`), metà è uguale per tutte. **Tenuti per scelta dell'utente**, sapendo che:

| Misura | Risultato |
|---|---|
| Contro la versione di prima, coppie di team mai usate, Fast-Sim | 53,3% su 2400 (+-1,5, calcolato per coppia di team) |
| Lo stesso, Deep-Sim | 51,0% su 600 (+-2,8): pari |
| Contro i lead veri dei giocatori (328 preview, 4592 partite Fast-Sim) | **+0,5 punti (+-1,6): nessun guadagno dimostrato** |
| Contro lead uniformi tra i candidati / primo lead del piano | +0,5 (+-1,7) / -0,8 (+-2,1) |

Il guadagno è contro un'IA che sceglie i lead allo stesso modo: non vuol dire «gioca meglio». La scelta è un po' più rumorosa (rifacendo le prove con altri
seed cambia nel 48% dei casi, prima 43%). Il lead vero del giocatore è tra i candidati solo nel 60% dei casi: è il limite più grande.
549 controlli di stato senza differenze, stesso seed stessa partita, 0 scelte rifiutate.

**Provato e scartato: ingresso del sostituto dopo un KO nella corsa di `evaluate`.** Nei due turni previsti chi cade lascia il posto vuoto (84% delle posizioni
valutate). Farlo riempire dalla panchina: Deep-Sim 47,3% su 560 (+-4,2); chi vince indovinato nel 76,9% delle posizioni, prima 77,4%.
**Provato e scartato: linea sicura da avanti.** In vantaggio, le mosse finaliste rigiocate con altri 3 seed, metà media e metà caso peggiore: Deep-Sim 49,9% su 1360
(+-2,7), partite perse dopo essere stati avanti 28,8% contro 28,2%. Dettagli in `docs/superpowers/specs/2026-12-26-positioning-design.md`.

### Piano partita: win condition (dal 22/12/2026)
Prima dei lead l'IA si chiede **come vince** (`gamePlans` in `ai.js`, circa 20-40 ms, nessuna partita giocata):
1. confronta ogni mio Pokémon con ogni avversario: turni per il KO, chi muove prima, PS che restano. Danni del motore,
   forma base e Mega, nel meteo che ogni team porta. Dragon Energy, Eruption e Water Spout calano se si muove per secondi;
2. ripete il confronto con Tailwind e con Trick Room, se il team li ha. La condizione ha un costo, più alto se chi la mette
   rischia il KO prima di agire o se deve metterla chi vuole vincere;
3. per ogni scelta di 4 e di Mega cerca il **finalizzatore**: chi batte più avversari. Quelli che lo fermano sono **ostacoli** e
   contano come tolti solo se tra i 4 c'è chi li batte;
4. `planLeads` ordina i lead che avviano il piano: chi mette la condizione, chi la usa, chi toglie gli ostacoli, chi copre.

Le prove sul motore ora si fanno solo sui lead dei tre piani migliori (al massimo 8 per lato, non 15) e portano i 4 del piano.
Il piano scelto resta in `GAME_PLAN` e vale anche durante la partita (sezione «Seguire il piano in partita»).
`node tools/sim/bench/plans.cjs --pairs 0:1` scrive i piani in italiano (indici dei top team, da 0).

La neve apre anche Aurora Veil (danni subiti x 2/3) e chi intrappola piu Perish Song vale un perish trap: senza queste due voci i team
neve non portavano piu chi mette la neve.

Misure contro la versione della fase 1 (solo lead provati): **gioca alla pari**, con meta delle prove (1,5-2 secondi per matchup invece di 3-4).

| | Forza | Comportamento (nuova / fase 1) |
|---|---|---|
| IA veloce, 100 coppie | 49,0% su 2000 (+-2,2) | turni-Pokemon in Trick Room 643 / 542, in Tailwind 215 / 171; due supporti in lead 28 / 10 |
| IA che prevede, 56 coppie | 49,1% su 560 (+-4,2) | |

Sui 10 team mai visti il lead scelto rende 43,3 (fase 1: 43,2; a caso: 39,6). 35.092 controlli di stato senza differenze, 0 scelte rifiutate.
Il guadagno di forza non c'e ancora perche il piano serve solo a scegliere i 4 e il lead: in questa versione durante la partita l'IA non lo seguiva (lo fa dal 23/12/2026, sezione «Seguire il piano in partita»).

**Limiti**: i duelli sono uno contro uno, più il caso di due miei sullo stesso bersaglio; Protect, Fake Out e redirezione
contano solo come punti di supporto (Follow Me anche come copertura); la Trick Room dell'avversario non è considerata.

### Le regole del giocatore e due difetti corretti (23/12/2026)
L'utente ha scritto come giocherebbe i cinque matchup di `docs/piani-da-giudicare.md`; piani, motivi e regole ricavate stanno in
`docs/piani-del-giocatore.md`. Controllando i suoi motivi sul motore sono usciti due difetti:

1. **Abilita e strumenti ignorati per chi non e in campo.** Il motore li spegne (`ignoringAbility`, `ignoringItem`), quindi le stime al
   preview e per le riserve perdevano Life Orb, No Guard, Aerilate, Assault Vest...: 219 stime diverse su 576, 125 di oltre 15 punti di PS
   (Zap Cannon di Mega Raichu Y contata a meta). Ora `onField` stima sempre come se fossero in campo.
   50,4% su 2000 Fast-Sim (+-2,2): numeri giusti, stessa forza, piu Trick Room (turni-Pokemon 789 / 509).
2. **Una sola spread per specie.** Garchomp si gioca fisico e Mega Garchomp speciale, ma `data/sets.json` teneva solo la seconda: i
   Garchomp fisici avevano 0 SP in Attacco. Ora ci sono le varianti `ph` / `sc` e si sceglie dalle mosse (`spreadFor` in `index.html`,
   stessa regola in `simulate.ps1` e `bench/lib.cjs`). Riguardava 41 set su 3036, 28 di Garchomp.

**Regole nel pianificatore** (`gamePlans`, `planLeads`): una risposta fa KO subito, o combatte un avversario che intanto non minaccia nessuno
dei quattro; due Pokemon insieme possono togliere un ostacolo; guerra di meteo (chi cambia il mio meteo va tolto per primo, il mio
setter entra tardi, salvo chi lo rimette megaevolvendo e salvo Aurora Veil); seconda Megapietra penalizzata; Follow Me copre chi teme
una mossa; Intimidate avversario; Tailwind avversario; l'unico che toglie un ostacolo non parte in lead; tiri di danno prudenti.

| Misura | Risultato |
|---|---|
| IA veloce, contro la versione senza regole | 49,9% su 2000 (+-2,2) |
| IA che prevede, contro la fase 1 | 54,1% su 560 (+-4,2) |
| In comune con i piani del giocatore (`plans.cjs --check 1`) | 17 Pokemon su 20 e 3 lead su 5; senza regole 16 e 3 |

Cinque matchup sono pochi per dire che i piani sono migliori: le regole si tengono perche le ha date un giocatore e non costano forza.

### Seguire il piano in partita (fase 4, 23/12/2026)
Quattro cambi a Deep-Sim, uno alla volta:
1. **Sostituti dopo un KO.** `Battle.choose` esegue da solo il turno quando l'ultimo lato ha scelto, quindi `commit` diceva «falso»: `settle` non
   partiva (166 celle su 394 valutate col posto vuoto) e `searchSwitches` dava -9 a ogni opzione, cioè **il sostituto era scelto a caso**. Ora
   entrano e si valutano. Una cella che il motore non riesce a giocare vale quanto la posizione di adesso, non più 0.
   Dopo un cambio a metà turno (Parting Shot, U-turn) la copia toglie dalla coda la mossa già scelta dall'avversario: l'IA non deve conoscerla.
2. **Mosse che falliscono**: `statusFails` (Prankster contro i tipi Buio, Good as Gold, Magic Bounce) e `priorityBlocked` (Psychic Terrain,
   Armor Tail, Dazzling, Queenly Majesty, anche per Fake Out).
3. **Candidati tattici** (`TACTICS`, fino a 4 oltre `width`): Taunt, Encore, Fake Out, Follow Me, Wide / Quick Guard e Disable quando il loro punteggio
   dice che è il momento (24 o più), col compagno che agisce o che si protegge; doppio Protect se il Tailwind o la Trick Room avversari finiscono nel turno.
4. **Il piano nella valutazione** (`planWeights`, `ROLE`): a ogni turno si rifanno i duelli coi Pokémon vivi e i PS di adesso. Chi chiude, chi è
   l'unico a togliere un ostacolo e gli ostacoli stessi pesano di più in `evaluate` (media 1 tra i vivi). Se chi chiude cade o l'avversario mostra la
   Mega, il piano cambia da solo. Chi chiudeva nel piano del preview ha un vantaggio, ma solo nella tabella del lato che lo ha scelto.

| Misura | Risultato |
|---|---|
| Posizioni di prova, Deep-Sim (17, 20 prove) | 58% prima, **74%** dopo |
| Sostituti corretti, contro la versione di prima | 48,4% su 560 (+-4,2) |
| Sostituti con la ricerca contro quelli coi punteggi veloci | 53,6% su 560 (+-4,2) |
| Mosse che falliscono e candidati tattici, da soli | 51,3% su 560 (+-4,2) |
| Piano nella valutazione, da solo | 48,4% su 560 (+-4,2) |
| Tutto insieme, Fast-Sim | 50,8% su 2000 (+-2,2) |
| Tutto insieme, Deep-Sim | **53,4%** su 1120 (+-3,0), 25.343 controlli di stato senza differenze, 0 scelte rifiutate |

Il codice è stato rivisto da un secondo agente: ha trovato la mossa avversaria visibile dopo un pivot e quattro posizioni di prova sbagliate, tutto corretto.
**Le misure da 560 partite qui sopra precedono quelle correzioni** (nelle prime due il difetto c'era solo nella versione con la ricerca corretta: caso raro, 1 sostituto su 25).

**Resta fuori**: la ricerca guarda un turno solo, quindi preparare (Taunt più Protect, Protect con entrambi sull'ultimo turno di Trick Room, Encore) vale ancora
troppo poco: `v1-nega-trick-room` e `v2-ultimo-turno-tr` sono a 0%.

### I back dell'avversario (fase 2, 23/12/2026)
Dopo il preview l'IA conosce i 6 set, chi è entrato in campo e quanti ne restano: **non** chi c'è in panchina, né chi l'avversario ha deciso di
megaevolvere. Se lo immagina (`foeBacks`, `HIDE`):
- **regola sulle Mega**: un team porta quasi sempre una Megapietra, raramente nessuna o due;
- **piano riconosciuto**: un Pokémon è più probabile se lo usano i piani dell'avversario contro il mio team (`gamePlans` dal suo lato, coi soli 6 contro
  6 pubblici). Mega, Tailwind e Trick Room visti in partita alzano i piani coerenti. Nessun back è mai dato per impossibile.

**Ricerca** (`scenarios`, `hiddenTable`, `solveHidden`): i 3 back più probabili (il terzo fa sì che ogni Pokémon possibile compaia in almeno uno).
La mia strategia è una sola per tutti gli scenari, la sua è una per scenario perché lui sa chi ha. Una cella in cui nessun ignoto entra si gioca una
volta e si valuta in ogni scenario. I sostituti dopo un KO si valutano come media sugli scenari. Fast-Sim usa lo scenario più probabile (`withBack`).
`hide: 0` torna a vedere tutto, `hide: 'uniform'` dà a tutti i back lo stesso peso (solo per le misure).

**Quanto indovina**, su replay pubblici di giocatori veri (`bench/replays.cjs`, 315 preview di 116 coppie di team, pesi stimati e provati su partite diverse):

| Dopo aver visto il lead | Primo tentativo | Primi tre | Punteggio (più basso è meglio) |
|---|---|---|---|
| A caso | 17% | 50% | 1,684 |
| Solo i piani | 28% | 62-64% | 1,632 |
| Solo la regola sulle Mega | 30% | 73% | 1,556 |
| Regola e piani (in uso) | 33% | 74% | 1,538 |

Il merito è quasi tutto della regola sulle Mega; il contributo dei piani è piccolo e non dimostrato (+0,020, intervallo da -0,006 a 0,041).
Contro l'IA stessa la previsione sembra perfetta (34 su 36), ma è circolare: stesso pianificatore dai due lati. **Va misurata solo sui giocatori.**

| Misura | Risultato |
|---|---|
| Deep-Sim contro la versione che vede i back | 52,3% su 560 (+-4,2): pari |
| Fast-Sim contro la versione che vede i back | 50,0% su 2000 (+-2,2): pari |
| Back riconosciuti contro back tutti uguali, Deep-Sim | 49,6% su 560 (+-4,2): **nessun guadagno di forza misurato** |
| Fughe: back veri e Mega segreta scambiati, la scelta cambia? | Deep-Sim 0 su 198; Fast-Sim 0 su 298, sui team col meteo (211 mosse, 87 sostituti) |
| Tempo di Deep-Sim | da 2,1 a 4,9 secondi per partita su un processo |

La misura di Deep-Sim è di poco precedente all'ultima correzione (sostituti di Fast-Sim, usati da Deep-Sim solo quando la scelta è una sola).
**Limiti**: chi pensa assume che l'avversario conosca i miei back (prudente). Illusion non è gestita: Zoroark-Hisui, 1 team su 506, viene riconosciuto.
Le posizioni di prova non misurano questa fase: non hanno back da indovinare.

### L'IA e i giocatori veri (dal 23/12/2026)
`replays.cjs` fa scegliere all'IA i 4 e il lead dalle stesse due team list di un replay e conta quanti coincidono. È un controllo contro le abitudini
che nessun giocatore ha, non un traguardo: i giocatori sono di ogni livello e le team list non hanno gli SP.

| 328 preview, 284 con tutti e 4 visti | 4 in comune (a caso 2,67) | Stessi 4 (7%) | Stesso lead (7%) |
|---|---|---|---|
| IA di partenza | 2,70 | 10% | 13% |
| Fase 1 (lead provati) | 2,71 | 9% | 13% |
| Con i piani (in uso) | **2,89** | **18%** | 13% |

Il pianificatore avvicina i 4 a quelli dei giocatori; **sul lead nessun progresso**. I giocatori portano due Megapietre nel 18% dei casi, i nostri piani nel 4%.

### Quattro scelti, due Megapietre, cambi (23/12/2026, indicazioni dell'utente)
- **I 4 scelti in «Scelta lead» sono noti all'altra IA** fino al 27/12/2026, da qualunque lato: sceglie i suoi 4 e il lead contro
  quei 4 e in battaglia non deve indovinare nulla. Chi megaevolverà resta segreto. I 4 scelti dall'IA e quelli presi dai replay vinti restano nascosti;
  i 4 migliori dell'ultima simulazione sono solo un'informazione nella pagina e non arrivano all'IA.
  **Tolto il 27/12/2026 su richiesta dell'utente** (un avversario vero non sa chi porti): ora i 4 fissati restano nascosti come quelli dell'IA, da
  entrambi i lati, e «Piano partita» conta i 6 avversari. I matchup salvati con 4 fissati prima dell'IA 7 invitano a «Risimula» (`aiOld` in `index.html`).
  Avere i propri 4 noti costava: 41% di vittorie contro 55% con gli stessi 4 nascosti (Fast-Sim, 40 matchup da 20 partite, -14 punti +-9).
- **Due Megapietre «quasi mai», con meno peso**: `PLAN.stone` da 0,8 a 0,4. I piani migliori con due passano dal 3% all'11% (5 e 21 su 185; i giocatori
  18%). Forza pari: Fast-Sim 49,3% su 2000 (+-2,2).
- **Cambi**: Deep-Sim provava il cambio del Pokémon di sinistra molto più spesso di quello di destra (383 e 136 decisioni su 439 nei turni 1-3), solo per
  la posizione. Ora comincia da chi è messo peggio (`switchNeed`) e prova anche l'altro se in panchina c'è di meglio: 299 e 311. Sneasler a destra
  contro Salamence esce 7 volte su 22, prima mai. Forza pari: Deep-Sim 52,9% su 560 (+-4,2). Cambi 784 contro 615; quelli annullati entro due turni
  restano il 21% (16 su 77, prima 9 su 43). Partita circa un quinto più lenta.
- Verifiche: posizioni 74% come prima; nessuna fuga (66 decisioni Deep-Sim, 298 Fast-Sim); 0 scelte rifiutate; stesso seed, stesso risultato.
- Replay dopo questi cambi: 4 in comune 2,85, stessi 4 14%, stesso lead 12%; back 34% e 74%. Lo «stessi 4» era 18%: la differenza è di pochi casi
  e può essere rumore, ma va ricontrollata al prossimo cambio.

### Guardare prima di attaccare e Helping Hand (23/12/2026)
Dal ragionamento dell'utente su Sneasler contro Salamence (`docs/piani-del-giocatore.md`). Tre difetti corretti:
- **Protect sempre tra le scelte provate**, nei due posti e oltre `width` (non subito dopo un altro Protect). Deep-Sim prevedeva il Protect di Heatran
  al 97%, ma tutte le sue scelte contenevano lo stesso attacco su di lui.
- **Mosse di supporto sprecate** (`wasted`): Helping Hand se il compagno non attacca, Follow Me per un compagno già dietro Protect.
- **Helping Hand che dà il KO** (`helped`): vale quanto due attacchi che insieme fanno KO; molto meno se il bersaglio può ancora proteggersi.

| Misura contro la versione precedente | Risultato |
|---|---|
| Fast-Sim | 50,2% su 2000 (+-2,2): pari |
| Deep-Sim | 50,4% su 560 (+-4,2): pari |
| Tempo di Deep-Sim | da 4,6 a 5,5 secondi per partita su un processo |
| Fughe | nessuna: 91 decisioni Deep-Sim, 296 Fast-Sim |
| Posizioni storiche (17) | come prima, Deep-Sim 73-74% |

Posizioni nuove, Deep-Sim: Protect + Psychic con Heatran 0% -> 55%, con Rillaboom 0% -> 35%, Close Combat + Helping Hand su Heatran 0% -> 50%,
chiudere Salamence 75%, colpire Raichu 100%. Hanno guidato i cambi: mostrano che l'IA fa quella giocata, non che vinca di più.
La posizione del turno 1 giocata fino in fondo (160 partite per mossa, versione di prima): con Deep-Sim Protect + Psychic 25 vittorie, attacco subito 11;
con Fast-Sim il contrario. È un indizio, non una prova.
**Limiti**: Fast-Sim non fa la giocata di attesa, perché guarda solo il turno presente. Le letture a più livelli restano fuori per decisione dell'utente.

### Confronto con l'IA di partenza, velocità, due turni (24/12/2026)
**Tutto il lavoro sul piano partita insieme**, contro l'IA di prima del 22/12/2026 (che vedeva i back avversari): Deep-Sim **61,1%** su 1120 (+-3,0),
Fast-Sim **56,3%** su 2000 (+-2,2). Due supporti in lead 1 contro 43, miglior attaccante vivo alla fine 409 contro 229. Sono partite tra due IA.

**Tempo di Deep-Sim: da 5,3 a 2,4 secondi per partita su un processo.** Metà del tempo andava nella ricerca, a ogni evento, di quali abilità, strumenti e stati reagiscono:
- `fasterEvents` (fondo di `ai.js`) sostituisce dall'esterno `findEventHandlers` e `findPokemonEventHandlers` di Showdown: i nomi degli eventi si
  costruiscono una volta, e un nome che nessun dato contiene non si cerca. Il file del motore non cambia. Il supervisore ha confrontato 2,69 milioni di
  chiamate col motore originale: 0 differenze. Se si aggiorna Showdown, rifare questa prova;
- `restore` tocca un oggetto solo se è cambiato; `quickSwitches` usa la memoria delle stime.

Stesse partite mossa per mossa della versione lenta: 24 Deep-Sim e 60 Fast-Sim su matchup diversi.

**Due errori di calcolo corretti** (forza pari: il primo 50,3% su 2240 Deep-Sim, +-2,1; il secondo 49,8% su 560, +-4,2, e 50,0% su 2000 Fast-Sim): nella corsa di `evaluate` Dragon Energy, Eruption e Water Spout calano con i PS; la
memoria delle stime distingue i KO del lato (Last Respects era sbagliata in 43 stime su 105.886, fino all'87% dei PS) e i PS bassi (Blaze, Torrent).

**Provato e scartato**
- *Piano su due turni*: seconda tabella risolta per le giocate finaliste. Encore 0%, Taunt su Trick Room 0%, doppio Protect 20%, Sneasler Protect 40% invece di 55%
  (10 prove ciascuna), a un costo di tempo molto più alto.
- *Chi risponde a chi* tra i vivi, panchina compresa, in `evaluate`: peso stimato su 598 partite, guadagno di previsione minimo; 50,3% su 2240 e 50,0% su 2000.

**Arbitro**: quando l'IA non fa la giocata «giusta», si forza ognuna delle due e Deep-Sim gioca fino in fondo da entrambi i lati (300 partite l'una).
Encore su Garchomp 68% contro 43%: sbaglia l'IA. Doppio Protect a fine Trick Room 11% contro 2%: sbaglia l'IA. Protect + Taunt su Farigiraf 11%
contro 34%: aveva ragione l'IA, e l'utente ha cambiato la risposta (la posizione passa da 0% a 90% per questo, non per un miglioramento).
**Limite**: Encore resta a 0%. La differenza si vede dopo 5-6 turni di Protect e scambi, la valutazione ne vede due.

### Il piano nella pagina (24/12/2026)
`VGCAI.matchPlan` traduce `gamePlans` in dati per il riquadro «Piano partita»: piano A, piano B (un altro finisher) e compiti di ognuno dei 4.
Il worker lo chiede a fine simulazione (`plansOf`, campo `plan` del risultato: [mio, suo]) per i 4 portati più spesso, col finisher per cui
l'IA ha giocato più volte quei 4 (`finisher` di `playOne`; con lead e back fissati, il piano col punteggio migliore). Sempre contro i 6 avversari.
Costa pochi millesimi, non gioca partite e non cambia quelle giocate (60 Fast-Sim identiche a prima). È una stima: la pagina lo dice.
`a.fin` dice come vince chi chiude (mosse contro chi batte, chi supera solo grazie al piano, a chi serve il meteo, Intimidate, Fake Out che fallisce): `planSteps` di `index.html`
ne scrive Inizio, Ostacoli, Chiusura e, per l'avversario, Come fermarlo. Le frasi si cambiano li; i dati in `matchPlan`.
Il piano B si calcola con gli altri tre, senza chi è caduto. **Limite chiuso il 25/12/2026** (trovato dal supervisore): Rage Powder contava come copertura anche
contro Erba, Overcoat e Safety Goggles, che la ignorano (82 coperture su 329). Ora lo decide `drawnBy`.

### Le partite delle flowchart (24/12/2026)
Richiesta dell'utente: una partita vera col piano principale di chi vince, coi lead scritti nella scheda, e qualche piano alternativo. `showGames` e `pickGame` in `worker.js`, uguali per i due lati:
- **piano principale**: tra le partite vinte da quel lato, quelle coi due lead più frequenti (poi con gli stessi 4). Se non ce ne sono, fino a 6 partite in più con quei 4, solo con Deep-Sim, senza dirli all'altra IA e fuori dalle percentuali. Se non basta, la più vicina, e la pagina lo dice;
- **altri piani**: gli altri due lead con cui quel lato vince di più, col piano calcolato per quei 4;
- **quale partita del gruppo**: quella in cui il piano di chi vince riesce meglio. I **Pokémon chiave** di chi perde sono chi doveva chiudere e fino a due dei suoi 4 che il finisher di chi vince non batte; conta quanto presto cadono, se il finisher resta vivo, il controllo della velocità, la durata tipica;
- `flow` segna i KO senza mossa (meteo, contraccolpo, Life Orb) e prende da `-anim` il bersaglio di Solar Beam col sole.
Da 25 a 50 KB per matchup. Le partite del campione non cambiano. `strat` e `keys` si calcolano e si salvano ancora, ma la pagina non li mostra più.

**La Mega usata davvero (24/12/2026)**: `flow` segna la specie Mega in `fx`, il worker conta chi megaevolve per ogni scelta di 4 (`mega` in `myPicks`/`oppPicks`) e
`matchPlan` riceve quella più frequente: con due Megapietre tra i 4 il piano mostrato fa megaevolvere quella (`gamePlans(…, only)`). Prima, coi 4 fissati e Fast-Sim, il piano
indicava un'altra Mega in circa 45 casi su 77; ora in 0 su 29. Le partite non cambiano (30 su 30 identiche, log compreso).

### Setup, stili di gioco, redirection, seconda Megapietra (25/12/2026)
Partenza: segnalazione dell'utente, Mega Floette non usava quasi mai Calm Mind. Causa: la mossa di rado era tra i candidati e la valutazione vedeva solo due turni.

**Setup** (`SETUP`, `setupWorth`, `boostWorth`, `setupCover`): un boost vale ciò che cambia contro tutti gli avversari vivi (danni fatti, danni presi, chi supera), finché chi lo ha
resta in campo. Le mosse di setup si aggiungono ai candidati (con l'azione migliore del compagno, con Fake Out e con Follow Me / Rage Powder) **senza togliere posto agli altri**:
quando lo toglievano, `follow-me-per-il-setup` scendeva dal 70% al 10%.

**Stile dei 4 portati** (`STYLE`, campo `style` di `gamePlans`; deciso dall'utente): dipende dal matchup e dai 4, non dal team.
| Stile | Quando | In partita (solo Deep-Sim) |
|---|---|---|
| `setup` | chi chiude vince dopo un uso della sua mossa di setup; il costo del turno scende se tra i 4 c'è chi lo copre (Fake Out, redirection, cure, Intimidate, schermi) | i boost di chi chiude valgono 1,5 volte, e chi chiude si preserva |
| `offence` | Tailwind o Trick Room miei e almeno due attaccanti forti oltre a chi li mette | i turni di velocità valgono 1,4 volte; chi chiude **non** si preserva (altrimenti si sprecava l'ultimo turno di Tailwind) |
| `balance` | il resto | come prima |

Se il setupper cade, o in offence resta un solo Pokémon, si torna a balance. Coi 4 fissati lo stile si ricava dai 4 (`planOf`). Fast-Sim usa lo stile solo per scegliere 4 e lead.
Sui top team (150 matchup): balance 85, offence 40, setup 25.

**Redirection** (`drawnBy`): Rage Powder non copre più da tipi Erba, Overcoat e Safety Goggles; Stalwart, Propeller Tail e Snipe Shot ignorano tutto; Lightning Rod e Storm Drain
contano come copertura per le mosse del loro tipo. Nel formato le mosse sono Follow Me e Rage Powder (Spotlight non c'è). Resta fuori Ally Switch (1 set nei top team).

**La seconda Megapietra** (`STONE`): costa poco se la forma base ha Intimidate o porta il meteo, altrimenti secondo quanto regge i duelli contro quegli avversari. Prove: stesso team con X in forma
base accanto a un'altra Mega, contro lo stesso team senza X (Fast-Sim, 200 partite per caso, margine circa +-11), e 164 replay pubblici.
| Specie | X base meno senza X | Replay: megaevoluta quando entra |
|---|---|---|
| Raichu Y | -17,5 | 21 su 24 (X e Y) |
| Froslass | -17,0 | 24 su 26 |
| Scovillain / Gardevoir | -18,0 / -16,5 | - / 4 su 4 |
| Golisopod / Gengar | -15,0 / -12,5 | 14 su 16 / 3 su 4 |
| Camerupt | -8,5 | - |
| Metagross / Delphox | -1,5 / -3,5 | 14 su 17 / 11 su 15 |
| Floette / Charizard | +3,0 / +4,0 | 10 su 10 / 48 su 55 |
| Staraptor / Salamence / Tyranitar | -5,0 / 0,0 / -4,5 | 24 su 30 / 54 su 66 / 12 su 20 |
| Garchomp Z / Heatran / Glimmora | +2,5 / -2,5 / -3,5 | 4 su 4 / 4 su 5 / - |

Latias (-22,5) viene da soli 5 team. Per Floette la prova non mostra un danno: il «sempre Mega» poggia sui replay e sul giudizio dell'utente.
**Giudizio dell'utente (25/12/2026)**: Metagross e Delphox senza Mega sono praticamente inutili; Latias con la pietra megaevolve quasi sempre, salvo casi molto limitati; Heatran, Glimmora,
Venusaur, Swampert e Raichu X possono restare in forma base se ha senso nel matchup. Vale più delle prove Fast-Sim qui sopra. Controllo sulle scelte (392 preview di team con 2+ pietre, 3 estrazioni):
Delphox restava senza Mega 8 volte su 35 perché `chooseTeam` decideva la Mega coi soli duelli, ignorando il piano già scelto da `trialLead`. **Ora la Mega è quella del piano** (campo `mega` di
`trialLead`): Delphox 0 su 35, Metagross 3 su 41, Latias 3 su 13 (un solo matchup, come Tailwind accanto a Mega Raichu), Swampert 8 su 24, Venusaur 3 su 21, Heatran e Glimmora 0.
In 400 partite Deep-Sim, tra quelli entrati megaevolvono: Metagross 36 su 38, Delphox 12 su 14, Latias 7 su 8, Heatran 15 su 18, Glimmora 13 su 15, Venusaur 7 su 10, Swampert 7 su 11, Raichu X 6 su 6.
Provato e scartato: un prezzo che conta anche quanto si perde senza la Mega (Metagross e Delphox perdono molto, Heatran e Swampert poco): non cambiava nessuna scelta.

**Floette base accanto a Mega Raichu**: restava nel 5% delle scelte col team dell'utente. Nei 10 matchup in cui il piano la mette tra i primi quattro non rende meno: 47,2% di vittorie contro 34,7% con Mega
Floette (Fast-Sim, 600 partite per variante, +-4,0) e 46,9% contro 41,9% (Deep-Sim, 160, +-7,7). Nei 5 in cui esiste anche un piano con Mega Raichu senza Floette: 44% contro 34% e 40% contro 30%.
Lì la forma base toglie molto a Mega Salamence (circa il 92%). **Vietata comunque per decisione dell'utente (25/12/2026)**: `MUST_MEGA` in `ai.js`, solo Floette con la sua pietra, in `gamePlans` e
`chooseTeam`. Se è tra i 4 megaevolve lei; unica eccezione, un replay vinto dal giocatore che chiede un'altra Mega. Scelte in forma base: 0 su 67 (top team) e 0 su 106 (team dell'utente).

Lightning Rod non fa più da scusa. Col team dell'utente, Floette senza Mega accanto a Raichu passa dall'11% al 5% delle scelte (240 preview).

| Misura | Risultato |
|---|---|
| Setup, stili e redirection contro l'IA di prima, Deep-Sim | 51,3% su 1120 (+-3,0): pari |
| Le stesse, Fast-Sim | 49,7% su 2000 (+-2,2): pari |
| Seconda Megapietra, Deep-Sim / Fast-Sim | 50,4% su 560 (+-4,2) / 50,9% su 2000 (+-2,2): pari |
| La Mega decisa dal piano, Deep-Sim / Fast-Sim | 49,8% su 560 (+-4,2) / 50,0% su 2000 (+-2,2): pari; 856 controlli senza differenze, due giri identici |
| Floette sempre Mega, Deep-Sim / Fast-Sim | 50,0% su 560 (+-4,2) / 50,0% su 2000 (+-2,2): pari; 856 controlli senza differenze, due giri identici; posizioni 72% |
| Mosse di setup, 1120 partite Deep-Sim | Calm Mind 48 contro 5, Nasty Plot 41 / 11, Swords Dance 36 / 5, Dragon Dance 9 / 1 |
| Team dell'utente contro 60 top team (240 partite) | Calm Mind di Floette 79 turni su 749 (prima 10 su 754); vittorie 53,3% contro 52,1%: pari |
| Posizioni di prova (24), Deep-Sim | 72% (prima 69%) |
| Stato della partita | 875 + 1277 controlli senza differenze, stesso seed stesso risultato |

**Limiti**: gioca più da setupper, ma non vince di più in modo misurabile. `setup-dietro-fake-out` è al 35%; `fake-out-sul-setter` è sceso dal 100% al 70% (Nasty Plot al posto dell'attacco: sbagliato). Fast-Sim resta a 0% nelle due posizioni di setup.
Una scelta rara può ancora essere rifiutata (mossa disabilitata in modo nascosto, 3 su 2000 partite nella versione vecchia).

### Pokémon di supporto: Parting Shot, Encore, scelta dei 4 (26/12/2026)
Principi e buchi di partenza in `docs/supporti-dal-video.md`. Tre cambi, uno alla volta, ognuno misurato contro il precedente.

1. **Parting Shot** (`partingValue`, `partedBoosts`): prima valeva sempre 15. Ora vale il danno che toglie al miglior colpo del bersaglio su chi resta in campo (il compagno e
   chi entra), per due turni se muovo prima di lui e uno se ha già colpito, più il valore del cambio (`pivotValue`, come U-turn). Se chi la usa cade prima di muovere vale meno.
   Effetti verificati sul motore, mod Champions: Defiant e Competitive scattano a tutti e due i cali (+3 netto); Clear Body, White Smoke, Soundproof, Good as Gold, Buio contro
   Prankster e priorità bloccata la fermano, e chi la usa **non esce**; con Mirror Armor e White Herb il calo non resta ma si esce; Hyper Cutter tiene l'Attacco; Contrary ci guadagna;
   passa Substitute; Covert Cloak e Inner Focus non la fermano (per questo non si usa `INTIM_PROOF`). Un avversario che può megaevolvere conta soprattutto come Mega.
2. **Encore** (`encoreValue`): su un attacco valeva 5. Ora vale quanto danno in meno può fare il bersaglio con quella mossa sola, per due turni; Fake Out conta zero, perché dopo il primo
   turno fallisce. Solo se muovo prima; niente su chi è già bloccato, Mental Herb o Aroma Veil. Prima stesura scartata: sommava i colpi sui miei due anche per le mosse a bersaglio
   singolo, e in 126 usi su 172 bloccava una mossa ancora forte.
3. **Scelta dei 4** (`jobsValue`, `JOBS`): contano anche Parting Shot, Encore, Snarl, Wide Guard, Reflect / Light Screen, sonno, Icy Wind / Electroweb, ognuno per la quota dei sei avversari su cui
   funziona, con un tetto di 0,7 per Pokémon. Grimmsnarl passa in media da 0 a 0,51. Il lead **non** li conta: due supporti davanti sono quasi sempre un errore.

| Misura | Deep-Sim | Fast-Sim, 2000 partite (+-2,2) |
|---|---|---|
| Parting Shot, team con la mossa | 48,7% su 1120 (+-3,0; due prove, 48,4% e 48,9%) | 50,5% |
| Encore, team con la mossa | 50,7% su 560 (+-4,2) | 50,5% |
| Scelta dei 4, team con quelle mosse | 49,5% su 560 (+-4,2) | 51,0% (con la prima stesura di Encore) |
| Tutto insieme | 51,5% su 1120 (+-3,0) | 51,3%, tutti i team |
| Tutto insieme, sulla versione coi lead pesati | 48,8% su 560 (+-4,2) | 50,1%, tutti i team |

Forza pari: tutto insieme in Deep-Sim 50,6% su 1680 (+-2,4). Parting Shot da sola resta un po' sotto la metà, dentro il margine: nessun guadagno dimostrato.

| Comportamento (nuova / vecchia) | Partite | Numeri |
|---|---|---|
| Parting Shot su chi fa poco danno; su Defiant e simili | Fast-Sim, 2000 | 18 / 56; 0 / 4 |
| Parting Shot con cui si esce davvero | Deep-Sim, 1120, tutto insieme | 22 / 7 |
| Encore su un attacco debole | Deep-Sim, 1120, tutto insieme | 14 / 2 |
| Reflect e Light Screen; Electroweb | Deep-Sim, 1120, tutto insieme | 48 / 15; 107 / 81 |
| Due supporti in lead, quando i 4 ne hanno due | Deep-Sim, 1120, tutto insieme | 10 su 209 / 8 su 161 |
| Miglior attaccante vivo alla fine | Deep-Sim, 1120, tutto insieme | 321 / 276 |

Verifiche: 2667 controlli di stato senza differenze, stesso seed stesso risultato con le due IA, 0 partite interrotte, posizioni di prova invariate (54% e 72%). Scelte rifiutate: 0 nelle misure finali;
nelle prove di Encore qualcuna in tutte e due le versioni, per Imprison avversaria (3 set), che disabilita le mosse di nascosto: esisteva già. Replay (328 preview): 4 in comune 2,87 come prima, stesso lead 10% contro 11%.

**Limiti**: `encore-su-protect` resta a 0%: il vantaggio si vede dopo 5-6 turni e la valutazione ne vede due. Encore su un attacco debole è rara, perché di solito l'ultima mossa usata è quella forte. I pesi di
`JOBS` sono scelti a ragionamento, non tarati. Metriche nuove in `metrics.cjs`: `ps:`, `enc:`, `opp:psBench`, `opp:psNoBench`, `opp:encore`.

### Banco di prova strategico (dal 22/12/2026)
In `bench/`, solo Node e sviluppo:
- `positions.cjs`: 17 posizioni con risposta nota (3 dal video di Xephyr), premesse controllate sul motore. Dice quanto spesso l'IA da la
  risposta giusta. Le risposte sono giudizi di gioco: **vanno riviste dall'utente**;
  Le stesse posizioni in italiano, da leggere e correggere: `--cards docs/posizioni-di-prova.md`;
- `plans.cjs`: i piani partita in italiano;
- `replays.cjs`: confronto coi giocatori veri. `--get N` scarica con calma i replay pubblici in `tools/.cache/replays` (mai pubblicati);
- `leads.cjs`: `preview` (lead scelti, quota di doppi supporti) e `table` (resa di ogni coppia forzata);
- `metrics.cjs`: `lead:`, `plan:` (turni di Tailwind e Trick Room usati per attaccare), `best:` (miglior attaccante vivo alla fine);
- `lib.cjs`: motore, top team, thread. `ab.cjs` ora gioca tutte le partite di una coppia di team nello stesso thread.

Riferimento, 20 prove per posizione (23/12/2026, dopo la fase 4):
```
posizione                             Fast-Sim  Deep-Sim
v1-nega-trick-room                         0%       0%  
v2-ultimo-turno-tr                        80%       0%  
v3-togli-la-rimonta                       70%      35%  
fine-tailwind-avversario                   5%      90%  
usa-il-tuo-tailwind                      100%      90%  
doppio-ko                                100%     100%  
fake-out-sul-setter                       85%     100%  
niente-fake-out-nel-terreno              100%     100%  
niente-sucker-punch-con-armor-tail       100%     100%  
follow-me-per-il-setup                     0%      70%  
non-rimettere-tailwind                   100%     100%  
tailwind-per-ribaltare                     5%      95%  
encore-su-protect                          0%       5%  
niente-prankster-sul-buio                100%     100%  
salva-chi-chiude                          80%      80%  
trick-room-se-lenti                       35%      85%  
non-chiudere-la-mia-tr                   100%     100%  
media                                     62%      74%   (17 posizioni, 20 prove ciascuna)
```


## «Ottimizza»: quale cambio di Pokémon aiuta (24/12/2026)
Linguetta «Ottimizzazione»: da 1 a 5 team scelti tra i matchup salvati e gli ultimi risultati di «Top 20» e «Tutti i team del meta» (`localStorage` `vgc-meta-sim`: solo chiave del team, % e partite, gli ultimi 5 team), uno o due cambi (team da 6), un'aggiunta (5 Pokémon) o una coppia (4 Pokémon). Codice in `advisor.js` (globale `VGCAdvisor`),
che non cambia `ai.js` né `runner.js`: le letture (`handle`) girano nel worker col messaggio `{type:'adv', key, job}`, il percorso (`search`) nella pagina o in Node.

| Fase | Cosa fa | Partite |
|---|---|---|
| 1 | `gamePlans` dei due lati contro ogni avversario: i problemi del team | - |
| 2 | dove si perde, e se il Pokémon del piano cade presto | 200 Fast-Sim |
| 3 | chi può uscire: il team senza ciascuno dei suoi; poi fino a 60 cambi dai set dei top team (44 e fino a 16 coppie, se ci sono due posti liberi o sbloccati), mostrati subito come **stime** | 60 Fast-Sim per ogni Pokémon non bloccato |
| 4 | selezione: fino a 60 × 14, 20 × 30, 8 × 60, 4 × 60 | fino a circa 2.160 Fast-Sim |
| 5 | team attuale e 3 finalisti di specie diverse, seed mai usati prima | 4 × 250 (400, 800) Deep-Sim |

**Le partite si dividono tra gli avversari**: 250 per versione sono 125 contro ciascuno con 2 team, 84 con 3, 50 con 5. Il totale quindi non cambia (a parte l'arrotondamento) e la durata nemmeno: con più
team si allarga il margine di ogni matchup. La pagina lo scrive nel menu «Partite di verifica».

- **Problemi**: `closer` (il loro Pokémon del piano che nessuno dei miei, o uno solo, batte da solo), `open` (un avversario che il mio piano non toglie), `cond`
  (Tailwind, Trick Room o meteo che non so fermare), `fall` (dalle partite). `weak` (piano più debole) si legge ma non conta.
- **Coppie** (`more`: il secondo cambio, 25/12/2026): `cores` prende dai top team le coppie di specie che il giocatore non ha, viste insieme in almeno 5 team e con lift log2 ≥ 0,7
  (Archaludon + Pelipper, Camerupt + Farigiraf), con i set visti negli stessi team. Le prime per lift e scontri diretti passano dalla lettura dei piani al posto delle coppie di posti sbloccati. Se ne provano fino a 16 in partita perché le stime sbagliano: la migliore di una ricerca vera era fuori dalle prime 6.
- **Core con uno solo dei miei** (`coreWith`): si mostra soltanto («insieme in N top team»), non sceglie e non dà punti dal 26/12/2026.
- **Piano nuovo** (`alt`, `gain`, `road`): `readTeam` tiene il miglior piano che poggia sui nuovi (chi chiude, chi mette Tailwind, Trick Room o meteo). `road` = condizioni usate da quel piano che prima nessuno dei
  miei poteva dare. Non serve che sia migliore del piano di oggi: è un'altra strada, e ha posti riservati nella selezione.
- **Chi passa la selezione** (`goOn`): a turno la media migliore, il `reach` migliore (i guadagni contano interi, le perdite a metà, così passa anche chi risolve un matchup solo) e il tipo che manca (singolo o
  coppia). Prima contava solo la media sugli avversari e i finalisti erano 2.
- **Filtro del piano avversario**: un cambio si scarta solo se il loro piano migliora contro più di metà degli avversari (prima bastava la media).
- **Tipi di cambio** (`way`), con i posti dati a turno: `beat` batte il problema, `cond` toglie la condizione, `guard` protegge chi cade, `mate` sinergia letta dai set (sotto), `solid` regge gli scontri diretti.
- **Un problema è «tolto» solo per merito del nuovo Pokémon**: lo batte da solo o ferma quella condizione (`ans`, `stop`). Se il piano avversario passa semplicemente a un altro
  Pokémon non conta; allo stesso modo è «creato» solo se le risposte a quel Pokémon diminuiscono.
- **Il punteggio serve a scegliere cosa provare, non a prevedere il risultato**: la classifica la fanno solo le partite.
- **Verdetto** (nel codice `ok` / `maybe`; a schermo «Promettente» / «Segnale debole», vedi la prova del guasto) sulla differenza col team attuale: «confermato» se il limite basso dell'intervallo (z = 2,39, tre finalisti) è sopra zero; «promettente» da +3 punti e 1,5 errori
  standard; `part` («Utile in N») se in totale non perde più di 3 punti e contro almeno un avversario guadagna almeno 8 punti e 2 errori standard. Gli altri finalisti si vedono lo stesso, in grigio, come «Non migliora»,
  con le percentuali di ogni matchup. Team da riempire: il confronto è con la «scelta ovvia» (il compagno più comune nei top team).
- **Un matchup resta sullo stesso worker** (`queue`): l'IA prepara ogni coppia una volta per worker, circa un secondo.
- **Si portano 4 Pokémon su 6** (`bars`, `worth`): in un matchup dove il nuovo Pokémon va male vale quanto il quarto dei compagni, non meno, perché resta in panchina. Così chi risolve
  2 matchup su 3 non viene scartato per il terzo.
- **Scheda di ogni cambio**: `duels` (uno contro uno con ogni avversario: mossa migliore e danno medio dei due lati, chi è più veloce) e `role` (per ogni matchup: quante volte è portato,
  i 4 usati, `VGCAI.matchPlan` di quei 4). Prima delle partite `role` guarda 8 scelte dei 4 dell'IA; dopo, i 4 portati davvero nelle partite di verifica. Sotto il 20% la pagina scrive
  «Non portarlo». Tra le prime 3 stime non entra chi non sarebbe portato in nessun matchup.
- **Consigli iniziali**: le prime stime (`first`) restano nel risultato finale anche se le partite non le scelgono, con `sel` (partite Fast-Sim giocate in selezione e % di vittorie).
- **Flowchart dei cambi promossi**: con `env.flows` la verifica Deep-Sim tiene le partite turno per turno e il lavoro `show` (`showAdv` in `worker.js`) ne sceglie i piani con
  `showGames`, come per un matchup; le partite in più per il piano principale non contano nelle percentuali. Si fanno solo dove il nuovo Pokémon è portato almeno nel 20%.
- **Com'è costruito il team** (26/12/2026, dai principi del manuale di teambuilding dell'utente; `traits`, `build`, `balance`). Tre letture, senza partite:
  - *Ruoli* da mosse, abilità e strumento. «Mancano» solo quelli che quasi tutti i 323 top team distinti hanno: disturbo 96%, controllo della velocità 91%, riduzione dei danni 89%. Gli altri (terreno 64%,
    setup 63%, pivot 56%, meteo 49%, aiuto ai danni 30%) si mostrano se cambiano, ma non sono mancanze. Il 24% dei top team ne ha almeno uno mancante. Unburden conta solo con uno strumento che si consuma, Swift Swim e simili solo con chi porta il meteo.
  - *Debolezza comune*: almeno 3 deboli e al massimo 1 che resiste (36% dei top team, quasi sempre Terra). Non contano Acqua col sole, Fuoco con la pioggia, Buio, Spettro e Coleottero sui tipi Psico con Psychic Terrain.
  - *Risposte*: per le specie usate in almeno il 10% dei team (`threatsOf`, col set più giocato) quanti dei miei vincono l'uno contro uno (`duels`). 3 a favore, 2 alla pari, 1 o 0 buco.
  - **Nella scelta** entrano ruoli e debolezze: due tipi di cambio in più, `role` e `cover`, e un piccolo peso (0,25 a ruolo, 0,15 a debolezza, anche in negativo). Un modo nuovo di chiudere pesa 0,5 invece di 0,3 se chi mette
    la condizione è già nel team (`shares`). I pesi non sono tarati. I posti in totale non crescono per questo: con i nuovi tipi qualche candidato di prima esce.
  - **I buchi nel meta** (`holes`: specie sopra il 20% d'uso, 8 oggi, con le risposte scese a 1 o 0) si dicono e basta: non toccano punteggio, selezione o verdetto (decisione dell'utente). C'è un test apposta.
    Soglia misurata su 20 top team e 5.520 cambi: al 10% l'avviso uscirebbe nel 62% dei cambi, al 20% nel 37%. Tra il 10 e il 20% il calo (`drops`) si vede solo nel «Bilancio».
  - *Limite*: l'uno contro uno non vede supporti, cambi e coppie; un Pokémon di supporto risulta quasi sempre senza risposte.
- **Sinergia** (26/12/2026; `helps`, `harms`, `bond`, pesi `LINK`). Prima era quanto spesso due specie si vedono insieme: popolarità, non sinergia. Ora si legge da come sono fatti i due set, nei due versi.
  - *Aiuti*: meteo a chi ci vive, terreno a chi ha la mossa giusta, Shadow Tag con Perish Song, Lightning Rod e Storm Drain per chi è debole, Fake Out o redirect per chi fa setup o mette Trick Room e Tailwind, protezione a chi colpisce forte
    e regge poco, velocità (quanti dei più usati il compagno supera grazie a Tailwind, Trick Room, Icy Wind), tipi (resiste a ciò che l'altro soffre), scontri diretti (batte chi batte l'altro, pesato con l'uso).
  - *Intralci*: due meteo o due terreni diversi, meteo che indebolisce le mosse del compagno, Psychic Terrain con la sua priorità, terreno che blocca il suo sonno, mosse che lo colpiscono, abilità che gli attira le mosse, stesse debolezze.
  - *Giudizio*: posto (0-1) tra tutte le alternative legali per quel posto. Entra nel punteggio (`CFG.syn.w`); chi sta sotto la metà non va in partita, a meno che non ci sia altro.
  - *Prova*: tolto un Pokémon da ognuno dei 323 top team distinti, la sinergia preferisce quello vero a uno preso da un altro top team (quindi con la stessa popolarità) nel **74,4%** di 11.628 confronti; il caso è 50%. Pesi stimati su metà dei team e
    provati sull'altra metà: 73,7% e 75,4%. La popolarità arriva al 70,5% senza i team quasi uguali a quello provato. Da soli contano di più terreno usato davvero, debolezze in comune, tipi e scontri diretti; Helping Hand con mosse ad area e
    Terremoto accanto a chi è immune non distinguono dal caso e non ci sono.
  - *Limite*: la prova dice che somiglia a come costruiscono i giocatori forti, non che faccia vincere di più.
- **Ogni motivo dice da dove viene** (26/12/2026, segnalato dall'utente): la scheda scrive la mossa o l'abilità (`roleBy` in `advisor.js`, `condHow` e `roleHow` in `index.html`), e in testa il set proposto. «Resiste a» e «Immune a» solo se è vero per il nuovo; se la debolezza comune finisce perché
  esce chi la aveva, la scheda dice quello. Un meteo si considera tolto solo da un'abilità che ne porta un altro (`denies`): un set raro di Farigiraf con Rain Dance (1 su circa 50) passava per anti-sabbia. Tutti i 522 ruoli dei 547 set hanno un nome.
- **Chi esce** (`CFG.outs`, `CFG.without`, `res.without`; 26/12/2026). Lo decidono le partite: si gioca il team senza ciascun Pokémon e possono uscire i 3 senza i quali va meglio.
  - *Perché*: su 240 cambi in 8 team (60 partite Fast-Sim l'uno) nessuna stima su chi entra prevede il guadagno (sinergia, uso, scontri diretti: correlazione tra -0,05 e 0,12), mentre il risultato del team senza chi esce sì (0,38, 5,8 errori
    standard). Togliendo uno dei 3 meno necessari il cambio rende circa 5 punti sopra la media del team, togliendo uno degli altri 3 circa 4 sotto. I piani sceglievano male: in 5 team su 8 facevano uscire anche uno dei 2 più importanti.
  - *Limite*: chi è necessario lo giudica l'IA. Con quella del commit 770516c togliere Rillaboom rendeva +5,3 punti (media di 6 team, 60 partite Fast-Sim per versione); con lead pesati e supporti (`AI_V` 6) ne costa 4,7, Incineroar 9,2 (2 team, prima 2,5). Se cambia ancora l'IA, rimisurare.
- **Ricerca nuova contro quella dell'ultimo commit** (8 top team mai usati per tarare, 2 avversari l'uno, 3 finalisti, 400 partite Fast-Sim per versione, stessa IA del commit 770516c):

  | | Prima | Ora | Differenza (95%) |
  |---|---|---|---|
  | Guadagno del finalista migliore | +30,9 | +30,8 | -0,1 ± 10,2 |
  | Guadagno medio dei 3 finalisti | +19,3 | +23,1 | +3,9 ± 6,6 |
  | Sinergia media dei finalisti (posto 0-1) | 0,50 | 0,75 | +0,25 ± 0,17 |
  | Finalisti con sinergia sotto la metà | 10 su 24 | 0 su 24 | |

  Con Deep-Sim (250 partite per versione, ricerca nuova, IA coi lead pesati), 4 team: +37,6 / +30,0 / +1,6; +14,0 / +12,0 / +2,0; +24,4 / +16,0 / +13,6; +34,0 / +21,2 / +16,4 punti: 10 finalisti su 12 «Promettente». Regidrago passa spesso la selezione Fast-Sim e su uno dei team
  poi non regge (+1,6): è il motivo per cui la verifica con Deep-Sim non si salta. Ricerca completa nella pagina con l'IA definitiva (2 avversari, 250 partite, 4 worker, PC occupato): 12 minuti, stime dopo 37 secondi.

  Quindi: consigli più adatti al team a parità di vittorie, non cambi che vincono di più. La sinergia è misurata col metro che la ricerca nuova usa per scegliere: che quel metro abbia senso lo dice la prova sui top team qui sopra.
- **Ferma**: finita la verifica il risultato arriva alla pagina con `env.checked`, prima delle flowchart: fermando dopo si perdono solo quelle.
- **Limiti**: contano i set dei top team così come sono (niente mosse, strumenti o spread nuovi); le letture ignorano le mosse che costano il turno dopo (Hyper Beam);
  l'IA può usare i supporti peggio di un giocatore; il risultato vale solo per i team scelti.

**Prove** (`tools/sim/bench/`): `node --test tools/sim/bench/advisor.test.cjs` (regole, con partite finte); `advisor.cjs` per un team vero, `--full` con le partite,
`--null N` e `--bad N` per le due prove del metodo.
- **Con 3 finalisti** (25/12/2026, `--null`, top team 8, 250 partite, 4.000 ricerche estratte, contro 2 e 3 avversari): «confermato» per caso 2,3% e 2,2%, «promettente» 12,8% e 12,7% (con la vecchia
  soglia di 1,3 errori standard era 19%), «utile in» 4,4% e 8,3%; margine ±9,7. Partite Fast-Sim.
- **Una ricerca vera** (25/12/2026, un team dell'utente con 2 posti sbloccati, 2 avversari): il codice di prima diceva che nessun cambio regge; ora Mega Charizard Y + Whimsicott porta il team dal 42% al 70%
  (+28, tra +19 e +37, 250 partite Deep-Sim per versione) e Regidrago esce come «Utile in 1».
  Nella pagina, stesso team contro 3 avversari: 839 s con 3 finalisti (prima 2), Torkoal 60% contro 50% «Promettente», Charizard Y + Venusaur 58% «Segnale debole», Regidrago «Utile in 1» (252 partite per versione).
- **Falsi miglioramenti con 2 finalisti** (`--null`, un team contro sé stesso, 2.400 partite Fast-Sim e 4.000 ricerche estratte): «confermato» per caso nel 2,7% con 250 partite, 2,6% con 400,
  1,9% con 800; «promettente» per caso circa 14%. Margini ±8,9, ±7,1 e ±5,0 punti.
- **Guasto** (`--bad`): un Pokémon non Mega di un top team sostituito con uno legale ma inadatto (Watchog, Ariados…), contro 5 avversari. Richiesti 7 su 10, **non superata**
  (24/12/2026, top team 21-30, 250 partite Deep-Sim): in 1 caso su 10 il cambio oltre il margine toglie il Pokémon guasto, in 4 almeno con un segnale debole. In 6 su 10 c'è un cambio
  oltre il margine, ma 5 volte toglie un altro Pokémon. Motivo probabile: si portano 4 Pokémon su 6 e l'IA lascia a casa quello guasto (portato in media nel 16% delle partite Deep-Sim, 40 per team);
  rimettere l'originale rende in media +4 punti (Fast-Sim, 600 partite per versione; per singolo team il margine è circa ±6), oltre +9 solo in 4 team su 10. Per questo la pagina non scrive «Confermato».
- **Replica** (24/12/2026): i 6 cambi oltre il margine della prova del guasto, rigiocati su seed nuovi (250 partite Deep-Sim per versione), restano tutti positivi e 4 su 6 di nuovo oltre
  il margine; il guadagno medio passa da +17,0 a +13,9 punti. I guadagni
  mostrati tendono quindi a essere gonfiati. L'unico cambio che toglieva il Pokémon guasto (Persian → Archaludon) scende da +10,8 a +4,8, dentro il margine. Sono team con un Pokémon
  guasto: su un team sano la conferma non è misurata.

### «Ritocca i set» (29/12/2026)
Sezione di «Ottimizzazione», con gli stessi team da battere di «Ottimizzazione Matchup»: i candidati vengono da `tools/damage/tweaks.js`, `VGCAdvisor.tweak` li gioca. Costanti in `CFG.tw`.
- **Selezione** (Fast-Sim): team di adesso e al massimo 12 ritocchi, 60 partite per versione, poi 7 con altre 90. Classifica = guadagno in partita ristretto verso zero (`shrink`) + quanto dice il calcolo
  (`calc` punti per unità, fino a due): 60-150 partite non distinguono differenze piccole. I 3 finalisti sono di Pokémon diversi, se ce ne sono abbastanza.
- **Verifica** (Deep-Sim): 250, 400 o 800 partite per versione su seed mai usati, stesso `verdict` dei cambi di Pokémon.
- **Limite**: un ritocco sposta poco e con 250 partite il margine è circa ±9-10 punti: molti ritocchi giusti restano «Incerto in partita», e la pagina li mostra lo stesso.

## Copertura delle meccaniche (18/12/2026)
Due livelli. Il **motore** di Showdown applica tutte le regole di Champions: abilità, strumenti, Mega (una per partita),
stati, meteo, campi, schermi, Tailwind, Trick Room, priorità. Su questo non c'è niente da modellare. L'**IA** invece decide
le mosse, e vede un effetto solo se una di queste parti lo conta:
1. **candidati**: i punteggi dell'IA veloce (`scoreDamaging`, `scoreStatus`, `actionsFor`, `candidatesOf`). Una mossa che
   non entra tra le 5 coppie candidate non viene mai provata dalla ricerca;
2. **turno sul motore**: la cella della tabella gioca davvero il turno, quindi ogni effetto di quel turno è esatto;
3. **valutazione** (`evaluate`): Pokémon vivi e PS, corsa ai danni di 2 turni (danni di `getDamage` dopo gli eventi
   `ModifyType` / `ModifyMove`, che includono boost, scottatura, schermi, meteo, campo, strumenti e abilità, Focus Sash e
   Sturdy; ordine con `speedOf`, priorità, Trick Room; paralisi; sonno e congelamento solo al primo turno; danni e cure di
   fine turno con `residualOf`; Earthquake e simili anche sul compagno), piano (`planTerm`: turni rimasti di meteo, valutato coi danni del motore in quel meteo con `wxValue`, Tailwind, Trick Room).

| Area | Cosa conta l'IA | Dove | Buchi noti |
|---|---|---|---|
| **Abilità** | immunità (Flash Fire, Water Absorb, Levitate dal motore, Soundproof, Bulletproof, Wind Rider), Mold Breaker anche sulle abilità difensive; abilità che cambiano tipo o potenza (Pixilate, Aerilate, Refrigerate, Dragonize, Liquid Voice, Normalize); Focus Sash e Sturdy; redirect di Lightning Rod / Storm Drain; Intimidate all'ingresso; meteo e velocità da abilità; Prankster, Gale Wings, Triage; Psychic Terrain contro la priorità; abilità della Mega nel piano; una Mega avversaria che megaevolve nel turno conta già come Mega negli attacchi, negli stati e nella minaccia (`MEGA_P`) | `ABILITY_IMMUNE`, `estimateRaw` (eventi del motore), `redirector`, `switchInValue`, `priorityOf`, `blockedByTerrain`, `wxBenefit` | Intimidate vale solo nei cambi, non al preview oltre `supportValue`; Unaware, Good as Gold, Armor Tail / Dazzling / Queenly Majesty contro la priorità solo dal motore (non nei punteggi) |
| **Mega** | Mega o forma base ogni turno; al preview la migliore tra «megaevolve X» e «nessuna»; redirect perso con la Mega | `megaOf`, `megaGain`, `megaSlot`, `withMegas`, `withNoMega`, `shieldValue`, `shieldPreview` | velocità della Mega dal turno dopo (motore corretto, stime del primo turno sulla forma base) |
| **Strategia del team** | piani da set: meteo con chi lo porta e chi ne approfitta, Trick Room, Tailwind, Aurora Veil in neve, perish trap; lead che avvia il piano; mossa del piano sempre tra i candidati; lead, back e Mega dai replay vinti e dai matchup segnati del giocatore contro un team simile (70% delle partite, `want`; dai matchup anche il piano) | `previewInfo`, `planBonus`, `chooseTeam`, `planTerm`, `PLAN_MOVES` | nessun piano per campi (Psychic/Grassy Surge solo +0,25 al preview), schermi (il setup c'è dal 25/12/2026); al team preview la scelta dei 4 usa ancora anche il bonus fisso di `wxBenefit` (`planBonus`), oltre ai matchup ricalcolati nel meteo |
| **Mosse di stato** | Protect (minaccia, non due di fila), Fake Out, Follow Me / Rage Powder, Helping Hand, Encore, Substitute, Parting Shot, boost su di sé, meteo, cura; stati con le immunità del bersaglio (sonno 30, scottatura sui fisici, paralisi per la velocità, veleno 16); Wide / Quick Guard, schermi, Haze, Trick, Coaching, Taunt, Yawn con un valore proprio | `scoreStatus`, `statusBlocked`, `statusValue`, `guardValue`, `screenValue`, `hazeValue`, `trickValue`, `coachingValue`, `tauntValue`, `partingValue`, `encoreValue`, al preview `jobsValue`, Fake Out in `actionsFor` | punteggio generico ancora per Disable, Imprison, Fake Tears, Charm, Soak, Skill Swap, Psych Up, Leech Seed, Destiny Bond (1-4 set ciascuna); Encore su Protect vale più di quanto veda la valutazione a due turni; Trick con strumenti Choice scelta di rado (attaccanti forti) |
| **Effetti secondari** | stati, tentennamento, confusione, cali e aumenti al loro valore atteso | `secondaryValue`, `dropValue`, `secChance` | Throat Chop, Psychic Noise, effetti al contatto (Static, Flame Body, Poison Touch) e Stench solo dal motore; un solo esito per turno nella ricerca |
| **Controllo del danno** | Protect contro i colpi forti e per prendere tempo (avversario KO a fine turno, Tailwind / Trick Room / meteo avversari; inutile se vado KO a fine turno); Wide Guard contro gli spread e Quick Guard contro la priorità degli avversari in campo; schermi per la categoria che gli avversari usano; redirect, Intimidate nei cambi, cambi difensivi; schermi e scottatura nella corsa ai danni (via `getDamage`) | `scoreStatus`, `stallValue`, `guardValue`, `screenValue`, `switchInValue`, `quickSwitches`, `evaluate` | gli schermi valgono solo per i Pokémon in campo, non per i turni seguenti né per chi è in panchina |
| **Controllo della velocità** | Tailwind (avversari superati solo col doppio), Trick Room (media delle velocità), turni rimasti nella valutazione; Thunder Wave e paralisi per i confronti che cambiano; Icy Wind, Electroweb, Rock Tomb, Bulldoze per i confronti che cambiano (Covert Cloak, Clear Body, Defiant); Choice Scarf, abilità meteo; priorità; U-turn / Volt Switch / Flip Turn col valore del cambio | `scoreStatus`, `statusValue`, `dropValue`, `pivotValue`, `speedTerm`, `speedPlain`, `actsFirst`, `evaluate` | Scary Face e String Shot col punteggio generico (nessun set nei top team); il calo di velocità conta solo per i Pokémon in campo |

Uso nei top team (1200 set, 18/12/2026) delle mosse di stato ancora col punteggio generico: Disable 4, Fake Tears 4,
Charm 2, Imprison 2, Leech Seed 2, Soak 1, Skill Swap 1, Psych Up 1, Destiny Bond 1. Sono i prossimi punti, uno alla
volta e misurando (skill `/simulatore`); prima però conviene l'effetto degli schermi e dei cali sui turni seguenti.

## IA euristica (versione 1, «IA veloce»)
Ogni turno stima i danni con la formula del simulatore stesso (roll medio, senza brutto colpo), dà un punteggio a ogni
azione (danno, KO, precisione, ordine di turno, minaccia subita, mosse di supporto: Protect, Fake Out, Tailwind,
Trick Room, Helping Hand, Follow Me, Encore...), valuta le coppie di azioni dei due Pokémon ed estrae una scelta con
softmax: le scelte forti sono probabili, non certe. Al team preview sceglie 4 su 6 per matchup (una sola Mega, o
nessuna se conviene la forma base) e la coppia di lead. Non legge la scelta dell'avversario nel turno, né, dal
23/12/2026, i back non ancora entrati (sezione «I back dell'avversario»).

Limiti noti (nella versione 1 da sola): non prevede il Protect avversario, cambia Pokémon solo se in pericolo, non pianifica oltre il turno
corrente, valuta le Mega prima di megaevolvere. I risultati sono **stime di partite tra due IA**, non tra giocatori:
riportare sempre il numero di partite.

## Verifiche fatte (17/12/2026)
- Statistiche L50 uguali a NCP (es. Sneasler Adamant 32 Atk/32 Spe: Atk 200, Spe 172).
- Stima danni = NCP: Mega Garchomp Jolly 32 Atk Earthquake (spread) su Incineroar 32 HP/16 Def → 162 (NCP 150-176).
- Le stime dell'IA non cambiano la partita (520 controlli su stato, log e PRNG).
- Stesso seed → stesso risultato. 500 partite senza scelte rifiutate (`fallbacks: 0`).
- Psychic Terrain blocca Fake Out, Psychic Seed + Unburden, Intimidate / Clear Body, Shuca Berry, Life Orb: come nel gioco.
- IA che prevede (17/12/2026): la ricerca non cambia la partita vera. Su 634 controlli prima e dopo ogni scelta, stato e log sono uguali, tolta la cache `__vgcSearch`. Cambia solo `field.terrainState.target`, che Showdown riempie da solo al primo evento del campo; lo stesso succede con l'IA veloce. Le stesse 20 partite danno lo stesso risultato con e senza i controlli.
- Piani di gioco (18/12/2026): il team preview con le Mega valutate come Mega non cambia la partita (60 controlli
  sullo stato prima e dopo). La ricerca con `planTerm` non cambia la partita (216 controlli prima e dopo ogni scelta),
  tolto `field.weatherState.target`: Showdown lo riempie da solo al primo evento del meteo, come `terrainState.target`.
  Su 1400 partite contro l'IA del 17/12 non ci sono partite interrotte.
- 140 partite IA che prevede contro IA veloce senza scelte rifiutate, dopo aver corretto tre casi validi per entrambe le IA: Tatsugiri dentro Dondozo (Commander) passa il turno; Helping Hand con il compagno KO punta al suo posto; "default" non è valido in una scelta di doppio e diventa "move 1".
