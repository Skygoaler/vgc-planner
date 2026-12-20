# VGC Team Planner — Pokémon Champions, Reg M-D

Pianificatore di team VGC per Pokémon Champions: meta dai tornei (Victory Road, World Cup of VGC, pokestats), editor del team con punti statistica, debolezze e team del meta più minacciosi.

- **Sito**: pubblicato con GitHub Pages; si può installare come app dal browser (Edge o Chrome: icona «Installa» nella barra degli indirizzi) e funziona anche offline.
- **Dati**: si aggiornano a mano ogni tanto, per non caricare i siti dei tornei: in locale con gli script di `tools/`, oppure avviando il workflow `.github/workflows/pages.yml` da Actions (con «full» anche dati di gioco, sprite e icone). Ogni push su `main` ripubblica il sito.
- **Salvataggio**: il team resta nel tuo browser (`localStorage`), come su Pokémon Showdown. Usa Importa/Esporta per farne una copia.

Dati di gioco dalla mod `champions` di [Pokémon Showdown](https://github.com/smogon/pokemon-showdown) (MIT); uso, win rate e top team dalle team list di [Victory Road](https://circuit.victoryroad.pro) e dal [World Cup of VGC](https://worldcupvgc.com), tornei ufficiali, Limitless e team pubblicati con gli SP da [pokestats](https://pokestats.top), risultati dei tornei ufficiali da [pokedata](https://www.pokedata.ovh/standings2/). Le spread dei Pokémon senza un team pubblicato le calcola la pagina. Pokémon è un marchio di Nintendo, Game Freak e The Pokémon Company: questo è un progetto amatoriale non ufficiale.

Per lo sviluppo: script dei dati in `tools/`, simulatore e IA in `tools/sim/README.md`, calcolo danni in `tools/damage/README.md`.
