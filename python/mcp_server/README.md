# Model Context Protocol tools

This package contains two server entry points with different data boundaries. Check which entry point an integration uses before connecting a client.

| Entry point | Purpose | Data boundary |
| --- | --- | --- |
| [Companion integration](companion.py) | Advertise a scoped set of Companion tools to a local client over standard input and output. | Requests pass through the [local handoff](companion_pipe.py). A configured Companion environment is required. |
| [Documentation and DBF tools](server.py) | Look up chapters, field definitions and FAQs or query a DBF table. | Reads local resources directly. [The package entry point](__main__.py) selects this older server. |

The optional `engineering` dependencies are listed in [pyproject.toml](../pyproject.toml). Neither server is required for the [planning example](../../docs/open-source/getting-started.md).

## Tools in the documentation server

- `pcmrp_search` and `pcmrp_index` look up indexed manual content.
- `pcmrp_schema` returns available table and field definitions.
- `pcmrp_query` filters a table by field, operator and value.
- `pcmrp_faq` searches the local FAQ. `pcmrp_faq_save` writes a new FAQ entry.

The source preview supplies no company database, manual or populated index. Use only material you may share with the connected client. A direct table query can return business records. Keep production files and local FAQ content out of test reports.

For isolated examples, see the [synthetic knowledge-base tests](../tests/test_engineering_tools.py) and [query property tests](../tests/test_mcp_query_properties.py).
