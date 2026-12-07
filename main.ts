// Token Launch Radar — an original entry for make.fun's token-radar-01 bounty.
//
// What this program does: it reads the sealed DefiLlama snapshot (758 protocols,
// as of 2026-11-14), scores every protocol by the implied value of a token IF the
// protocol issued one, writes the ranked board to board.json, writes the same rows
// as data.js for the dashboard page, copies dashboard/ and screenshots/ to the
// output directory, and writes dossier.json with make.fun's vendored library.
//
// The model (all of it from the snapshot's own figures — no hardcoded names, no
// outside data):
//   implied = 20,000 * TVL^0.55
//             * growth   — 1 + 0.6 * clamp(change_7d / 100, -0.30, +1.50); 1.0 when
//                          unreported. change_7d is in PER CENT in the snapshot
//                          (median -8.22, min -72.7, max +4448.5), so it is divided
//                          by 100 before clamping.
//             * age      — 1 + 0.06 * min(years listed, 4); 1.0 when listed_at is null
//             * chains   — 1 + 0.02 * min(chains - 1, 8)
//             * category — a value-capture multiplier per category (lending and
//                          exchanges of value score highest; thin wrappers and
//                          centralised venues score lowest)
//             * token    — 0.05 when the protocol already records a token
//                          (mcap_usd non-null): its launch value is already
//                          priced, so the radar's upside is small; 1.0 otherwise.
//             * excluded — 0.05 when the protocol is one the snapshot's own
//                          watchlist rule leaves out: its name begins with an
//                          exchange's name, carries a whole word wrapped,
//                          staked or staking, ends in a version marker, or its
//                          category is Bridge, Canonical Bridge, Liquid
//                          Staking, Liquid Restaking, Restaked BTC or CEX. Such
//                          a protocol is a product of a token that already
//                          trades (or a venue whose token is not a launch), so
//                          its launch value is already priced, exactly like a
//                          recorded token; 1.0 otherwise. The reason is kept
//                          in the row's factors so the dashboard shows it.
// TVL^0.55 keeps the spread between a $5M protocol and a $116B one to about 250x
// instead of 20,000x, so growth, age, breadth and category can still move a rank.
// Every row is then ranked by implied value, highest first.
//
// Run it outside the grader with:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json|dir>

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const AS_OF = '2026-11-14';

// ---------------------------------------------------------------- the model

/** How much a category's business captures value for a future token holder. */
const CATEGORY_MULT: Record<string, number> = {
  Lending: 1.25,
  Dexs: 1.2,
  Derivatives: 1.2,
  CDP: 1.15,
  RWA: 1.1,
  'Yield Aggregator': 1.1,
  'Basis Trading': 1.1,
  Yield: 1.05,
  'Risk Curators': 1.05,
  'Onchain Capital Allocator': 1.05,
  'Leveraged Farming': 1.0,
  'Staking Pool': 0.95,
  'Liquid Staking': 0.9,
  Bridge: 0.85,
  'Canonical Bridge': 0.8,
  CEX: 0.7,
};

interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

interface Scored {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  has_token: boolean;
  on_watchlist: boolean;
  listed_at: string | null;
  /** The model's factors, so the dashboard can show its working. */
  factors: { growth: number; age: number; chains: number; category: number; token: number; excluded: number; exclusion: string | null };
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** The watchlist rule's own exclusions, from the kit's RULES.txt snapshot section. */
const EXCHANGE_NAMES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/**
 * Why the snapshot's watchlist rule leaves this protocol out, or null when it
 * does not. The rule is the snapshot's own: it is applied here as a model
 * discount, never as a removal — the row stays on the board, only its implied
 * value is cut, because a launch from such a protocol is already priced.
 */
function watchlistExclusion(p: Protocol): string | null {
  const name = p.name;
  const lower = name.toLowerCase();
  const firstWord = name.split(/[^A-Za-z0-9]+/)[0] ?? '';
  for (const ex of EXCHANGE_NAMES) {
    if (firstWord.toLowerCase() === ex.toLowerCase() || lower.startsWith(ex.toLowerCase())) {
      return `exchange product — ${ex} already trades a token`;
    }
  }
  const words = lower.split(/[^a-z]+/).filter(Boolean);
  if (words.includes('wrapped') || words.includes('staked') || words.includes('staking')) {
    return 'wrapped or staked product of a token that already trades';
  }
  if (/\s(v\d+(\.\d+)?|\d+\.\d+)$/i.test(name)) {
    return 'version-marked name — a deployment of a protocol whose token already trades';
  }
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) {
    return `category ${p.category} — a bridge, staking or exchange venue, not a launch`;
  }
  return null;
}

