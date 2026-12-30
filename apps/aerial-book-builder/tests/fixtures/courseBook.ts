import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import type { BookOriginalView } from '../../src/service/generated/types.gen';

// Letter-size training originals, served only by the synthetic Book service.
// Keep the checklist and audit together, followed by a distinct section. The
// preview must decode the PDF and jump using the returned section lengths.
const sections = [
  {
    name: 'cover',
    pages: [
      [
        'Production Book',
        'One aerial for Demo Equipment',
        'Plan date   2026-10-08',
        'Order due   2026-10-07',
        'One Work Order   ·   FAB',
        'Review copy only. Reference sheet missing.',
      ],
    ],
  },
  {
    name: 'shortage_list',
    pages: [
      [
        'Shortage list',
        'Two lines need attention',
        'ASSY-FRAME    Welded frame',
        '2 required    ·    1 on hand    ·    1 short',
        'FAB-001    Cut bracket',
        '2 required    ·    1 on hand    ·    1 short',
      ],
    ],
  },
  {
    name: 'shipout_list',
    pages: [
      [
        'Shipout',
        'Items to accompany this aerial',
        'No separate kit lines in this order.',
        'Check the sales order before packing.',
      ],
    ],
  },
  {
    name: 'checklist_UTLN-TEST',
    pages: [
      [
        'Production checklist',
        'Aerial   ·   UTLN   ·   Sheet 1 of 2',
        'Match SO1 to the unit tag.',
        'Check the welded frame number.',
        'Record the bracket count.',
        'Flag any missing drawing.',
        'Pass the packet to the reviewer.',
      ],
      [
        'Audit sheet',
        'Aerial   ·   UTLN   ·   Sheet 2 of 2',
        'Confirm the serial on the checklist.',
        'Compare the recorded quantities.',
        'Check each open shortage.',
        'List any missing evidence.',
        'Record the review date.',
      ],
    ],
  },
  {
    name: 'top_level_bom_UTLN-TEST',
    pages: [
      [
        'Top-level BOM',
        'Parts used directly in one aerial',
        '010   ·   ASSY-FRAME   ·   Welded frame',
        '2 per unit   ·   2 required',
        '1 on hand   ·   1 to make',
      ],
    ],
  },
  {
    name: 'expanded_bom_ASSY-FRAME.pdf',
    pages: [
      [
        'Expanded BOM',
        'Components of one welded frame',
        '020   ·   FAB-001   ·   Cut bracket',
        '2 per frame   ·   2 required',
        '1 on hand   ·   1 short',
      ],
    ],
  },
  {
    name: 'divider_FAB',
    pages: [
      [
        'Fabrication',
        'One Work Order',
        'ASSY-FRAME    Welded frame',
        'Drawing follows the Work Order.',
      ],
    ],
  },
  {
    name: 'wo_ASSY-FRAME',
    pages: [
      [
        'Work Order',
        'FAB   ·   ASSY-FRAME',
        'Welded frame   ·   Quantity 1',
        'Check the two required brackets.',
        'Resolve drawing questions before release.',
      ],
    ],
  },
  {
    name: 'drawing_ASSY-FRAME',
    pages: [
      [
        'Frame identification',
        'ASSY-FRAME   ·   Training drawing A',
        '010   ·   Welded frame',
        '020   ·   Two cut brackets',
        'For identification only.',
      ],
    ],
  },
];

const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

