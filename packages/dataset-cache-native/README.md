# Ayrical RF Studio dataset cache native seam

This transport-free Rust crate is the qualified offline-dataset cache boundary behind the
CLI helper. It owns URL/path validation, quota enforcement, resumable
downloads, digest verification, atomic promotion, read-only status inspection, and interprocess
cache locking.

`rfstudio-dataset-helper` uses a versioned one-request/one-response JSON protocol on stdin/stdout.
Applications should call the typed TypeScript contract in `@ayrical-rf/terrain-core`; they must not
construct looser requests or interpret native snapshots without validation.

Status is genuinely non-mutating. Download and discard operations serialize on a cache-directory
lock. Cancellation remains an in-process token and is intentionally not exposed as a standalone CLI
operation.
