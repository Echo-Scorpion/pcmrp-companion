import type {
  BomAnalysisQuery,
  EngineeringBom,
  EngineeringBomDisplayLine,
  StructuralLine,
} from '../../src/service/generated/types.gen';

type TreeQuery = BomAnalysisQuery & { structure_levels?: number | 'all' };

function line(
  id: string,
  part: string,
  description: string,
  quantity: number,
  reference: string,
  child = false,
): EngineeringBomDisplayLine {
  return {
    line_id: id,
    item_number: id,
    part_number: part,
    description,
    quantity,
    unit: 'EA',
    reference,
    effective_from: null,
    effective_to: null,
    has_children: child,
    part_kind: child ? 'A' : 'P',
    part_category: child ? 'Assembly' : 'Hardware',
  };
}

// The axle wheels and the spare really do share a subassembly. The same bolt
// line therefore appears under two different paths, at two different depths.
export function practiceCart() {
  const cart = [
    line('1', 'AXLE', 'Axle kit', 1, 'Mounted under deck', true),
    line('2', 'WHEEL', 'Wheel assembly', 1, 'Spare on rack', true),
    line('3', 'DECK', 'Cart deck', 1, 'Platform'),
    { ...line('4', 'DECAL', 'Reflective decal', 1, 'New marking'), effective_from: '2027-02-01' },
  ];
  const axle = [line('1', 'WHEEL', 'Wheel assembly', 2, 'One on each end', true)];
  const wheel = [line('1', 'BOLT', 'Hub bolt', 3, 'Fasten hub')];
  const requests: TreeQuery[] = [];

  function load(doc: (part: string) => EngineeringBom) {
    function set(part: string, description: string, source_lines: EngineeringBomDisplayLine[]) {
      Object.assign(doc(part), {
        description,
        part_kind: 'A',
        part_category: 'Assembly',
        source_lines,
      });
    }
    set('FAB-101', 'Practice cart', cart);
    set('AXLE', 'Axle kit', axle);
    set('WHEEL', 'Wheel assembly', wheel);
  }

  // Use the actual working usage sent by the editor so reverting to the saved
  // one-axle cart fails the film. The fixture never supplies completed totals.
  function analysis(query: TreeQuery) {
    requests.push(query);
    const { parent_part_number, build_quantity = 1, as_of, structure_levels } = query;
    if (
      !as_of ||
      !structure_levels ||
      query.mode !== 'structure' ||
      parent_part_number !== 'FAB-101'
    )
      throw new Error('Expected a dated practice cart structure.');
    const rows: StructuralLine[] = [];
    const [kit, spare, deck, decal] = cart.map((part, i) => ({ ...part, ...query.lines?.[i] }));
    const add = (...path: EngineeringBomDisplayLine[]) => {
      if (structure_levels !== 'all' && path.length > structure_levels) return;
      const part = path[path.length - 1];
      if (part.effective_from && part.effective_from > as_of) return;
      const ids = path.map((item) => item.line_id);
      const extended = path.reduce((amount, item) => amount * item.quantity, build_quantity);
      const row = {
        ...part,
        category: part.part_category ?? '',
        revision: 'A',
        position: Number(part.line_id),
        position_path: ids.map(Number),
        occurrence_path: ids,
        path: [parent_part_number, ...path.map((item) => item.part_number)],
        extended,
        extended_text: String(extended),
        review: '',
      };
      rows.push(row);
    };
    add(kit);
    add(kit, axle[0]);
    add(kit, axle[0], wheel[0]);
    add(spare);
    add(spare, wheel[0]);
    add(deck);
    add(decal);
    return {
      mode: query.mode,
      parent_part_number,
      as_of,
      build_quantity,
      rows,
      structure_levels,
      structure_count: rows.length,
      warnings: [],
    };
  }
  return { load, analysis, requests };
}
