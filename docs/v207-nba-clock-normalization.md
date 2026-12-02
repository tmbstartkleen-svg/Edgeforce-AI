# V207 — NBA clock normalization

V206 diagnosed 280 quarantined NBA games out of 303 eligible games: all 280 had `PLAY_CLOCK_INVALID`, covering 906 scoring rows. The source preview had no mismatched player totals.

V207 accepts explicit, unambiguous clock notation (unpadded seconds after a colon, fractional seconds, omitted zero-minute notation, and surrounding whitespace), uses exact decimal arithmetic, and continues rejecting impossible period clocks. A legacy parser comparison accounts for recovered rows and quarantines any previously accepted interval that changes. The preview reports clock-format counts and a bounded list of unresolved clock values.

The additional formats are parser candidates, not evidence that those exact variants caused the historical failures; the next live source preview must establish recovery. Player ID, team ID, game-date, completed-game, team-score and individual player total reconciliation requirements remain unchanged. NBA source rights, data persistence and forecast authorization remain separate gates. No new paid infrastructure or automatic record deletion.