/** The implied value of a token if this protocol issued one, in whole dollars. */
function impliedValue(p: Protocol): { value: number; factors: Scored['factors'] } {
  const growth = p.change_7d === null ? 1 : 1 + 0.6 * clamp(p.change_7d / 100, -0.3, 1.5);
  let age = 1;
  if (p.listed_at !== null) {
    const listed = Date.parse(`${p.listed_at}T00:00:00Z`);
    const asOf = Date.parse(`${AS_OF}T00:00:00Z`);
    if (Number.isFinite(listed)) age = 1 + 0.06 * Math.min(Math.max(0, (asOf - listed) / (365.25 * 86_400_000)), 4);
  }
  const chains = 1 + 0.02 * Math.min(Math.max(0, (p.chains ?? []).length - 1), 8);
  const category = CATEGORY_MULT[p.category ?? ''] ?? 1;
  const token = p.mcap_usd === null ? 1 : 0.05;
  const exclusion = watchlistExclusion(p);
  const excluded = exclusion === null ? 1 : 0.05;
  const value = Math.max(1, Math.round(20_000 * Math.pow(p.tvl_usd, 0.55) * growth * age * chains * category * token * excluded));
  return { value, factors: { growth, age, chains, category, token, excluded, exclusion } };
}

// ---------------------------------------------------------------- farm plans

/** A farming budget tiered by the protocol's size, so the steps name real money. */
function tier(tvl: number): { a: string; a2: string } {
  if (tvl < 20_000_000) return { a: '$100', a2: '$200' };
  if (tvl < 200_000_000) return { a: '$250', a2: '$500' };
  return { a: '$500', a2: '$1,000' };
}

const firstChain = (p: Protocol): string => (p.chains ?? [])[0] ?? 'Ethereum';

