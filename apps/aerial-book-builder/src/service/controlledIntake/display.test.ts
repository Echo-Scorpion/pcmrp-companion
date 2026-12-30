import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { CopyConfirmation } from './ControlledCopy';
import { ControlledEditor } from '../ControlledEditor';
import { controlledClient } from '../controlledClient';

it('identifies one local original, destination and digest before anyone can start a draft', () => {
  const name = 'DW-26-A.pdf';
  const sha256 = 'a'.repeat(64);
  const html = renderToStaticMarkup(
    createElement(CopyConfirmation, {
      copy: {
        name,
        file: { sha256, byte_length: 67, media_type: 'application/pdf' },
        read: async () => {
          throw new Error('Rendering must not read an original.');
        },
      },
      practice: true,
      folder: 'Fixtures / Press 2',
      cancel: () => {},
      start: () => {},
      onDenied: () => {},
    }),
  );
  expect(html).toContain('Fixtures / Press 2');
  expect(html).toContain(name);
  expect(html).toContain('<details><summary>Verify file details</summary>');
  expect(html).toContain('67 bytes');
  expect(html).toContain('SHA-256');
  expect(html).toContain('<code>' + sha256 + '</code></details>');
  expect(html.indexOf(name)).toBeLessThan(html.indexOf('<details>'));
  expect(html).toContain('UTEM-Practice');
  expect(html).toContain('type="checkbox"');
  expect(html).toMatch(/disabled=""[^>]*>Continue to new document/);
  expect(html).not.toContain('Approve revision');
});

it('starts a new local-file draft with the exact reference and ordinary review, without inferring a remote version', () => {
  const context = { instance_id: 'test', actor_sid: 'test' };
  const props = {
    client: controlledClient('documents', context, () => {}),
    supervisor: true,
    editBom: false,
    onClose: () => {},
    onDone: () => {},
  };
  const sha256 = 'a'.repeat(64);
  const html = renderToStaticMarkup(
    createElement(ControlledEditor, {
      ...props,
      linkedCopy: {
        name: 'DW-26-A.pdf',
        file: { sha256, byte_length: 67, media_type: 'application/pdf' },
        read: async () => {
          throw new Error('Rendering must not read an original.');
        },
      },
    }),
  );
  expect(html).toContain('value="DW-26"');
  expect(html).toContain('value="DW-26-A.pdf"');
  expect(html).toContain('selected="">Other</option>');
  expect(html).toContain(sha256);
  expect(html).not.toContain('type="file"');
  expect(html).not.toContain('Source version');
  expect(html).toContain('Review revision');
  expect(html).not.toContain('Approve revision');
  const ordinary = renderToStaticMarkup(createElement(ControlledEditor, props));
  expect(ordinary).toContain('type="file"');
  expect(ordinary).toContain('selected="">Engineering</option>');
});
