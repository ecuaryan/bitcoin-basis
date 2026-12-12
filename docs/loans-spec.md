# Funded by a loan: specification

Some purchases are paid with borrowed money, usually a HELOC (home equity line of credit). This part of the engine answers "where do I stand right now?" for those purchases: what was spent, BTC bought and still held, value now, interest paid, what is owed, available credit, break-even price, and how much BTC would be left (or short) after paying the loan off today.

**Tracking only.** Loan records never change lots, cost basis, gains, income or any tax figure. Replay applies them after every coin entry, and they can only read the finished lots (`engine/src/loan-book.ts`). A property test adds and removes loan records from random histories and checks that lots, holdings and every `yearSummary` stay identical.

Not tax advice. Estimates are labeled as estimates.

## How US HELOCs charge interest (research)

| Point | Common case | Engine |
|---|---|---|
| Method | Average daily balance × daily periodic rate × days in the cycle, which equals the sum of each day's balance × daily rate. Simple interest, no compounding within the cycle. [1][2] | Sum over days of end-of-day principal × APR ÷ basis, rounded once per period, half-up |
| Daily rate | APR ÷ 365 for most lenders; some use ÷ 360 [1][3] | `dayCount`: `actual/365` (default) or `actual/360` per loan |
| Rate | Variable: a public index (usually the WSJ prime rate) + a fixed margin; the rate can only move with an index outside the lender's control; the disclosure states how often it can change and any caps [4][1] | Rate history: each rate applies from its effective date (`rateFrom`, inclusive). APR stored in millionths so prime + a margin in eighths (7.875%) is exact |
| Interest on a draw | Charged from the date the advance posts; Reg Z does not require a stated accrual date, and lenders word it "from the date of each advance" [5] | A draw is charged from its own day (it is in that day's end-of-day balance). A principal payment stops interest from its own day |
| Billing | Monthly cycles; interest is billed in arrears on the statement and due about 3-4 weeks later [1] | `statementDay` (cycle closing day, 31 = month end), with a history: a change applies from its own date. A payment's interest covers through the latest closing date on or before it (by the day in force then) unless the payment says otherwise (`interestThrough`). A payoff (interest and principal that leave nothing owed at the end of its day) covers through its own date, as a lender's payoff quote charges interest to the payoff day |
| Draw vs repayment period | Draw period: minimum payment is often interest-only (or a % of balance); repayment period: principal + interest (a % of balance or amortized). Disclosures must describe both [4][1] | No schedule is modeled: each payment records its actual interest and principal parts, so both periods work the same way |

Confirmed against the owner's private statements (numbers not in this repo): monthly interest matched daily simple interest, actual/365, on a constant principal, with a variable-rate history; the first month was small because draws came in during the month.

Sources:
1. Navy Federal Credit Union, [Managing your HELOC](https://www.navyfederal.org/loans-cards/equity/resources/managing-your-heloc.html): average daily balance × rate ÷ 365 × days; prime + margin; interest-only draw payment = the interest charge; interest paid in arrears.
2. SoFi, [How is HELOC interest calculated?](https://www.sofi.com/learn/content/how-is-heloc-interest-calculated): average daily balance, daily periodic rate = APR ÷ 365.
3. GOBankingRates, [How is interest calculated on a HELOC?](https://www.gobankingrates.com/loans/home-equity/how-interest-calculated-heloc/): some lenders divide by 360.
4. CFPB, [Regulation Z §1026.40](https://www.consumerfinance.gov/rules-policy/regulations/1026/40/): (d)(5) payment terms for draw and repayment periods; (d)(12) index, margin, frequency of changes and caps; (f)(1) index outside the creditor's control and publicly available.
5. CFPB, [Regulation Z official interpretation of §1026.40](https://www.consumerfinance.gov/rules-policy/regulations/1026/interp-40/); sample HELOC statement terms, e.g. [SCU HELOC statement back](https://scucu.com/content/docs/HELOC_Statement_Back_SCU.pdf) ("computed on advances from the date of each advance").
6. IRS, [Interest on home equity loans often still deductible under new law](https://www.irs.gov/node/55631) and [Publication 936](https://www.irs.gov/publications/p936): home equity interest is deductible as mortgage interest only when the money buys, builds or substantially improves the home; IRS, [About Form 4952](https://www.irs.gov/forms-pubs/about-form-4952): investment interest, limited to net investment income, allocated by use of the loan proceeds (Treas. Reg. §1.163-8T).

## The fewest inputs that keep the figures true

| When | Input | Why |
|---|---|---|
| Once | Loan name, current APR, statement closing day (credit limit optional) | Rate for estimates; which cycle a payment pays |
| Once, when starting mid-stream | "Interest paid so far" as of a date (a payment with only interest, noted `LOAN_PAID_SO_FAR_NOTE`) | Interest paid to date; it settles every cycle through it |
| Per purchase | "Paid with: HELOC" (a link; draw = the purchase's cost on its date by default) | What was drawn and when |
| Each month | Amount paid and its interest part (pre-filled with the estimate; the user corrects it from the statement) | Interest paid stays exact; principal owed stays exact |
| When the rate changes | New APR and its effective date | Only the estimates use it |
| Optional, any time | Statement principal balance | Checks the records: match, or the difference |
| Rare | Money drawn for something else | So what is owed stays true |

Everything labeled exact comes only from what the user typed. The model is used for three ESTIMATES: interest accrued since the last day paid, the payment pre-fill, and each purchase's share of the interest.

## Records (entry kinds)

All amounts are whole cents; APR is a whole number of millionths (`65_000` = 6.5%, `78_750` = 7.875%, 0 to 1,000,000). Dates are local dates; records dated by `at` use their local date.

| Kind | Fields | Effect |
|---|---|---|
| `loan` | `loan` (id), `name`, `opened`, `aprMillionths`, `dayCount?` (`actual/365`), `creditLimitCents?`, `statementDay?` (1-31), `interestOnlyUntil?` (after `opened`), `repayYears?` (1-40, only with `interestOnlyUntil`) | Creates the loan; its first rate applies from `opened`. The last two are the agreement's terms (see "Can you keep it?"): changed by a new version of this record |
| `loan-update` | `loan`, `name?`, `creditLimitCents?`, `statementDay?`, `closed?`, `aprMillionths?` + `rateFrom?` (default: its own date) | Rename, limit, close/reopen, rate change from `rateFrom`, statement day from its own date. A later rate (or statement day) for the same day replaces the earlier one |
| `loan-link` | `loan`, `lot` (purchase lot id = root id of a `buy` or `opening-lot`), `alsoLots?` (more lots holding the same purchase, from a CSV import that split it across rows), `drawCents?`, `drawDate?` | That purchase was paid from the loan: a draw of its lots' cost on the earliest acquired date unless given. Unlink = `delete` the link. A removed purchase's draw still counts when the link gives `drawCents` (and `drawDate` if every lot is gone): on the lots left, or as an other draw |
| `loan-draw` | `loan`, `cents` | Money drawn that did not pay for a tracked purchase |
| `loan-payment` | `loan`, `interestCents`, `principalCents` (total = both; not both 0), `interestThrough?` | A payment. Interest-only: principal 0. "Interest paid so far": a payment with only interest, dated when tracking starts, with the note `Interest paid before tracking started` (`LOAN_PAID_SO_FAR_NOTE`; the app writes it, and it is how the engine knows a lump sum) |
| `loan-statement` | `loan`, `balanceCents` | Lender's principal balance on that date, checked against the records |

## Formulas

Let draws be the links and loan-draws dated on or before the as-of date T, and payments those dated on or before T. Each day d has an end-of-day principal P(d) (draws on d added, principal paid on d subtracted) and a rate r(d) (the latest rate with `from` ≤ d; before the first rate, the first rate). B is 365 or 360.

- **Interest for days a..b** (both included) = round_half_up( Σ_{d=a..b} max(0, P(d)) × r(d) ÷ B ), summed exactly (BigInt) and rounded once. This is the payment pre-fill for a cycle, and matched the owner's statements to the cent.
- **Interest paid** = Σ interest parts of payments. Exact.
- **Principal owed** = max(0, Σ draws − Σ principal parts). **Credit** = max(0, Σ principal parts − Σ draws) (overpaid; a later draw uses the credit first). Exact.
- **Interest paid through** S = the latest `interestThrough` among payments with interest (principal-only payments cover no days).
- **Accrued interest (estimate)** = interest for days S+1..T (from the loan's start if nothing is paid yet), billed or not. `accruedBilledThrough` is the latest statement closing date from S+1 through T (by the statement day in force on T), or null: the accrual up to it is billed, not paid; the rest is not billed yet. `accruedBilledCents` is that billed part, worked out on its own for S+1 through that date (the rest is the difference, so the two add back exactly; 0 with no such date, all of it when the statement closed on T).
- **Unpaid billed interest (estimate)** = max(0, Σ interest for each cycle the payments cover − Σ interest parts of those payments). A cycle runs from the day after the previous distinct `interestThrough` (the loan's start for the first) through the next, each rounded once; only cycles whose `interestThrough` is on or before T count (a cycle paid ahead is not billed yet). It is cumulative, so paying a past-due remainder with the next statement makes up for the earlier cycle. 0 when every cycle was paid in full. An "interest paid so far" lump sum settles every cycle through its `interestThrough`: those cycles and the payments for them are left out (the model's history at today's rate is not a debt).
- **Owed now** = principal owed + unpaid billed interest + accrued interest (estimate when either interest part is > 0). The loan page labels the parts: "Includes about $22.00 interest billed but not yet paid and about $40.00 since Feb 1, 2025, not billed yet".
- **Available credit** = limit − (Σ draws − Σ principal parts), if a limit is set (negative: over the limit).
- **Statement check**: recorded = Σ draws − Σ principal parts at the end of the statement date; difference = statement − recorded; matches if 0.
- **Coins**: each linked purchase's coins are traced from its origin lot through every move (`originLotId`: the last part of a moved piece's id `M2:M1:L`). Held = open lots outside frozen wallets; frozen sats are reported separately; gone = sold, spent, fees, given (people and charity), lost, closed out. **Bought** (`boughtSats`) = everything the linked purchases bought = held + frozen + sold + other gone, exactly (a property test checks it); the app shows it as "Bought", and "Still held" with how the rest left when they differ.
- **Value now** = Σ over held lots of round_half_up(lot sats × price ÷ 10^8): each lot valued on its own, exactly as Holdings (its total, year rows and wallets: the engine's `valueOfPieces`) and "worth now" do, so the figures never differ by a cent; the purchase lines add up to the total.
- **Up/down** = value − cost of the coins still held.
- **Interest share per purchase (estimate)**: each payment's interest is split across the draws by what each generated over the days that payment covers (its period runs from the day after the previous `interestThrough` to its own): Σ end-of-day outstanding × r(d). Principal repaid pays draws off in the IRS's order (Treas. Reg. §1.163-8T(d)(1)-(2)): draws for other things first (taken as personal expenditures), then purchases (investment), each group in the order drawn (oldest first; the same day in the order listed). So money drawn for something else and paid back the next day carries only that day's interest. A period with no balance splits by the amounts drawn by its last day; if nothing had been drawn, the interest is `unallocated`. Splits use largest remainder (exact share rounded down, leftover cents to the largest remainders, earlier first on ties): shares + unallocated = interest paid, exactly, never negative.
- **Interest on purchases** = Σ purchase shares. When every draw is a purchase this is exactly the interest paid (less any unallocated); with other draws it is an estimate.
- **Interest not on purchases** (`interestNotOnPurchasesCents`) = interest paid − interest on purchases: the other draws' shares plus anything unallocated. Never negative; the two add back to the interest paid exactly.
- **Unpaid interest share per purchase (estimate)** (`unpaidInterestShareCents`): the interest owed but not paid yet (accrued since the last day paid, plus any billed but unpaid) split across the draws by what each generates in the latest period (by the amounts drawn when nothing is outstanding), largest remainder, so the shares add back to it exactly. **Unpaid interest on purchases** (`unpaidInterestOnPurchasesCents`) = Σ purchase shares.
- **Gain including interest** = value − held cost − interest on purchases − unpaid interest on purchases. Per purchase: up/down − its share − its unpaid share.
- **Sold portions** are reported separately (sats, their cost, proceeds); they are not in held cost or value, and their gain belongs to the tax reports. **Recovered** = what a frozen platform paid back for the coins: each closed-out piece's share of the dollars recovered by the loss date, plus its share of later payouts (split across the close-out's pieces by cost, by sats if all cost $0, half-up with the remainder on the last, as the close-out splits them). **Overall result** = value + proceeds (sales and spending) + recovered − cost of every linked purchase − interest on purchases − unpaid interest on purchases: the whole result of borrowing to buy, as if the interest were settled today, counting coins sold, spent, given, lost or closed out. `overallResultEstimated` is true when it leans on an estimate (interest split with other draws or unallocated, or any unpaid interest), and the app marks it ≈.
- **Break-even price** = (cost of every linked purchase + interest on purchases + unpaid interest on purchases − proceeds − recovered) × 10^8 ÷ held sats, half-up: the price at which the overall result is zero (null with nothing held, or when what already left covers it all). The app's big number is the overall result, so the gauge and the number agree.
- **Payoff price** = ceil(owed now × 10^8 ÷ held sats): selling every held coin at this price just pays the loan off.
- **Payoff leftover** = held sats − ceil(owed now × 10^8 ÷ price) (negative: short). `payoffLeftoverPrincipalOnlySats` uses principal owed only, like a spreadsheet that tracks paid interest.
- **Interest by year** = interest parts by the payment's calendar year (cash basis), and the purchases' share. An "interest paid so far" lump sum was paid over several years, so it is in no year's total: every year from the loan's start through the year it was recorded lists it in `paidBefore` ("$3,500.00 paid by Nov 20, 2026, not split by year"). For the Tax season CPA note: possibly investment interest (Form 4952) if traced to the investment; not deductible as home mortgage interest [6]. "Confirm with your CPA."

## Worked examples (synthetic; must match exactly)

Checked by an independent Python `Decimal` script (a plain day-by-day loop, no shared code) kept outside the repo; the engine tests assert the same numbers.

**Example L.** HELOC opened 2025-01-02, 6.50%, actual/365, limit $50,000, statement closing day 31 (month end). Four $5,000.00 buys: P1 2025-01-06 0.05000000 BTC; P2 2025-01-21 0.04807692; P3 2025-02-10 0.05154639; P4 2025-03-03 0.05813953; each linked to the HELOC. Rate 6.25% from 2025-04-15, back to 6.50% from 2025-06-01. 2025-03-20: P3 and P4 moved to cold storage, 2,000-sat fee from P4 ($1.68). 2025-05-15: 0.02 BTC of P1 sold for $2,060.00. Interest-only payments on the 20th of each month for the month before; the 2025-07-20 payment also repays $1,000.00 of principal. Statements: $20,000.00 on 2025-06-30, $19,000.00 on 2025-07-31. As of 2025-08-10, BTC $95,000.00.

| Cycle | Days | Balance | Interest |
|---|---|---|---|
| Jan 2-31 | 30 | $5,000 from Jan 6, $10,000 from Jan 21 | **$32.95** |
| Feb 1-28 | 28 | $10,000, $15,000 from Feb 10 | **$66.78** |
| Mar 1-31 | 31 | $15,000, $20,000 from Mar 3 | **$108.63** |
| Apr 1-30 | 30 | $20,000; 6.50% to Apr 14, 6.25% from Apr 15 | **$104.66** |
| May 1-31 | 31 | $20,000 at 6.25% | **$106.16** |
| Jun 1-30 | 30 | $20,000 at 6.50% | **$106.85** |

| Figure | Expected |
|---|---|
| Interest paid (through 2025-06-30) | **$526.03** |
| Principal owed | $20,000.00 − $1,000.00 = **$19,000.00** |
| Accrued (estimate), Jul 1 - Aug 10 | ($20,000 × 19 + $19,000 × 22) × 6.5% ÷ 365 = **$142.11** |
| Owed now | **$19,142.11** (estimate) |
| Available credit | **$31,000.00** |
| Statements | both match (difference $0.00) |
| Held | 0.18774284 BTC (P1 0.03, P2, P3, P4 less the fee); held cost **$17,998.28** (P4's fee piece cost $1.72; sold piece of P1 $2,000.00) |
| Value now | each coin valued on its own: $2,850.00 + $4,567.31 + $4,896.91 + $5,521.36 = **$17,835.58** |
| Up/down | **−$162.70** |
| Unpaid interest on purchases | all of the $142.11 accrued (every draw is a purchase) |
| Gain including interest | −$162.70 − $526.03 − $142.11 = **−$830.84** |
| Overall result | $17,835.58 + $2,060.00 − $20,000.00 − $526.03 − $142.11 = **−$772.56** (estimate) |
| Break-even price | ($20,000.00 + $526.03 + $142.11 − $2,060.00) ÷ 0.18774284 = **$99,115.04** per BTC |
| Payoff price | **$101,959.21** per BTC |
| Payoff leftover | **−1,375,306 sats** short (principal only: −1,225,716) |

| Purchase | Held BTC | Held cost | Value | Up/down | Interest share (est.) | Unpaid share (est.) |
|---|---|---|---|---|---|---|
| P1 | 0.03000000 | $3,000.00 | $2,850.00 | −$150.00 | $155.12 | $32.59 |
| P2 | 0.04807692 | $5,000.00 | $4,567.31 | −$432.69 | $141.75 | $36.51 |
| P3 | 0.05154639 | $5,000.00 | $4,896.91 | −$103.09 | $123.93 | $36.51 |
| P4 | 0.05811953 | $4,998.28 | $5,521.36 | $523.08 | $105.23 | $36.50 |
| Total | 0.18774284 | $17,998.28 | $17,835.58 | −$162.70 | $526.03 | $142.11 |

Each purchase's gain including interest is its up/down less both shares; the four add up to **−$830.84**.

The unpaid shares follow what each draw ran up from Jul 1 to Aug 10: P1 ($5,000 until the $1,000 repayment on Jul 20, then $4,000) gets less than the others ($5,000 throughout).

Exporting Example L to the opening-lots CSV and importing it back gives the same draws, principal, interest, accrued interest, statements and interest shares.

**Example C.** A constant $40,000.00 balance, actual/365: 31 days at 6.25% = **$212.33**; 30 days at 6.25% = **$205.48**; 31 days at 6.50% = **$220.82**; the same at actual/360 = **$223.89**.

**Example P (a cycle paid in parts).** $10,000.00 from 2025-01-01 at 7.30%, statement closing day 31: January's interest is **$62.00**. After a $40.00 interest payment for that cycle, the pre-fill offers the remaining **$22.00** (never below $0.00). Seen on 2025-02-20, owed now is $10,000.00 + **$22.00** billed and unpaid + **$40.00** for Feb 1-20 (not billed yet) = **$10,062.00** (it was $10,040.00 before unpaid billed interest counted). Paying $78.00 for February ($56.00 + the $22.00) leaves nothing unpaid. With nothing paid, seen on 2025-02-20, the accrual from Jan 1 is billed through Jan 31 (`accruedBilledThrough`): **$62.00** of the **$102.00** accrued (`accruedBilledCents`), the rest for Feb 1-20. A day's interest on that balance is **$2.00** (`dailyInterestCents`; **$2.03** on actual/360), and an average month's is **$60.83** (`monthlyInterestCents`: × 365 ÷ 12, rounded once; **$61.68** on actual/360).

**Example F (frozen platform).** A loan-funded purchase A ($50,000.00, 1 BTC) and an unfunded B ($30,000.00) on a platform that froze, paid out $32,000.00 before the loss date and $8,000.00 after the close-out. A's share by cost: **$20,000.00** recovered, overall result **−$30,000.00**; after the later payout, A's share **$5,000.00** more and overall **−$25,000.00** (0% loan).

## Decisions

1. **Loan records are their own kinds** (the five Log tabs never change; loan actions live on the loan page). They replay after every coin entry in two passes: first `loan` and `loan-update` in timeline order (`at`, then id), so names are checked against the names in force at that moment (rename one loan, then create another with the old name: both exist; reopening into a name now taken is `loan-name-taken`); an update dated before its loan was created applies right after the creation (if no version of that loan is ever created, for example because its name was taken, the update is reported as `unknown-loan`, never dropped silently). Then draws, links, payments and statements by `at`, then id, against the loans as they ended up (so a payment logged with an early date still finds a loan created later).
2. **Unlinking is deleting the link** (no `loan-unlink` kind): one way to do it, versioned like every edit. A purchase belongs to at most one loan (`already-linked`); only buys and opening lots can be linked (`unknown-purchase` otherwise, including a deleted purchase whose link does not give its amount; see 13).
3. **Edits.** An edit is judged against the first version of its chain, even through a delete: a loan record only continues a loan chain of the same kind, and a coin entry only a coin chain (`cannot-replace`), so no coin record ever depends on a loan record or the other way round. A loan record that reuses a coin entry's id is ignored and the coin entry stays (`duplicate-id` names the loan record). A loan's id is fixed; a loan that a live record names (the latest version of a chain, not a delete) cannot be deleted (close it).
4. **Closed years do not lock loan records**: they are tracking only and change no tax result; edits stay versioned in history. The interest-by-year note for a closed year can therefore change; it is a CPA prompt, not a filed figure.
5. **Amounts** count toward the ledger's running totals (`out-of-range` past them), after every coin entry, so they cannot make a coin entry fail.
6. **APR units** are millionths, not basis points: HELOC rates are prime + a margin in eighths of a percent (7.875%), which basis points cannot hold.
7. **Rounding.** Interest is summed exactly and rounded once per period, half-up (what lenders' statements showed). Value, interest shares and principal split use largest remainder so pieces add back exactly and are never negative (half-up with the remainder on the last piece can push the last piece below zero when its weight is tiny). Sats needed to pay off and the payoff price round up.
8. **Frozen wallets.** Coins from a loan-funded purchase in a frozen wallet are reported as `frozenSats`, not held, matching Holdings.
9. **Opening-lots CSV.** Optional loan columns `funded_by` (name), `funded_by_id` (loan id), `funded_draw_usd` (this row's part of the purchase's draw: the draw split across the lots still holding its coins by cost, by sats if all cost $0, largest remainder), `funded_draw_date` and `origin_id` (the purchase). Export adds them only when some lot is loan-funded. Import matches `funded_by_id` first (so a closed and an open loan with the same name never swap), else the name (ignoring case and outer spaces, preferring open loans); the loan must be in the ledger or created in the same import preview (passed in `loans`); unknown or ambiguous names and bad amounts or dates are row errors, and loans are never created by an import. Rows with the same loan and `origin_id` become one `loan-link` (the first lot plus `alsoLots`) whose draw is the rows' draws added up (or, without draw columns, the lots' cost from the earliest date). A purchase with no coins left has no row, so export warns that the CSV cannot carry its draw; the entries JSON is lossless.
10. **Coin value** uses the same per-lot computation as Holdings and "worth now" (each lot half-up, then added: `valueOfPieces`), so the loan page and the rest of the app never differ by a cent (an app test checks the demo book).
11. **Payments in parts.** The pre-fill subtracts interest already recorded for the same cycle (same `interestThrough`) and never goes below $0. If a payment dated on or before the pay date already covers past the latest closing date (the statement day changed since, or interest was paid ahead), the pre-fill is for the cycle that payment covers, so the same days are never asked for twice.
12. **Owed now includes interest billed but not paid.** A cycle's interest is known (an estimate from the model, which matched the owner's statements) once its statement closes; when the payments for it fall short, the rest is still owed, so owed now and the payoff figures include it. It is cumulative over the covered cycles so a remainder paid with the next statement (the lender's past-due amount) is not counted twice, and never below $0 (paying more interest than the model is not a principal credit). An "interest paid so far" lump sum settles the whole history it covers (the rates entered rarely match that history, so the model's figure for it is not owed). A payoff covers interest through its own day, so no interest accrues after it. The overall result, gain including interest and break-even count the purchases' share of it too, so they agree with the payoff figures (all of them as if settled today).
13. **Removing a loan-funded purchase** does not undo the draw: the money was borrowed. The app's removal says so (naming the loan and the draw) and saves a new version of the link with its `drawCents` and `drawDate`, so the engine keeps counting the draw (as an other draw once every lot is gone). A link that cannot say its amount (no `drawCents`) to a missing purchase stays `unknown-purchase`, as before.
14. **"Manage purchases"** treats a link to several lots (a split CSV purchase) as one: its rows are ticked and dated together, it is removed once and only when none is ticked, and a new draw date keeps `alsoLots` and `drawCents`. A new version of the loan record (day count, an earlier start) keeps its first version's `at`, so it stays where it was in the timeline.
15. **Statement check in the app** asks about the engine's own figure, draws − principal repaid (negative: a credit), so "Matches" and an added draw agree with the engine.

## Can you keep it?

Whether the household's income and savings can carry its loans without selling Bitcoin, and what the end of an interest-only (draw) period asks for. Tracking only, read-only, never tax. Every figure is an ESTIMATE on the household's own numbers at today's rate, and the app says so (`≈`). It shows trade-offs; it gives no advice. Engine: `staying-power.ts`.

**Inputs.** On the loan record: `interestOnlyUntil` (last day of the draw period) and `repayYears` (absent: a balloon, all due then). In settings: income from Settings, as in effect today (`monthlyIncomeOn`, engine-spec "Income"; the form shows it as a row that opens Settings (chevron), the card asks to add it there when never entered); `situation` = `otherDebtCents` (debt payments a month other than loans tracked here), `livingCents` (everything else that must be paid a month, debt payments left out; the app refuses $0). Loans tracked here are never typed in: their required payments are added, and the form shows each one right under the debt field ("Other debt payments" when there are any): "+ ICCU HELOC · Added for you", then "Debt payments in all" (what debt-to-income uses); under everything else, "All bills, per month" = debt payments in all + everything else (what savings cover uses). Entries saved in the first shape (`billsCents`, other debt payments in it) are still read: everything else = max(0, bills − other debts), `savingsCents` (cash, not Bitcoin), dated by the settings entry that saved it (`asOf`; a change starts that day), and `incomeSteadiness` (`shaky` | `okay` | `steady`, default `okay`), saved on its own so it never moves `asOf`.

**Required payment** (`requiredPayment`) on a day, for an open loan: an average month's interest on principal owed (`monthlyInterest`) during the interest-only period, with no end given, or once a balloon is past due; in a repayment period, the equal payment on what is owed over the months left (`repayYears` × 12 − whole months since the end); past the end of the repayment years the balance is past due and only interest is counted. Voluntary principal is not an obligation, so it is not counted. A closed loan requires 0.

**Debt payments of income** = (`otherDebtCents` + every open loan's required payment) ÷ income, in 1/10000ths rounded UP (never understated); none with no income ("No income now", with the payments). Guideline 36% or less (the usual rule of thumb; lenders often stop at 43%); the color is judged on the whole percent shown (also rounded up), so 36.01% shows 37% and amber.

**Savings cover** = savings ÷ all bills (`mustPayCents`: other debts + everything else + every open loan's required payment) in tenths of a month, rounded DOWN (never overstated). Target months by steadiness: shaky 9, okay 6, steady 3 (the usual 3-6 months, more when income is less steady). Green at or over the target, amber under.

**A draw** ("If you draw more"): the loan's required payment with the draw added less without it is added to the debt payments and to the bills (each payment rounded on its own, like the slider's monthly interest), so both match what the card shows after really drawing it. The slider is hidden once the draw period has ended.

**Amortized payment** = P·r·(1+r)ⁿ ÷ ((1+r)ⁿ − 1) with r = APR × 365 ÷ (1,000,000 × 365 or 360 × 12) (the monthly rate `monthlyInterest` uses), worked as whole numbers (BigInt) and rounded once, half-up; 0 with nothing owed, the whole balance with no months left, P ÷ n at 0%.

**Pace** = (principal owed at the end of the day 6 months back − owed now) ÷ 6, rounded down, never below 0 (draws count against payments). A note only: "≈ owed then if you keep paying it down" = max(0, owed now − pace × whole months to the date). Every figure below assumes no paydown, so a one-off lump sum or a lucky payment date never makes them rosier.

**Break-even by then** = (purchases' cost + interest on purchases paid and unpaid − proceeds − recovered (today's break-even cost) + the purchases' interest from tomorrow through the date) ÷ held BTC, half-up. The future interest is daily interest at today's rate on the purchases' part of today's balance: repayments go to money drawn for other things first (as the interest split does), so that part is owed now − min(owed now, other draws − principal repaid). Before tax (the app says so). None with nothing held; "covered" when what already left covers it all.

**Rise needed** = break-even by then ÷ price − 1, and **growth a year** = that ratio^(365 ÷ days) − 1, each in tenths of a percent rounded UP (a float ratio for display only, never money). Growth a year only with 365 days or more to go (a yearly rate over weeks means nothing); the rise needed otherwise. None once the price is at or above it, or the date has passed.

**After the date**, on today's balance (no paydown) at today's rate. A balloon, or any balance past its due date (the balloon date, or the end of the repayment years): "If you refinance" = the amortized payment over 20 years, "if a lender approves". Paid over time: "Then you pay" = the same over `repayYears` (once the repayment period has begun, today's required payment). Its share of income replaces this loan's payment now with it. Money shown for a cost or a price to reach is rounded UP to the dollar.

**Break-even ahead** (`breakEvenPath`, the line under "Is it paying off?"): the same break-even with each day in turn as the date: today, the same day each month after (`addMonths`), and the end of the interest-only period itself, so its last point is break-even by then exactly; each with its rise needed and growth a year (the rules above). At today's rate and today's balance with nothing paid down, so it is a straight climb. None once that date has passed, without one, or with no break-even (nothing held, or covered). Hovering or dragging along it reads the break-even for that day ("Break-even if paid off Mar 12, 2029"; a day ahead up to the dollar, as the card shows break-even by then; today the gauge's own figure to the cent, so one figure is never shown two ways); at rest it shows the end. Today's price is the dashed line, the gap between them green where today's price would cover it and red where it would not; with amounts hidden the figures mask and the price line goes (with it the line would give the break-even away).

**Hide amounts** masks the percents (`••%`), months (`•.•`) and the growth a year (it would give the break-even away).

**Actions.** No "?": the rows say what they are. At the bottom, rows that open something, built like The loan's "Loan settings" (`FactRow`: label, a muted value, a chevron): "When interest-only ends · Add" (opens Loan settings; only while no date is set) and "Income, bills and savings · Nov 20, 2026" (opens the form).

**Worked example** (`staying-power.test.ts`, checked with Python's Decimal): 0.5 BTC bought for $50,000 on a 7.75% line (actual/365) on Jan 5, 2026, interest-only until Jul 1, 2035, no payments; on Dec 11, 2026 at $88,400, income $6,750, other debt $1,500, everything else $3,700, savings $24,000. Required $322.92 → (1,500 + 322.92) ÷ 6,750 = 27.006% → 2,701 → 28% shown. All bills 1,500 + 3,700 + 322.92 = 5,522.92; savings cover 24,000 ÷ that = 4.35 → 4.3 months. Accrued $3,620.21 (341 days) + $33,165.75 (3,124 days to the date) → break-even by then $173,571.92 (96.4% above the price), 8.3% a year; refinance $410.47 a month (shown $411), 2,831 → 29% of income.

## Properties (fast-check)

1. Adding or removing loan records (including ones that try to replace a buy or delete the loan) never changes lots, holdings or any year summary.
2. Interest shares + unallocated = interest paid, exactly; purchase interest ≤ interest paid; yearly totals add up.
3. Principal owed and credit are never negative and never both positive; principal owed − credit = drawn − repaid; owed now = principal + unpaid billed + accrued (the day-by-day loop checks unpaid billed too).
4. Link order, link ids and link times do not change any figure.
7. Interest, accrual, owed and the pre-fill equal a plain day-by-day loop written from these formulas (random histories: leap day, actual/360, overpayment, payments before draws, many rates and statement days).
5. Payoff leftover never falls as the price rises.
6. Interest over two adjoining periods equals the whole period's within a cent.

## API (engine)

`loanSummary(state, loanId, priceCents | null, onDate)` (owed now with `unpaidBilledInterestCents`, `accruedInterestCents`, `accruedFrom`, `accruedBilledThrough`, `accruedBilledCents`, and `dailyInterestCents`: one day's interest on today's principal owed at today's rate, ÷ 365 or ÷ 360, rounded half-up; 0 for a closed loan; and `monthlyInterestCents`: an average month's, that × 365 ÷ 12, rounded once), `loanPurchases(...)`, `suggestLoanPayment(state, loanId, payDate)`, `estimateLoanInterest(state, loanId, fromDate, throughDate)`, `loanInterestByYear(state, loanId?)` (with `paidBefore` lump sums) with `LOAN_INTEREST_CPA_NOTE` and `LOAN_PAID_SO_FAR_NOTE`, `loanByPurchase(state)` + `originLotId(lot.id)` for "Paid with" badges, `traceCoins(state, ids)`, `parseAprPercent` / `formatAprPercent`, `aprOn`. State: `state.loans` (`Loan`: rates, draws, payments with resolved `interestThrough`, statements).

"Can you keep it?": `household(state, today, draw?)`, `interestOnlyEnd(state, loanId, priceCents | null, today)`, `requiredPayment(loan, today, extraCents?)`, `amortizedPayment(principal, apr, dayCount, months)`, `paceOf(loan, today)`, `dueDateOf(loan)`, `addMonths`, `wholeMonthsBetween`, with `DEBT_GUIDELINE_BP`, `CUSHION_MONTHS`, `REFINANCE_YEARS`, `PACE_MONTHS`.
