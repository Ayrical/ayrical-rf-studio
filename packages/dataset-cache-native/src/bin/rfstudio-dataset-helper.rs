use rfstudio_dataset_cache::{
    discard_download_request, inspect_download, inventory_downloads, reconcile_dataset_size,
    start_download, DatasetDownloadRequest, DatasetSizeReconciliationRequest,
};
use serde::Deserialize;
use serde_json::json;
use std::io::{self, Read};
use std::path::PathBuf;

const SCHEMA_VERSION: u8 = 1;
const MAX_REQUEST_BYTES: u64 = 1024 * 1024;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Operation {
    Download,
    Status,
    Discard,
    Inventory,
    Reconcile,
}

impl Operation {
    fn name(self) -> &'static str {
        match self {
            Operation::Download => "download",
            Operation::Status => "status",
            Operation::Discard => "discard",
            Operation::Inventory => "inventory",
            Operation::Reconcile => "reconcile",
        }
    }

    /// Each operation answers with its own kind of result, so the envelope names them
    /// separately. Overloading one field would let a caller read a deletion outcome as
    /// transfer progress, or the reverse.
    fn result_key(self) -> &'static str {
        match self {
            Operation::Download | Operation::Status => "snapshot",
            Operation::Discard => "outcome",
            Operation::Inventory => "inventory",
            Operation::Reconcile => "reconciliation",
        }
    }
}

/// `download`, `status`, and `discard` carry a full cache request; `inventory` needs only the
/// cache directory, because it describes the whole cache rather than one entry; `reconcile`
/// carries only the allowlisted URL and the provider's declared size, because it touches no disk.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HelperRequest {
    schema_version: u8,
    operation: Operation,
    cache_directory: Option<PathBuf>,
    policy_path: Option<PathBuf>,
    request: Option<DatasetDownloadRequest>,
    reconciliation: Option<DatasetSizeReconciliationRequest>,
}

fn classify(message: &str) -> (&'static str, i32, bool) {
    let lowercase = message.to_ascii_lowercase();
    if lowercase.contains("another process")
        || lowercase.contains("already active")
        // Discarding while a download holds the entry is transient contention, not bad
        // input: the same request succeeds once the download finishes.
        || lowercase.contains("an active dataset download")
    {
        return ("lock_contention", 5, true);
    }
    if lowercase.contains("request failed")
        || lowercase.contains("dataset size probe")
        || lowercase.contains("dataset response")
        || lowercase.contains("dataset resume response")
        || lowercase.contains("dataset resume request")
        || lowercase.contains("dataset request returned http")
        || lowercase.contains("changed during resume")
        || lowercase.contains("response status")
        || lowercase.contains("response stream")
        || lowercase.contains("response ended")
        || lowercase.contains("http status")
        || lowercase.contains("dataset server")
        || lowercase.contains("http client")
    {
        return ("network_error", 9, true);
    }
    if lowercase.contains("could not") || lowercase.contains("free space") {
        return ("io_error", 8, false);
    }
    ("validation_failed", 3, false)
}

fn emit_error(operation: Option<Operation>, code: &str, message: &str, retryable: bool) {
    let value = json!({
        "schemaVersion": SCHEMA_VERSION,
        "ok": false,
        "operation": operation.map(Operation::name),
        "error": { "code": code, "message": message, "retryable": retryable },
    });
    println!("{value}");
}

/// Each operation must receive exactly the fields it uses; a `reconcile` request carrying
/// cache paths, or a `download` missing them, is a malformed caller rather than a default.
fn dispatch(input: HelperRequest) -> Result<serde_json::Value, String> {
    match input.operation {
        Operation::Download | Operation::Status | Operation::Discard => {
            if input.reconciliation.is_some() {
                return Err("Dataset cache operations do not accept a reconciliation".to_owned());
            }
            let (Some(cache_directory), Some(policy_path), Some(request)) =
                (input.cache_directory, input.policy_path, input.request)
            else {
                return Err(
                    "Dataset cache operations require a cache directory, policy path, and request"
                        .to_owned(),
                );
            };
            match input.operation {
                Operation::Download => {
                    serde_json::to_value(start_download(&cache_directory, &policy_path, request)?)
                        .map_err(|error| {
                            format!("Could not serialize the dataset snapshot: {error}")
                        })
                }
                Operation::Status => {
                    serde_json::to_value(inspect_download(&cache_directory, &policy_path, request)?)
                        .map_err(|error| {
                            format!("Could not serialize the dataset snapshot: {error}")
                        })
                }
                _ => serde_json::to_value(discard_download_request(
                    &cache_directory,
                    &policy_path,
                    request,
                )?)
                .map_err(|error| {
                    format!("Could not serialize the dataset discard outcome: {error}")
                }),
            }
        }
        Operation::Inventory => {
            if input.reconciliation.is_some()
                || input.request.is_some()
                || input.policy_path.is_some()
            {
                return Err(
                    "Dataset cache inventory reads the cache directory only, so it accepts no product request or policy path"
                        .to_owned(),
                );
            }
            let Some(cache_directory) = input.cache_directory else {
                return Err("Dataset cache inventory requires a cache directory".to_owned());
            };
            serde_json::to_value(inventory_downloads(&cache_directory)?)
                .map_err(|error| format!("Could not serialize the dataset inventory: {error}"))
        }
        Operation::Reconcile => {
            if input.cache_directory.is_some()
                || input.policy_path.is_some()
                || input.request.is_some()
            {
                return Err(
                    "Dataset size reconciliation touches no cache, so it accepts no cache request"
                        .to_owned(),
                );
            }
            let Some(reconciliation) = input.reconciliation else {
                return Err(
                    "Dataset size reconciliation requires a URL and declared size".to_owned(),
                );
            };
            serde_json::to_value(reconcile_dataset_size(&reconciliation)?).map_err(|error| {
                format!("Could not serialize the dataset size reconciliation: {error}")
            })
        }
    }
}

