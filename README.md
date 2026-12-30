# Uncommon Ground — the rarest right answer wins

[![Made with pollinations.ai](https://raw.githubusercontent.com/pollinations/pollinations/main/packages/ui/src/brand/badge-made-with.svg)](https://pollinations.ai/?ref=badge)

**A daily rare-answer trivia game.** Three open questions, the same for everyone on a UTC day. Write the first valid answer that comes to mind; a Pollinations model marks it, then a fixed panel of 60 simulated neighbours shows how rare it was. The fewer neighbours who agree, the more points you score.

Try it at **[giel-arch.github.io/uncommon-ground](https://giel-arch.github.io/uncommon-ground/)**.

![Uncommon Ground with one rare and one common answer marked](docs/uncommon-ground.png)

## How it plays

1. **One edition per UTC day.** Every day picks three questions from three rotating pools of eight (24 questions in total), giving 512 distinct daily combinations before a repeat. The date and countdown to the next UTC midnight sit in the header.
2. **Free-text answers, marked by AI.** Each question accepts one answer up to 60 characters. `openai/gpt-5.4-nano` marks it in JSON mode as valid or invalid, maps it to one of the question's answer buckets (or `other` for a valid one-off), and gives a short friendly note. The answer is treated as data; the system prompt ignores instructions inside it. Invalid answers do not lock the question, up to three tries; valid answers lock immediately. Unreadable output, network errors or empty balances never burn a try.
3. **A fixed 60-person panel shows rarity.** Each question carries 60 simulated neighbours across its answer buckets, deterministically shuffled per edition and question. The same day and answer always produce the same crowd result for everyone. Choosing `other` matches zero neighbours.
4. **Rarer answers score more.** Points are `100 − 6 × neighbours who said the same`, floored at 0. A one-off answer scores 100; an answer shared with 14 neighbours scores 16. The three questions total 300, with a rank from Voice of the Crowd to One of a Kind.
5. **A shareable scorecard.** When all three questions are locked, the scorecard appears with a per-question breakdown, rank and a copyable plain-text score. Progress is stored in `localStorage` per edition, so reloading keeps the day's game.

The 60 neighbours are explicitly a simulated panel, not live players. With no backend of our own, a fixed shared panel is the fair way to give every player the same crowd response.

## Pollinations usage

- **Text model:** `openai/gpt-5.4-nano` (`paid_only: false`), called at
  `POST https://gen.pollinations.ai/v1/chat/completions` with
  `response_format: { type: "json_object" }`, low reasoning effort and a
  200-token cap. The default experience runs on quest credit.
- **Sign-in and billing:** the header embeds the official `<polli-connect>`
  widget from `@pollinations/ui` with `budget="1"` and `expiry="7"`. No App Key
  and no pasted API key: the visitor pays from their own Pollinations balance.
  If a balance notice arrives as plain text or as a 402, the app shows that
  notice directly.
- **Backend:** none besides Pollinations. The app is static HTML, CSS and ES
  modules with no build step and no network calls beyond the connect widget
  from jsDelivr, the Pollinations badge, and the chat completions endpoint.
- **Privacy:** answers and progress live in the tab's `localStorage` only.
  Submitted answers are sent to Pollinations for marking and are not stored by
  the app. Avoid including personal information in an answer.

## Run locally

No build step or dependencies are required. Serve the folder over HTTP (ES
modules do not run from `file://`):

```sh
npm run serve          # tiny zero-dependency static server on http://localhost:4176
```

Run the tests (Node 20+):

```sh
npm test
```

Generate the 1600×900 screenshot (`docs/uncommon-ground.png`) with Playwright.
The script runs the real app with stubbed account responses and fixture marker
verdicts for the current daily questions, so it needs no secret:

```sh
npm install --no-save playwright@1.66.1
npm run screenshot
```

To use a system Chromium instead, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to its
path and `SCREENSHOT_NO_SANDBOX=1` when the environment has no browser sandbox.

## Repository layout

```text
index.html                         page shell, connect widget, scorecard
styles.css                         forest-and-paper theme, responsive layout
app.js                             rendering, marking calls, storage, sharing
ground-logic.js                    questions, daily picker, panel, scoring, prompts
test/ground-logic.test.js          node:test suite for the pure rules
docs/uncommon-ground.png           1600×900 screenshot for the catalog listing
scripts/serve.mjs                  tiny static server
scripts/screenshot.mjs             Playwright screenshot script
```

## Quest

Built for Pollinations quest
[#23934 — Rarest right answer: a daily trivia game](https://github.com/pollinations/pollinations/issues/23934).

## License

[MIT](LICENSE)
