# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/ekohsndoko-star/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/ekohsndoko-star/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token Launch Radar ranks all 758 protocols in the sealed DefiLlama snapshot by the implied value of a token if the protocol issued one — 20,000 × TVL^0.55, adjusted for seven-day growth, age listed, multi-chain reach, and category value capture, with a 95% haircut where a token already trades or where the protocol is one the snapshot's own watchlist rule leaves out (an exchange product, a wrapped or staked product, a version-marked deployment, or a bridge, staking or CEX venue) — and gives every protocol a concrete five-step farm plan with real amounts and timeframes. "No token" here always means the snapshot records no token; the record is not proof that no token exists. The dashboard is a sortable, filterable board with a detail view for each protocol that shows its farm steps and the model's working, served as plain static files with no network requests.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
# then open out/dashboard/index.html (data.js is written beside it)
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=pvs15004&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
