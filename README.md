# MTG Table — peer-to-peer edition (`p2p-direct` branch)

A two-screen Magic: The Gathering tabletop where **the tablet runs the game** and **the phone connects to it directly**. There is no game server: this branch is a plain static website you can host anywhere for free. Card images and rules text still load from [Scryfall](https://scryfall.com) over the internet.

> The `main` branch is the original version with a Node.js server holding the game.

## How the devices connect

Browsers can't link to each other over Bluetooth. Web Bluetooth only lets a page connect *to* a Bluetooth device (a heart-rate strap, a smart bulb), never act as one, and Safari on iPad/iPhone doesn't support it at all. So this edition uses **WebRTC**, the same browser technology video calls use, to open a direct peer-to-peer data channel between the tablet and the phone:

1. The tablet registers its room (for example `K7M2Q`) with the free public [PeerJS](https://peerjs.com) broker.
2. The phone scans the tablet's QR code and asks the broker to introduce it to that room.
3. From then on, every move travels directly between the two devices. The broker only did the introduction.

Works on the same Wi-Fi and usually across different networks too (e.g. phone on mobile data), since PeerJS includes free relay servers for networks that block direct links.

## Screens

- **Tablet (board):** load your deck here, then scan the QR code with your phone. Drag cards, pinch a card to resize it, pinch the felt to resize every card, **double-tap (or double-click) to tap/untap**, long-press for counters, flip/transform, face-down, token copies and moves. Drop cards on **Hand, Graveyard, Exile, Command**. Tap Graveyard / Exile / Command to drag cards back out.
  - While you search, scry, surveil, look at the top cards or pick a token on the phone, the board shows what you're doing ("Searching the library…"). Tap it to hide it, or turn it off in Settings.
- **Phone (controller):** your hand and every zone, plus draw, next turn, scry, surveil, look at top X, reveal, mill, exile top X, search, shuffle, tokens, mulligan, new game, life and poison, undo and a game log.
  - **Hand layout:** *Separate* shows a grid; *Overlap* shows one fanned row. Slide a finger along the fan to lift each card, then tap to play it.
  - **Battlefield → Table:** a private map of the board, laid out exactly as on the tablet. Pinch to zoom, drag to look around and tap a card to read it or act on it. Nobody watching the tablet can tell what you're looking at.

### Board settings (gear icon)

- **How you play:** *Phone is my hand*, or *Solitaire on this tablet* (see below).
- **Zone placement:** Hand, Graveyard, Exile and Command along the top, in a column on the left or right, or split, with Hand and Command on one side and Graveyard and Exile on the other.
- Tap with a double or single tap, show or hide the phone activity, load a deck, start a new game.
- **End game:** finishes the game, deletes it from the tablet, removes it from the recent tables list and disconnects the phone (which shows "This game has ended").

### Solitaire (one device)

No phone needed. Your hand runs along the bottom of the table: drag a card up to play it, drop a card from the table onto it to return it to your hand, or tap a card for options. The **Hand & deck** button (bottom right, or tap the Hand zone) slides in the full phone controller with draw, scry, search, tokens and everything else. It runs on the tablet itself with no network. You can switch modes at any time, even mid-game.

### Saved games

The game is saved in the tablet's browser storage, so reloading the tablet (or closing and reopening it) keeps your game. The phone reconnects on its own. The start page lists recent tables to resume, with a × to remove one. The tablet keeps the six most recent; older ones are deleted automatically so storage never fills up.

## Run it locally

```bash
cd mtg-table
npm start
```

No `npm install` needed: the two browser libraries are already in `public/vendor/`. Open the printed network address (e.g. `http://192.168.0.224:3000`) on the tablet and tap **Start a new table**.

## Host it for free

Upload the **`public/` folder** to any static host — nothing else is needed:

- **GitHub Pages:** push this repo to GitHub. The included workflow (`.github/workflows/pages.yml`) publishes `public/` whenever `p2p-direct` is pushed. In the repo's *Settings → Pages*, set *Source* to **GitHub Actions**. Pages normally only deploys from the default branch, so either make `p2p-direct` the default branch or allow it under *Settings → Environments → github-pages*.
- **Cloudflare Pages** or **Netlify:** create a site from the repo with no build command and `public` as the output folder.

Static hosts don't sleep, so there's no cold start.

## Loading a deck

On your Moxfield deck page choose **More → Export → Copy plain text** (or *Copy for MTGA*) and paste it on the tablet. Put commanders under a `Commander` heading, or after a blank line at the end. Moxfield doesn't let web pages read deck links directly, so links won't work in this edition.

## Notes and limits

- The PeerJS broker is a free community service with no uptime guarantee. If it's down, the tablet still works but the phone can't connect until it's back.
- Anyone who knows your room code can connect as a controller. Room codes are random, but don't share them.
- Undo history lives in the tablet's memory, so a reload clears it (the game itself is kept).
- Updating the vendored libraries: `npm install` then `npm run vendor`.
