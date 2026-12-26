# Tactics server

An optional local decision server for the game's Tactical AI. It loads an MLX build of bison-1 or groundhog-1 on Apple
Silicon and answers the game's squad questions (`order`, `aggression`). The game plays the same without it.

- Listens on `127.0.0.1` only (no option to change that), port 8765 by default. Requests whose `Host` is not
  `127.0.0.1:<port>` or `localhost:<port>`, or whose `Origin` is not allowed, get 403.
- `GET /health` and `POST /v1/systemone` (`{state, questions}` in, the model card's answer shape out; body at most 64 KiB).
- `POST /v1/log`: dev telemetry, appended to a run log (see Run logs); 204, no body.
- CORS only for the game's dev origins, `http://localhost:5173` and `http://127.0.0.1:5173` (`--origin` replaces them; repeat it for every origin you need, the dev ones included).
  An `--origin` must match the `Origin` the browser sends exactly: scheme, host in lowercase and port (browsers leave
  out a scheme's default port); a trailing slash is dropped.
- One engine thread loads the model and runs one decision at a time: with groundhog-1 a median of 0.96 s (p95 1.08 s)
  on an Apple M2 Max, with bison-1 6.06 s (p95 7.69 s), see Benchmark. At most 4 wait; more get 503 `busy`, and a
  request that waits over 3 s (the game's own timeout) gets 503 `timeout`.
- MLX runs a model only on the thread that loaded it (a decide on another thread raises "There is no Stream(gpu, 1) in
  current thread"), so the server keeps load and decide on that one engine thread.

**Trust:** the server runs Python code from the model repo's `engine/` folder (it imports only that package from the
repo, and never puts the repo on `sys.path`). Only use a model repo you trust, at a revision you have checked. The
revisions used and benchmarked here (2026-12-11):

- `pratikgx/groundhog-1-MLX-4bit` at `a9674bc5a16ccad90d23a60ef1a54f7105479989`
- `pratikgx/bison-1-MLX-4bit` at `700f4816253e26a75d41c2d2ce3958bd82c7ee18`

## Install

```bash
cd tools/tactics-server
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

## Download a model

Models live outside the repo, in `<models dir>/<org>/<repo>` (any directory of yours). Use groundhog-1 (about 13 GB;
see Benchmark for why), pinned to the revision named under Trust:

```bash
hf download pratikgx/groundhog-1-MLX-4bit --revision a9674bc5a16ccad90d23a60ef1a54f7105479989 \
  --local-dir "<models dir>/pratikgx/groundhog-1-MLX-4bit"
```

`pratikgx/bison-1-MLX-4bit` (16.1 GiB, 17.3 GB; `--revision 700f4816253e26a75d41c2d2ce3958bd82c7ee18`) is an option
only for machines fast enough to answer within the game's 3 s timeout; on an M2 Max it is not.

## Run

```bash
WOLFS_TACTICS_MODEL="<models dir>/pratikgx/groundhog-1-MLX-4bit" python3 server.py
# or: python3 server.py --model <path> [--port 8765] [--origin URL ...]
```

Loading takes a while; the server prints `serving ...` when it is ready. Then in the game open Options and switch
Tactical AI on; the status line should read "Local AI connected".

- With the dev server (`http://localhost:5173`) the page and the server are both on loopback, so Chrome should not
  ask about local network access. The prompt matters only for a page served from another address: allow it there.
  If it was blocked, the game shows "Browser blocked local access"; reset the permission in the site settings.
- Safari is not supported.

## Run logs

`POST /v1/log` appends the game's dev telemetry to a JSONL file, one per server start:
`tools/tactics-server/runs/<YYYYMMDD-HHMMSS>.jsonl` (the server's start time, local time). `--runs DIR` puts the files
in another directory. The directory and the file are created only when the first line is written; the name never
depends on anything the page sends. `runs/` is git-ignored.

- A message is a JSON object (body at most 64 KiB) with `v` = `1`, `type` one of `decision`, `outcome`, `lifetime`,
  `run`, `status`, and `session` = 1 to 64 letters, digits or dashes. `status` messages get 204 and are not written.
- Answers: 204 on success; 400 not such a message (or not JSON); 411 no `Content-Length`; 413 a body over 64 KiB;
  403 a foreign `Host` or `Origin`; 405 a method other than `POST` or `OPTIONS`; 507 log full; 500 a disk error.
- Each line is the message as compact, ASCII-only JSON plus `received`, the server's UTC time with milliseconds
  (`2026-12-14T12:00:01.234Z`; it replaces a `received` the page sent), flushed at once. Entries from concurrent
  requests never interleave.
- A file stops at 50 MiB: a line that would take it over gets 507 `{"error": "log full"}` and nothing is written.
  Restart the server to start a new file. A file removed or moved away while the server runs is not written to any
  more: the next line creates the file again at the same path. A disk error (a write that makes no progress counts as one) gets 500 and one
  line on stderr, never the message; any part of the line already written is cut off again. If even that cut fails,
  the part stays as one broken line, but the next entry starts on a new line, so it is never merged into it.
- Logging runs on the request thread, so it never waits behind a decision. The same `Host`/`Origin` checks and CORS
  apply as for the other endpoints.
- Only `?dev` sessions of the game send logs.

## Report

From the repo root (stdlib only):

```bash
python3 tools/tactics-server/report.py tools/tactics-server/runs/*.jsonl [--json]
```

Pass only the run logs of the A/B sessions. Every file given is pooled, so a log from before a prompt or filter change
(for example the v1-only logs from before the v2 prompt, or from before squads were asked only in contact) would mix
older decisions into the comparison: move those files out of `runs/` first, or name the A/B files one by one.

It joins each `outcome` to its `decision` by session and decision id; an outcome still unpaired joins on session,
squad and tick over every decision (an outcome with an id only takes a decision without one), each decision at most
once. A file given twice (same real path) is read once. It prints:

- a table by prompt version x drawn order x what the squad knew of the player when it asked (`inSight`: the request
  had `playerSeenAt`; `outOfSight`: a member had a `lastSeen`; `never`; `unknown`: no decision record): n, mean
  `score`, player kills;
- per version: n, mean score +/- 1.96 * sd / sqrt(n), the enemies' mean lifetime from first contact in seconds (60
  ticks/s), the share of them that died and the player deaths its squads caused; with exactly two versions, the
  difference of the means with its interval; the player deaths no version got (runs that died minus the attributed
  ones, never below 0). Every version with n < 10 gets a `WARNING` line;
- runs by level: the number of runs, the mean player damage per run by enemy kind (guard, soldier, dog, officer, boss;
  over the runs that carry `damageByKind`, a kind a run lacks counts 0) and the mean boss fight in seconds from his
  activation (over the runs that have `bossFightTicks`). Run records from before these fields still count as runs;
- counts of skipped malformed lines, decisions without an outcome (the page closed before its window ended, or the
  outcome was not logged) and outcomes without a decision.

`--json` prints the same as one JSON object (`unattributedPlayerDeaths` for the deaths no version got, `runsByLevel`
for the runs by level). A file it cannot read exits 2. Strings from the logs (versions, orders, run results, level
names, enemy kinds) are printed with every non-printable character as `?`, so a log line cannot drive the terminal.

Lifetime is reported per version only: lifetime records carry no order and no visibility, so the version x order x
visibility table has n, mean score and player kills only. The +/- 1.96 * sd / sqrt(n) interval treats decisions as
independent and is optimistic: decisions within one run are correlated, and windows cut short (`reason` other than
`ttl`) are mixed with full ones.

## Benchmark

Times real decisions on three requests saved from the game (`fixtures/*.json`: a lone guard in chase, an alerted pair
that heard shots, a pair with the alarm on and one member dead). In the venv, from `tools/tactics-server`:

```bash
python3 bench.py --model "<models dir>/pratikgx/groundhog-1-MLX-4bit" [--n 20] [--fixtures DIR] [--json]
# the same three situations asked with the v2 prompt:
python3 bench.py --model "<models dir>/pratikgx/groundhog-1-MLX-4bit" --fixtures fixtures-v2 [--n 20] [--json]
```

From the repo root the v2 directory is `--fixtures tools/tactics-server/fixtures-v2`.

`--model` defaults to `$WOLFS_TACTICS_MODEL`. It loads the model as the server does (nothing is printed while it
loads), runs 1 warmup decision and then `n` timed ones, cycling through the fixtures in name order, and prints the
model name, `n`, the median, p95 (nearest rank), min and max in seconds, the mean input tokens and the first fixture's
`order` and `aggression` answers with their top probabilities as a sanity check. `--json` prints the same as one JSON
object. A missing model or fixture directory exits 2, a load failure prints one line and exits 1.

The fixtures are written by `tests/tactics/benchFixtures.test.ts`, which fails when they differ from what
`buildRequest` gives today; regenerate them from the repo root with
`WRITE_FIXTURES=1 npx vitest run tests/tactics/benchFixtures.test.ts`. `fixtures-v2/*.json` are the same worlds
asked with `PROMPTS.v2` (the state differs only in `situation`; the questions carry v2's instructions and criteria), written by `tests/tactics/benchFixturesV2.test.ts`
(`WRITE_FIXTURES=1 npx vitest run tests/tactics/benchFixturesV2.test.ts`), whose worlds live in
`tests/tactics/benchWorlds.ts`; it also checks that those worlds still give the v1 fixtures. Since AI-PROMPT Task 6b the fixtures' order criteria list only the
orders the squad can carry out (two of the three lost `raiseAlarm`), so bench numbers from before are not directly
comparable.

### Results

Apple M2 Max, 64 GB; `--n 20` after 1 warmup on the 3 fixtures, about 497 input tokens per request on average:

| Model | Median | p95 | Load |
|---|---|---|---|
| `groundhog-1-MLX-4bit` | 0.958 s | 1.082 s | 5.8 s |
| `bison-1-MLX-4bit` | 6.057 s | 7.691 s | 7.8 s |

**Choice: groundhog-1.** The rule was bison-1 only if its median is at most 2 s. bison-1 is also over the game's 3 s
request timeout, so on this machine it would never answer in time. Use bison-1 only on a machine where it benchmarks
well under 3 s.

## Test

From the repo root (stdlib only, a fake engine, no mlx or model needed):

```bash
python3 -m unittest tools/tactics-server/test_server.py tools/tactics-server/test_bench.py tools/tactics-server/test_report.py
```

`npm test` does not run these.
