# xandyland

Party and classroom games for phones, with an optional big screen. (It was called Half Second, and the repo, Firebase project and Cloud Run service still are.) It began as a buzzer: buzz in by being first, by holding the button for exactly half a second, or by drawing the most perfect circle. The winner answers, and the other players judge the answer.

## Games

Icons are original drawings: the `<symbol>`s at the top of `public/index.html`, used in code as `I.crown`, `I.heart` and so on (no emoji). Titles are always lowercase.

The landing page is a board-game trail with a stop for each game and a box for joining with a code. Tap a stop to start that game on a phone or host it on a big screen; joining with a code joins whatever that room is playing.

- **Buzzer:** an all-purpose buzzer, for trivia or any other game, described below. (Its id in the code and links is still `trivia`; `#buzzer` works too.)
- **Library / Dictionary:** see below.
- **Anthill:** a building game by Rowan, for 2–4 players. See below.
- **Prisoner's Dilemma:** 2–8 players. See below.
- **strategy of the commons:** 2–8 players. See below.
- **diner's dilemma:** 2–8 players. See below.
- **gerryxander:** 2 or 3 players. A districting game. See below.
- **Simpatico:** 4–6 players. By Alexander and Rowan. See below.
- **Any Four:** 2–10 players. Connect Four meets Tetris. See below.
- **Half Right:** 3–10 players. Trivia you write yourselves, with confidence bets. See below.
- **nom de plume:** 3–10 players (best with 6–10). By Aaron, Alexander & Rowan. See below.

## Prisoner's Dilemma

