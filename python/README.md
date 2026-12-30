# Python planning, service and sidecar

[Repository map](../docs/README.md#find-the-code) · [Worked order](../docs/open-source/planning.md) · [API checks](../contracts/README.md)

Use [uv](https://docs.astral.sh/uv/getting-started/installation/) with CPython 3.13. The [project](pyproject.toml) restricts the interpreter because of the Windows printing bridge. The [lockfile](uv.lock) records exact dependencies. Run the commands below from this directory.

## Start with a comparison

```sh
uv run --locked --extra pilot python -m examples.plan_order
uv run --locked --extra pilot python -m examples.plan_order --receipt unknown
```

The [example](examples/plan_order.py) supplies a tiny in-memory source and uses the real scheduling rules. Both runs allocate six seals. Only the first gives a finish date. The `pilot` extra installs the shared model dependencies. No service starts.

## Choose a module

| Change | Start here | Watch for |
| --- | --- | --- |
| Part or supply rules | [pcmrp](pcmrp/README.md) | Use the existing allocation and unit conversions so later orders see the correct balance. |
| Schedule | [Materials](book_builder/service/schedule_materials.py) and [capacity](book_builder/service/schedule_capacity.py) | A covered quantity can still arrive late. A missing work center can prevent a finite finish. |
| Shared decisions | [Service API](book_builder/service/api.py) and [schedule history](book_builder/service/schedule_repository.py) | Keep a comparison separate from a saved event. Check the context and revision. |
| Pilot workflows | [Pilot API](book_builder/pilot/api.py) | Preserve the supported client versions on each route. |
| Original desktop IPC | [Sidecar entry point](book_builder/main.py) and [protocol decision](../docs/decisions/003-json-rpc-over-stdio.md) | Standard output carries the protocol. Keep diagnostics separate. |
| Local model tools | [MCP server guide](mcp_server/README.md) | Check its own prerequisites and data boundary before using it. |

## Run the isolated planning tests

```sh
uv run --locked --extra pilot --extra dev --group dev python -m pytest -q pilot_tests/test_planning_example.py pilot_tests/test_schedule_materials.py pilot_tests/test_schedule_capacity.py
uv run --locked --extra pilot --extra dev --group dev python -m pytest -q pilot_tests/test_schedule_links.py pilot_tests/test_schedule_link_properties.py pilot_tests/test_schedule_review.py
uv run --locked --extra pilot --extra dev --group dev ruff check examples pilot_tests/test_planning_example.py
```

The `dev` extra includes Ruff and test tools. The `dev` dependency group supplies the project's pytest dependencies. Keep the selectors when checking the portable example.

## Before running broader tests

Read the fixtures in the test directory. [Sidecar tests](tests/conftest.py) can use an existing `PCMRP_PG_TEST_CONNINFO` or start a temporary PostgreSQL cluster. [Pilot and service fixtures](pilot_tests/conftest.py) include owned database processes with separate prerequisites. Use a clean environment and disposable data. Never point a suite at a shared or operating database. Review [failure and recovery cases](tests/failure_modes/README.md) separately.

If the change affects the wire format, [compare the models and generated clients](../contracts/README.md#check-a-change). For Windows-only work, record the outstanding checks in the handoff.
