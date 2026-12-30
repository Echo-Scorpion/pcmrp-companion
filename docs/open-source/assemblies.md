# Compare 25 assembly structures

[Project overview](../../README.md) · [Example file](../../examples/bom-structure.json) · [Comparison code](../../scripts/bom_analysis.py)

When two builds share almost every component, a missing bracket can be easy to overlook. This example groups assemblies by their complete component lists, then compares a pair line by line.

The input comes from 25 real assembly lists used during development. Assembly and component identifiers were replaced consistently. The lists preserve the relationships and the number of entries in each assembly. Customer names and serial numbers are omitted. The example says nothing about which substitutions or quantities a shop should approve.

## Run it

Use Python 3.13 or newer from the checkout root. This example needs only the standard library.

```sh
python scripts/bom_analysis.py --compare A01 A02
```

```text
25 assemblies, 452 lines, 114 component IDs
21 distinct structures
Same structure: A17, A18, A20, A23
Same structure: A24, A25
Only in A01: C005, C007, C018
Only in A02: C019, C020, C021, C022
```

Nineteen assemblies have a unique structure. Four have one shared structure and two have another. That accounts for all 25.

Try `--compare A17 A23`. Both differences should read `none`. The program sorts the component lines before grouping. Order has no effect. A repeated component counts again, so two lists with the same distinct IDs can still differ.

## Check your own example locally

Give the script a JSON file with an object that maps each assembly ID to an array of component IDs. Each array entry represents one occurrence. For instance, save the following in a local file outside the repository.

```json
{
  "LEFT": ["BOLT", "CLIP", "BOLT"],
  "RIGHT": ["CLIP", "BOLT"]
}
```

Run `python scripts/bom_analysis.py path/to/input.json --compare LEFT RIGHT`. Only `LEFT` has an extra bolt. For a full materials plan, you also need quantities, revisions, inventory and timing. See [Planning an order](planning.md).
