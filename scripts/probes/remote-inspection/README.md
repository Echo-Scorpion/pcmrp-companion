# Inspection lifetime tests

This Windows fixture explores the lifetime of a bounded, read-only inspection. Its contract covers the process it owns, the result returned to the caller and what happens when a deadline expires or the caller disconnects.

## Review a result

- Keep the exit status, standard output and diagnostics together. Incomplete output alone cannot establish success.
- Check that normal completion releases the owned child process.
- Treat a timeout and an interrupted connection as distinct incomplete outcomes. Confirm that cleanup covers the owned child in both cases.
- An unrelated application or another user’s session must remain untouched.

The [transport tests](test_inspection_transport.py) exercise these cases with fixtures. Use an isolated Windows test environment with fictional inputs. Keep any captured output private until reviewed.

The source preview requires no remote host access. Installation, updates and repair have separate approval and recovery requirements.
