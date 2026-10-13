# Workspace file access checks

CSV input and conversion-provenance reads use `readWorkspaceFile` / `readWorkspaceCsv` in `plugin/lib/workspace.mjs`.

The read sequence is:

1. Resolve the active workspace and the requested file to canonical paths; reject paths outside the workspace and files with the wrong type or extension.
2. Open the canonical file once and inspect the opened handle for a regular file and the configured size limit.
3. Resolve the path again and compare it with the opened handle's device/file identity, size, and modification metadata.
4. Read the bytes from that same handle, then inspect the handle again to detect changes during the read.

This is used for data profiling, normalization, analysis, optional input archiving, and normalized-source provenance checks. A source changed during the read is rejected with a conflict error so the user can retry or profile the updated file.

This narrows time-of-check/time-of-use races for source inputs. It does not yet make run-artifact directory reads and writes race-free; those remain a separate hardening task. Do not describe the overall artifact path handling as fully race-proof.
