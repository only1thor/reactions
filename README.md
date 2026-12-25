# Reactions

![Reactions, spelled in periodic table tiles. Conjure elements. Cause a scene.](public/banner.png)

**Play: https://only1thor.github.io/reactions/**

A card game about chemistry for two, played at your own pace. It is an installable web app with no server and no accounts.

Send a friend an invite link. You take turns adding cards to one shared deck, 10 each and always one of three on offer, and then you both play your own copy of it. Each round you buy cards and arrange up to 7 on your table. The fight then plays out by itself: cards activate on cooldowns and conjure their element into a beaker, and when the beaker holds a recipe, it reacts. First to 4 rounds wins.

There is also practice against the computer, with the shared deck or one you build yourself.

New players can try an optional one minute introduction, from the home screen or an invite.

## Playing a friend

- **Messages** go through public nostr relays, encrypted (NIP-44) with a key that exists only in the invite link. Keys are made for one match and never reused. Relays can see that two keys exchange messages, and when, but not what they say.
- **Tables stay secret** until both players have locked in: the first sends only a fingerprint of their table.
- **Luck is shared**: each player's shuffles depend on random numbers from both, so nobody can choose theirs. After the match, each app replays the other's draws and purchases, and tells its player if something doesn't add up.
- **Rematches** open a new match with new keys. The request travels inside the finished one, so no new link is needed.
- **What it can't catch**: a modified app could look ahead at its own new draws within the current round.
- Games live in the browser they were started in. Clearing its data loses them.

`src/net/protocol.ts` describes the message flow in full.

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
- `src/game/intro.ts`: the two set-up fights of the introduction. A test makes sure they still end as intended.
- `src/net/protocol.ts`: how a match between two players works, including the cheating checks. No networking in it.
- `src/net/rooms.ts`, `src/net/relay.ts`: invites, encryption, saving and relays. Adapted from daily-dungeon-dive.
- `src/style.css`: colours are variables at the top, one set for light and one for dark. Fights always use the dark set.
- `src/ui/navigation.ts`: makes the back button move between screens.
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