fn run() -> i32 {
    let mut bytes = Vec::new();
    if let Err(error) = io::stdin()
        .take(MAX_REQUEST_BYTES + 1)
        .read_to_end(&mut bytes)
    {
        emit_error(
            None,
            "io_error",
            &format!("Could not read helper input: {error}"),
            false,
        );
        return 8;
    }
    if bytes.len() as u64 > MAX_REQUEST_BYTES {
        emit_error(
            None,
            "validation_failed",
            "Helper request exceeds 1 MiB",
            false,
        );
        return 3;
    }
    let input: HelperRequest = match serde_json::from_slice(&bytes) {
        Ok(value) => value,
        Err(error) => {
            emit_error(
                None,
                "validation_failed",
                &format!("Helper request is invalid JSON: {error}"),
                false,
            );
            return 3;
        }
    };
    if input.schema_version != SCHEMA_VERSION {
        emit_error(
            Some(input.operation),
            "validation_failed",
            "Dataset helper schema version is unsupported",
            false,
        );
        return 3;
    }
    let operation = input.operation;
    match dispatch(input) {
        Ok(payload) => {
            println!(
                "{}",
                json!({
                    "schemaVersion": SCHEMA_VERSION,
                    "ok": true,
                    "operation": operation.name(),
                    operation.result_key(): payload,
                })
            );
            0
        }
        Err(message) => {
            let (code, exit, retryable) = classify(&message);
            emit_error(Some(operation), code, &message, retryable);
            exit
        }
    }
}

fn main() {
    std::process::exit(run());
}

#[cfg(test)]
mod tests {
    use super::{classify, dispatch, HelperRequest, Operation};

    /// A size probe that cannot answer is a provider or transport fault the caller may
    /// retry, not a malformed request from the CLI.
    #[test]
    fn classifies_size_probe_faults_as_retryable_network_errors() {
        assert_eq!(
            classify(
                "Dataset size probe returned HTTP 503; expected 200 from the allowlisted host"
            ),
            ("network_error", 9, true)
        );
        assert_eq!(
            classify(
                "Dataset size probe did not report a Content-Length, so the provider size cannot be reconciled"
            ),
            ("network_error", 9, true)
        );
        assert_eq!(
            classify("Dataset URL is outside the fixed official HTTPS host allowlist"),
            ("validation_failed", 3, false)
        );
    }

    /// Reconciliation performs no cache I/O, so a caller that mixes it with cache paths is
    /// refused rather than silently ignored.
    #[test]
    fn refuses_operations_carrying_fields_they_do_not_use() {
        let reconcile_with_cache: HelperRequest = serde_json::from_str(
            r#"{"schemaVersion":1,"operation":"reconcile","cacheDirectory":"/tmp/cache",
                "reconciliation":{"url":"https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/test.tif","declaredBytes":47210}}"#,
        )
        .unwrap();
        assert!(dispatch(reconcile_with_cache)
            .unwrap_err()
            .contains("no cache request"));

        let status_without_paths = HelperRequest {
            schema_version: 1,
            operation: Operation::Status,
            cache_directory: None,
            policy_path: None,
            request: None,
            reconciliation: None,
        };
        assert!(dispatch(status_without_paths)
            .unwrap_err()
            .contains("cache directory"));
    }

    #[test]
    fn classifies_provider_http_failures_as_retryable_network_errors() {
        assert_eq!(
            classify("Dataset server returned unexpected HTTP status 503"),
            ("network_error", 9, true)
        );
        assert_eq!(
            classify("Dataset response stream failed: connection reset"),
            ("network_error", 9, true)
        );
        assert_eq!(
            classify("Dataset response ended at 20 bytes; expected 40"),
            ("network_error", 9, true)
        );
    }

    /// A discard blocked by an in-flight download is transient: the identical request
    /// succeeds once the download finishes. Classifying it as `validation_failed` would tell
    /// a caller its input was wrong and that retrying is pointless, so an orchestrator would
    /// abandon a discard that only needed to wait.
    #[test]
    fn classifies_a_discard_blocked_by_an_active_download_as_retryable_contention() {
        assert_eq!(
            classify("Cannot discard an active dataset download"),
            ("lock_contention", 5, true)
        );
    }

    #[test]
    fn classifies_malformed_resume_range_as_a_retryable_provider_fault() {
        assert_eq!(
            classify("Dataset resume response does not match the requested range"),
            ("network_error", 9, true)
        );
    }
}
