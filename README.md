# Half Second

A party buzzer for phones. Instead of racing to buzz first, you tap twice, trying to get exactly half a second between the taps. The closest player answers, and the other players judge the answer.

## How a game works

1. **Lobby.** One person taps *Start a new game* and gets a 4-letter code. Whoever creates the room is the **game master** 👑, who starts games and rematches. Everyone else joins with the code and a name. The game master starts the game once at least 2 players are in.
2. **Tap twice.** The buzzer appears on every phone at the same moment. Each player gets one double-tap, trying for exactly 0.5 s between taps. Once everyone has tapped, or 3 seconds after the first player finishes, the gap closest to 0.5 s wins. An exact tie goes to whoever finished first. Everyone sees each player's time, and the winner answers out loud. Each phone times its own taps, so Wi-Fi lag doesn't count against you.
3. **Judge.** Every other player votes *Correct* or *Wrong*:
   - **Majority wrong:** the answerer loses 3 points.
   - **Tie:** a random player who didn't buzz in decides.
   - **Majority correct:** go to step 4.
4. **Spend.** Each player starts with one chip of each value from 1 to 10. When an answer is judged correct, every other player spends one unused chip, and the answerer earns the average of the chips spent.
   - **Bad sport:** voting Wrong when the majority votes Correct counts as a strike. At 3 strikes you get a warning, and everyone sees a ⚠️ next to your name. At 5 you lose half your points, and the count starts over. A tie broken by a random player doesn't count, and this can only happen with 4 or more players.
5. **Reopen.** The buzzer returns after a random 3–5 seconds. The delay is the same for everyone.
6. **Game over** as soon as any player has spent their last chip. The game master can then start a rematch with the same players.

The questions themselves happen in real life. The app only handles buzzing and scoring.

If someone refreshes or loses signal, they have 30 seconds to reconnect to the same seat before the game moves on without them. If the game master leaves, the role passes to the next player.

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

The app needs an always-on Node server for its WebSockets, so a static host like GitHub Pages won't work. Any Node host will:

- **Render:** create a new Web Service from this repo with build command `npm install` and start command `npm start`. On the free tier the server sleeps when idle, so the first visit takes about 30 seconds.
- **Railway** or **Fly.io:** the same two commands. The server listens on the `PORT` environment variable.

Games are kept in memory, so restarting the server ends all games in progress.

## Settings (environment variables)

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `BUZZ_WINDOW_MS` | `3000` | How long others have to tap after the first double-tap |
| `REOPEN_MIN_MS` / `REOPEN_MAX_MS` | `3000` / `5000` | Random delay before the buzzer reopens |
| `RECONNECT_GRACE_MS` | `30000` | How long a dropped player keeps their seat |
