# Reactions

![Reactions, spelled in periodic table tiles. Conjure elements. Cause a scene.](public/banner.png)

**Play: https://only1thor.github.io/reactions/**

A single player card game about chemistry, built as an installable web app that works offline.

Build a deck of 12 to 20 cards. Each round, spend your budget on cards from a draw and arrange up to 7 on your table. Then the fight plays out by itself: cards activate on cooldowns and conjure their element into a beaker, and when the beaker holds a recipe, it reacts. First to 4 rounds wins.

## Develop

Needs Node 22.18 or newer.

```
npm install
npm run dev        # play locally
npm test           # rules tests
npm run build      # type check and build to dist/
```

## Where things are

- `src/game/cards.ts`: every card and recipe, with its numbers, text and behaviour. **Start here to add a card.**
- `src/game/fight.ts`: the fight engine. Deterministic, with no UI.
- `src/game/match.ts`: deck limits, budget, drawing and scoring.
- `src/game/history.ts`: past games. Rounds are saved as the two tables and replayed through the engine.
- `src/game/draft.ts`: shared deck mode, including how the rival drafts.
- `src/game/stats.ts`: credits every effect to the card or reaction that caused it.
- `src/game/ai.ts`: the opponent, which picks cards by simulating fights.
- `src/game/decks.ts`: opponent and starter decks.
- `src/ui/`, `src/main.ts`: screens and fight animation.

## Balance

The goal is that no deck is best: every strong deck should have a counter. After changing any number, run:

```
npm run balance              # preset decks against each other, about 20 seconds
npm run balance -- shared    # shared deck mode: fairness and ties, a few seconds
npm run balance -- search    # hunts for decks that beat the field, then for their counters, about a minute
```

In the search output, a problem looks like a best deck whose best counters win well under 50%.
Both use the AI as player on each side, so they measure how decks do in its hands, not in a person's.

## Publishing

Every push runs the tests and a build. Pushes to `main` are also published to GitHub Pages. This needs a one-time setting: Settings > Pages > Source: GitHub Actions.
