# Planning an order

[Project overview](../../README.md) · [Run the example checks](getting-started.md)

Suppose a customer needs eight lift frames by Wednesday, January 6, 2027. On Monday morning, a count shows ten. Can the order go out on time?

This walkthrough uses fictional parts and dates from the tests. You can follow it on paper. The screen names describe a Companion workspace with Planning enabled. The tests do not add an order to anyone’s workspace.

## Check the stock

Start in **Planning**. For a fresh comparison, choose **New scenario**, find the order under **Demand** and confirm the quantity, unit and due date. Check how recently the source was verified. Select the demand and choose **Run comparison**.

In **Material & jobs**, read the parent assembly before expanding its components. A bill of materials (BOM) lists the parts needed to build one assembly.

| Step | Calculation | Result |
| --- | --- | --- |
| Keep minimum stock | 10 frames on hand − 5 held back | 5 frames available |
| Cover the order | 8 frames required − 5 available | 3 frames to build |
| Expand the BOM | 3 new frames × 2 seals per frame | 6 seals required |
| Apply the outstanding receipt | 6 seals required − 6 eligible on order | 0 additional seals to buy |

Only three frames need to be built. Ordering seals for all eight would count the components in five finished frames a second time.

## Check the dates

The frame takes two working days. To finish by Wednesday, assembly must start Tuesday, January 5. Follow **SEAL** to **Purchase receipts**. All six seals are due Friday, January 8. **Receipt after need date** explains why the job can be late even with a zero purchase shortage.

| Date in the comparison | How to read it |
| --- | --- |
| **Need by** | When the material is required. The seals are needed on Tuesday. |
| **Latest start** | Work backward from the requested finish. Tuesday is the last on-time start for the frame. |
| **Forward** | Work ahead from available material using working days. Friday and Monday are the first two available weekdays. |
| **Finite** | Also account for work center slots. A missing assignment can leave this date unknown. |

With one open bench and a Monday–Friday calendar, Friday is the first build day and Monday, January 11 is the second. The order would miss Wednesday. An additional purchase with the same arrival date would leave the delay unchanged.

### Why the two examples look different

The [Python scheduling test](../../python/pilot_tests/test_schedule_materials.py) assigns the frame to a bench. It expects a finite finish on January 11 and checks that running the comparison leaves the inventory calculation unchanged.

The [interface fixture](../../apps/aerial-book-builder/tests/fixtures/planningScenario.ts) deliberately omits the work center. It shows January 11 as the forward finish, leaves the finite finish unknown and blocks review with **Assign a work center**. A projected date alone cannot confirm capacity.

## Decide what to do next

1. **Buyer** — Confirm the outstanding quantity and date. If an earlier delivery is possible, use **Test receipt** where available, stage the proposed date and run the comparison again.
2. **Planner** — Open **Work centers**. Check the assignment, closed days, previously reserved slots and jobs waiting for capacity. Use **Releases** to trace any proposed buy to the requirements it covers.
3. **Reviewer** — Check **Review & history** for missing inputs and stale information. If the inputs or the saved revision changed, reopen the latest version and compare again before relying on the dates.

**Save draft** records the comparison and its inputs. A changed draft needs a new review. For an eligible linked pilot release, an authorized supervisor can reserve the listed work center days by firming the schedule. Withdrawal releases those days. These planning actions leave purchase orders, jobs and customer dates unchanged.

## Related questions

- **Is another assembly using this component?** Start with the part in Inventory and check where it is used before changing a BOM.
- **Is this a supplier timing problem?** Compare the open receipt with actual delivery history under Lead Times. A supplier quote and an outstanding delivery answer different questions.
- **Is the work ready for the floor?** Check the released job, drawings and work instructions separately. A saved comparison describes a possible schedule.
