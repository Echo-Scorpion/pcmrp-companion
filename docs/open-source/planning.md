# Can eight frames ship on Wednesday?

[Documentation](../README.md) · [Run the planner](getting-started.md#run-the-planner) · [Replay the screens](getting-started.md#replay-the-walkthrough)

It's Monday, January 4, 2027. A customer needs eight lift frames by Wednesday. Ten are on the shelf. The answer depends on which frames the shop can use, when the seals arrive and when a bench can take the job.

These images come from the [built React interface](../../apps/aerial-book-builder/tests/e2e/planningWalkthroughCases.ts) with a fictional order and a simulated native connection. Select any panel to see it at full size. You can also follow the calculation on paper.

## Count the stock once

In **Planning**, choose **New scenario**. Check the planning day and when the source was last verified. Under **Demand**, select order 100 for eight frames and choose **Run comparison**. Read the parent assembly in **Material & jobs** first.

[![Planning shows order 100, five frames from stock, three to make, and a missing work center.](../assets/frames.png)](../assets/frames.png)

| Step | Calculation | Result |
| --- | --- | --- |
| Protect the minimum | 10 on hand − 5 held back | 5 frames available |
| Cover the order | 8 required − 5 available | 3 frames to build |
| Expand the bill of materials | 3 new frames × 2 seals per frame | 6 seals required |
| Apply the open purchase | 9 ordered − 3 already received | 6 seals still due |
| Decide whether to buy | 6 required − 6 allocated | 0 additional seals |

Ordering seals for all eight frames would count the components in five finished frames a second time. [ADR 011](../decisions/011-configurable-inventory-area-planning.md) explains how the engine shares stock and open supply across orders.

## Find the constraint

Choose **Waiting on #2 SEAL**. The job needs two working days, so Tuesday, January 5 is the latest start that meets Wednesday's deadline. Under **Purchase receipts**, all six seals are due Friday, January 8.

[![Purchase receipt 812, line 1, shows all six open seals applied to this job for January 8.](../assets/receipt.png)](../assets/receipt.png)

**Covered** answers the quantity question. **Receipt after need date** flags a three-day delay. A buyer should check the supplier's promised date before placing a second order.

## Assign the bench

**Forward finish** uses material availability and working days. **Finite finish** also accounts for work center slots. Until the job has a work center, the screen shows January 11 for the first date and **Unknown** for the second.

In **Work centers**, name the center **Frame bench**, enter **Assembly** as the team and keep one job per day, Monday through Friday. Leave the option to assign unassigned jobs checked. Choose **Add work center** and **Run comparison** again. Set **Week starting** to January 6 to see both workdays.

[![The frame bench has one selected job on Friday the eighth and Monday the eleventh. Saturday and Sunday are closed.](../assets/capacity.png)](../assets/capacity.png)

Friday is the first build day. Monday is the second. The three-day delay in receiving seals makes the **finished order five calendar days late**.

[![The bench comparison shows a required date of January 6 and a finite finish of January 11, five days late.](../assets/bench.png)](../assets/bench.png)

## Try an earlier delivery

The [command-line example](../../python/examples/plan_order.py) starts with a bench already assigned. From `python`, change just the receipt date.

```sh
uv run --locked --extra pilot python -m examples.plan_order --receipt 2027-01-05
```

Assembly can now run Tuesday and Wednesday. The order finishes on time, and the seal shortage stays at zero. Try `--receipt unknown` to see what the comparison can establish when the supplier has given no date. Use `--unassigned` on its own to reproduce the first screen.

## Decide what to record

- **Buyer** — Confirm the open balance and date. Where available, **Test receipt** lets you stage a possible delivery for comparison. The buyer must arrange any real change separately.
- **Planner** — Check holidays, existing reservations and other jobs. Use **Releases** to trace a proposed buy to its requirements.
- **Reviewer** — Use **Review & history** to check missing inputs and stale information. If the source or revision has changed, reopen the latest version and compare again.

**Save draft** records a comparison and its inputs. A changed draft needs a new review. For an eligible linked pilot release, an authorized supervisor can reserve work center days by firming the schedule. Withdrawal releases those days. A planning decision leaves purchase orders, jobs and customer dates unchanged.

See [how a comparison crosses the desktop boundary](architecture.md#follow-one-planning-request) and [how to test a different case](testing.md#extending-a-case).
