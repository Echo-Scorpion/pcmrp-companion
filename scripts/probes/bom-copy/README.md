# Planning a bill of materials copy

[The planner](plan.ts) accepts complete component paths from one source revision and returns a proposed copy. It performs no native write. From the repository root with Node.js 24, run the [fixture tests](plan.test.ts).

```sh
node --test scripts/probes/bom-copy/plan.test.ts
```

## Two kinds of copy

**One serial** — Give the root a new part number. Copy only the subassemblies needed to reach the selected occurrences. Link the result to the chosen serial and preserve the source model and revision. A direct change immediately under the root still needs a new root.

**Independent design** — Give the design its own root and provenance. Additional branches can be copied deliberately. The result has no link to a serial.

## Example to check

Suppose the left and right brackets both use the same clamp assembly. Replacing the clamp under the left bracket should leave the right bracket untouched. The complete occurrence path distinguishes the two placements. When two edits share a copied ancestor, create that ancestor once and plan its child copies before linking the parent.

To compare two existing component lists, see the separate [assembly comparison](../../../docs/open-source/assemblies.md).

A valid proposal still needs review. The [engineering writer](../../bom-writer/README.md) has separate checks for identity, native records and recovery.
