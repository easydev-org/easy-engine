# split deployment (client + independent server)

Two separately deployable artifacts produced by `bundle.sh --mode split`:

- `client/`  — the static web build (card game). Open `index.html?server=ws://<host>:<port>/&room=<id>`.
              It renders only; all rules/state are authoritative on the server.
- `server/`  — the authoritative Node + TypeScript server (imports the same `cardrules`).
              `cd server && npm install && npm start`  (env `PORT`, default 8093).

They share one rules module, so there is no rule drift. This is the "front-end + back-end packaged
separately" mode; the default `--mode merged` builds self-contained client-only demos (local AI).