async function originals(page: Page) {
  const pages = sections.flatMap((section) => section.pages);
  await page.setContent(`<!doctype html><html lang="en"><style>
    @page { size: Letter; margin: 0 }
    * { box-sizing: border-box }
    body { margin: 0; font: 18px Arial; color: #16191d }
    article { padding: .62in; height: 11in; display: flex; flex-direction: column; break-after: page }
    article:last-child { break-after: auto }
    header, footer { display: flex; justify-content: space-between; align-items: center; font-weight: 700 }
    header { border-bottom: 5px solid #b32b21; padding-bottom: 14px; letter-spacing: 1px }
    h1 { margin: 40px 0 4px; font-size: 46px }
    h2 { color: #545e6a; margin: 4px 0 36px; font-size: 24px; font-weight: 400 }
    strong { background: #edf0f3; padding: 17px 16px; font-size: 24px }
    p { border-bottom: 1px solid #959ba0; margin: 0; padding: 24px 8px; font-size: 22px }
    i { float: right; font-size: 16px; color: #555 }
    footer { margin-top: auto; padding-top: 17px; border-top: 2px solid; color: #9e291f }
  </style><body>${pages
    .map(
      ([title, subtitle, ...rows], index) => `
    <article><header><b>UTEM</b>COMPANION &nbsp; / &nbsp; TRAINING</header>
    <h1>${title}</h1><h2>${subtitle}</h2><strong>SO1 &nbsp; / &nbsp; UTLN-TEST</strong>
    ${rows.map((line) => `<p>${line}${index === 3 || index === 4 ? '<i>Initials _______</i>' : ''}</p>`).join('')}
    <footer>Practice only · Do not release <span>${index + 1} / ${pages.length}</span></footer>
    </article>`,
    )
    .join('')}</body></html>`);
  const pdf = await page.pdf({ format: 'Letter', printBackground: true });
  const hash = sha(pdf);
  const id = hash.slice(0, 32);
  const original: BookOriginalView = {
    artifact: {
      version: 1,
      artifact_id: id,
      byte_length: pdf.length,
      sha256: hash,
      page_count: pages.length,
      page_sizes: pages.map(() => [612, 792]),
    },
    section_names: sections.map(({ name }) => name),
    staple: false,
  };
  return {
    originals: [original],
    content: { [id]: pdf.toString('base64') },
    sectionPages: sections.map(({ pages }) => pages.length),
  };
}

export async function prepareTrainingBook(page: Page) {
  const preview = await originals(page);
  const [checklist, audit] = sections[3].pages;
  const drawing = sections.at(-1)!.pages[0].join('\n');
  await page.addInitScript(
    ({ preview, checklist, audit, previous, current }) => {
      window.__bookPreview = preview;
      window.__bookMissingDrawings = ['REFERENCE-SHEET'];
      window.__bookChecks = (scope, numbers) =>
        scope === 'sales' && numbers.join() === 'SO1'
          ? [
              {
                sales_order: 'SO1',
                part_number: 'UTLN-TEST',
                status: 'assembly',
                need_by: '2026-10-07',
                missing_parts: [],
                missing_count: 0,
                short_parts: ['ASSY-FRAME', 'FAB-001'],
                shortage_count: 2,
              },
            ]
          : [];
      window.__bookInspection = ({ kind, compare_to }, selection) => {
        if (kind === 'forces') return { kind, total: 0, added: 0, needed: 0, rows: [] };
        if (kind === 'units') {
          const defaults = [
            'cover',
            'shortage',
            'shipout',
            'checklist',
            'top_level_bom',
            'expanded_boms',
          ] as const;
          return {
            kind,
            total: 1,
            default_shipout_types: ['KIT'],
            shipout_types: ['KIT'],
            default_work_orders: ['FAB'],
            work_orders: ['FAB'],
            units: [
              {
                packet: 1,
                family: 'UTLN',
                unit_type: 'aerial',
                sales_order: selection.sales_order[0],
                part_number: 'UTLN-TEST',
                defaults: [...defaults],
                sections: defaults.filter((key) => selection.sections[key]),
                checklist: { name: 'UTLN Checklist', sha256: checklist, audit_sha256: audit },
              },
            ],
          };
        }
        if (kind === 'changes' && compare_to) {
          return {
            kind,
            compare_to,
            total: 1,
            changed_packets: 1,
            unchanged_packets: 0,
            unknown_packets: 0,
            drawings: 1,
            quantities: 0,
            rows: [
              {
                packet: 1,
                unit: 'UTLN-TEST',
                route: ['ASSY-FRAME [010]'],
                aspect: 'drawing',
                label: 'Drawing 1 · SHA-256',
                previous,
                current,
              },
            ],
          };
        }
      };
    },
    {
      preview,
      checklist: sha(checklist.join('\n')),
      audit: sha(audit.join('\n')),
      previous: sha(drawing),
      current: sha(drawing.replace('drawing A', 'drawing B')),
    },
  );
}
