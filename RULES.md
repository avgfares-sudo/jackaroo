# Jackaroo prototype: rules implemented (standard reading)
Sources: blog.jawaker.com/jackaroo-rules, jackaroo.online/rules, sahrat.online/en/games/jackaroo/rules, dananeer.io/games/jackaroo. WePlay's own rules page was not found publicly.
- 52 cards, no jokers. Track 76 squares (19 per seat), 4 marbles per player, 4 safe slots. 4 players = 2 teams (partners opposite), 2 players = 1v1.
- Deal: 4p 5,4,4,4 per round; 2p 5,4,4,4,4,5. Dealer rotates. No legal move = whole hand burned.
- A: out, or +1/+11. K: out, or +13. Q: +12. J: swap own marble with another player's (both on track, not on start square). 10: +10. 7: +7 or split between two own marbles. 4: back 4. 5: move ANY marble on track +5. Others: forward by value.
- Landing on a marble sends it to base. Marble on its own start square is protected (cannot be passed/captured/swapped). Cannot pass or land on own marble. Must be able to enter safe zone by exact count (no lapping).
- When all 4 of your marbles are safe you play your partner's marbles (4p). Win: all marbles of the team safe.
## Open questions to confirm with Mohamed (what WePlay does)
1. 10: any "next player discards a card" option? (not implemented, just +10)
2. K: does it burn marbles it passes (some variants)?
3. 7: does it burn marbles passed (some variants)?
4. Deal sizes in 2 player and whether 4 cards or 5/4/4/4.
5. Jack: can you swap with partner's marble? Can an own marble on its start square be swapped?
6. Two consecutive marbles block as a wall (Jawaker rule)? Not implemented.
7. 4 backwards from start square: can it go behind start into the lap? (allowed now)
8. Does a burned hand need to show cards?
## Complex mode (room toggle "وضع كومبلكس"; classic is default)
Sources: vipbaloot.com/jackaroo (card list), blog.jawaker.com/en/jackaroo-complex-rules-en (wall). Unconfirmed by WePlay, to correct with Mohamed:
1. K +13 kills every marble it passes (own/partner too), ignores walls. 2. Black Q (S/C): next player discards a RANDOM card; red Q (H/D): +12. 3. Black J: swap; red J: +11. 4. 10: +10 or next player loses their turn. 5. Wall: front one of two adjacent marbles is protected like a start square (except vs King).
- CONFIRMED by Mohamed: 5 cannot move an opponent marble standing on its own start square.
## Run
npm i && node server.js  (PORT=8080), open http://host:8080 ; node test.js runs engine tests + 400 bot games.

## Deploy (free) on Render
1. Put this folder in a GitHub repo. 2. render.com > New > Blueprint > pick the repo (render.yaml is included). Free plan, no card.
Caveats: free web services sleep after ~15 min idle (first load ~1 min) and the disk is wiped on every redeploy/restart, so accounts in data/users.json are lost. For persistent accounts move users to a free database (Supabase/Neon Postgres or MongoDB Atlas free).
