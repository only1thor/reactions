# Reactions

See README.md for the layout, commands and balance tools.

- Publishing: the owner has approved pushing finished work to `main` without asking each time, once `npm test` and `npm run build` pass. Pushing to `main` publishes the game to https://only1thor.github.io/reactions/.
- The game used to be called Elements. Keep the `elements-v1` storage key and `elements-` cache prefix: renaming them would lose players' saves.
- Two apps must compute identical fights. When a change alters fights, cards or match rules, raise `RULES` in `src/net/protocol.ts` and update the fingerprint in `tests/online.test.ts` (a test fails until you do).
- Player names and all messages come from strangers: use `esc()` before putting them in HTML, and validate payloads in `isPayload`.
- After changing card or recipe numbers, also run `npm run balance` and `npm run balance -- search`.
