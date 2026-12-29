# Calcolo danni (Champions, Reg M-D)

Motore: **NCP VGC Damage Calculator** (licenza MIT, `ncp/LICENSE`), commit `53bf3b2` del 12/12/2026,
da https://github.com/nerd-of-now/NCP-VGC-Damage-Calculator (`script_res/`). I file in `ncp/` sono copiati
byte per byte: **non modificarli**. Gli adattamenti stanno in `shim.js` e `adapter.js`.

Il codice di The Sixth Ember (github.com/KrAros/sixthember) è «All rights reserved»: **non va copiato**.
Si può solo leggere come riferimento per capire le meccaniche.

| File | Cosa fa |
|---|---|
| `ncp/*.js` | motore NCP: formule (`damage_MASTER.js`, `damage_SV.js`), probabilità di KO (`ko_chance.js`), dati |
| `shim.js` | sostituisce jQuery e le variabili globali della pagina NCP; risponde agli interruttori di campo (Ruin, aure) |
| `adapter.js` | `window.vgcDamage`: richiesta JSON → Pokémon e campo per NCP → risultati |
| `spread.js` | «Ottimizza spread»: il minor numero di SP che soddisfa le richieste (schema in testa al file), poi i ritocchi: statistiche pari per il +1 e HP al valore giusto (`rules`), speed tier del meta (`tiers`) |
| `tweaks.js` | «Ritocca i set»: mosse, strumenti e spread che fanno superare una soglia, un Pokémon per volta (vedi sotto) |
| `spread-worker.js` | Web Worker della pagina: carica motore, adattatore, `spread.js` e `tweaks.js` |
| `test-spread.cjs` | prove di `spread.js`: `node tools/damage/test-spread.cjs` |
| `test-tweaks.cjs` | prove di `tweaks.js`; `--mostra N` stampa le proposte per il top team N contro i due successivi |
| `../damage-calc.ps1` | esegue tutto in Edge headless (non servono Node né Python) e stampa il JSON |

Gira anche in una pagina web: basta caricare gli script nell'ordine di `damage-calc.ps1`
(`shim.js`, i file `ncp/`, `adapter.js`) e chiamare `vgcDamage.run(richiesta)`.

## Uso

```powershell
& ".\tools\damage-calc.ps1" -Json '{"attacker":{"species":"garchompmega","nature":"Jolly","sp":{"atk":32,"spe":32,"hp":2}},"defender":{"species":"incineroar","sp":{"hp":32,"def":16}},"moves":["Earthquake","Rock Slide"]}' -Summary
```

- `-Json` / `-File` / pipeline: la richiesta. `-Summary`: una riga leggibile per mossa. `-Out`: salva il JSON.
- Ogni chiamata dura circa 2-3 secondi, anche con centinaia di richieste: conviene raggrupparle
  (`{"requests":[...]}` o un array).

## Richiesta

```jsonc
{
  "attacker": {
    "species": "garchompmega",        // id Showdown (come in data/) o nome NCP ("Mega Garchomp")
    "item": "Life Orb",                // id o nome; vuoto = nessuno
    "ability": "Rough Skin",           // per le Mega si usa sempre quella della Mega
    "nature": "Jolly",                 // predefinita: Serious (neutra)
    "sp": {"hp": 2, "atk": 32, "spe": 32},   // SP: 66 in totale, massimo 32 per statistica
    "boosts": {"atk": -1},             // modificatori -6..+6 (Intimidate va messo qui)
    "status": "brn",                   // brn, par, psn, tox, slp, frz
    "hpPercent": 100,                  // oppure "curHP": PS assoluti
    "abilityOn": false,                // attiva abilità a interruttore (Flash Fire, Intimidate, Trace, Stakeout...)
    "moves": ["Earthquake", {"name": "Scale Shot", "hits": 4, "crit": true}]
  },
  "defender": { "...": "stessi campi; con moves calcola anche il verso opposto (reverse)" },
  "moves": ["..."],                    // facoltativo: sostituisce attacker.moves
  "crit": false,                       // brutto colpo per tutte le mosse
  "field": {
    "format": "Doubles",               // predefinito; "Singles" toglie la riduzione spread
    "weather": "sun",                  // sun, rain, sand, snow, harsh sun, heavy rain, strong winds, none
    "terrain": "grassy",               // electric, grassy, misty, psychic, none
    "gravity": false,
    "ruin": ["Beads of Ruin"],         // Ruin di un alleato fuori dal calcolo
    "auras": ["Fairy Aura"], "auraBreak": false,
    "neutralizingGas": false,
    "attackerSide": {"helpingHand": true, "battery": false, "powerSpot": false, "steelySpirit": false,
                      "flowerGift": false, "charge": false, "flashFire": false},
    "defenderSide": {"reflect": false, "lightScreen": false, "auroraVeil": false, "friendGuard": false,
                      "protect": false, "singleTarget": false, "stealthRock": false, "spikes": 0,
                      "saltCure": false, "leechSeed": false, "tailwind": false}
  }
}
```

