# Reactions

See README.md for the layout, commands and balance tools.

- Publishing: the owner has approved pushing finished work to `main` without asking each time, once `npm test` and `npm run build` pass. Pushing to `main` publishes the game to https://only1thor.github.io/reactions/.
- The game used to be called Elements. Keep the `elements-v1` storage key and `elements-` cache prefix: renaming them would lose players' saves.
- After changing card or recipe numbers, also run `npm run balance` and `npm run balance -- search`.