2 to 8 players. Each round everyone secretly chooses **Cooperate** or **Defect** (a choice can be changed until everyone's in), then all the choices are revealed together. With two players:

| | They cooperate | They defect |
|---|---|---|
| **You cooperate** | 3 each | you 0, they 5 |
| **You defect** | you 5, they 0 | 1 each |

With three or more (after the three-prisoner version on [Cornell's Networks course blog](https://blogs.cornell.edu/info2040/2011/09/20/three-player-prisoner%e2%80%99s-dilemma/)):

| This round | Points |
|---|---|
| Everyone cooperates | 3 each |
| One defects | 5 for them, 0 for the rest |
| Some defect, not all | 2 each for them, 0 for the rest |
| Everyone defects | 1 each |

Two players get the same table as before, since "some, not all" can't happen. Whatever the others do, defecting pays you more, yet everyone cooperating beats everyone defecting.

Everyone who averages 3 points a round or better (what cooperating every time earns) wins, so there can be several winners, or none. (With "most points wins", defecting could never leave you behind, so there'd be no reason not to.) If someone drops out, the rest play on and they sit out the rounds they miss; with three or more, the game master can remove a player.

The game lasts between 5 and 11 rounds. The number is picked at random when the game starts and never sent to anyone's phone or the big screen until the game is over, so the last round arrives without warning. The end screen shows how many rounds it was and every round's choices.

## strategy of the commons

A tragedy of the commons for 2 to 8 players. Everyone shares a pasture that feeds one cow for each player, and starts with one 1000 lb cow. Each year, everyone secretly chooses one of four things (a choice can be changed until everyone's in), and the choices are revealed together:

- **Buy a cow:** a new 1000 lb cow joins your herd.
- **Wait.**
- **Butcher** your thinnest cow: half its weight goes in your larder.
- **Sow** the pasture: it feeds one cow fewer this year, then two more for good.

Then the cows graze. Grazing counts heads, not pounds: with more cows than the pasture feeds that year, every cow loses 100 lb for each cow over; otherwise every cow gains 100 lb, up to 1000. Each cow keeps its own weight from year to year, so an overgrazed pasture takes years to recover. A cow that gets down to 0 lb starves, and if every cow starves in the same year, the pasture is ruined and the game ends.

After 8 to 13 years (picked at random and kept secret, like the rounds in prisoner's dilemma), everyone with at least 3000 cow-pounds (their herd plus their larder) wins. Sowing helps everyone and costs the sower this year, so it pays to let others sow while you buy; a table that does that thins every herd. Butchering is the lifeboat: the larder keeps whatever the pasture does. Anyone who drops out waits in the years they miss; a removed player's cows leave the pasture.

The rules were tuned by simulation. With sowing paying back two for one, a table that takes turns sowing (and buys only when there's room) clears 3000 lb at every size from 2 to 8, a table where everyone buys every year never gets past 800 lb, and a single greedy player among cooperators doubles their herd while most of the others fall short. Selling a cow for nothing and fertilizing were tried too: once sowing exists, nobody ever sells, and fertilizing (free, with no downside) left nothing to decide.

## diner's dilemma

The [unscrupulous diner's dilemma](https://en.wikipedia.org/wiki/Unscrupulous_diner%27s_dilemma) for 2 to 8 players, on a cruise of 5 to 9 nights (picked at random and kept secret). Every night, everyone secretly orders a cheap dish ($20, 20 hedons of enjoyment) or an expensive one ($40, 32 hedons), the orders are turned over together, and the bill is split evenly. The dishes change every night; the prices and hedons don't.

The expensive dish is worse value (0.8 hedons a dollar against 1.0), but you pay only your share of what it adds to the bill, so ordering it always improves your own hedons per dollar, and makes everyone else's worse. Everyone who ends the cruise with at least 1 hedon per dollar has got their money's worth and wins: if the whole table eats cheaply, everyone wins; if everyone splurges, nobody does. Anyone who drops out misses the meals, and the bills, of the nights they're gone.

## gerryxander

A game about drawing districts for two or three players, played by cut and freeze (after Pegden, Procaccia and Yu's "I-cut-you-freeze" protocol). The cutter, picked at random, turns a plain starting map into any legal districts. Then the players take turns: freeze one district that isn't frozen, and redraw everything else that isn't frozen. After every round comes a census, which brings in new voters. A district goes to the color with the most voters in it, majority or not (a tie goes to nobody), and whoever carries the most districts wins. If that's a tie, it goes to whoever has more of their own voters in the districts they carried. The trick is to pack your opponents' voters into a few lopsided districts and spread yours thinly across many.

Every district has to be in one piece (squares joined side to side) and about the average size. Any square can be left out of every district, and the people in it don't vote; the districts' minimum size limits how many. When two districts are left, freezing one freezes the other. The two boards:

| | Two players | Three players |
|---|---|---|
| Map | 6 × 6, up to 2 dots a square | 8 × 8, up to 4 dots a square |
| Districts | 5 | 9 |
| Voters at the start | 6 dots, 3 of each color | 90 dots, 30 of each color (a dot is 100 voters) |
| District size | within 1 of the average, rounded | within 15% of the average, in whole dots |
| Census | every 2 turns: 3 more of each color | every 3 turns: 1 more of each color, and 2 move |
| Dice | two six-sided | two eight-sided |
| Longest game | 8 turns, 4 each | 18 turns, 6 each |

**The census** is rolled with two dice, so it works the same way on a table. One die is the column (a, b, c…), the other the row (1, 2, 3…, top to bottom):

1. New voters move in, the colors taking turns (red, blue, then green): roll for a square, and roll again if it's full.
2. With three players, two voters then move next door: roll for a square (again if nobody there can move), then roll both dice for who goes where: one for the way (1–2 north, 3–4 east, 5–6 south, 7–8 west) and the other for the color (1–2 red, 3–4 blue, 5–6 green, 7–8 roll again). Roll again if that way is off the board or full. If there's none of that color, the next one in that order goes.
3. The average has grown, so the legal range can shift. A frozen district that's now out of bounds unfreezes. If no legal map is possible, the most recently frozen districts unfreeze, one at a time, until there is one.

On the small board the dice also place the first 6 voters, and the last round has its census too, just before the vote. That last one matters: without it, whoever moved last won far more often. In simulation, with the bot in both seats, the first and second player win 43% and 50% of games, and the rest are shared. Two smaller changes were tried and dropped: sizing districts by squares instead of voters (the second player won about 80%), and three players on the small board (someone was shut out in about 60% of games).

With three players, about 40% of games are settled by the tiebreaker, which leaves about 5% shared. If someone leaves, the other two play on; if they come back, they get their turns again. The game master can also turn on **at large**: one district at a time may be scattered in several pieces. Once a scattered district is frozen, it uses that up, unless a census unfreezes it.

Only a district that's within bounds, and leaves a legal map possible for the rest, can be frozen. Every screen plays the dice back from the server's rolls.

On the phone you tap a district (or its color below the map) to select it, which outlines it, and drag from it to add squares. "Leave out" paints squares out of every district, and "Clear the lines" blanks everything that isn't frozen, so you can draw from scratch. The app checks each district's size and shape as you go, and shows how the vote would go if it were held now. With no one else around, the game master can add one or two bots in the lobby. They aren't an AI service, just a search (`gerry-bot.js`): a bot freezes the district worth most to it, then redraws the rest so that it does well whichever one is frozen next. "Make it legal" nudges a draft into a legal map (not a good one). The rules engine (the map generator, the legality checks, the census and the repair search) is in `gerry.js`.

## Bots in the dilemma games

In prisoner's dilemma, strategy of the commons and diner's dilemma, the game master can add one or two bots in the lobby (Rob the bot and Ruth the bot), so one person can play, or a small group can have a bigger table. A bot chooses on its own a few seconds into each round.

Each bot gets a secret personality for the game, picked at random (two bots never share one), and nobody finds out which until the end screen: always cooperates; always betrays; flips a coin; alternates; tit for tat; tit for two tats (hits back only after two betrayals in a row); two tits for a tat (hits back twice); suspicious tit for tat (betrays first); generous tit for tat (forgives 1 time in 3); cooperates until betrayed; cooperates until betrayed twice; betrays until it's cooperated with, then cooperates for good; Pavlov (repeats what it did unless someone betrayed it); and sneaky (betrays at random 1 time in 5).

A betrayal is someone defecting in prisoner's dilemma, someone splurging in diner's dilemma, and in the commons someone buying a cow for a pasture that ends the year crowded. In the commons, a bot that cooperates butchers a cow when the pasture is crowded, buys one only when there's room, and otherwise sows; one that betrays buys a cow regardless.

## Anthill

A building game by Rowan, played live on 2–4 phones (and optionally a big screen).

- **Setup:** the bag holds 60 blocks: 16 wood, 14 grey, 12 brown, 10 black and 8 green (wild). With 2 players everyone draws 7; with 3–4, 4 each. Each player sees only their own blocks. A random player goes first, then turns go in join order.
- **Your turn:** pick a block from your hand, then point at the 3D board: a see-through preview shows exactly where it would land. Click to place it (on a touchscreen, tap once to preview and again to place). A block goes on top of a stack (at most 3 high) or on an empty square next to one, never diagonally. The first block can go anywhere. Then you draw from the bag.
- **Scoring:** 4 or more connected blocks of one color (side to side or up and down, never diagonally) score and leave the board: wood 1, grey 3, brown 5, black 7, plus 1 for each block past four. Only unobscured blocks count (a block is hidden when it's covered on top and on all four sides). Blocks above a scored group drop down, and any group that forms as a result, by dropping or by uncovering a hidden block, also goes to the same player.
- **Green** is wild. Three connected greens win the game instantly. If one green could finish groups of two colors, the player to the placer's right (the previous player) chooses which one scores.
- **End:** when every block is played or no one can move. The highest score wins.
- **Scoring animation** (Rowan's idea): a scoring group flashes yellow three times. Then a line of ants marches in from the nearest edge of the board, one ant per block. Each ant lifts its block onto its back and carries it off the board, and then the blocks above drop into place. Each step of a chain plays in turn.
- **Team mode** (the game master picks it in the lobby): everyone's points go into one pot, and the team wins as soon as it reaches the target before the blocks run out. Targets: Easy 35, Normal 45, Hard 55. Three connected greens lose the game for the team. When a green could finish two colors, the player who placed it picks. Talking is allowed. Simulated games, whatever the number of players, total about 30 with random play and about 44 when every move takes its best immediate score, so Normal is roughly a coin flip for a team that plays move by move.
- **Turning the board:** ↺ and ↻ under the board turn it a quarter turn at a time, so you can see it from every side. Each phone and the big screen turns its own view; a small ant marks one corner of the board.

The rules engine is in `anthill.js`, with its own checks in `test/anthill.test.js`.

## Library / Dictionary

Everyone plays, including the game master. Each round:

1. **Prompt.** The round's game master writes a prompt (a word, a book title, anything) and its real answer, secretly.
2. **Fakes.** Everyone else writes a convincing fake answer on their phone. Answers are anonymous, and a player can change theirs until everyone's in. The game master can move on without stragglers. A player who happens to write the real answer gets +2, and their entry is quietly left out.
3. **Showing.** The answers are shown together in a shuffled order, then flashed one at a time (on the big screen and on phones), so they can be read aloud.
4. **Guessing.** Players vote for the answer they think is real. They can't pick their own, and can change their pick until everyone has voted.
5. **Reveal.** The real answer is shown, along with who wrote each fake and who fell for it. Then everyone can like a favorite.

Scoring: **+2** for finding the real answer, **+1** to a fake's author for each player it fooled, and **+3** to the game master if nobody finds it. Favorites are tallied as hearts on the leaderboard and don't count as points; the end screen names the most liked player. The game master role moves to the next player after every round, and there are as many rounds as players (at least 3).

## Half Right

*How sure are you, really?* 3–10 players, styled like a typed quiz card: a grey cover, ruled index cards, and rubber-stamp chips. The tile links to `#halfright` (the internal game id is still `sure`, and `#sure` still works).

1. **Write a stumper:** everyone writes a hard trivia question, and its answer, that they think about half the table can answer (say, "Who was the Beatles' original drummer?" or "Which man has won the most Grand Slam singles titles?"). The questions are asked in random order, one per player.
2. **Bet your confidence:** each player has N chips in their color, numbered 1 to N (N = the number of players). For each question, everyone except its author types an answer and bets one unused chip: high for sure, low for not so sure. Each chip can be bet only once.
3. **Check:** the author sees the answers, pre-marked right or wrong by fuzzy matching (tidied spelling, small typos, a surname alone, the whole answer inside a longer one; numbers must be exact; see `sure.js`), and taps ✓ or ✗ to overrule any call before revealing. If the author has left, the host checks instead.
4. **Score:** right keeps the chip, worth its number in points; wrong loses it. The author scores **N points** if exactly half the players who answered got it right (with an odd number answering, either count nearest half earns it), and **loses N** if everyone got it or nobody did. (With only one player answering, the author scores nothing either way.)
5. **Challenge a wrong answer key:** at the reveal, the author can admit their answer was wrong, or any other player can challenge it (once each per question). If everyone but the author agrees (at least two players), the question is cancelled: every chip bet on it goes back to its owner, and the author loses N in place of any bonus. One "It stands" ends the challenge, and so does a minute without everyone agreeing (`SURE_CHALLENGE_MS`). The game doesn't move on while a challenge is open.

**AI checking (optional).** With an `ANTHROPIC_API_KEY` on the server, Claude Haiku 5.5 helps in two places (see `sure-ai.js`): it warns a writer, privately, if their answer looks wrong before the game starts (they can keep it), and it marks answers that aren't a plain match, so nicknames and different wording count. The author still has the last word. Without a key, or if a check fails or takes over 6 seconds, the spelling match is used instead. Questions and answers are sent to Anthropic, without names; the lobby says so. On Cloud Run the key is a Secret Manager secret, attached with `--update-secrets ANTHROPIC_API_KEY=…`; it never belongs in this repo. `SURE_AI_MAX_PER_DAY` (3000) caps the calls each server makes in a day.

The game ends after every question has been asked, and the highest total wins. (The original draft ended the game at N² points, but no one can reach that: the most anyone can score is the N−1 highest chips plus one bonus of N. Scores can go below zero.)

## nom de plume

*Who's behind the words?* A game by Aaron, Alexander & Rowan for 3–10 players (the printed game is for 6–10). The first player to collect **2n paperclips** wins, where *n* is the number of players.

1. **Prompts:** the printed game has a deck of cards; here, everyone starts by inventing a prompt instead, for example "Worst pickup line ever", "Something you don't want to hear your partner say", "I'm not a conspiracy theorist, but…" or "Like Ma used to say…". The prompts are shuffled into a deck nobody can see. When the deck runs out, everyone invents another.
2. **Selection:** each round draws one prompt from the deck at random, and whoever wrote it is the dealer. Everyone wrote one, so everyone deals once before the deck runs out.
3. **Writing:** everyone, dealer included, secretly writes a response. Lies and jokes are fine: deception is part of the game.
4. **Reading:** the responses appear on every screen, shuffled and anonymous.
5. **Guessing:** starting left of the dealer, the guesser taps a response, then who they think wrote it. Right: a paperclip, that author is identified, and the guesser goes again. Wrong: the turn passes clockwise, and that match is crossed off. Once a player has been identified, they can't guess for the rest of the round. The round ends when at most one response is left unidentified; then every author is revealed, and the next prompt is drawn.

**Playing with a bot:** once two people are in the lobby, the game master can add one bot, *ghostwriter*, so two people are enough for a game. It's Claude Haiku 5.5 (`plume-bot.js`), and it invents prompts, deals, writes and guesses. It's given only what a player could see: the responses without their authors, and who wrote what in finished rounds, with players as "Player 1", "Player 2" and so on (names are never sent). It waits at least 5 seconds before each move (`PLUME_BOT_MS`), and if Claude can't be reached it uses stock lines and random guesses. Like Half Right's AI checking, it needs `ANTHROPIC_API_KEY`; both go through `ai.js` and share its daily cap.

The game has its own look, taken from the printed rules: gray and white, typewriter type, blue headings and the lined-paper ghost. Each device keeps a Hall of Fame (name, score, date).

## Simpatico

A game by Alexander and Rowan for 4–6 players: *find out who your real friends are!* Everyone starts with 10 tokens in their own color (the printed game has 15; 10 makes for a shorter game). The host picks the most unusual player to deal first (or leaves it to chance), and the deal then goes around in join order.

Each turn a wheel on screen cycles through the three activities and lands on one at random (the printed game rolls a die), and a statement card is drawn. Nobody has to tap anything to start a turn. Everyone answers with one of six answer cards, from **strongly disagree** to **strongly agree** (there's no middle). What happens depends on the roll:

- **Match up** (self-reflection): everyone answers for themselves. Every two players who give the same answer exchange tokens.
- **Reputation** (self-perception): everyone else answers *about the dealer*: their view of the dealer, not what the dealer would say. Then the dealer, who hasn't seen the answers, predicts what each player said, and exchanges with each one they got right.
- **Other's shoes** (empathy): the dealer answers for themselves, and everyone else predicts that answer. The dealer exchanges with each one who got it.

After each turn the answers are revealed like a game show: one at a time around the table from the dealer's left, each after a drum roll, with the dealer's last (in other's shoes, everyone's guesses turn over quickly and the dealer's own answer gets the long roll). Friends in sync light up as they're found, and the tokens, the trays of tokens only change once the reveal is done (then the new tokens pop in), so nothing gives it away. When someone runs out of tokens, that round's results show as usual, and then the dealer (or the host) taps Final results: a drum roll, then the most simpatico pair with confetti, and a card of who ended up with whose tokens. Every screen runs the same timeline; anyone can skip ahead on their own screen, and a page opened mid-reveal shows it all at once. The big screen plays the sounds once they're turned on; with no big screen, the game master's phone does (the speaker in its top bar turns them off).

In an **exchange**, each player gives the other one of their own tokens, so two players always hold the same number of each other's tokens. As at a table, everyone can see each player's tray of 10 tokens: their own color running down and their friends' colors filling in. A card shows who holds the most of each player's tokens. After each turn everyone sees the answers and who exchanged, and the dealer (or the host) starts the next turn. The game ends when anyone runs out of tokens. The winner is the player holding the most tokens from any single opponent, which is always a pair: the two players who exchanged the most win together, and they're named the most simpatico.

The host chooses the style of play: **a bit of everything** (the wheel, as above) or just one of the three activities every turn, with no wheel. Games with strangers always use the wheel.

The host also chooses the question cards: **Personality** (199 cards: the October 2019 deck plus 40 printed with the values deck, inspired by the Myers-Briggs personality test), **Values & opinions** (129 cards, inspired by Gallup polls, on society, morals, politics and old sayings), or **Everything** (both shuffled together; the 11 cards in both decks appear once). The rules engine and both decks are in `simpatico.js`, with checks in `test/simpatico.test.js`.

## Any Four

Connect Four crossed with Tetris, and nobody owns a color. There are as many colors as players (red, yellow, blue, green, purple, orange, pink, teal, brown, white), and on your turn you pick **any** color and a column.

When **four or more of one color** line up (across, up and down, or diagonally), the line flashes three times and clears, and the discs above it fall. Whoever dropped the disc scores **the line's length**: 4 points for four in a row, 5 for five, and so on, no matter who placed the rest. If the falling discs form new lines, those clear too and also score for that player. Lines that cross clear together, and each scores in full. When the board fills up, the game is over and the highest score wins (a tie at the top is a draw).

**Together mode** (the game master picks it in the lobby): everyone is on one team, trying to fill the whole board **without** making four in a row of any color. A line that forms still clears and the discs above it fall, but that move costs the team one of its 3 hearts (a chain still costs just one). Fill the board and everyone wins; lose all three hearts and everyone loses.

The board grows with the group: 7×6 for two players, then two more columns and one more row for each extra player (9×7 for three, up to 23×14 for ten). On a computer, point at a column to preview your disc and click to drop it; on a phone, tap a column to preview and tap it again to drop.

## Saved games

Games are saved to Firestore as they change, so if the server restarts (Cloud Run stops idle servers, and every deploy restarts it), reloading the page picks up exactly where you were. Saved games are kept for a day. Locally, set `STORE_DIR` to save games as files; `test/restart.test.js` kills and restarts the server mid-game to check this.

## Big screen (optional)

Like Drawful, a game can run on a shared screen that everyone watches. On a laptop or TV, open the site and tap **Host on a big screen**. The screen shows a QR code, the join address and the game code. Players join on their phones, and **the first phone in becomes the game master**, who can hand the role to someone else in the lobby.

During the game, the big screen shows the leaderboard (rows slide as scores change), whether the buzzer is open, everyone's results, who got in, judging and chip progress, round breaks and a final podium. It plays sounds: the buzzer opening, someone getting in, right and wrong answers, and a fanfare at the end of a round. Click **Turn on sound** once, since browsers keep pages silent until you click. The screen doesn't play. More than one screen can watch the same game, and a refreshed screen reconnects on its own.

**Game-show reveals.** Results are turned over one at a time, with drum rolls, on every phone and the big screen together (the big screen plays the sounds once they're on): in library the fakes turn over least-fooling first, then the real answer gets the long roll; in nom de plume, the authors nobody found; in half right, the answer, then each bet, then how the writer did. Scores stay put until the reveal ends, then count up. In prisoner's dilemma, both choices drum face down, then flip together. Blackout drums "And the favorite is…" before the vote's winner, and consequences and exquisite corpse tick as each part unrolls on the big screen, with a chime at the end. Every game with a winner ends with a drum roll ("And the winner is…") before the winner, with confetti. Team games (any four together, anthill's team game) ask "How did the team do?" instead, and a loss gets a sad trombone and no confetti. Anyone can skip ahead on their own screen, and a page opened mid-reveal shows it all at once. (Simpatico's reveal is described above.)

Without a big screen, a game can still be started from a phone with *Start a new game*, as before.

## blackout

Erasure poems for 1–6 players. Everyone gets a page of about 200 words from a public-domain classic and blacks out words until a poem is left: touch a word to flip it, or swipe along a line. With three or more poems, they're shown one at a time, without names, and everyone guesses who wrote each one and rates its heat from one chili (mild) to five (blazin' hot). The poet picks too, so nobody can tell whose it is; their own picks don't count. Each chili is a point for the poet, and each right guess is 2 points for the guesser. The game moves on when everyone's in, and the game master can move on without someone. Then the poets are revealed one by one with a drum roll, and the poem with the most chilis on average is the hottest. With one or two poems there's no judging. Any finished page can be saved as a picture.

The 105 pages, from 32 books published before 1930, are in `classics.json`, taken from [Standard Ebooks](https://standardebooks.org)' editions. `blackout.js` sets their line breaks, so a poem keeps its shape on every screen.

### The anthology

After each round, everyone is invited to put their poem in the anthology (`#anthology`), where any visitor can read it and give it a heart (one per browser, and not your own). Poems are signed with a first initial, never a name. Claude reads each poem before it goes in, and sees only the poem. Readers can report one, which hides it from them and, after three reports, from everyone. Poets can take theirs out.

`anthology.js` has the rules. Poems are kept in the `anthology` collection in Firestore. To remove one, delete its record; to bring back one that was reported unfairly, add the field `approved: true`.

## consequences and exquisite corpse

Two games for 2–8 players where pages go around the table. Everyone starts one, and they all move on together, so nobody waits for a turn. `pass.js` has the rules for both.

- **consequences** is for drawing. You have 60 seconds, three colors and no eraser, and you see only the bottom tenth of the part before yours. Drawings have 3 to 6 parts. At the end each one unrolls, and can be saved as a picture.
- **exquisite corpse** is for stories, one sentence at a time. The host chooses whether you see everything so far or only the last line. Everyone writes equally often. Each sentence gets 60 seconds: when time's up, whatever's typed goes on as it is, and a blank page stays blank. The game master can also move on without someone slow.

The server sends each phone only what that player may see: it cuts the strip out of the drawing itself. Both are for friends with a code, not for strangers.

## Playing with anyone

Any Four, Anthill, Prisoner's Dilemma and Simpatico can be played with other visitors: *Find players online* puts you in a waiting room. It starts by itself when it's full (2 for Prisoner's Dilemma, 4 for the others). Any Four and Anthill also start 20 seconds after a second player arrives. There's no game master. These games need no typing, and strangers see only animal names, never typed names or drawings. Each move has a 60-second limit; someone who runs out loses their seat, and the game ends if only one player is left. Simpatico uses the personality deck and moves to the next turn by itself.

## Removing a player

*Remove a player* at the bottom of the screen starts a vote. A quarter of the players (to the nearest whole number), and never fewer than two, is enough: 2 votes with up to 9 players, 3 with 10 to 13. The player isn't told about the vote, and nobody sees who voted. With friends, the game master can also remove someone directly, except in Library once it's going. A removed player's name, drawing and words disappear, and they can't rejoin that game from the same browser. In a two-player game, just leave. *Report a problem* (on the homepage, each game's page and this dialog) shows an email address once the visitor has circled the right picture, to keep out address-collecting robots (`human.js`). The address is the server's `REPORT_EMAIL` setting, spelled out ("name at place dot edu"); never put it in this repo.

## Security

Everything a visitor sends is checked on the server, and text is escaped on the page. A content security policy (the same in `server.js` and `firebase.json`) lets only our own script files run, so keep scripts out of `index.html`. New games, wrong codes and messages are rate-limited. `test/security.test.js` covers all of this.

## EWP mode (hidden)

Each game looks like its own piece of print: Buzzer is a letterpress fight poster, Library a green cloth book with catalog cards, Anthill a naturalist's field guide, Prisoner's Dilemma a police height chart, Any Four a 1970s toy box, and Simpatico its printed booklet. In `public/index.html` (the page and its styles; the code is in `public/app.js`), `body.print` holds what they share and `body.<game>` sets each one's paper, inks and type.

Type the Konami code (↑ ↑ ↓ ↓ ← → ← → B A) to switch to a plain, professional look for class: NYU Expository Writing Program branding, NYU purple, Montserrat and simple white cards. On a phone, swipe up, up, down, down, left, right, left, right anywhere outside the buzzer or drawing pad, then tap twice. Do it again to switch back.

- On the **big screen** or the **game master's phone**, the switch applies to the whole game, and every player's phone follows. The QR code and invite link then carry `&theme=ewp`, so students land on the EWP version.
- On anyone else's phone, it changes only that phone when it isn't in a game.
- A link with `?theme=ewp` also turns it on for that device.

## Scoring modes

The game master picks one in the lobby:

- **Value after** (the default): when an answer is judged correct, every other player spends a chip, and the answerer earns the average. This is the flow described below.
- **Value before**: the game master reads the question and taps **Set value**. Every player secretly spends a chip, and the question is worth the average ("This question is worth 6.3 points"). The game master then opens the buzzer. A correct answer earns that value right away. A wrong answer still costs 3, and the question keeps its value if the game master reopens it. Since everyone spends a chip on every question, everyone runs out together, so each round is 10 questions. The game master can cancel a pricing before it finishes, and nobody's chip is used.

- **Same value**: every question is worth the same number of points (the game master sets it in the lobby; 5 by default). No chips.
- **Climbing**: question 1 is worth 1 point, question 2 is worth 2, and so on, starting over each round. No chips.

In the two no-chip modes, each round is 10 questions (`QUESTIONS_PER_ROUND`). Tapping *Open* starts the next question. After a wrong answer or a miss, the game master can reopen the same question at the same value, or skip to the next one.

Scores animate when they change, on phones and on the big screen: the number counts to its new value, the row pulses, and the gain or loss floats up.

## How a game works

A game has three rounds. Before each round, the game master picks how players buzz in:

- **Classic:** the first to buzz wins.
- **Half second:** hold the button down for as close to exactly half a second as you can, then let go.
- **Circle:** draw the most perfect circle you can, in one stroke.

If the game master doesn't change the picks, round 1 is Half second, round 2 is Circle and round 3 is Classic. The same style can be used more than once.


1. **Lobby.** One person taps *Start a new game* and gets a 4-letter code. Whoever creates the room is the **game master** (shown with a crown). The game master hosts and doesn't play: they read the questions, start games and rematches, open the buzzer for each question and void bad buzzes. They don't buzz, vote, spend chips or appear on the scoreboard. Everyone else joins with the code and a name. Before joining, everyone (the game master too) must draw their profile picture, Drawful-style: two randomly assigned inks, and no eraser, undo or clear. The ink is a thick, slightly grainy crayon, translucent so it gets darker where strokes cross. The game master starts the game once at least 2 players (not counting the game master) are in.
2. **Open the buzzer.** The game master reads a question out loud and taps *Open* the instant they finish the last word. The buzzer appears on every phone right away. It never opens by itself.
3. **Buzz in.** In *Classic*, the first buzz to reach the server wins outright and judging starts right away. In *Half second*: each player gets one press, trying to hold the button for exactly 0.5 s. Once everyone has let go, or 3 seconds after the first player lets go, the hold closest to 0.5 s wins. An exact tie goes to whoever finished first. A hold more than 0.25 s off (under 0.25 s or over 0.75 s) doesn't count; if nobody is that close, nobody answers, and the game master can reopen the buzzer for the same question. Players who don't press are simply out for that question, with no penalty. Each phone times its own press, so Wi-Fi lag doesn't count against you. On a laptop, the spacebar works as the button.
   - **In *Circle*** you draw one circle instead. The server scores it as *roundness × ends meet × goes around*: roundness is 1 − (widest − narrowest radius) ÷ average radius, ends meet is 1 minus the gap between your start and end as a share of the circumference, and goes around is how much of a full turn the stroke covers. Others get 5 seconds after the first circle comes in. The highest score wins, and under 25% doesn't count.
   - **Results:** before anyone answers, everyone sees each player's result for 6 seconds (their time, or their drawing and score) and who got in. The game master can skip ahead. Then the winner answers out loud.
4. **Judge.** Every other player votes *Correct* or *Wrong*:
   - **Majority wrong:** the answerer loses 3 points. The game master can reopen the buzzer for the same question, or move on.
   - **Tie:** a random player who didn't buzz in decides.
   - **Majority correct:** go to step 5.
5. **Spend.** Each player starts with one chip of each value from 1 to 10. When an answer is judged correct, every other player spends one unused chip, and the answerer earns the average of the chips spent.
   - **Bad sport:** voting Wrong when the majority votes Correct counts as a strike. At 3 strikes you get a warning, and everyone sees a warning next to your name. At 5 you lose half your points, and the count starts over. A tie broken by a random player doesn't count, and this can only happen with 4 or more players.
   After the chips are in, the question is over, and the buzzer stays closed until the game master opens it for the next one.
6. **Void.** If someone buzzes before a question was asked, or anything else goes wrong, the game master can tap *Void this buzz* at any point before the chips are in. Nobody's points, chips or bad-sport strikes change, and the buzzer stays closed until the game master opens it again.
7. **Next round.** A round ends as soon as any player has spent their last chip. Everyone gets a fresh set of chips, scores carry over, and the game master picks the next round's buzz style and starts it.
8. **Game over** when a player spends their last chip in round 3. The game master can then start a rematch with the same players.

The questions themselves happen in real life. The app only handles buzzing and scoring.

If someone refreshes or loses signal, they have 30 seconds to reconnect to the same seat before the game moves on without them. If the game master leaves for good, the role passes to the next player, who stops playing and takes over hosting.

## Run locally

```bash
npm install
npm start
```

Open <http://localhost:3000>. To join from phones on the same Wi-Fi, use your computer's LAN address, such as `http://192.168.1.20:3000`.

```bash
npm test
```

The test starts its own server and plays full scripted games.

## Deploy

**Live at <https://xandyland.web.app>.** The old addresses, `halfsecond.web.app` and `halfsecond-97b54.web.app`, forward there, keeping the game code in shared links.

- **The page** (`public/`) is on Firebase Hosting and deploys to the sites listed in `firebase.json`.
- **The game server** runs on Cloud Run at `https://halfsecond-114012069888.us-east1.run.app`, as one instance with session affinity, so every player shares the same in-memory games.
- `public/config.js` points the page at the server, but only when the page is served from the Firebase domains.

To deploy changes, use the server command for changes to `server.js` and the hosting command for changes to `public/`:

```bash
gcloud run deploy halfsecond --source . --region us-east1 --allow-unauthenticated --max-instances 1 --session-affinity --timeout 3600 --memory 512Mi --concurrency 1000
```

```bash
firebase deploy --only hosting
```

Cloud Run scales to zero when nobody is playing, so the first visit after a quiet spell takes a few seconds. Games are kept in memory, so redeploying the server ends any game in progress. Each connection lasts at most 60 minutes (`--timeout 3600`); after that the phone reconnects to the same seat automatically.

## Settings (environment variables)

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `BUZZ_WINDOW_MS` | `3000` | Half second style: how long others have after the first player lets go |
| `MAX_OFF_MS` | `250` | How far from 0.5 s a hold can be and still count |
| `CIRCLE_WINDOW_MS` | `5000` | Circle style: how long others have to draw after the first circle |
| `MIN_CIRCLE_SCORE` | `25` | Circle style: the lowest circle score that counts |
| `QUESTIONS_PER_ROUND` | `10` | Same value and Climbing modes: questions per round |
| `LIB_SHOW_ALL_MS` / `LIB_FLASH_MS` | `6000` / `4500` | Library: how long all answers, then each answer, are shown |
| `REVEAL_MS` | `6000` | How long everyone's results are shown before judging |
| `RECONNECT_GRACE_MS` | `30000` | How long a dropped player keeps their seat |
| `ALLOWED_ORIGINS` | both sites' `.web.app` and `.firebaseapp.com` addresses | Comma-separated origins allowed to connect from another host |
