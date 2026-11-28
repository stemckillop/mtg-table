# MTG Table

A two-screen Magic: The Gathering tabletop. Your **tablet is the battlefield** and loads the deck. Your **phone is your hand and controller**.

- **Tablet (board):** load your deck here, then scan the QR code with your phone. On the battlefield: drag cards, pinch a card to resize it, pinch the felt to resize every card, **double-tap (or double-click) to tap/untap**, long-press for counters, flip/transform, face-down, token copies and moves. Four floating drop zones across the top — **Hand, Graveyard, Exile, Command** — send a card there when you drop it on them. Tap Graveyard / Exile / Command to open them and drag cards back onto the table.
- **Phone (controller):** your hand plus every zone, and the library tools — draw, draw X, next turn (untap + draw), scry, surveil, look at top X, reveal, mill, exile top X, search (tutor) with filters, shuffle, tokens (your deck's tokens, any Scryfall token, or custom), mulligan, new game, life and poison, undo and a game log.

## Run it on your computer

Needs Node.js 18 or newer.

```bash
cd mtg-table
npm install
npm start
```

The terminal prints a network address such as `http://192.168.0.224:3000`. Open it **on the tablet**, tap **Start a new table**, paste your deck, then scan the QR code with your phone. All devices must be on the same Wi-Fi. The first time, Windows may ask whether Node.js can accept connections: allow it on **private** networks.

Set `PORT=4000` (or similar) to use a different port.

## Host it for free (to test without your PC)

The app is a small Node.js server that uses WebSockets, so it needs a host that runs Node — static hosts like GitHub Pages, Netlify or Vercel won't work.

**Render (free web service)** — the closest fit:
1. Put the `mtg-table` folder in its own GitHub repository.
2. On render.com: New → Web Service → pick the repo. Build command `npm install`, start command `npm start`, instance type **Free**.
3. Open the `https://…onrender.com` address on the tablet.

Free Render services go to sleep after 15 minutes with no traffic and take about a minute to wake up. The server's disk is wiped when that happens, but **the tablet keeps a copy of the game and puts it back automatically** when it reconnects.

**Cloudflare quick tunnel** — instant, no account: run the app on your PC, install `cloudflared`, then run `cloudflared tunnel --url http://localhost:3000`. It prints a temporary `https://…trycloudflare.com` address that works from any network until you stop it.

Moxfield links will likely be refused from a hosted server too — paste the exported list instead (see below).

## Loading a deck

The most reliable way: on your Moxfield deck page choose **More → Export → Copy plain text** (or *Copy for MTGA*) and paste it on the tablet. Put commanders under a `Commander` heading, or after a blank line at the end of the list.

Pasting a public Moxfield link also works when Moxfield accepts the request, but Moxfield sometimes refuses requests from servers (HTTP 403). When that happens, the app says so and you can paste the list instead.

Card images and rules text come from [Scryfall](https://scryfall.com). An internet connection is needed.

## Notes

- Each room code is its own table. Several people can play at once on the same server, each in their own room.
- Game state is saved on the server in `data/rooms/` and on the tablet (browser storage). Undo history is kept in server memory only.
- Life, poison and card size are counters: undo leaves them as they are.
- Desktop shortcuts on the board: right-click a card for its menu, mouse wheel to resize, `U` to untap all, `Ctrl+Z` to undo, `+`/`-` to change card size.
