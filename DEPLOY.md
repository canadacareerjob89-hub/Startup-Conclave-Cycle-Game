# Deploying to GitHub, Vercel and Neon (new accounts)

Target accounts: GitHub `canadacareerjob89-hub`, then Vercel (import from that GitHub), then Neon for the database.
The code is ready; these steps need someone logged in to those accounts. **Nothing has been deployed yet.**

There are two versions. Do Part 1 first; Part 2 builds on it.

| | Part 1: test version | Part 2: live event-pass sign-in |
|---|---|---|
| Players | Keyboard riders (W / Shift / S and arrows), sign-in only inside one browser | Real QR sign-in through the central auth service, riders still on the keyboard |
| Needs | GitHub + Vercel | + Neon database + the game secret |
| Secret needed | none | `CYCLING_GAME_SECRET` (from the auth admin) |

Real bikes cannot be read from Vercel (a website cannot see a USB port). Bikes always need the EXE on the TV computer.

## 1. Put the code on GitHub

Create an empty repository under `canadacareerjob89-hub` (for example `cycling-power-challenge`; private is fine), then from this
folder:

```
git init -b main
git config user.name  "your name for this account"
git config user.email "the email of that GitHub account"
git add .
git status
```

Check that `git status` does **not** list `auth.env`, `dist/`, `node_modules/`, `data/`, `handover*` or any `.exe`/`.zip`.
(`.gitignore` already excludes them; the dry run found 44 source files and no secret.) Then:

```
git commit -m "Cycling Power Challenge"
git remote add origin https://github.com/canadacareerjob89-hub/cycling-power-challenge.git
git push -u origin main
```

Sign in to GitHub in the window that appears, using the `canadacareerjob89-hub` account. Never commit `auth.env`.

## 2. Part 1: Vercel test version (no database, no secret)

1. In Vercel (logged in to the account that should own it): **Add New > Project > Import** the GitHub repository.
   If Vercel cannot see it, install the Vercel GitHub app for `canadacareerjob89-hub` and allow that repository.
2. Framework preset **Other**. Leave Build Command and Output Directory empty; `vercel.json` sets `public` already. Deploy.
3. Open the `*.vercel.app` address. You get the TV screen in **test mode** (yellow banner). Use the **Open sign-in in a
   new tab** links under the QR codes to register two riders in two tabs of the same browser, tap Ready, and race with the keys:
   Rider 1 **W** pedal, **Left Shift** sprint, **S** brake; Rider 2 **Up** / **Right Shift** / **Down**.

The test version keeps results in that browser only.

## 3. Part 2: live event-pass sign-in (Neon + secret)

### a) Neon database
1. In Neon (new account): create a project (Postgres 17 is fine). Copy the **connection string** (pooled is fine).
2. Either add it to Vercel by hand (below) or use Vercel > Storage > Neon, which adds `DATABASE_URL` for you.
3. The three tables (`cpc_bikes`, `cpc_board`, `cpc_races`) are created automatically on the first request.

### b) Environment variables in Vercel (Project > Settings > Environment Variables, for Production)

| Name | Value |
|---|---|
| `AUTH_BASE_URL` | `https://auth.srv1275499.hstgr.cloud` |
| `CYCLING_GAME_ID` | `cycling-power-challenge` (the id the auth admin registered) |
| `CYCLING_GAME_SECRET` | the game secret. **Whoever holds Vercel access types it in; do not send it in chat or commit it** |
| `DATABASE_URL` | the Neon connection string |

`GAME_ID` / `GAME_SECRET` are accepted too. Redeploy after changing variables (Deployments > the latest > Redeploy).

### c) Check it
1. Open `https://<your-project>.vercel.app/api/info`: it should say `"auth":true`.
2. Open the site: the QR codes now say "Scan with your event pass". Scan one with a registered test badge (ask the auth admin to
   import `TEST-` users). The name should appear on the TV, and when both bicycles are signed in the race starts.
3. Finish a race: `/api/board` shows the leaderboard, `/api/export.csv` downloads every race, and the auth admin should see
   the ended sessions with score (joules), result and stats.

## Things to know

- **How it stays live:** Vercel cannot push updates, so the TV page asks `/api/auth/state` about every 2 seconds. One open TV is
  about 43,000 function calls a day, fine for an event on the free plan.
- **Leave one TV page open** at the venue. Races are run by that browser page; the functions only keep sign-in and results.
- **Players need the TV to be reachable** only for the QR link they scan, which goes to the auth service, not to this site.
- **Phone page (`/join`)** is not used in this mode.
- **Local testing without deploying:** `node scripts/mock-auth.js` and
  `AUTH_BASE_URL=http://localhost:4010 GAME_ID=cycling-power-challenge GAME_SECRET=test-secret node scripts/dev-vercel.js`
  (needs `npm i --no-save @electric-sql/pglite`), then open `http://localhost:5240/?test=1`. This is how the live version was tested:
  against a stand-in auth service and an in-process Postgres, **not** against the real Neon database or the real auth service end to end.
- **Not yet confirmed against the real auth service:** how it names a signed-in player and the full result report (see `HANDOVER.md`).