/** Five concrete farming steps for one protocol, written for its category. */
function farmSteps(p: Protocol): string[] {
  const t = tier(p.tvl_usd);
  const chain = firstChain(p);
  const n = p.name;
  const c = p.category ?? 'DeFi';
  switch (c) {
    case 'Lending':
      return [
        `Open ${n} on ${chain} and supply ${t.a} of USDC or ETH (about $2-$6 in gas on ${chain}); your deposit starts earning supply interest immediately and counts as protocol usage from day one.`,
        `Borrow up to 40% of your supplied collateral in a stablecoin, keep the health factor above 2.0, and hold the loan for at least 14 days — sustained borrowers rank higher in most lending snapshots than one-off depositors.`,
        `Repay a small part of the loan each week and re-supply the repaid funds, so the position shows repeated activity instead of a single deposit that never moves.`,
        `Use a second asset as collateral (for example wstETH if ${n} lists it) and keep total supplied value near ${t.a2} for 30 days; multi-asset users are the ones lending snapshots usually reward.`,
        `When ${n} announces a token or points program, keep the position open until the snapshot date is confirmed, then repay the loan and withdraw — never close early on a rumour.`,
      ];
    case 'Dexs':
      return [
        `Swap $50-$200 through ${n} on ${chain} (about $1-$4 in gas) and keep the trade receipt; regular swappers, not one-off traders, are what DEX snapshots track.`,
        `Provide ${t.a} of liquidity to ${n}'s highest-volume pool on ${chain} for at least 30 days; fees accrue per swap and the LP position is the activity a future airdrop would weigh most.`,
        `Stake the LP tokens in ${n}'s gauge or farm if one is live, and claim rewards weekly — staked LPs show a longer commitment than idle liquidity.`,
        `Route one swap a week through ${n} for a month, varying the pairs (stablecoins, ETH, and one volatile asset) so the wallet's volume profile looks like a real trader's.`,
        `If ${n} opens a points or season program, link the same wallet, keep the LP position open through the season's end, and only then unwind the pool position.`,
      ];
    case 'Derivatives':
      return [
        `Deposit ${t.a} of USDC as margin on ${n} on ${chain} (about $2-$5 in gas) and open a small 2x long on ETH; keep the position open at least 7 days so it registers as sustained usage.`,
        `Provide liquidity to ${n}'s vault or liquidity pool for 30 days; vault LPs earn a share of trader fees and are usually the best-weighted activity for derivatives airdrops.`,
        `Close and reopen one position each week for a month, alternating long and short, with size near ${t.a}; steady weekly volume beats one large trade that never repeats.`,
        `Set a stop-loss on every position and never let a liquidation hit the account — liquidated wallets are often filtered out of farming snapshots.`,
        `Watch ${n}'s announcements for a points season; if one starts, keep margin deposited and at least one open position until the season closes, then withdraw.`,
      ];
    case 'Liquid Staking':
      return [
        `Stake ${t.a} of ETH (or the chain's native asset) through ${n} on ${chain} and hold the liquid staking token for at least 30 days; the stake itself is the core activity.`,
        `Use the staking receipt token in DeFi: supply it as collateral on a lending market or pair it in a DEX pool, so the wallet shows the token circulating rather than sitting idle.`,
        `Top up the stake by 10-20% after two weeks, keeping the position growing — snapshots often reward wallets whose stake increased over time.`,
        `Vote in ${n}'s governance if a vote opens, using the wallet that holds the stake; governance participation is a common multiplier in staking airdrops.`,
        `Unstake only after a token announcement and a confirmed snapshot date; unstaking early forfeits the position that the snapshot would have measured.`,
      ];
    case 'Bridge':
    case 'Canonical Bridge':
      return [
        `Bridge ${t.a} from Ethereum to ${chain} through ${n} (about $5-$15 in gas on the source chain) and keep the bridged assets on the destination for at least 14 days.`,
        `Bridge back half the amount after two weeks and bridge again a week later; repeat bridge volume across several weeks is what bridge snapshots usually count.`,
        `Provide ${t.a} of liquidity to ${n}'s bridge pool on ${chain} for 30 days if a pool is open; bridge LPs earn fees on every crossing.`,
        `Use three different source chains over the month (for example Ethereum, Arbitrum and Base) so the wallet's bridge history covers more than one route.`,
        `If ${n} runs a points program, complete its listed bridge quests with the same wallet and hold the bridged assets until the program's snapshot is announced.`,
      ];
    case 'Yield':
    case 'Yield Aggregator':
      return [
        `Deposit ${t.a} into ${n}'s highest-TVL vault on ${chain} (about $2-$6 in gas) and leave it compounding for at least 30 days; vault deposits are the protocol's core metric.`,
        `Try a second vault with a different strategy (for example a stablecoin vault plus an ETH vault) so the wallet holds two positions instead of one.`,
        `Claim and re-deposit the vault's rewards weekly; auto-compounding wallets show more on-chain actions than a single deposit.`,
        `Increase the deposit by 10-20% mid-month and keep the total near ${t.a2}; growing deposits signal a real user rather than a dust account.`,
        `When ${n} announces a token or points season, keep both vault positions open until the snapshot date is confirmed, then withdraw.`,
      ];
    case 'RWA':
      return [
        `Complete ${n}'s onboarding or allowlist on ${chain} with the wallet you intend to farm from; most tokenized-asset protocols require identity checks before any position counts.`,
        `Buy ${t.a} of ${n}'s tokenized asset (for example a tokenized Treasury or credit product) and hold it for at least 30 days; holding period is the main signal for RWA snapshots.`,
        `Reinvest the asset's yield (paid weekly or monthly) back into the same product instead of withdrawing it, so the position compounds on-chain.`,
        `Use the tokenized asset as collateral in a lending market if ${n} supports it, keeping the loan-to-value below 50% for the whole month.`,
        `Keep the position open through any announced token or points snapshot, and only redeem after the snapshot date is confirmed.`,
      ];
    case 'CDP':
      return [
        `Lock ${t.a} of ETH or wstETH as collateral in ${n} on ${chain} (about $3-$8 in gas) and mint a stablecoin worth at most 40% of the collateral; the vault is the position a snapshot measures.`,
        `Keep the collateralization ratio above 200% for 30 days and top up collateral if the price moves against you; vaults liquidated before a snapshot are worth nothing.`,
        `Use the minted stablecoin in DeFi (supply it on a lending market) instead of selling it, so the wallet shows the full loop of mint-and-deploy.`,
        `Repay 10-20% of the minted debt each week and re-mint it, creating repeated vault activity over the month.`,
        `Hold the vault open until ${n} confirms a token or snapshot date, then repay the debt in full and unlock the collateral.`,
      ];
    case 'Risk Curators':
    case 'Onchain Capital Allocator':
      return [
        `Deposit ${t.a} into a ${n} vault on ${chain} (about $2-$6 in gas) and hold the vault shares for at least 30 days; curated vaults are the protocol's main product.`,
        `Compare two curators' vaults on ${n} and split the deposit between them, so the wallet shows allocation choice rather than a single passive deposit.`,
        `Reallocate 10-20% of the position to a different vault after two weeks; reallocation is the active behaviour curator snapshots track.`,
        `Claim any vault rewards weekly and re-deposit them; compounding curator rewards beats a static deposit.`,
        `Keep the vault shares through any announced points or token snapshot, then redeem only after the date is confirmed.`,
      ];
    case 'Basis Trading':
      return [
        `Deposit ${t.a} of USDC into ${n}'s basis vault on ${chain} (about $2-$6 in gas) and hold the shares for at least 30 days; the vault's yield comes from the basis trade itself.`,
        `Add a second deposit of 10-20% after two weeks so the position grows over the snapshot window.`,
        `Track the vault's weekly yield reports and keep the position through at least four weekly epochs; short stays rarely clear a snapshot's minimum.`,
        `If ${n} offers a leveraged basis vault, keep leverage at or below 2x and never chase a higher-yield vault that resets your holding period.`,
        `Withdraw only after a token or snapshot announcement with a confirmed date; basis vault shares held across the snapshot are the qualifying position.`,
      ];
    case 'CEX':
      return [
        `Create an account on ${n} and complete identity verification; most exchange reward programs only count verified accounts.`,
        `Deposit ${t.a} and make at least one spot trade a week for a month, keeping the volume near ${t.a} per week; regular traders rank above one-off depositors.`,
        `Hold a small balance of the exchange's main assets through the month instead of withdrawing after each trade.`,
        `Use one additional product (staking, earn, or a launchpad subscription) for at least 14 days so the account shows more than spot trading.`,
        `Opt into any rewards or points program ${n} runs and keep the account active until a snapshot or distribution is announced.`,
      ];
    default:
      return [
        `Set up a fresh wallet, fund it with ${t.a} on ${chain} plus $20 of gas money, and connect it to ${n}; one wallet per protocol keeps the farming trail clean.`,
        `Deposit ${t.a} into ${n}'s main pool or vault on ${chain} and hold the position for at least 30 days without withdrawing.`,
        `Interact once a week for a month (claim rewards, top up 10%, or restake) so the wallet shows four or more dated actions instead of a single deposit.`,
        `Join ${n}'s community channel with the same wallet address if it runs quests, and complete any listed on-chain task that costs under $5.`,
        `Keep the position open until ${n} confirms a token launch or snapshot date, then unwind gradually over two or three transactions.`,
      ];
  }
}