- Ogni lato vale per entrambi i versi: `attackerSide` è il lato dell'attaccante, `defenderSide` quello del difensore.
  Per `reverse` i ruoli si scambiano (es. `helpingHand` in `defenderSide` potenzia le mosse del difensore).
- `singleTarget: true` nel lato del bersaglio: una mossa spread colpisce un solo Pokémon (niente ×0.75).
- Se `weather` / `terrain` mancano, si applicano da soli in base alle abilità (Drought, Grassy Surge...).
  Anche Ruin e aure delle due specie si applicano da sole. Gli automatismi compaiono in `warnings`.
- `noKo: true` salta il testo sulla probabilità di KO: serve a `spread.js`, che fa migliaia di calcoli.
- Il motore applica da solo il +1 di un Seed col suo campo e di Download. «Ottimizza spread» li toglie: lì ogni boost lo scrive il giocatore.
- Intimidate **non** si applica da solo: indica `boosts: {"atk": -1}` sul Pokémon colpito.

## Risposta

```jsonc
{
  "attacker": {"species", "ability", "item", "nature", "curHP", "maxHP", "rawStats", "stats", "boosts"},
  "defender": { "...": "idem" },     // stats = valori finali in campo (Speed con Tailwind, Scarf...)
  "field": {"format", "weather", "terrain", "flags", "auto"},
  "results": [{"move", "type", "category", "hits", "crit", "rolls", "min", "max", "minPct", "maxPct",
               "ko", "description", "text"}],
  "reverse": [ "...": "solo se defender ha moves" ],
  "warnings": ["..."]
}
```
Con un errore (nome non riconosciuto, statistica sbagliata...) la risposta è `{"error": "..."}`.
Per i nomi sbagliati il messaggio propone quelli simili. `rolls` sono i 16 valori casuali; per le mosse
multicolpo può essere un array per colpo. Le percentuali sono sui PS massimi del bersaglio.

## «Ritocca i set» (`tweaks.js`, 29/12/2026)
Stessi 6 Pokémon, un set cambiato. `VGCTweaks.jobs(x)` prepara un lavoro per Pokémon, `VGCTweaks.find(job, calc)` dà le proposte; schemi in testa al file. Qui si trovano solo i candidati:
se fanno vincere di più lo dicono le partite (`tweak` in `tools/sim/advisor.js`).
- **Soglie** contro ogni Pokémon dei team scelti: KO sicuro, KO sicuro anche dopo Intimidate, almeno metà PS, reggere da PS pieni il suo colpo più forte, essere più veloce. Sempre col danno minimo per i miei
  colpi e massimo per i suoi. Meteo e terreno solo se portati dai due in campo; niente Tailwind, boost, aiuti dei compagni; la precisione non conta.
- **Più usati** (dal 20% dei team): pesano poco (`W.meta`), quanto basta a non rovinare il set per un avversario solo. Le soglie perse contro di loro si mostrano.
- **La Velocità vale di più dove decide** (`race`): uno dei due va KO in un colpo, o tutti e due in due.
- **Regole**: Megapietra mai toccata; strumenti dei compagni esclusi; Choice e Assault Vest senza mosse di stato; chi è il solo con Tailwind, Trick Room, Aurora Veil o redirect li tiene; ai lenti da Trick Room
  niente Velocità; una mossa o uno strumento nuovo deve dare qualcosa che i soli EVs non danno; proposte equivalenti ridotte a una.
- **I pesi `W` non sono tarati**: scelgono cosa provare in partita e non si mostrano.
- Tempi: circa 1-6 s per Pokémon con 12 avversari, divisi su più worker (3 s per un team intero nella pagina).

## Verifiche fatte (16/12/2026)
- Le 381 specie legali di `data/champions.json` vengono riconosciute e hanno le stesse statistiche base.
- Le abilità delle 89 Mega coincidono con quelle della mod Champions di Showdown.
- I 688 set diversi dei top team in `data/meta.json` si calcolano senza nomi sconosciuti.
- Controlli a mano: Mega Garchomp Earthquake (spread) su Incineroar, Mega Floette Moonblast con Fairy Aura.
