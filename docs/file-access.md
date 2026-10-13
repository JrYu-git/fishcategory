# Workspace file access checks

CSV input and conversion-provenance reads use readWorkspaceFile / readWorkspaceCsv in plugin/lib/workspace.mjs.

The source-read sequence is:

1. Resolve the active workspace and requested file to canonical paths; reject paths outside the workspace and files with the wrong type or extension.
2. Open the canonical file once and inspect the opened handle for a regular file and the configured size limit.
3. Resolve the path again and compare it with the opened handle's device/file identity, size, and modification metadata.
4. Read bytes from that same handle, then inspect the handle again to detect changes during the read.

Run artifacts use readBytesArtifact and readJsonArtifactWithBytes. The reader checks that the run directory and its workspace ancestors are still the same ordinary directories, opens each artifact once, confirms the path still names the opened file, reads from that handle, and checks the file and directory identities again. JSON and its provenance hash can be returned from the same byte read so the validated object and recorded hash cannot silently refer to separate file contents.

Uploads and normalized CSV/source metadata use writeWorkspaceUploadArtifacts. It checks the uploads directory before and during writes, creates exclusive temporary files, flushes them, and publishes each completed file without overwriting an existing name. When a conversion publishes a CSV and its source record as a pair, failure to publish either file triggers cleanup of a file already published by that operation.

These checks substantially narrow path replacement windows and prevent ordinary symlink/reparse-point substitution from being accepted. Node's portable path-based file APIs do not provide a stable, directory-handle-relative open operation for all supported Windows and AGH environments. A privileged process changing a directory at precisely the remaining check/use boundary cannot be ruled out completely; do not describe the artifact path handling as race-proof. A stricter threat model would require native handle-relative filesystem operations or an enforced OS sandbox/ACL.