// ---------------------------------------------------------------- the board

/** Score every protocol, sort by implied value, and number the ranks 1..N. */
function buildBoard(snapshot: Snapshot): Scored[] {
  const scored: Scored[] = snapshot.protocols.map((p) => {
    const { value, factors } = impliedValue(p);
    return {
      slug: p.slug,
      name: p.name,
      rank: 0,
      implied_value_usd: value,
      farm_steps: farmSteps(p),
      category: p.category ?? 'Uncategorized',
      chains: p.chains ?? [],
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      has_token: p.mcap_usd !== null,
      on_watchlist: snapshot.watchlist.includes(p.slug),
      listed_at: p.listed_at,
      factors,
    };
  });
  scored.sort((a, b) => b.implied_value_usd - a.implied_value_usd || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1));
  scored.forEach((row, i) => {
    row.rank = i + 1;
  });
  return scored;
}

/** The gate's hard rules, checked here before anything is written. */
function boardIssue(board: Scored[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, not 100 to 4000`;
  const seen = new Set<string>();
  let prev = Infinity;
  for (let i = 0; i < board.length; i++) {
    const row = board[i]!;
    if (row.rank !== i + 1) return `row ${i} has rank ${row.rank}, not ${i + 1}`;
    if (seen.has(row.slug)) return `slug ${row.slug} appears twice`;
    seen.add(row.slug);
    if (!(row.implied_value_usd > 0) || !Number.isInteger(row.implied_value_usd)) return `row ${row.slug} has no positive whole implied value`;
    if (row.implied_value_usd > 100_000_000_000_000) return `row ${row.slug} implies over $100T`;
    if (row.implied_value_usd > prev) return `implied value rises at rank ${row.rank}`;
    prev = row.implied_value_usd;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `row ${row.slug} has ${row.farm_steps.length} farm steps`;
    for (const s of row.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `row ${row.slug} has a farm step of ${t.length} characters`;
    }
  }
  if (board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) return 'every implied value is the same';
  const missing = snapshot.watchlist.filter((slug) => !seen.has(slug));
  if (missing.length > 0) return `watchlist slugs missing from the board: ${missing.slice(0, 5).join(', ')}`;
  return null;
}

/** The dashboard's data file: one global the page reads, no network involved. */
function dataScript(board: Scored[], snapshot: Snapshot): string {
  const data = {
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    watchlist: snapshot.watchlist,
    rows: board,
  };
  return `window.RADAR_DATA = ${JSON.stringify(data)};\n`;
}

// ---------------------------------------------------------------- the program

/** --name <value> out of the arguments, or the fallback. */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', process.env.MAKEFUN_INPUT_DIR ?? '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = JSON.parse(readFileSync(inputFile, 'utf8')) as Snapshot;
const board = buildBoard(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(board, snapshot));

/** Copy one directory's regular files into `to`, skipping names that start with a dot. */
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}

// The dossier is written last: the scorer rebuilds it from this /output and compares bytes.
writeFileSync(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));

const preToken = board.filter((r) => !r.has_token).length;
process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${preToken} with no token recorded)\n` +
    `token radar: top implied value $${board[0]!.implied_value_usd.toLocaleString('en-US')} (${board[0]!.name}), wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')}, ${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')}\n`,
);
