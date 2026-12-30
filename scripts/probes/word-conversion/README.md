# Document conversion fixtures

The probes in this directory separate three questions. Can the reader accept a document’s contents? Can a worker render it within its resource and cleanup limits? Does the resulting PDF preserve the required layout and information?

Start with the synthetic DOCX fixtures. The source preview contains no approved company templates and requires no office application for these two parser checks.

## Check the input contract

With Python 3.13, pytest and Pillow in an isolated test environment, run these commands from the repository root.

```sh
python -m pytest -q scripts/probes/word-conversion/test_docx_content.py
python -m pytest -q scripts/probes/word-conversion/test_docx_rejection.py
```

[checklist_fixture.py](checklist_fixture.py) constructs test documents. [docx_envelope.py](docx_envelope.py) and [docx_content.py](docx_content.py) check package structure, sizes and supported content. The [rejection tests](test_docx_rejection.py) use inert examples. Check that rejected content stops before rendering and that a failed attempt preserves the input.

## Keep evidence separate

| Check | Evidence needed |
| --- | --- |
| Document content | The retained input, expected text and fields, graphics and the reader’s decision. |
| Template filling | Exactly the intended substitutions and preservation of unrelated package members. |
| Rendering | An identified renderer, expected pages and layout, complete output and a record of the worker’s exit. |
| Interruption | Evidence from the same attempt, cleanup of the owned process and no claim of a verified result for an incomplete conversion. |

Use the [workflow tests](test_checklist_workflow.py) for stage ordering and the [acceptance tests](test_checklist_acceptance.py) for result handling. A successful parse alone cannot establish visual fidelity. A generated PDF cannot establish that a printer produced a page.

## Optional reference and platform checks

The [reference checks](test_checklist_reference.py), [fill checks](test_checklist_reference_fill.py), [recovery checks](test_checklist_reference_recovery.py) and [timing exercise](checklist_workflow_timing.py) depend on exact, separately supplied documents. Several assertions compare original bytes. A look-alike file cannot establish that result. Record those checks as unavailable when their approved inputs are absent.

Native rendering and installation checks require a disposable Windows environment with the appropriate renderer. Keep source documents, converted files, logs and screenshots in the approved test environment. Leave workstation installation and administrative setup outside ordinary contributor tests.
