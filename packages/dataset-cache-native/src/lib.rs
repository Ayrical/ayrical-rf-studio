//! Shared native cache for explicitly reviewed USGS TNM GeoTIFF source bytes.

use fs2::FileExt;
use reqwest::blocking::Client;
use reqwest::header::{
    ACCEPT_ENCODING, CONTENT_LENGTH, CONTENT_RANGE, ETAG, IF_RANGE, LAST_MODIFIED, RANGE,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tempfile::NamedTempFile;

const DOWNLOAD_HOST: &str = "prd-tnm.s3.amazonaws.com";
const DOWNLOAD_PATH_PREFIX: &str = "/StagedProducts/Elevation/";
/// Version 2 adds the provider facts that let the cache describe its own
/// contents. Version 1 entries predate them and are still read: an existing
/// cache must not become unreadable, and a v1 entry honestly reports unknown
/// provider facts rather than having them invented.
const METADATA_SCHEMA_VERSION: u8 = 2;
const MINIMUM_METADATA_SCHEMA_VERSION: u8 = 1;
const MAX_CACHE_KEY_BYTES: usize = 512;
const MAX_DATASET_BYTES: u64 = 20 * 1024 * 1024 * 1024;
const MAX_CACHE_QUOTA_BYTES: u64 = 100 * 1024 * 1024 * 1024;
const DEFAULT_CACHE_QUOTA_BYTES: u64 = 40 * 1024 * 1024 * 1024;
const DEFAULT_SESSION_DOWNLOAD_CAP_BYTES: u64 = 20 * 1024 * 1024 * 1024;
const POLICY_SCHEMA_VERSION: u8 = 1;
const MIN_FREE_SPACE_HEADROOM_BYTES: u64 = 64 * 1024 * 1024;
const COPY_BUFFER_BYTES: usize = 256 * 1024;
const CHECKPOINT_BYTES: u64 = 8 * 1024 * 1024;
const SHA256_HEX_BYTES: usize = 64;
const JAVASCRIPT_MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
const CACHE_LOCK_FILE: &str = ".rfstudio-dataset-cache-v1.lock";

static ACTIVE_DOWNLOADS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
static SESSION_RESERVED_BYTES: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatasetDownloadRequest {
    pub cache_key: String,
    pub url: String,
    pub expected_bytes: u64,
    pub expected_sha256: Option<String>,
    pub quota_bytes: u64,
    // Retained for wire compatibility only. Renderer-provided consent is not an authorization
    // signal; native quotas below are authoritative.
    pub user_initiated: bool,
    /// Descriptive provider facts recorded alongside the bytes so the cache can
    /// be inventoried without re-querying USGS. Never an authorization input and
    /// never part of the cache key: only `validate_request` decides what may be
    /// fetched, and only the immutable object facts decide identity.
    #[serde(default)]
    pub product: Option<CachedProductFacts>,
}

/// The bounds a cached product covers, as the provider stated them.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CachedBoundingBox {
    pub minimum_longitude: f64,
    pub minimum_latitude: f64,
    pub maximum_longitude: f64,
    pub maximum_latitude: f64,
}

/// Provider facts recorded with a cache entry purely so it can be described.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CachedProductFacts {
    pub source_id: String,
    pub title: String,
    pub bounding_box: CachedBoundingBox,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NativeDownloadPolicy {
    schema_version: u8,
    cache_quota_bytes: u64,
    session_download_cap_bytes: u64,
}

impl Default for NativeDownloadPolicy {
    fn default() -> Self {
        Self {
            schema_version: POLICY_SCHEMA_VERSION,
            cache_quota_bytes: DEFAULT_CACHE_QUOTA_BYTES,
            session_download_cap_bytes: DEFAULT_SESSION_DOWNLOAD_CAP_BYTES,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum DownloadState {
    Partial,
    Complete,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DownloadMetadata {
    schema_version: u8,
    cache_key: String,
    url: String,
    expected_bytes: u64,
    expected_sha256: Option<String>,
    downloaded_bytes: u64,
    etag: Option<String>,
    last_modified: Option<String>,
    state: DownloadState,
    computed_sha256: Option<String>,
    /// Added in schema 2. Absent on entries written by schema 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    product: Option<CachedProductFacts>,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DatasetDownloadStatus {
    Missing,
    Partial,
    Complete,
    Cancelled,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetDownloadSnapshot {
    pub cache_key: String,
    pub status: DatasetDownloadStatus,
    pub downloaded_bytes: u64,
    pub expected_bytes: u64,
    pub sha256: Option<String>,
    pub resumed: bool,
    pub quota_bytes: u64,
    pub cache_used_bytes: u64,
    pub free_space_bytes: Option<u64>,
    pub warnings: Vec<String>,
}

/// One cache entry as the inventory reports it.
///
/// `cache_key` is `None` only for stranded files that have no readable metadata.
/// Those are exactly the abandoned partials this inventory exists to surface, so
/// they are listed rather than hidden — but they cannot be described, and saying
/// so is more useful than omitting them.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetCacheEntry {
    pub file_stem: String,
    pub cache_key: Option<String>,
    pub status: DatasetCacheEntryStatus,
    pub expected_bytes: Option<u64>,
    /// Bytes actually on disk right now, measured rather than recalled.
    pub actual_bytes: u64,
    pub recorded_bytes: Option<u64>,
    pub sha256: Option<String>,
    pub url: Option<String>,
    pub url_host: Option<String>,
    pub product: Option<CachedProductFacts>,
    pub metadata_schema_version: Option<u8>,
    pub has_complete_file: bool,
    pub has_partial_file: bool,
    pub has_metadata: bool,
    /// Filesystem modification time in epoch milliseconds, or `None` when the
    /// platform does not report one. Measured, never recorded by us.
    pub last_activity_epoch_ms: Option<u64>,
    pub warnings: Vec<String>,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum DatasetCacheEntryStatus {
    /// Promoted bytes whose length matches the recorded expectation.
    Complete,
    /// Retained partial bytes that a matching request can resume.
    Partial,
    /// Files with no readable metadata, or metadata with no files.
    Abandoned,
}

/// Everything the managed cache holds, read from disk without contacting USGS.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetCacheInventory {
    pub cache_directory: String,
    pub entries: Vec<DatasetCacheEntry>,
    pub cache_used_bytes: u64,
    pub free_space_bytes: Option<u64>,
    pub metadata_schema_version: u8,
    pub warnings: Vec<String>,
}

/// The result of discarding one cache entry, as published to non-Rust callers.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetDiscardOutcome {
    pub cache_key: String,
    /// True when at least one managed file was removed.
    pub discarded: bool,
    pub removed_complete: bool,
    pub removed_partial: bool,
    pub removed_metadata: bool,
    /// Recomputed after deletion, so callers can prove the cache actually shrank.
    pub cache_used_bytes: u64,
}

#[derive(Clone, Debug)]
struct CachePaths {
    final_path: PathBuf,
    partial_path: PathBuf,
    metadata_path: PathBuf,
}

/// Provider discovery metadata that the allowlisted download host may correct.
///
/// Trust boundary: `declared_bytes` is untrusted TNMAccess metadata. Only the allowlisted
/// download host's own `Content-Length`, read over the same no-redirect HTTPS client that
/// performs the transfer, may replace it. The reconciled length then governs every later
/// check, and SHA-256 remains the final authority over the bytes.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatasetSizeReconciliationRequest {
    pub url: String,
    pub declared_bytes: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetSizeReconciliation {
    pub url: String,
    pub declared_bytes: u64,
    pub authoritative_bytes: u64,
    pub corrected: bool,
    pub warnings: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum HttpMethod {
    Get,
    Head,
}

#[derive(Clone, Debug)]
struct HttpRequest {
    method: HttpMethod,
    url: String,
    range_start: Option<u64>,
    if_range: Option<String>,
}

struct HttpResponse {
    status: u16,
    content_length: Option<u64>,
    content_range: Option<String>,
    etag: Option<String>,
    last_modified: Option<String>,
    body: Box<dyn Read + Send>,
}

trait HttpSource {
    fn get(&self, request: &HttpRequest) -> Result<HttpResponse, String>;
}

struct ReqwestSource {
    client: Client,
}

impl ReqwestSource {
    fn new() -> Result<Self, String> {
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(24 * 60 * 60))
            .build()
            .map_err(|error| format!("Could not initialize the dataset HTTP client: {error}"))?;
        Ok(Self { client })
    }
}

impl HttpSource for ReqwestSource {
    fn get(&self, request: &HttpRequest) -> Result<HttpResponse, String> {
        let mut builder = match request.method {
            HttpMethod::Get => self.client.get(&request.url),
            HttpMethod::Head => self.client.head(&request.url),
        }
        .header(ACCEPT_ENCODING, "identity");
        if let Some(start) = request.range_start {
            builder = builder.header(RANGE, format!("bytes={start}-"));
        }
        if let Some(if_range) = &request.if_range {
            builder = builder.header(IF_RANGE, if_range);
        }
        let response = builder
            .send()
            .map_err(|error| format!("Dataset request failed: {error}"))?;
        let status = response.status().as_u16();
        let content_length = header_u64(response.headers(), CONTENT_LENGTH)?;
        let content_range = header_text(response.headers(), CONTENT_RANGE)?;
        let etag = header_text(response.headers(), ETAG)?;
        let last_modified = header_text(response.headers(), LAST_MODIFIED)?;
        Ok(HttpResponse {
            status,
            content_length,
            content_range,
            etag,
            last_modified,
            body: Box::new(response),
        })
    }
}

fn header_text(
    headers: &reqwest::header::HeaderMap,
    name: reqwest::header::HeaderName,
) -> Result<Option<String>, String> {
    headers
        .get(name)
        .map(|value| {
            value
                .to_str()
                .map(str::to_owned)
                .map_err(|_| "Dataset response contains a non-UTF-8 header".to_owned())
        })
        .transpose()
}

fn header_u64(
    headers: &reqwest::header::HeaderMap,
    name: reqwest::header::HeaderName,
) -> Result<Option<u64>, String> {
    header_text(headers, name)?.map_or(Ok(None), |value| {
        value
            .parse::<u64>()
            .map(Some)
            .map_err(|_| "Dataset response contains an invalid byte length".to_owned())
    })
}

fn validate_request(request: &DatasetDownloadRequest) -> Result<(), String> {
    let key = request.cache_key.trim();
    if key.is_empty() || key.len() > MAX_CACHE_KEY_BYTES {
        return Err("Dataset cache key must contain 1 to 512 UTF-8 bytes".to_owned());
    }
    if request.expected_bytes == 0 || request.expected_bytes > MAX_DATASET_BYTES {
        return Err("Expected dataset size must be between 1 byte and 20 GiB".to_owned());
    }
    if request.quota_bytes < request.expected_bytes {
        return Err("Effective dataset cache quota must cover the file".to_owned());
    }
    if let Some(expected) = &request.expected_sha256 {
        if expected.len() != SHA256_HEX_BYTES
            || !expected
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        {
            return Err(
                "Expected dataset SHA-256 must be 64 lowercase hexadecimal characters".to_owned(),
            );
        }
    }
    validate_download_url(&request.url)
}

/// The single hostname, scheme, and path policy shared by the size probe and the transfer.
fn validate_download_url(value: &str) -> Result<(), String> {
    let url =
        reqwest::Url::parse(value).map_err(|error| format!("Dataset URL is invalid: {error}"))?;
    if url.scheme() != "https"
        || url.host_str() != Some(DOWNLOAD_HOST)
        || url.port_or_known_default() != Some(443)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err("Dataset URL is outside the fixed official HTTPS host allowlist".to_owned());
    }
    let path = url.path();
    let lowercase_path = path.to_ascii_lowercase();
    if !path.starts_with(DOWNLOAD_PATH_PREFIX)
        || !(lowercase_path.ends_with(".tif") || lowercase_path.ends_with(".tiff"))
    {
        return Err(
            "Dataset URL must identify an official staged elevation GeoTIFF file".to_owned(),
        );
    }
    Ok(())
}

fn validate_policy(policy: NativeDownloadPolicy) -> Result<NativeDownloadPolicy, String> {
    if policy.schema_version != POLICY_SCHEMA_VERSION {
        return Err("Native dataset download policy schema is unsupported".to_owned());
    }
    if policy.cache_quota_bytes == 0 || policy.cache_quota_bytes > MAX_CACHE_QUOTA_BYTES {
        return Err("Native dataset cache quota must be between 1 byte and 100 GiB".to_owned());
    }
    if policy.session_download_cap_bytes == 0
        || policy.session_download_cap_bytes > MAX_CACHE_QUOTA_BYTES
    {
        return Err("Native dataset session cap must be between 1 byte and 100 GiB".to_owned());
    }
    Ok(policy)
}

fn effective_request(
    mut request: DatasetDownloadRequest,
    policy: NativeDownloadPolicy,
) -> Result<DatasetDownloadRequest, String> {
    let policy = validate_policy(policy)?;
    let _renderer_claimed_consent = request.user_initiated;
    request.quota_bytes = request.quota_bytes.min(policy.cache_quota_bytes);
    validate_request(&request)?;
    Ok(request)
}

fn load_or_create_policy(path: &Path) -> Result<NativeDownloadPolicy, String> {
    match open_verified_read(path, "native dataset download policy") {
        Ok((file, metadata)) => {
            if metadata.len() > 16 * 1024 {
                return Err("Native dataset download policy exceeds 16 KiB".to_owned());
            }
            let policy = serde_json::from_reader(file)
                .map_err(|error| format!("Native dataset download policy is invalid: {error}"))?;
            validate_policy(policy)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let policy = NativeDownloadPolicy::default();
            let parent = path
                .parent()
                .ok_or_else(|| "Native dataset policy path has no parent".to_owned())?;
            fs::create_dir_all(parent)
                .map_err(|error| format!("Could not create native settings directory: {error}"))?;
            let parent_metadata = fs::symlink_metadata(parent)
                .map_err(|error| format!("Could not inspect native settings directory: {error}"))?;
            if parent_metadata.file_type().is_symlink() || !parent_metadata.file_type().is_dir() {
                return Err("Native settings root is not a real directory".to_owned());
            }
            let bytes = serde_json::to_vec_pretty(&policy)
                .map_err(|error| format!("Could not serialize native dataset policy: {error}"))?;
            let mut temporary = NamedTempFile::new_in(parent).map_err(|error| {
                format!("Could not create native policy temporary file: {error}")
            })?;
            temporary
                .write_all(&bytes)
                .and_then(|()| temporary.as_file().sync_all())
                .map_err(|error| {
                    format!("Could not safely write native dataset policy: {error}")
                })?;
            match temporary.persist_noclobber(path) {
                Ok(_) => {}
                Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
                    return load_or_create_policy(path)
                }
                Err(error) => {
                    return Err(format!(
                        "Could not persist native dataset policy: {}",
                        error.error
                    ))
                }
            }
            sync_directory(parent)?;
            Ok(policy)
        }
        Err(error) => Err(format!(
            "Could not open native dataset download policy safely: {error}"
        )),
    }
}

fn load_policy_read_only(path: &Path) -> Result<NativeDownloadPolicy, String> {
    match open_verified_read(path, "native dataset download policy") {
        Ok((file, metadata)) => {
            if metadata.len() > 16 * 1024 {
                return Err("Native dataset download policy exceeds 16 KiB".to_owned());
            }
            let policy = serde_json::from_reader(file)
                .map_err(|error| format!("Native dataset download policy is invalid: {error}"))?;
            validate_policy(policy)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Ok(NativeDownloadPolicy::default())
        }
        Err(error) => Err(format!(
            "Could not open native dataset download policy safely: {error}"
        )),
    }
}

fn reserve_session_bytes(counter: &AtomicU64, bytes: u64, cap: u64) -> Result<u64, String> {
    let mut used = counter.load(Ordering::Acquire);
    loop {
        let next = used
            .checked_add(bytes)
            .ok_or_else(|| "Dataset session accounting overflowed".to_owned())?;
        if next > cap {
            return Err("Dataset download would exceed the native per-session cap".to_owned());
        }
        match counter.compare_exchange_weak(used, next, Ordering::AcqRel, Ordering::Acquire) {
            Ok(_) => return Ok(next),
            Err(actual) => used = actual,
        }
    }
}

fn session_reservation_bytes(
    directory: &Path,
    request: &DatasetDownloadRequest,
) -> Result<u64, String> {
    let paths = cache_paths(directory, &request.cache_key);
    if regular_file_bytes(&paths.final_path)?.is_some() {
        return Ok(0);
    }
    let existing = regular_file_bytes(&paths.partial_path)?.unwrap_or(0);
    Ok(request.expected_bytes.saturating_sub(existing))
}

fn cache_paths(directory: &Path, cache_key: &str) -> CachePaths {
    let digest = Sha256::digest(cache_key.trim().as_bytes());
    let stem = format!("{digest:x}");
    CachePaths {
        final_path: directory.join(format!("{stem}.geotiff")),
        partial_path: directory.join(format!("{stem}.part")),
        metadata_path: directory.join(format!("{stem}.download.json")),
    }
}

fn open_verified_read(path: &Path, label: &str) -> std::io::Result<(File, fs::Metadata)> {
    #[cfg(not(windows))]
    let expected = fs::symlink_metadata(path)?;
    #[cfg(windows)]
    let (expected, expected_identity) = {
        let expected_file = open_nofollow(path, false, false)?;
        let expected = expected_file.metadata()?;
        let expected_identity = same_file::Handle::from_file(expected_file)?;
        (expected, expected_identity)
    };
    if expected.file_type().is_symlink()
        || !expected.file_type().is_file()
        || is_reparse_point(&expected)
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("{label} is not a non-link regular file"),
        ));
    }
    let file = open_nofollow(path, false, false)?;
    let opened = file.metadata()?;
    #[cfg(not(windows))]
    let unchanged = same_file(&expected, &opened);
    #[cfg(windows)]
    let unchanged = same_file(&expected_identity, &open_file_identity(&file)?);
    if !opened.is_file() || is_reparse_point(&opened) || !unchanged {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("{label} changed while it was being opened"),
        ));
    }
    Ok((file, opened))
}

#[cfg(not(windows))]
fn open_verified_partial(path: &Path, expected: Option<&fs::Metadata>) -> std::io::Result<File> {
    let file = open_nofollow(path, true, expected.is_none())?;
    let opened = file.metadata()?;
    if !opened.is_file() || is_reparse_point(&opened) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "partial dataset handle is not a non-link regular file",
        ));
    }
    if expected.is_some_and(|expected| !same_file(expected, &opened)) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "partial dataset file changed while it was being opened",
        ));
    }
    Ok(file)
}

#[cfg(windows)]
fn open_verified_partial(
    path: &Path,
    expected: Option<&same_file::Handle>,
) -> std::io::Result<File> {
    let file = open_nofollow(path, true, expected.is_none())?;
    let opened = file.metadata()?;
    if !opened.is_file() || is_reparse_point(&opened) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "partial dataset handle is not a non-link regular file",
        ));
    }
    if let Some(expected) = expected {
        let opened_identity = open_file_identity(&file)?;
        if !same_file(expected, &opened_identity) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "partial dataset file changed while it was being opened",
            ));
        }
    }
    Ok(file)
}

#[cfg(unix)]
fn open_nofollow(path: &Path, write: bool, create_new: bool) -> std::io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    let mut options = OpenOptions::new();
    options.read(true).write(write).create_new(create_new);
    options.custom_flags(libc::O_NOFOLLOW).open(path)
}

#[cfg(windows)]
fn open_nofollow(path: &Path, write: bool, create_new: bool) -> std::io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    let mut options = OpenOptions::new();
    options.read(true).write(write).create_new(create_new);
    options
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
}

#[cfg(not(any(unix, windows)))]
fn open_nofollow(path: &Path, write: bool, create_new: bool) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options
        .read(true)
        .write(write)
        .create_new(create_new)
        .open(path)
}

#[cfg(windows)]
fn is_reparse_point(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_metadata: &fs::Metadata) -> bool {
    false
}

#[cfg(unix)]
fn same_file(left: &fs::Metadata, right: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    left.dev() == right.dev() && left.ino() == right.ino()
}

#[cfg(windows)]
fn open_file_identity(file: &File) -> std::io::Result<same_file::Handle> {
    same_file::Handle::from_file(file.try_clone()?)
}

#[cfg(windows)]
fn same_file(left: &same_file::Handle, right: &same_file::Handle) -> bool {
    // Live-handle volume serial + file index identity detects replacement, not content changes.
    left == right
}

#[cfg(not(any(unix, windows)))]
fn same_file(left: &fs::Metadata, right: &fs::Metadata) -> bool {
    left.len() == right.len()
        && left.created().ok() == right.created().ok()
        && left.modified().ok() == right.modified().ok()
}

fn read_metadata(path: &Path) -> Result<Option<DownloadMetadata>, String> {
    let (file, metadata) = match open_verified_read(path, "dataset metadata") {
        Ok(opened) => opened,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Could not inspect dataset metadata: {error}")),
    };
    if metadata.len() > 64 * 1024 {
        return Err("Dataset metadata is not a bounded regular file".to_owned());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(64 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("Could not read dataset metadata: {error}"))?;
    if bytes.len() > 64 * 1024 {
        return Err("Dataset metadata is not a bounded regular file".to_owned());
    }
    let value: DownloadMetadata = serde_json::from_slice(&bytes)
        .map_err(|error| format!("Dataset metadata is corrupt: {error}"))?;
    // Accept every schema this build understands, not only the newest. Refusing
    // an older entry would make an existing cache unreadable and strand bytes an
    // operator already paid to download.
    if value.schema_version < MINIMUM_METADATA_SCHEMA_VERSION
        || value.schema_version > METADATA_SCHEMA_VERSION
    {
        return Err("Dataset metadata schema is unsupported".to_owned());
    }
    Ok(Some(value))
}

fn write_metadata(path: &Path, metadata: &DownloadMetadata) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Dataset metadata path has no parent".to_owned())?;
    let bytes = serde_json::to_vec(metadata)
        .map_err(|error| format!("Could not serialize dataset metadata: {error}"))?;
    let mut temporary = NamedTempFile::new_in(parent)
        .map_err(|error| format!("Could not create dataset metadata temporary file: {error}"))?;
    temporary
        .write_all(&bytes)
        .and_then(|()| temporary.as_file().sync_all())
        .map_err(|error| format!("Could not safely write dataset metadata: {error}"))?;
    temporary
        .persist(path)
        .map_err(|error| format!("Could not replace dataset metadata: {}", error.error))?;
    sync_directory(parent)?;
    Ok(())
}

fn sync_directory(_directory: &Path) -> Result<(), String> {
    #[cfg(unix)]
    File::open(_directory)
        .and_then(|file| file.sync_all())
        .map_err(|error| format!("Could not sync the dataset cache directory: {error}"))?;
    Ok(())
}

fn request_matches(metadata: &DownloadMetadata, request: &DatasetDownloadRequest) -> bool {
    metadata.cache_key == request.cache_key.trim()
        && metadata.url == request.url
        && metadata.expected_bytes == request.expected_bytes
        && metadata.expected_sha256 == request.expected_sha256
}

fn cache_used_bytes(directory: &Path) -> Result<u64, String> {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(error) => return Err(format!("Could not inspect dataset cache: {error}")),
    };
    let mut total = 0_u64;
    for entry in entries {
        let entry = entry.map_err(|error| format!("Could not inspect dataset cache: {error}"))?;
        let file_type = entry
            .file_type()
            .map_err(|error| format!("Could not inspect dataset cache entry: {error}"))?;
        if file_type.is_symlink() {
            return Err("Dataset cache contains an unsafe symbolic link".to_owned());
        }
        if !file_type.is_file() {
            continue;
        }
        let path = entry.path();
        let extension = path.extension().and_then(|value| value.to_str());
        if matches!(extension, Some("geotiff" | "part")) {
            total = total
                .checked_add(
                    open_verified_read(&path, "dataset cache entry")
                        .map_err(|error| format!("Could not inspect dataset cache size: {error}"))?
                        .1
                        .len(),
                )
                .ok_or_else(|| "Dataset cache size overflowed".to_owned())?;
        }
    }
    Ok(total)
}

fn available_space(directory: &Path) -> Option<u64> {
    fs2::available_space(directory)
        .ok()
        .map(|bytes| bytes.min(JAVASCRIPT_MAX_SAFE_INTEGER))
}

fn ensure_cache_directory(directory: &Path) -> Result<(), String> {
    fs::create_dir_all(directory)
        .map_err(|error| format!("Could not create dataset cache directory: {error}"))?;
    let metadata = fs::symlink_metadata(directory)
        .map_err(|error| format!("Could not inspect dataset cache directory: {error}"))?;
    if !metadata.file_type().is_dir() || metadata.file_type().is_symlink() {
        return Err("Dataset cache root is not a real directory".to_owned());
    }
    Ok(())
}

#[derive(Debug)]
struct CacheDirectoryLock {
    _file: File,
}

fn acquire_cache_directory_lock(directory: &Path) -> Result<CacheDirectoryLock, String> {
    ensure_cache_directory(directory)?;
    let path = directory.join(CACHE_LOCK_FILE);
    let file = match open_nofollow(&path, true, true) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            open_nofollow(&path, true, false)
                .map_err(|error| format!("Could not safely open dataset cache lock: {error}"))?
        }
        Err(error) => return Err(format!("Could not create dataset cache lock: {error}")),
    };
    let metadata = file
        .metadata()
        .map_err(|error| format!("Could not inspect dataset cache lock: {error}"))?;
    if !metadata.is_file() || is_reparse_point(&metadata) {
        return Err("Dataset cache lock is not a non-link regular file".to_owned());
    }
    file.try_lock_exclusive().map_err(|error| {
        let contended = fs2::lock_contended_error();
        if error.kind() == std::io::ErrorKind::WouldBlock
            || error.raw_os_error() == contended.raw_os_error()
        {
            "Another process is changing this dataset cache; retry after it finishes".to_owned()
        } else {
            format!("Could not lock dataset cache: {error}")
        }
    })?;
    Ok(CacheDirectoryLock { _file: file })
}

fn hash_file_with_state(
    path: &Path,
    cancelled: Option<&AtomicBool>,
) -> Result<Option<(String, Sha256)>, String> {
    let (mut file, _) = open_verified_read(path, "dataset to hash")
        .map_err(|error| format!("Could not hash dataset: {error}"))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0_u8; COPY_BUFFER_BYTES];
    loop {
        if cancelled.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
            return Ok(None);
        }
        let read = file
            .read(&mut buffer)
            .map_err(|error| format!("Could not hash dataset: {error}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    let sha256 = format!("{:x}", hasher.clone().finalize());
    Ok(Some((sha256, hasher)))
}

fn hash_file(path: &Path, cancelled: Option<&AtomicBool>) -> Result<Option<String>, String> {
    Ok(hash_file_with_state(path, cancelled)?.map(|(sha256, _)| sha256))
}

fn checkpoint_sha256(downloaded: u64, hasher: &Sha256) -> Option<String> {
    (downloaded > 0).then(|| format!("{:x}", hasher.clone().finalize()))
}

fn content_range_start(value: &str, expected_total: u64) -> Result<u64, String> {
    let value = value
        .strip_prefix("bytes ")
        .ok_or_else(|| "Dataset resume response has an invalid Content-Range unit".to_owned())?;
    let (range, total) = value
        .split_once('/')
        .ok_or_else(|| "Dataset resume response has a malformed Content-Range".to_owned())?;
    if total.parse::<u64>().ok() != Some(expected_total) {
        return Err("Dataset resume response total does not match the expected size".to_owned());
    }
    let (start, end) = range
        .split_once('-')
        .ok_or_else(|| "Dataset resume response has a malformed byte range".to_owned())?;
    let start = start
        .parse::<u64>()
        .map_err(|_| "Dataset resume response has an invalid range start".to_owned())?;
    let end = end
        .parse::<u64>()
        .map_err(|_| "Dataset resume response has an invalid range end".to_owned())?;
    if end < start || end != expected_total - 1 {
        return Err("Dataset resume response byte range is outside the expected file".to_owned());
    }
    Ok(start)
}

fn resumable_validator(metadata: &DownloadMetadata) -> Option<String> {
    metadata
        .etag
        .as_ref()
        .filter(|value| !value.starts_with("W/"))
        .cloned()
        .or_else(|| metadata.last_modified.clone())
}

fn inspect_in_directory(
    directory: &Path,
    request: &DatasetDownloadRequest,
) -> Result<DatasetDownloadSnapshot, String> {
    validate_request(request)?;
    ensure_cache_directory(directory)?;
    let paths = cache_paths(directory, &request.cache_key);
    let mut metadata = read_metadata(&paths.metadata_path)?;
    if let Some(metadata) = &metadata {
        if !request_matches(metadata, request) {
            return Err("Existing dataset cache metadata does not match this request".to_owned());
        }
    }
    let final_bytes = regular_file_bytes(&paths.final_path)?;
    let partial_bytes = regular_file_bytes(&paths.partial_path)?;
    if final_bytes.is_some() && partial_bytes.is_some() {
        return Err("Dataset cache contains both complete and partial files".to_owned());
    }
    let (status, downloaded_bytes, sha256) = if let Some(bytes) = final_bytes {
        if bytes != request.expected_bytes {
            return Err("Completed dataset size does not match its expected size".to_owned());
        }
        let metadata = metadata
            .as_mut()
            .ok_or_else(|| "Completed dataset is missing provenance metadata".to_owned())?;
        if metadata.state != DownloadState::Complete
            || metadata.computed_sha256.is_none()
            || request.expected_sha256.is_some()
        {
            let actual = hash_file(&paths.final_path, None)?.ok_or_else(|| {
                "Dataset cache verification was unexpectedly cancelled".to_owned()
            })?;
            if request
                .expected_sha256
                .as_ref()
                .is_some_and(|expected| expected != &actual)
            {
                return Err(
                    "Completed dataset digest does not match its expected SHA-256".to_owned(),
                );
            }
            if metadata.state != DownloadState::Complete || metadata.computed_sha256.is_none() {
                metadata.state = DownloadState::Complete;
                metadata.downloaded_bytes = bytes;
                metadata.computed_sha256 = Some(actual);
                write_metadata(&paths.metadata_path, metadata)?;
            }
        }
        if request
            .expected_sha256
            .as_ref()
            .is_some_and(|expected| metadata.computed_sha256.as_ref() != Some(expected))
        {
            return Err("Completed dataset digest does not match its expected SHA-256".to_owned());
        }
        (
            DatasetDownloadStatus::Complete,
            bytes,
            metadata.computed_sha256.clone(),
        )
    } else if let Some(bytes) = partial_bytes {
        if bytes > request.expected_bytes {
            return Err("Partial dataset exceeds its expected size".to_owned());
        }
        if metadata.is_none() {
            return Err("Partial dataset is missing crash-recovery metadata".to_owned());
        }
        (DatasetDownloadStatus::Partial, bytes, None)
    } else {
        (DatasetDownloadStatus::Missing, 0, None)
    };
    Ok(DatasetDownloadSnapshot {
        cache_key: request.cache_key.trim().to_owned(),
        status,
        downloaded_bytes,
        expected_bytes: request.expected_bytes,
        sha256,
        resumed: false,
        quota_bytes: request.quota_bytes,
        cache_used_bytes: cache_used_bytes(directory)?,
        free_space_bytes: available_space(directory),
        warnings: vec![
            "Cached bytes are an opaque GeoTIFF source file; no raster, elevation, or datum validation has been performed."
                .to_owned(),
        ],
    })
}

fn missing_snapshot(request: &DatasetDownloadRequest) -> DatasetDownloadSnapshot {
    DatasetDownloadSnapshot {
        cache_key: request.cache_key.trim().to_owned(),
        status: DatasetDownloadStatus::Missing,
        downloaded_bytes: 0,
        expected_bytes: request.expected_bytes,
        sha256: None,
        resumed: false,
        quota_bytes: request.quota_bytes,
        cache_used_bytes: 0,
        free_space_bytes: None,
        warnings: vec![
            "Cached bytes are an opaque GeoTIFF source file; no raster, elevation, or datum validation has been performed."
                .to_owned(),
        ],
    }
}

fn inspect_in_directory_read_only(
    directory: &Path,
    request: &DatasetDownloadRequest,
) -> Result<DatasetDownloadSnapshot, String> {
    validate_request(request)?;
    let directory_metadata = match fs::symlink_metadata(directory) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(missing_snapshot(request))
        }
        Err(error) => {
            return Err(format!(
                "Could not inspect dataset cache directory: {error}"
            ))
        }
    };
    if directory_metadata.file_type().is_symlink()
        || !directory_metadata.file_type().is_dir()
        || is_reparse_point(&directory_metadata)
    {
        return Err("Dataset cache root is not a real directory".to_owned());
    }
    let paths = cache_paths(directory, &request.cache_key);
    let metadata = read_metadata(&paths.metadata_path)?;
    if let Some(metadata) = &metadata {
        if !request_matches(metadata, request) {
            return Err("Existing dataset cache metadata does not match this request".to_owned());
        }
    }
    let final_bytes = regular_file_bytes(&paths.final_path)?;
    let partial_bytes = regular_file_bytes(&paths.partial_path)?;
    if final_bytes.is_some() && partial_bytes.is_some() {
        return Err("Dataset cache contains both complete and partial files".to_owned());
    }
    let (status, downloaded_bytes, sha256) = if let Some(bytes) = final_bytes {
        if bytes != request.expected_bytes {
            return Err("Completed dataset size does not match its expected size".to_owned());
        }
        let metadata = metadata
            .as_ref()
            .ok_or_else(|| "Completed dataset is missing provenance metadata".to_owned())?;
        let actual = hash_file(&paths.final_path, None)?
            .ok_or_else(|| "Dataset cache verification was unexpectedly cancelled".to_owned())?;
        if metadata
            .computed_sha256
            .as_ref()
            .is_some_and(|recorded| recorded != &actual)
        {
            return Err("Completed dataset bytes do not match recorded cache metadata".to_owned());
        }
        if request
            .expected_sha256
            .as_ref()
            .is_some_and(|expected| expected != &actual)
        {
            return Err("Completed dataset digest does not match its expected SHA-256".to_owned());
        }
        (DatasetDownloadStatus::Complete, bytes, Some(actual))
    } else if let Some(bytes) = partial_bytes {
        if bytes > request.expected_bytes {
            return Err("Partial dataset exceeds its expected size".to_owned());
        }
        if metadata.is_none() {
            return Err("Partial dataset is missing crash-recovery metadata".to_owned());
        }
        (DatasetDownloadStatus::Partial, bytes, None)
    } else {
        (DatasetDownloadStatus::Missing, 0, None)
    };
    Ok(DatasetDownloadSnapshot {
        cache_key: request.cache_key.trim().to_owned(),
        status,
        downloaded_bytes,
        expected_bytes: request.expected_bytes,
        sha256,
        resumed: false,
        quota_bytes: request.quota_bytes,
        cache_used_bytes: cache_used_bytes(directory)?,
        free_space_bytes: available_space(directory),
        warnings: vec![
            "Cached bytes are an opaque GeoTIFF source file; no raster, elevation, or datum validation has been performed."
                .to_owned(),
        ],
    })
}

fn regular_file_bytes(path: &Path) -> Result<Option<u64>, String> {
    match open_verified_read(path, "dataset cache file") {
        Ok((_, metadata)) => Ok(Some(metadata.len())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Could not inspect dataset cache file: {error}")),
    }
}

fn download_with_source(
    directory: &Path,
    request: &DatasetDownloadRequest,
    cancelled: &AtomicBool,
    source: &dyn HttpSource,
) -> Result<DatasetDownloadSnapshot, String> {
    let initial = inspect_in_directory(directory, request)?;
    if initial.status == DatasetDownloadStatus::Complete {
        return Ok(initial);
    }
    let paths = cache_paths(directory, &request.cache_key);
    let mut metadata = read_metadata(&paths.metadata_path)?.unwrap_or(DownloadMetadata {
        schema_version: METADATA_SCHEMA_VERSION,
        cache_key: request.cache_key.trim().to_owned(),
        url: request.url.clone(),
        expected_bytes: request.expected_bytes,
        expected_sha256: request.expected_sha256.clone(),
        downloaded_bytes: 0,
        etag: None,
        last_modified: None,
        state: DownloadState::Partial,
        computed_sha256: None,
        product: request.product.clone(),
    });
    // Migrate a schema 1 entry in place the next time it is written. Provider
    // facts are descriptive, so filling them in never changes what was fetched
    // or which bytes are retained; an entry whose caller supplied none stays
    // honestly unlabelled instead of gaining invented facts.
    if metadata.product.is_none() {
        metadata.product = request.product.clone();
    }
    metadata.schema_version = METADATA_SCHEMA_VERSION;
    #[cfg(not(windows))]
    let expected_partial = match open_verified_read(&paths.partial_path, "partial dataset file") {
        Ok((_, metadata)) => Some(metadata),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(format!("Could not inspect partial dataset file: {error}")),
    };
    #[cfg(windows)]
    let (expected_partial, expected_partial_identity) =
        match open_verified_read(&paths.partial_path, "partial dataset file") {
            Ok((file, metadata)) => {
                let identity = same_file::Handle::from_file(file).map_err(|error| {
                    format!("Could not inspect partial dataset file identity: {error}")
                })?;
                (Some(metadata), Some(identity))
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (None, None),
            Err(error) => return Err(format!("Could not inspect partial dataset file: {error}")),
        };
    let physical_existing = expected_partial.as_ref().map_or(0, fs::Metadata::len);
    let mut existing = physical_existing;
    let mut partial_hasher = Sha256::new();
    if existing > 0 {
        let recorded_sha256 = metadata.computed_sha256.clone();
        let authenticated = if metadata.downloaded_bytes == existing && recorded_sha256.is_some() {
            let Some((actual_sha256, hasher)) =
                hash_file_with_state(&paths.partial_path, Some(cancelled))?
            else {
                return cancelled_snapshot(
                    directory,
                    request,
                    existing,
                    false,
                    available_space(directory),
                );
            };
            if recorded_sha256.as_ref() == Some(&actual_sha256) {
                partial_hasher = hasher;
                true
            } else {
                false
            }
        } else {
            false
        };
        if !authenticated {
            existing = 0;
        }
    }
    metadata.downloaded_bytes = existing;
    metadata.state = DownloadState::Partial;
    if existing == 0 {
        metadata.computed_sha256 = None;
    }
    write_metadata(&paths.metadata_path, &metadata)?;

    let used = cache_used_bytes(directory)?;
    let remaining = request.expected_bytes.saturating_sub(physical_existing);
    if used.saturating_add(remaining) > request.quota_bytes {
        return Err("Dataset download would exceed the selected cache quota".to_owned());
    }
    let free = available_space(directory);
    if free.is_some_and(|bytes| bytes < remaining.saturating_add(MIN_FREE_SPACE_HEADROOM_BYTES)) {
        return Err(
            "Dataset download does not have enough free disk space plus safety headroom".to_owned(),
        );
    }

    if existing == request.expected_bytes {
        return verify_and_promote(directory, request, paths, metadata, false, free, cancelled);
    }
    if cancelled.load(Ordering::Relaxed) {
        return cancelled_snapshot(directory, request, existing, false, free);
    }

    let validator = resumable_validator(&metadata);
    let range_start = (existing > 0 && validator.is_some()).then_some(existing);
    let http_request = HttpRequest {
        method: HttpMethod::Get,
        url: request.url.clone(),
        range_start,
        if_range: range_start.and(validator),
    };
    let mut response = source.get(&http_request)?;
    let mut resumed = false;
    match (range_start, response.status) {
        (Some(start), 206) => {
            let actual_start = content_range_start(
                response
                    .content_range
                    .as_deref()
                    .ok_or_else(|| "Dataset resume response is missing Content-Range".to_owned())?,
                request.expected_bytes,
            )?;
            if actual_start != start
                || response.content_length != Some(request.expected_bytes - start)
            {
                return Err("Dataset resume response does not match the requested range".to_owned());
            }
            if metadata.etag.is_some() && response.etag != metadata.etag {
                return Err("Dataset ETag changed during resume".to_owned());
            }
            if metadata.etag.is_none()
                && metadata.last_modified.is_some()
                && response.last_modified != metadata.last_modified
            {
                return Err("Dataset Last-Modified validator changed during resume".to_owned());
            }
            resumed = true;
        }
        (Some(_), 200) | (None, 200) => {
            if response.content_length != Some(request.expected_bytes) {
                return Err(
                    "Dataset response length does not match the expected byte size".to_owned(),
                );
            }
            existing = 0;
            partial_hasher = Sha256::new();
        }
        (Some(_), status) => {
            return Err(format!(
                "Dataset resume request returned HTTP {status}; expected 206 or a validated 200 restart"
            ));
        }
        (None, status) => {
            return Err(format!(
                "Dataset request returned HTTP {status}; expected 200"
            ));
        }
    }

    #[cfg(not(windows))]
    let mut file = open_verified_partial(&paths.partial_path, expected_partial.as_ref())
        .map_err(|error| format!("Could not open partial dataset file: {error}"))?;
    #[cfg(windows)]
    let mut file = open_verified_partial(&paths.partial_path, expected_partial_identity.as_ref())
        .map_err(|error| format!("Could not open partial dataset file: {error}"))?;
    if existing == 0 {
        file.set_len(0)
            .map_err(|error| format!("Could not truncate partial dataset file: {error}"))?;
    }
    file.seek(SeekFrom::Start(existing))
        .map_err(|error| format!("Could not seek partial dataset file: {error}"))?;
    metadata.etag = response.etag.take();
    metadata.last_modified = response.last_modified.take();
    metadata.downloaded_bytes = existing;
    metadata.computed_sha256 = checkpoint_sha256(existing, &partial_hasher);
    write_metadata(&paths.metadata_path, &metadata)?;

    let mut downloaded = existing;
    let mut last_checkpoint = existing;
    let mut buffer = vec![0_u8; COPY_BUFFER_BYTES];
    loop {
        if cancelled.load(Ordering::Relaxed) {
            file.sync_all()
                .map_err(|error| format!("Could not sync cancelled dataset download: {error}"))?;
            metadata.downloaded_bytes = downloaded;
            metadata.computed_sha256 = checkpoint_sha256(downloaded, &partial_hasher);
            write_metadata(&paths.metadata_path, &metadata)?;
            return cancelled_snapshot(directory, request, downloaded, resumed, free);
        }
        let read = match response.body.read(&mut buffer) {
            Ok(read) => read,
            Err(error) => {
                let _ = file.sync_all();
                metadata.downloaded_bytes = downloaded;
                metadata.computed_sha256 = checkpoint_sha256(downloaded, &partial_hasher);
                let _ = write_metadata(&paths.metadata_path, &metadata);
                return Err(format!("Dataset response stream failed: {error}"));
            }
        };
        if read == 0 {
            break;
        }
        let next = downloaded
            .checked_add(read as u64)
            .ok_or_else(|| "Dataset byte count overflowed".to_owned())?;
        if next > request.expected_bytes {
            return Err("Dataset response exceeded the expected byte size".to_owned());
        }
        file.write_all(&buffer[..read])
            .map_err(|error| format!("Could not write partial dataset: {error}"))?;
        partial_hasher.update(&buffer[..read]);
        downloaded = next;
        if downloaded.saturating_sub(last_checkpoint) >= CHECKPOINT_BYTES {
            file.sync_data()
                .map_err(|error| format!("Could not checkpoint partial dataset: {error}"))?;
            metadata.downloaded_bytes = downloaded;
            metadata.computed_sha256 = checkpoint_sha256(downloaded, &partial_hasher);
            write_metadata(&paths.metadata_path, &metadata)?;
            last_checkpoint = downloaded;
        }
    }
    file.sync_all()
        .map_err(|error| format!("Could not sync completed dataset bytes: {error}"))?;
    if downloaded != request.expected_bytes {
        metadata.downloaded_bytes = downloaded;
        metadata.computed_sha256 = checkpoint_sha256(downloaded, &partial_hasher);
        write_metadata(&paths.metadata_path, &metadata)?;
        return Err(format!(
            "Dataset response ended at {downloaded} bytes; expected {}",
            request.expected_bytes
        ));
    }
    metadata.downloaded_bytes = downloaded;
    metadata.computed_sha256 = checkpoint_sha256(downloaded, &partial_hasher);
    write_metadata(&paths.metadata_path, &metadata)?;
    verify_and_promote(
        directory, request, paths, metadata, resumed, free, cancelled,
    )
}

fn verify_and_promote(
    directory: &Path,
    request: &DatasetDownloadRequest,
    paths: CachePaths,
    mut metadata: DownloadMetadata,
    resumed: bool,
    free: Option<u64>,
    cancelled: &AtomicBool,
) -> Result<DatasetDownloadSnapshot, String> {
    let Some(actual) = hash_file(&paths.partial_path, Some(cancelled))? else {
        return cancelled_snapshot(directory, request, metadata.downloaded_bytes, resumed, free);
    };
    if cancelled.load(Ordering::Relaxed) {
        return cancelled_snapshot(directory, request, metadata.downloaded_bytes, resumed, free);
    }
    if request
        .expected_sha256
        .as_ref()
        .is_some_and(|expected| expected != &actual)
    {
        return Err(format!(
            "Dataset SHA-256 does not match the expected digest; actual digest is {actual}"
        ));
    }
    fs::rename(&paths.partial_path, &paths.final_path)
        .map_err(|error| format!("Could not atomically promote verified dataset: {error}"))?;
    // The writable partial handle is flushed before this function is entered. Reopening the
    // promoted file read-only and calling sync_all fails with Access Denied on Windows even though
    // the rename succeeded. Durability after the rename is completed by the directory sync below.
    sync_directory(directory)?;
    metadata.state = DownloadState::Complete;
    metadata.downloaded_bytes = request.expected_bytes;
    metadata.computed_sha256 = Some(actual.clone());
    write_metadata(&paths.metadata_path, &metadata)?;
    let used = cache_used_bytes(directory)?;
    Ok(DatasetDownloadSnapshot {
        cache_key: request.cache_key.trim().to_owned(),
        status: DatasetDownloadStatus::Complete,
        downloaded_bytes: request.expected_bytes,
        expected_bytes: request.expected_bytes,
        sha256: Some(actual),
        resumed,
        quota_bytes: request.quota_bytes,
        cache_used_bytes: used,
        free_space_bytes: free,
        warnings: vec![
            "SHA-256 verifies the downloaded bytes only; GeoTIFF structure, elevation values, CRS, and vertical datum remain unvalidated."
                .to_owned(),
        ],
    })
}

fn cancelled_snapshot(
    directory: &Path,
    request: &DatasetDownloadRequest,
    downloaded: u64,
    resumed: bool,
    free: Option<u64>,
) -> Result<DatasetDownloadSnapshot, String> {
    Ok(DatasetDownloadSnapshot {
        cache_key: request.cache_key.trim().to_owned(),
        status: DatasetDownloadStatus::Cancelled,
        downloaded_bytes: downloaded,
        expected_bytes: request.expected_bytes,
        sha256: None,
        resumed,
        quota_bytes: request.quota_bytes,
        cache_used_bytes: cache_used_bytes(directory)?,
        free_space_bytes: free,
        warnings: vec!["Partial bytes were retained for a validated future resume.".to_owned()],
    })
}

struct ActiveGuard {
    key: String,
}

fn register_download(
    active: &mut HashMap<String, Arc<AtomicBool>>,
    cache_key: &str,
    cancellation: Arc<AtomicBool>,
) -> Result<(), String> {
    if active.contains_key(cache_key) {
        return Err("A dataset download with this cache key is already active".to_owned());
    }
    if !active.is_empty() {
        return Err(
            "Another dataset download is active; wait for it to finish so the cache quota remains enforceable"
                .to_owned(),
        );
    }
    active.insert(cache_key.to_owned(), cancellation);
    Ok(())
}

impl Drop for ActiveGuard {
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE_DOWNLOADS
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
        {
            active.remove(&self.key);
        }
    }
}

pub fn start_download(
    directory: &Path,
    policy_path: &Path,
    request: DatasetDownloadRequest,
) -> Result<DatasetDownloadSnapshot, String> {
    start_download_with_cancellation(
        directory,
        policy_path,
        request,
        Arc::new(AtomicBool::new(false)),
    )
}

pub fn start_download_with_cancellation(
    directory: &Path,
    policy_path: &Path,
    request: DatasetDownloadRequest,
    cancellation: Arc<AtomicBool>,
) -> Result<DatasetDownloadSnapshot, String> {
    let policy = load_or_create_policy(policy_path)?;
    let request = effective_request(request, policy)?;
    let _cache_lock = acquire_cache_directory_lock(directory)?;
    {
        let mut active = ACTIVE_DOWNLOADS
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .map_err(|_| "Dataset download registry lock is poisoned".to_owned())?;
        register_download(&mut active, request.cache_key.trim(), cancellation.clone())?;
    }
    let _guard = ActiveGuard {
        key: request.cache_key.trim().to_owned(),
    };
    reserve_session_bytes(
        &SESSION_RESERVED_BYTES,
        session_reservation_bytes(directory, &request)?,
        policy.session_download_cap_bytes,
    )?;
    let source = ReqwestSource::new()?;
    download_with_source(directory, &request, &cancellation, &source)
}

/// Establishes the authoritative byte count for one allowlisted object before any caller
/// reserves quota, derives a cache key, or starts a transfer.
///
/// TNMAccess publishes `sizeInBytes` values that disagree with the object the download host
/// actually serves, which made those products permanently undownloadable behind the
/// fail-closed length guard. The only value trusted to correct that metadata is the
/// allowlisted host's own `Content-Length`, read here with the same scheme, hostname, path,
/// and no-redirect policy the transfer uses. Nothing else may override discovery metadata,
/// and this probe never relaxes a later check: the transfer still demands exactly this many
/// bytes, and SHA-256 verification stays the final authority.
pub fn reconcile_dataset_size(
    request: &DatasetSizeReconciliationRequest,
) -> Result<DatasetSizeReconciliation, String> {
    let source = ReqwestSource::new()?;
    reconcile_with_source(request, &source)
}

fn reconcile_with_source(
    request: &DatasetSizeReconciliationRequest,
    source: &dyn HttpSource,
) -> Result<DatasetSizeReconciliation, String> {
    validate_download_url(&request.url)?;
    if request.declared_bytes == 0 || request.declared_bytes > MAX_DATASET_BYTES {
        return Err("Declared dataset size must be between 1 byte and 20 GiB".to_owned());
    }
    let response = source.get(&HttpRequest {
        method: HttpMethod::Head,
        url: request.url.clone(),
        range_start: None,
        if_range: None,
    })?;
    if response.status != 200 {
        return Err(format!(
            "Dataset size probe returned HTTP {}; expected 200 from the allowlisted host",
            response.status
        ));
    }
    let Some(authoritative_bytes) = response.content_length else {
        return Err(
            "Dataset size probe did not report a Content-Length, so the provider size cannot be reconciled"
                .to_owned(),
        );
    };
    if authoritative_bytes == 0 || authoritative_bytes > MAX_DATASET_BYTES {
        return Err(
            "Dataset size probe reported a length outside the supported 1 byte to 20 GiB range"
                .to_owned(),
        );
    }
    let corrected = authoritative_bytes != request.declared_bytes;
    Ok(DatasetSizeReconciliation {
        url: request.url.clone(),
        declared_bytes: request.declared_bytes,
        authoritative_bytes,
        corrected,
        warnings: if corrected {
            vec![format!(
                "Provider metadata declared {} bytes; the official download host reports {authoritative_bytes} bytes. The host length is authoritative for the quota reservation, cache identity, progress, and the final length check; SHA-256 remains the final authority over the bytes.",
                request.declared_bytes
            )]
        } else {
            Vec::new()
        },
    })
}

pub fn cancel_download(cache_key: &str) -> Result<bool, String> {
    if cache_key.trim().is_empty() || cache_key.len() > MAX_CACHE_KEY_BYTES {
        return Err("Dataset cache key must contain 1 to 512 UTF-8 bytes".to_owned());
    }
    let active = ACTIVE_DOWNLOADS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|_| "Dataset download registry lock is poisoned".to_owned())?;
    let Some(flag) = active.get(cache_key.trim()) else {
        return Ok(false);
    };
    flag.store(true, Ordering::Relaxed);
    Ok(true)
}

pub fn inspect_download(
    directory: &Path,
    policy_path: &Path,
    request: DatasetDownloadRequest,
) -> Result<DatasetDownloadSnapshot, String> {
    let policy = load_policy_read_only(policy_path)?;
    let request = effective_request(request, policy)?;
    inspect_in_directory_read_only(directory, &request)
}

fn modified_epoch_ms(metadata: &fs::Metadata) -> Option<u64> {
    metadata
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|elapsed| elapsed.as_millis().min(JAVASCRIPT_MAX_SAFE_INTEGER as u128) as u64)
}

/// List everything the managed cache holds, without contacting USGS.
///
/// Read-only by construction: it never creates the cache directory, never takes
/// the write lock, and never reads a policy file. An absent cache is an empty
/// inventory, not an error, so opening the manager cannot itself create state.
///
/// Every file is opened through the same non-following, regular-file-verified
/// path the download uses, so a symlink planted in the cache is refused here
/// too rather than being followed and reported as cached content.
pub fn inventory_downloads(directory: &Path) -> Result<DatasetCacheInventory, String> {
    let cache_directory = directory.to_string_lossy().into_owned();
    let empty = |warnings: Vec<String>| DatasetCacheInventory {
        cache_directory: cache_directory.clone(),
        entries: Vec::new(),
        cache_used_bytes: 0,
        free_space_bytes: None,
        metadata_schema_version: METADATA_SCHEMA_VERSION,
        warnings,
    };
    let directory_metadata = match fs::symlink_metadata(directory) {
        Ok(value) => value,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(empty(Vec::new())),
        Err(error) => return Err(format!("Could not inspect dataset cache: {error}")),
    };
    if directory_metadata.file_type().is_symlink()
        || !directory_metadata.file_type().is_dir()
        || is_reparse_point(&directory_metadata)
    {
        return Err("Dataset cache root is not a real directory".to_owned());
    }

    // Group the three managed files by their shared hashed stem.
    let mut stems: std::collections::BTreeMap<String, [bool; 3]> =
        std::collections::BTreeMap::new();
    let mut warnings = Vec::new();
    for entry in fs::read_dir(directory)
        .map_err(|error| format!("Could not inspect dataset cache: {error}"))?
    {
        let entry = entry.map_err(|error| format!("Could not inspect dataset cache: {error}"))?;
        let file_type = entry
            .file_type()
            .map_err(|error| format!("Could not inspect dataset cache entry: {error}"))?;
        if file_type.is_symlink() {
            return Err("Dataset cache contains an unsafe symbolic link".to_owned());
        }
        if !file_type.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == CACHE_LOCK_FILE {
            continue;
        }
        let slot = name
            .strip_suffix(".geotiff")
            .map(|stem| (stem.to_owned(), 0))
            .or_else(|| name.strip_suffix(".part").map(|stem| (stem.to_owned(), 1)))
            .or_else(|| {
                name.strip_suffix(".download.json")
                    .map(|stem| (stem.to_owned(), 2))
            });
        match slot {
            Some((stem, index)) => stems.entry(stem).or_insert([false; 3])[index] = true,
            // Something the cache does not manage is present. Report it instead
            // of deleting it or pretending the cache is exactly as expected.
            None => warnings.push(format!("Unmanaged file in the dataset cache: {name}")),
        }
    }

    let mut entries = Vec::with_capacity(stems.len());
    let mut cache_used_bytes = 0_u64;
    for (file_stem, [has_complete_file, has_partial_file, has_metadata]) in stems {
        let paths = CachePaths {
            final_path: directory.join(format!("{file_stem}.geotiff")),
            partial_path: directory.join(format!("{file_stem}.part")),
            metadata_path: directory.join(format!("{file_stem}.download.json")),
        };
        let mut entry_warnings = Vec::new();
        let metadata = if has_metadata {
            match read_metadata(&paths.metadata_path) {
                Ok(value) => value,
                // One corrupt or unsupported entry must not make the whole
                // inventory unreadable; that is precisely when an operator needs
                // to see and clean up the rest.
                Err(error) => {
                    entry_warnings.push(error);
                    None
                }
            }
        } else {
            None
        };
        let data_path = if has_complete_file {
            &paths.final_path
        } else {
            &paths.partial_path
        };
        let mut actual_bytes = 0_u64;
        let mut last_activity_epoch_ms = None;
        if has_complete_file || has_partial_file {
            match open_verified_read(data_path, "dataset cache entry") {
                Ok((_, file_metadata)) => {
                    actual_bytes = file_metadata.len();
                    last_activity_epoch_ms = modified_epoch_ms(&file_metadata);
                }
                Err(error) => {
                    entry_warnings.push(format!("Could not measure cached bytes: {error}"))
                }
            }
        }
        if has_partial_file && has_complete_file {
            actual_bytes = actual_bytes.saturating_add(
                open_verified_read(&paths.partial_path, "dataset cache entry")
                    .map(|(_, value)| value.len())
                    .unwrap_or(0),
            );
        }
        if last_activity_epoch_ms.is_none() && has_metadata {
            last_activity_epoch_ms = open_verified_read(&paths.metadata_path, "dataset metadata")
                .ok()
                .and_then(|(_, value)| modified_epoch_ms(&value));
        }
        cache_used_bytes = cache_used_bytes.saturating_add(actual_bytes);

        let expected_bytes = metadata.as_ref().map(|value| value.expected_bytes);
        let status = match (&metadata, has_complete_file, has_partial_file) {
            // Promoted bytes with metadata that agrees on length and state.
            (Some(value), true, _)
                if value.state == DownloadState::Complete
                    && value.expected_bytes == actual_bytes =>
            {
                DatasetCacheEntryStatus::Complete
            }
            (Some(_), false, true) => DatasetCacheEntryStatus::Partial,
            _ => DatasetCacheEntryStatus::Abandoned,
        };
        if status == DatasetCacheEntryStatus::Abandoned {
            entry_warnings.push(
                if has_metadata && !has_complete_file && !has_partial_file {
                    "Crash-recovery metadata with no cached bytes; discard is safe.".to_owned()
                } else if !has_metadata {
                    "Cached bytes with no crash-recovery metadata; they cannot be resumed or identified. Discard is safe.".to_owned()
                } else {
                    "Cached bytes disagree with their recorded state; discard and download again.".to_owned()
                },
            );
        }
        let url = metadata.as_ref().map(|value| value.url.clone());
        entries.push(DatasetCacheEntry {
            file_stem,
            cache_key: metadata.as_ref().map(|value| value.cache_key.clone()),
            status,
            expected_bytes,
            actual_bytes,
            recorded_bytes: metadata.as_ref().map(|value| value.downloaded_bytes),
            sha256: metadata
                .as_ref()
                .and_then(|value| value.computed_sha256.clone()),
            url_host: url
                .as_deref()
                .and_then(|value| reqwest::Url::parse(value).ok())
                .and_then(|value| value.host_str().map(str::to_owned)),
            url,
            product: metadata.as_ref().and_then(|value| value.product.clone()),
            metadata_schema_version: metadata.as_ref().map(|value| value.schema_version),
            has_complete_file,
            has_partial_file,
            has_metadata,
            last_activity_epoch_ms,
            warnings: entry_warnings,
        });
    }

    Ok(DatasetCacheInventory {
        cache_directory,
        entries,
        cache_used_bytes,
        free_space_bytes: available_space(directory),
        metadata_schema_version: METADATA_SCHEMA_VERSION,
        warnings,
    })
}

pub fn discard_download(directory: &Path, cache_key: &str) -> Result<bool, String> {
    discard_download_outcome(directory, cache_key).map(|outcome| outcome.discarded)
}

/// Discard the entry identified by one reviewed product request.
///
/// Mirrors `inspect_download` deliberately: out-of-process callers address cache
/// entries by the same validated product request they downloaded with, never by
/// a raw key. An unreviewed URL is refused here, before any file is unlinked, so
/// the discard surface cannot become a way to delete by arbitrary key.
pub fn discard_download_request(
    directory: &Path,
    policy_path: &Path,
    request: DatasetDownloadRequest,
) -> Result<DatasetDiscardOutcome, String> {
    let policy = load_policy_read_only(policy_path)?;
    let request = effective_request(request, policy)?;
    discard_download_outcome(directory, &request.cache_key)
}

/// Discard one cache entry and report exactly which managed files were removed.
///
/// Callers outside this process cannot observe the deletion any other way, so the
/// per-file booleans and the recomputed `cache_used_bytes` are the only honest
/// evidence that the entry is gone. Reporting `discarded: true` while a file
/// survived would let a caller believe the cache shrank when it did not.
pub fn discard_download_outcome(
    directory: &Path,
    cache_key: &str,
) -> Result<DatasetDiscardOutcome, String> {
    let cache_key = cache_key.trim();
    if cache_key.is_empty() || cache_key.len() > MAX_CACHE_KEY_BYTES {
        return Err("Dataset cache key must contain 1 to 512 UTF-8 bytes".to_owned());
    }
    let _cache_lock = acquire_cache_directory_lock(directory)?;
    // Keep registration and deletion in one process-local critical section as defense in depth.
    let active = ACTIVE_DOWNLOADS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|_| "Dataset download registry lock is poisoned".to_owned())?;
    if active.contains_key(cache_key) {
        return Err("Cannot discard an active dataset download".to_owned());
    }
    // Every path comes from `cache_paths`, which hashes the key into a single
    // flat file stem. Deletion therefore cannot address anything outside
    // `directory`, whatever the caller put in the key.
    let paths = cache_paths(directory, cache_key);
    let mut removed = [false; 3];
    for (index, path) in [paths.final_path, paths.partial_path, paths.metadata_path]
        .into_iter()
        .enumerate()
    {
        match fs::remove_file(path) {
            Ok(()) => removed[index] = true,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("Could not discard dataset cache entry: {error}")),
        }
    }
    let discarded = removed.iter().any(|value| *value);
    if discarded {
        sync_directory(directory)?;
    }
    Ok(DatasetDiscardOutcome {
        cache_key: cache_key.to_owned(),
        discarded,
        removed_complete: removed[0],
        removed_partial: removed[1],
        removed_metadata: removed[2],
        cache_used_bytes: cache_used_bytes(directory)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::io::Cursor;
    use tempfile::tempdir;

    const URL: &str = "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/test.tif";

    struct FakeSource {
        responses: Mutex<VecDeque<HttpResponse>>,
        requests: Mutex<Vec<HttpRequest>>,
    }

    struct PrefixIntegritySource {
        requests: Mutex<Vec<HttpRequest>>,
    }

    struct CancellingReader {
        inner: Cursor<Vec<u8>>,
        cancelled: Arc<AtomicBool>,
        first_read: bool,
    }

    impl Read for CancellingReader {
        fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
            let read = self.inner.read(buffer)?;
            if !self.first_read && read > 0 {
                self.first_read = true;
                self.cancelled.store(true, Ordering::Relaxed);
            }
            Ok(read)
        }
    }

    impl FakeSource {
        fn new(responses: Vec<HttpResponse>) -> Self {
            Self {
                responses: Mutex::new(responses.into()),
                requests: Mutex::new(Vec::new()),
            }
        }
    }

    impl HttpSource for FakeSource {
        fn get(&self, request: &HttpRequest) -> Result<HttpResponse, String> {
            self.requests.lock().unwrap().push(request.clone());
            self.responses
                .lock()
                .unwrap()
                .pop_front()
                .ok_or_else(|| "No fake response".to_owned())
        }
    }

    impl HttpSource for PrefixIntegritySource {
        fn get(&self, request: &HttpRequest) -> Result<HttpResponse, String> {
            self.requests.lock().unwrap().push(request.clone());
            if request.range_start == Some(3) {
                let mut partial = response(206, b"def");
                partial.content_range = Some("bytes 3-5/6".to_owned());
                Ok(partial)
            } else {
                Ok(response(200, b"abcdef"))
            }
        }
    }

    fn response(status: u16, bytes: &[u8]) -> HttpResponse {
        HttpResponse {
            status,
            content_length: Some(bytes.len() as u64),
            content_range: None,
            etag: Some("\"etag-one\"".to_owned()),
            last_modified: Some("Tue, 14 Jul 2026 12:00:00 GMT".to_owned()),
            body: Box::new(Cursor::new(bytes.to_vec())),
        }
    }

    /// `ACTIVE_DOWNLOADS` is process-global single-flight state and Rust runs
    /// tests in parallel threads, so every test that registers an active
    /// download must hold this first. Without it one test's registration makes
    /// another test's registration fail, which is a test-harness artifact rather
    /// than a real defect.
    static REGISTRY_TEST_LOCK: Mutex<()> = Mutex::new(());

    fn serialize_registry_tests() -> std::sync::MutexGuard<'static, ()> {
        REGISTRY_TEST_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn request(bytes: &[u8]) -> DatasetDownloadRequest {
        DatasetDownloadRequest {
            cache_key: "usgs:test-tile".to_owned(),
            url: URL.to_owned(),
            expected_bytes: bytes.len() as u64,
            expected_sha256: Some(format!("{:x}", Sha256::digest(bytes))),
            quota_bytes: 1024 * 1024,
            user_initiated: true,
            product: Some(product_facts()),
        }
    }

    fn product_facts() -> CachedProductFacts {
        CachedProductFacts {
            source_id: "USGS_13_test".to_owned(),
            title: "USGS 1/3 arc-second test tile".to_owned(),
            bounding_box: CachedBoundingBox {
                minimum_longitude: -106.0,
                minimum_latitude: 39.0,
                maximum_longitude: -105.0,
                maximum_latitude: 40.0,
            },
        }
    }

    #[test]
    fn rejects_non_allowlisted_and_non_https_requests_without_trusting_renderer_consent() {
        let bytes = b"geotiff bytes";
        let mut value = request(bytes);
        value.url = "https://example.test/file.tif".to_owned();
        assert!(validate_request(&value).unwrap_err().contains("allowlist"));
        value.url = URL.replace("https:", "http:");
        assert!(validate_request(&value).unwrap_err().contains("allowlist"));
        value.url = URL.to_owned();
        value.user_initiated = false;
        assert!(validate_request(&value).is_ok());
    }

    #[test]
    fn rejects_non_elevation_paths_on_the_allowlisted_host() {
        let mut value = request(b"bytes");
        value.url = "https://prd-tnm.s3.amazonaws.com/other/test.tif".to_owned();
        assert!(validate_request(&value)
            .unwrap_err()
            .contains("staged elevation GeoTIFF"));
    }

    fn head_response(status: u16, content_length: Option<u64>) -> HttpResponse {
        HttpResponse {
            status,
            content_length,
            content_range: None,
            etag: Some("\"etag-one\"".to_owned()),
            last_modified: Some("Tue, 14 Jul 2026 12:00:00 GMT".to_owned()),
            body: Box::new(Cursor::new(Vec::new())),
        }
    }

    /// GitHub #6: TNMAccess reported 47,210 bytes for an object the download host serves as
    /// 48,340,007 bytes, so the fail-closed length guard made the product undownloadable.
    /// Only the host's own Content-Length may correct that metadata, and the corrected count
    /// must then be the single number the transfer enforces.
    #[test]
    fn reconciles_wrong_provider_metadata_from_the_hosts_own_content_length() {
        let bytes = b"opaque geotiff payload";
        let declared_bytes = 7;
        let source = FakeSource::new(vec![head_response(200, Some(bytes.len() as u64))]);
        let reconciliation = reconcile_with_source(
            &DatasetSizeReconciliationRequest {
                url: URL.to_owned(),
                declared_bytes,
            },
            &source,
        )
        .unwrap();
        assert_eq!(reconciliation.authoritative_bytes, bytes.len() as u64);
        assert_eq!(reconciliation.declared_bytes, declared_bytes);
        assert!(reconciliation.corrected);
        assert_eq!(reconciliation.warnings.len(), 1);
        let probes = source.requests.lock().unwrap();
        assert_eq!(probes.len(), 1);
        assert_eq!(probes[0].method, HttpMethod::Head);
        assert_eq!(probes[0].url, URL);
        assert_eq!(probes[0].range_start, None);
        drop(probes);

        // The reconciled count, not the provider claim, is what the transfer reserves,
        // streams, and validates; the digest still decides whether the bytes are accepted.
        let directory = tempdir().unwrap();
        let mut value = request(bytes);
        value.expected_bytes = reconciliation.authoritative_bytes;
        let result = download_with_source(
            directory.path(),
            &value,
            &AtomicBool::new(false),
            &FakeSource::new(vec![response(200, bytes)]),
        )
        .unwrap();
        assert_eq!(result.status, DatasetDownloadStatus::Complete);
        assert_eq!(result.expected_bytes, reconciliation.authoritative_bytes);
        assert_eq!(result.downloaded_bytes, reconciliation.authoritative_bytes);
        assert_eq!(result.sha256, Some(format!("{:x}", Sha256::digest(bytes))));
    }

    #[test]
    fn reports_agreeing_provider_metadata_as_uncorrected_without_warnings() {
        let source = FakeSource::new(vec![head_response(200, Some(48_340_007))]);
        let reconciliation = reconcile_with_source(
            &DatasetSizeReconciliationRequest {
                url: URL.to_owned(),
                declared_bytes: 48_340_007,
            },
            &source,
        )
        .unwrap();
        assert!(!reconciliation.corrected);
        assert_eq!(reconciliation.authoritative_bytes, 48_340_007);
        assert!(reconciliation.warnings.is_empty());
    }

    /// An unreconcilable object must fail with its own reason so the caller can mark the
    /// product unavailable instead of trusting the provider claim or an arbitrary length.
    #[test]
    fn refuses_to_reconcile_without_the_hosts_own_content_length() {
        let error = reconcile_with_source(
            &DatasetSizeReconciliationRequest {
                url: URL.to_owned(),
                declared_bytes: 47_210,
            },
            &FakeSource::new(vec![head_response(200, None)]),
        )
        .unwrap_err();
        assert!(error.contains("Content-Length"), "{error}");
    }

    #[test]
    fn refuses_to_reconcile_a_length_outside_the_supported_range() {
        let error = reconcile_with_source(
            &DatasetSizeReconciliationRequest {
                url: URL.to_owned(),
                declared_bytes: 47_210,
            },
            &FakeSource::new(vec![head_response(200, Some(MAX_DATASET_BYTES + 1))]),
        )
        .unwrap_err();
        assert!(error.contains("20 GiB"), "{error}");
    }

    /// The probe inherits the transfer's redirect policy: a 3xx is a refusal, never a hop.
    #[test]
    fn refuses_to_reconcile_from_a_redirect_or_other_non_200_probe() {
        for status in [301, 302, 403, 503] {
            let source = FakeSource::new(vec![head_response(status, Some(48_340_007))]);
            let error = reconcile_with_source(
                &DatasetSizeReconciliationRequest {
                    url: URL.to_owned(),
                    declared_bytes: 47_210,
                },
                &source,
            )
            .unwrap_err();
            assert!(error.contains(&format!("HTTP {status}")), "{error}");
            assert_eq!(source.requests.lock().unwrap().len(), 1);
        }
    }

    /// The probe shares one hostname and path policy with the transfer, so it can never
    /// become a second, weaker way to reach an unreviewed host.
    #[test]
    fn refuses_to_reconcile_urls_the_transfer_would_reject() {
        for url in [
            "https://example.test/StagedProducts/Elevation/13/TIFF/test.tif",
            "http://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/test.tif",
            "https://prd-tnm.s3.amazonaws.com/other/test.tif",
        ] {
            let source = FakeSource::new(vec![head_response(200, Some(48_340_007))]);
            assert!(reconcile_with_source(
                &DatasetSizeReconciliationRequest {
                    url: url.to_owned(),
                    declared_bytes: 47_210,
                },
                &source,
            )
            .is_err());
            assert!(source.requests.lock().unwrap().is_empty());
        }
    }

    /// Reconciliation corrects the expected length; it never softens the transfer guards.
    #[test]
    fn a_reconciled_length_still_rejects_a_response_of_any_other_length() {
        let bytes = b"opaque geotiff payload";
        let directory = tempdir().unwrap();
        let mut value = request(bytes);
        value.expected_bytes = bytes.len() as u64;
        let error = download_with_source(
            directory.path(),
            &value,
            &AtomicBool::new(false),
            &FakeSource::new(vec![response(200, b"short")]),
        )
        .unwrap_err();
        assert!(
            error.contains("does not match the expected byte size"),
            "{error}"
        );
        assert!(!cache_paths(directory.path(), &value.cache_key)
            .final_path
            .exists());
    }

    /// Resume validation is anchored to the reconciled total, so a range answer that still
    /// speaks in the provider's wrong total cannot be spliced into the cached file.
    #[test]
    fn resume_validation_uses_the_reconciled_total_not_the_provider_claim() {
        let bytes = b"0123456789abcdef";
        let declared_bytes = 7_u64;
        let directory = tempdir().unwrap();
        let value = request(bytes);
        let paths = cache_paths(directory.path(), &value.cache_key);
        fs::write(&paths.partial_path, &bytes[..6]).unwrap();
        write_metadata(
            &paths.metadata_path,
            &DownloadMetadata {
                schema_version: 1,
                cache_key: value.cache_key.clone(),
                url: value.url.clone(),
                expected_bytes: bytes.len() as u64,
                expected_sha256: value.expected_sha256.clone(),
                downloaded_bytes: 6,
                etag: Some("\"etag-one\"".to_owned()),
                last_modified: None,
                state: DownloadState::Partial,
                computed_sha256: Some(format!("{:x}", Sha256::digest(&bytes[..6]))),
                product: None,
            },
        )
        .unwrap();
        let mut stale_total = response(206, &bytes[6..]);
        stale_total.content_range =
            Some(format!("bytes 6-{}/{declared_bytes}", declared_bytes - 1));
        assert!(download_with_source(
            directory.path(),
            &value,
            &AtomicBool::new(false),
            &FakeSource::new(vec![stale_total]),
        )
        .unwrap_err()
        .contains("total does not match the expected size"));
        assert!(!paths.final_path.exists());

        let mut reconciled_total = response(206, &bytes[6..]);
        reconciled_total.content_range =
            Some(format!("bytes 6-{}/{}", bytes.len() - 1, bytes.len()));
        let result = download_with_source(
            directory.path(),
            &value,
            &AtomicBool::new(false),
            &FakeSource::new(vec![reconciled_total]),
        )
        .unwrap();
        assert!(result.resumed);
        assert_eq!(result.expected_bytes, bytes.len() as u64);
        assert_eq!(fs::read(paths.final_path).unwrap(), bytes);
    }

    #[test]
    fn read_only_status_does_not_create_cache_or_policy_paths() {
        let directory = tempdir().unwrap();
        let cache = directory.path().join("missing-cache");
        let policy = directory.path().join("missing-config").join("policy.json");
        let snapshot = inspect_download(&cache, &policy, request(b"bytes")).unwrap();
        assert_eq!(snapshot.status, DatasetDownloadStatus::Missing);
        assert!(!cache.exists());
        assert!(!policy.exists());
    }

    #[test]
    fn cache_lock_blocks_a_second_process_boundary() {
        let directory = tempdir().unwrap();
        let _first = acquire_cache_directory_lock(directory.path()).unwrap();
        let error = acquire_cache_directory_lock(directory.path()).unwrap_err();
        assert!(error.contains("Another process"), "{error}");
    }

    #[test]
    fn streams_hashes_and_atomically_promotes_without_resyncing_a_read_only_handle() {
        let bytes = b"opaque geotiff payload";
        let directory = tempdir().unwrap();
        let source = FakeSource::new(vec![response(200, bytes)]);
        let result = download_with_source(
            directory.path(),
            &request(bytes),
            &AtomicBool::new(false),
            &source,
        )
        .unwrap();
        assert_eq!(result.status, DatasetDownloadStatus::Complete);
        assert_eq!(result.downloaded_bytes, bytes.len() as u64);
        assert_eq!(result.sha256, Some(format!("{:x}", Sha256::digest(bytes))));
        let paths = cache_paths(directory.path(), "usgs:test-tile");
        assert_eq!(fs::read(paths.final_path).unwrap(), bytes);
        assert!(!paths.partial_path.exists());
    }

    #[test]
    fn expected_digest_detects_same_length_tampering_on_a_completed_cache_hit() {
        let bytes = b"abcdef";
        let tampered = b"ABCDEF";
        let directory = tempdir().unwrap();
        let value = request(bytes);
        let paths = cache_paths(directory.path(), &value.cache_key);
        download_with_source(
            directory.path(),
            &value,
            &AtomicBool::new(false),
            &FakeSource::new(vec![response(200, bytes)]),
        )
        .unwrap();
        fs::write(&paths.final_path, tampered).unwrap();

        let error = download_with_source(
            directory.path(),
            &value,
            &AtomicBool::new(false),
            &FakeSource::new(vec![]),
        )
        .unwrap_err();

        assert!(error.contains("expected SHA-256"), "{error}");
        assert_eq!(
            value.expected_sha256.as_deref(),
            Some("bef57ec7f53a6d40beb640a780a639c83bc29ac8a9816f1fc6c5c6dcd93c4721")
        );
        assert_eq!(
            format!("{:x}", Sha256::digest(tampered)),
            "e9c0f8b575cbfcb42ab3b78ecc87efa3b011d9a5d10b09fa4e96f240bf6a82f5"
        );
    }

    #[test]
    fn corrupted_retained_prefix_restarts_instead_of_promoting_mixed_evidence() {
        let bytes = b"abcdef";
        let retained = b"abc";
        let corrupted = b"xyz";
        let directory = tempdir().unwrap();
        let mut value = request(bytes);
        value.expected_sha256 = None;
        let paths = cache_paths(directory.path(), &value.cache_key);
        fs::write(&paths.partial_path, corrupted).unwrap();
        write_metadata(
            &paths.metadata_path,
            &DownloadMetadata {
                schema_version: 1,
                cache_key: value.cache_key.clone(),
                url: value.url.clone(),
                expected_bytes: bytes.len() as u64,
                expected_sha256: None,
                downloaded_bytes: retained.len() as u64,
                etag: Some("\"etag-one\"".to_owned()),
                last_modified: None,
                state: DownloadState::Partial,
                computed_sha256: Some(format!("{:x}", Sha256::digest(retained))),
                product: None,
            },
        )
        .unwrap();
        let source = PrefixIntegritySource {
            requests: Mutex::new(Vec::new()),
        };

        let completed =
            download_with_source(directory.path(), &value, &AtomicBool::new(false), &source)
                .unwrap();

        assert!(!completed.resumed);
        assert_eq!(source.requests.lock().unwrap()[0].range_start, None);
        assert_eq!(fs::read(&paths.final_path).unwrap(), bytes);
        assert_eq!(
            completed.sha256.as_deref(),
            Some("bef57ec7f53a6d40beb640a780a639c83bc29ac8a9816f1fc6c5c6dcd93c4721")
        );
        assert_ne!(fs::read(&paths.final_path).unwrap(), b"xyzdef");
    }

    #[test]
    fn resumes_only_a_validated_partial_range() {
        let bytes = b"0123456789abcdef";
        let directory = tempdir().unwrap();
        let value = request(bytes);
        let paths = cache_paths(directory.path(), &value.cache_key);
        fs::write(&paths.partial_path, &bytes[..6]).unwrap();
        write_metadata(
            &paths.metadata_path,
            &DownloadMetadata {
                schema_version: 1,
                cache_key: value.cache_key.clone(),
                url: value.url.clone(),
                expected_bytes: bytes.len() as u64,
                expected_sha256: value.expected_sha256.clone(),
                downloaded_bytes: 6,
                etag: Some("\"etag-one\"".to_owned()),
                last_modified: None,
                state: DownloadState::Partial,
                computed_sha256: Some(format!("{:x}", Sha256::digest(&bytes[..6]))),
                product: None,
            },
        )
        .unwrap();
        let mut partial = response(206, &bytes[6..]);
        partial.content_range = Some(format!("bytes 6-{}/{}", bytes.len() - 1, bytes.len()));
        let source = FakeSource::new(vec![partial]);
        let result =
            download_with_source(directory.path(), &value, &AtomicBool::new(false), &source)
                .unwrap();
        assert!(result.resumed);
        let requests = source.requests.lock().unwrap();
        assert_eq!(requests[0].range_start, Some(6));
        assert_eq!(requests[0].if_range.as_deref(), Some("\"etag-one\""));
        assert_eq!(fs::read(paths.final_path).unwrap(), bytes);
    }

    #[test]
    fn rejects_mismatched_content_range_without_promotion() {
        let bytes = b"0123456789abcdef";
        let directory = tempdir().unwrap();
        let value = request(bytes);
        let paths = cache_paths(directory.path(), &value.cache_key);
        fs::write(&paths.partial_path, &bytes[..6]).unwrap();
        write_metadata(
            &paths.metadata_path,
            &DownloadMetadata {
                schema_version: 1,
                cache_key: value.cache_key.clone(),
                url: value.url.clone(),
                expected_bytes: bytes.len() as u64,
                expected_sha256: value.expected_sha256.clone(),
                downloaded_bytes: 6,
                etag: Some("\"etag-one\"".to_owned()),
                last_modified: None,
                state: DownloadState::Partial,
                computed_sha256: Some(format!("{:x}", Sha256::digest(&bytes[..6]))),
                product: None,
            },
        )
        .unwrap();
        let mut partial = response(206, &bytes[6..]);
        partial.content_range = Some(format!("bytes 5-{}/{}", bytes.len() - 1, bytes.len()));
        let source = FakeSource::new(vec![partial]);
        assert!(
            download_with_source(directory.path(), &value, &AtomicBool::new(false), &source)
                .unwrap_err()
                .contains("requested range")
        );
        assert!(!paths.final_path.exists());
        assert_eq!(fs::read(paths.partial_path).unwrap(), &bytes[..6]);
    }

    #[test]
    fn restarts_when_a_range_validator_is_unavailable() {
        let bytes = b"0123456789abcdef";
        let directory = tempdir().unwrap();
        let value = request(bytes);
        let paths = cache_paths(directory.path(), &value.cache_key);
        fs::write(&paths.partial_path, b"stale").unwrap();
        write_metadata(
            &paths.metadata_path,
            &DownloadMetadata {
                schema_version: 1,
                cache_key: value.cache_key.clone(),
                url: value.url.clone(),
                expected_bytes: bytes.len() as u64,
                expected_sha256: value.expected_sha256.clone(),
                downloaded_bytes: 5,
                etag: None,
                last_modified: None,
                state: DownloadState::Partial,
                computed_sha256: Some(format!("{:x}", Sha256::digest(b"stale"))),
                product: None,
            },
        )
        .unwrap();
        let source = FakeSource::new(vec![response(200, bytes)]);
        let result =
            download_with_source(directory.path(), &value, &AtomicBool::new(false), &source)
                .unwrap();
        assert!(!result.resumed);
        assert_eq!(source.requests.lock().unwrap()[0].range_start, None);
        assert_eq!(fs::read(paths.final_path).unwrap(), bytes);
    }

    #[test]
    fn safely_restarts_when_if_range_returns_a_full_response() {
        let bytes = b"0123456789abcdef";
        let directory = tempdir().unwrap();
        let value = request(bytes);
        let paths = cache_paths(directory.path(), &value.cache_key);
        fs::write(&paths.partial_path, b"stale").unwrap();
        write_metadata(
            &paths.metadata_path,
            &DownloadMetadata {
                schema_version: 1,
                cache_key: value.cache_key.clone(),
                url: value.url.clone(),
                expected_bytes: bytes.len() as u64,
                expected_sha256: value.expected_sha256.clone(),
                downloaded_bytes: 5,
                etag: Some("\"old-etag\"".to_owned()),
                last_modified: None,
                state: DownloadState::Partial,
                computed_sha256: Some(format!("{:x}", Sha256::digest(b"stale"))),
                product: None,
            },
        )
        .unwrap();
        let source = FakeSource::new(vec![response(200, bytes)]);
        let completed =
            download_with_source(directory.path(), &value, &AtomicBool::new(false), &source)
                .unwrap();
        assert!(!completed.resumed);
        assert_eq!(source.requests.lock().unwrap()[0].range_start, Some(5));
        assert_eq!(fs::read(paths.final_path).unwrap(), bytes);
    }

    #[test]
    fn duplicate_registration_does_not_replace_the_active_cancellation_flag() {
        let _serial = serialize_registry_tests();
        let bytes = b"expected bytes";
        let mut value = request(bytes);
        value.cache_key = "usgs:duplicate-registration".to_owned();
        let existing = Arc::new(AtomicBool::new(false));
        ACTIVE_DOWNLOADS
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap()
            .insert(value.cache_key.clone(), existing.clone());
        let directory = tempdir().unwrap();
        let policy_path = directory.path().join("policy.json");
        assert!(
            start_download(directory.path(), &policy_path, value.clone())
                .unwrap_err()
                .contains("already active")
        );
        assert!(cancel_download(&value.cache_key).unwrap());
        assert!(existing.load(Ordering::Relaxed));
        ACTIVE_DOWNLOADS
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap()
            .remove(&value.cache_key);
    }

    #[test]
    fn serializes_different_downloads_to_preserve_the_aggregate_quota() {
        let existing = Arc::new(AtomicBool::new(false));
        let candidate = Arc::new(AtomicBool::new(false));
        let mut active = HashMap::from([("usgs:first".to_owned(), existing.clone())]);
        assert!(register_download(&mut active, "usgs:second", candidate)
            .unwrap_err()
            .contains("cache quota"));
        assert_eq!(active.len(), 1);
        assert!(Arc::ptr_eq(active.get("usgs:first").unwrap(), &existing));
    }

    #[test]
    fn retains_a_partial_file_when_cancelled() {
        let bytes = b"0123456789abcdef";
        let directory = tempdir().unwrap();
        let value = request(bytes);
        let cancelled = AtomicBool::new(true);
        let source = FakeSource::new(vec![]);
        let result = download_with_source(directory.path(), &value, &cancelled, &source).unwrap();
        assert_eq!(result.status, DatasetDownloadStatus::Cancelled);
        assert_eq!(result.downloaded_bytes, 0);
        assert!(cache_paths(directory.path(), &value.cache_key)
            .metadata_path
            .exists());
    }

    #[test]
    fn hashing_observes_cancellation_before_promoting_downloaded_bytes() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("large.part");
        fs::write(&path, vec![7_u8; COPY_BUFFER_BYTES * 2]).unwrap();

        assert_eq!(
            hash_file(&path, Some(&AtomicBool::new(true))).unwrap(),
            None
        );
        assert!(path.exists());
    }

    #[test]
    fn cooperatively_cancels_between_streamed_chunks_and_can_recover() {
        let bytes = vec![7_u8; COPY_BUFFER_BYTES + 16];
        let directory = tempdir().unwrap();
        let value = request(&bytes);
        let cancelled = Arc::new(AtomicBool::new(false));
        let source = FakeSource::new(vec![HttpResponse {
            status: 200,
            content_length: Some(bytes.len() as u64),
            content_range: None,
            etag: Some("\"etag-one\"".to_owned()),
            last_modified: None,
            body: Box::new(CancellingReader {
                inner: Cursor::new(bytes.clone()),
                cancelled: cancelled.clone(),
                first_read: false,
            }),
        }]);
        let partial = download_with_source(directory.path(), &value, &cancelled, &source).unwrap();
        assert_eq!(partial.status, DatasetDownloadStatus::Cancelled);
        assert_eq!(partial.downloaded_bytes, COPY_BUFFER_BYTES as u64);
        assert!(cache_paths(directory.path(), &value.cache_key)
            .partial_path
            .exists());

        cancelled.store(false, Ordering::Relaxed);
        let remaining = &bytes[COPY_BUFFER_BYTES..];
        let mut resumed = response(206, remaining);
        resumed.content_range = Some(format!(
            "bytes {}-{}/{}",
            COPY_BUFFER_BYTES,
            bytes.len() - 1,
            bytes.len()
        ));
        let completed = download_with_source(
            directory.path(),
            &value,
            &cancelled,
            &FakeSource::new(vec![resumed]),
        )
        .unwrap();
        assert_eq!(completed.status, DatasetDownloadStatus::Complete);
        assert!(completed.resumed);
    }

    #[test]
    fn enforces_aggregate_cache_quota() {
        let bytes = b"expected bytes";
        let directory = tempdir().unwrap();
        fs::write(directory.path().join("existing.geotiff"), vec![0_u8; 10]).unwrap();
        let mut value = request(bytes);
        value.quota_bytes = bytes.len() as u64 + 5;
        assert!(download_with_source(
            directory.path(),
            &value,
            &AtomicBool::new(false),
            &FakeSource::new(vec![response(200, bytes)])
        )
        .unwrap_err()
        .contains("cache quota"));
    }

    #[test]
    fn native_policy_clamps_renderer_quota_and_is_persisted() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("settings").join("policy.json");
        let policy = load_or_create_policy(&path).unwrap();
        assert_eq!(policy, NativeDownloadPolicy::default());
        assert_eq!(load_or_create_policy(&path).unwrap(), policy);

        let mut requested = request(b"bytes");
        requested.quota_bytes = u64::MAX;
        let effective = effective_request(requested, policy).unwrap();
        assert_eq!(effective.quota_bytes, DEFAULT_CACHE_QUOTA_BYTES);

        let restrictive = NativeDownloadPolicy {
            cache_quota_bytes: 4,
            ..policy
        };
        assert!(effective_request(request(b"bytes"), restrictive)
            .unwrap_err()
            .contains("cover the file"));
    }

    #[test]
    fn native_session_accounting_is_aggregate_and_fail_closed() {
        let counter = AtomicU64::new(0);
        assert_eq!(reserve_session_bytes(&counter, 6, 10).unwrap(), 6);
        assert_eq!(reserve_session_bytes(&counter, 4, 10).unwrap(), 10);
        assert!(reserve_session_bytes(&counter, 1, 10)
            .unwrap_err()
            .contains("per-session cap"));
        assert_eq!(counter.load(Ordering::Relaxed), 10);
    }

    #[test]
    fn completed_cache_entries_do_not_consume_session_reservations() {
        let directory = tempdir().unwrap();
        let request = request(b"complete");
        let paths = cache_paths(directory.path(), &request.cache_key);
        fs::write(paths.final_path, b"complete").unwrap();
        assert_eq!(
            session_reservation_bytes(directory.path(), &request).unwrap(),
            0
        );
    }

    #[test]
    fn repairs_metadata_after_crash_between_promotion_and_final_checkpoint() {
        let bytes = b"expected bytes";
        let directory = tempdir().unwrap();
        let value = request(bytes);
        let paths = cache_paths(directory.path(), &value.cache_key);
        fs::write(&paths.final_path, bytes).unwrap();
        write_metadata(
            &paths.metadata_path,
            &DownloadMetadata {
                schema_version: 1,
                cache_key: value.cache_key.clone(),
                url: value.url.clone(),
                expected_bytes: bytes.len() as u64,
                expected_sha256: value.expected_sha256.clone(),
                downloaded_bytes: bytes.len() as u64,
                etag: Some("\"etag-one\"".to_owned()),
                last_modified: None,
                state: DownloadState::Partial,
                computed_sha256: None,
                product: None,
            },
        )
        .unwrap();
        let recovered = inspect_in_directory(directory.path(), &value).unwrap();
        assert_eq!(recovered.status, DatasetDownloadStatus::Complete);
        assert_eq!(recovered.sha256, value.expected_sha256);
        assert_eq!(
            read_metadata(&paths.metadata_path).unwrap().unwrap().state,
            DownloadState::Complete
        );
    }

    #[test]
    fn rejects_size_checksum_quota_and_corrupt_recovery_state() {
        let bytes = b"expected bytes";
        let directory = tempdir().unwrap();
        let mut wrong_size = response(200, bytes);
        wrong_size.content_length = Some(bytes.len() as u64 + 1);
        assert!(download_with_source(
            directory.path(),
            &request(bytes),
            &AtomicBool::new(false),
            &FakeSource::new(vec![wrong_size])
        )
        .unwrap_err()
        .contains("expected byte size"));

        let directory = tempdir().unwrap();
        let mut wrong_hash = request(bytes);
        wrong_hash.expected_sha256 = Some("0".repeat(64));
        assert!(download_with_source(
            directory.path(),
            &wrong_hash,
            &AtomicBool::new(false),
            &FakeSource::new(vec![response(200, bytes)])
        )
        .unwrap_err()
        .contains("SHA-256"));
        assert!(!cache_paths(directory.path(), &wrong_hash.cache_key)
            .final_path
            .exists());

        let mut insufficient_quota = request(bytes);
        insufficient_quota.quota_bytes = bytes.len() as u64 - 1;
        assert!(validate_request(&insufficient_quota)
            .unwrap_err()
            .contains("quota"));

        let directory = tempdir().unwrap();
        let value = request(bytes);
        let paths = cache_paths(directory.path(), &value.cache_key);
        fs::write(&paths.partial_path, b"partial").unwrap();
        assert!(inspect_in_directory(directory.path(), &value)
            .unwrap_err()
            .contains("crash-recovery metadata"));
    }

    #[test]
    fn discards_only_inactive_hashed_cache_entries() {
        let directory = tempdir().unwrap();
        let paths = cache_paths(directory.path(), "usgs:test-tile");
        fs::write(&paths.partial_path, b"partial").unwrap();
        fs::write(&paths.metadata_path, b"{}").unwrap();
        assert!(discard_download(directory.path(), "usgs:test-tile").unwrap());
        assert!(!paths.partial_path.exists());
        assert!(!paths.metadata_path.exists());
        assert!(!discard_download(directory.path(), "usgs:test-tile").unwrap());
    }

    /// The inventory is the only way to see what a cache holds once a product
    /// has fallen out of discovery. If it misreported state, an operator would
    /// delete bytes they still needed, or keep paying for bytes that are
    /// unusable. Every field it publishes is measured from disk, not recalled.
    #[test]
    fn inventory_reports_complete_partial_and_abandoned_entries_without_a_provider() {
        let directory = tempdir().unwrap();
        let bytes = b"geotiff bytes";

        // A promoted entry, written by the real download path.
        let value = request(bytes);
        let source = FakeSource::new(vec![response(200, bytes)]);
        download_with_source(directory.path(), &value, &AtomicBool::new(false), &source).unwrap();

        // A resumable partial entry with matching metadata.
        let partial_stem = cache_paths(directory.path(), "usgs:partial-tile");
        fs::write(&partial_stem.partial_path, b"half").unwrap();
        write_metadata(
            &partial_stem.metadata_path,
            &DownloadMetadata {
                schema_version: METADATA_SCHEMA_VERSION,
                cache_key: "usgs:partial-tile".to_owned(),
                url: URL.to_owned(),
                expected_bytes: 64,
                expected_sha256: None,
                downloaded_bytes: 4,
                etag: None,
                last_modified: None,
                state: DownloadState::Partial,
                computed_sha256: None,
                product: Some(product_facts()),
            },
        )
        .unwrap();

        // Bytes stranded with no metadata: unresumable and unidentifiable.
        let orphan = cache_paths(directory.path(), "usgs:orphan-tile");
        fs::write(&orphan.partial_path, b"stranded bytes").unwrap();

        let inventory = inventory_downloads(directory.path()).unwrap();
        assert_eq!(inventory.entries.len(), 3);
        assert_eq!(inventory.metadata_schema_version, METADATA_SCHEMA_VERSION);

        let complete = inventory
            .entries
            .iter()
            .find(|entry| entry.cache_key.as_deref() == Some("usgs:test-tile"))
            .expect("the promoted entry is listed");
        assert_eq!(complete.status, DatasetCacheEntryStatus::Complete);
        assert_eq!(complete.actual_bytes, bytes.len() as u64);
        assert_eq!(complete.expected_bytes, Some(bytes.len() as u64));
        assert!(complete.has_complete_file && complete.has_metadata);
        assert!(complete.sha256.is_some());
        // Recorded at download time, so the entry describes itself offline.
        assert_eq!(
            complete.product.as_ref().map(|p| p.source_id.as_str()),
            Some("USGS_13_test")
        );
        assert_eq!(complete.url_host.as_deref(), Some(DOWNLOAD_HOST));
        assert!(complete.last_activity_epoch_ms.is_some());
        assert!(complete.warnings.is_empty());

        let partial = inventory
            .entries
            .iter()
            .find(|entry| entry.cache_key.as_deref() == Some("usgs:partial-tile"))
            .expect("the partial entry is listed");
        assert_eq!(partial.status, DatasetCacheEntryStatus::Partial);
        assert_eq!(partial.actual_bytes, 4);
        assert_eq!(partial.expected_bytes, Some(64));

        let abandoned = inventory
            .entries
            .iter()
            .find(|entry| entry.file_stem == file_stem(&orphan.partial_path))
            .expect("the stranded bytes are listed");
        assert_eq!(abandoned.status, DatasetCacheEntryStatus::Abandoned);
        // Unidentifiable, and the inventory says so rather than guessing.
        assert!(abandoned.cache_key.is_none() && abandoned.product.is_none());
        assert_eq!(abandoned.actual_bytes, 14);
        assert!(abandoned
            .warnings
            .iter()
            .any(|warning| warning.contains("no crash-recovery metadata")));

        // The aggregate is the sum of what was actually measured.
        assert_eq!(
            inventory.cache_used_bytes,
            bytes.len() as u64 + 4 + 14,
            "cache_used_bytes must equal the bytes the entries report"
        );
    }

    /// Opening the cache manager must not create the thing it is inspecting.
    /// A cache directory conjured by merely looking would make "nothing is
    /// cached" indistinguishable from "the cache was just created".
    #[test]
    fn inventory_of_an_absent_cache_is_empty_and_creates_nothing() {
        let root = tempdir().unwrap();
        let absent = root.path().join("never-created");
        let inventory = inventory_downloads(&absent).unwrap();
        assert!(inventory.entries.is_empty());
        assert_eq!(inventory.cache_used_bytes, 0);
        assert!(!absent.exists(), "inventory created the cache directory");
    }

    /// Schema 1 entries were written before provider facts were recorded. They
    /// must stay readable — an operator's existing cache cannot become garbage
    /// on upgrade — and their unknown facts must read as unknown, not invented.
    #[test]
    fn inventory_reads_schema_1_entries_and_leaves_their_unknown_facts_unknown() {
        let directory = tempdir().unwrap();
        let paths = cache_paths(directory.path(), "usgs:legacy-tile");
        fs::write(&paths.partial_path, b"legacy").unwrap();
        // Written exactly as schema 1 did: no `product` key at all.
        fs::write(
            &paths.metadata_path,
            serde_json::json!({
                "schemaVersion": 1,
                "cacheKey": "usgs:legacy-tile",
                "url": URL,
                "expectedBytes": 64,
                "expectedSha256": null,
                "downloadedBytes": 6,
                "etag": null,
                "lastModified": null,
                "state": "partial",
                "computedSha256": null,
            })
            .to_string(),
        )
        .unwrap();

        let entry = inventory_downloads(directory.path())
            .unwrap()
            .entries
            .pop()
            .expect("the legacy entry is listed");
        assert_eq!(entry.status, DatasetCacheEntryStatus::Partial);
        assert_eq!(entry.metadata_schema_version, Some(1));
        assert_eq!(entry.cache_key.as_deref(), Some("usgs:legacy-tile"));
        assert_eq!(entry.actual_bytes, 6);
        assert!(
            entry.product.is_none(),
            "a schema 1 entry must not gain fabricated provider facts"
        );

        // A schema the build does not understand is refused per entry, leaving
        // the rest of the inventory usable.
        let future = cache_paths(directory.path(), "usgs:future-tile");
        fs::write(&future.partial_path, b"future").unwrap();
        fs::write(
            &future.metadata_path,
            serde_json::json!({
                "schemaVersion": 99,
                "cacheKey": "usgs:future-tile",
                "url": URL,
                "expectedBytes": 64,
                "expectedSha256": null,
                "downloadedBytes": 6,
                "etag": null,
                "lastModified": null,
                "state": "partial",
                "computedSha256": null,
            })
            .to_string(),
        )
        .unwrap();
        let inventory = inventory_downloads(directory.path()).unwrap();
        assert_eq!(inventory.entries.len(), 2, "one bad entry hid the others");
        let unreadable = inventory
            .entries
            .iter()
            .find(|entry| entry.file_stem == file_stem(&future.partial_path))
            .unwrap();
        assert_eq!(unreadable.status, DatasetCacheEntryStatus::Abandoned);
        assert!(unreadable
            .warnings
            .iter()
            .any(|warning| warning.contains("schema is unsupported")));
    }

    /// Resuming a schema 1 entry migrates it forward in place. The recorded
    /// bytes and digest must survive the migration: losing them would silently
    /// restart a download an operator had already partly paid for.
    #[test]
    fn resuming_a_schema_1_entry_migrates_it_without_discarding_progress() {
        let directory = tempdir().unwrap();
        let bytes = b"0123456789abcdef";
        let value = request(bytes);
        let paths = cache_paths(directory.path(), &value.cache_key);
        fs::write(&paths.partial_path, &bytes[..6]).unwrap();
        // Schema 1 wrote no `product` key at all; `skip_serializing_if`
        // reproduces that shape exactly.
        write_metadata(
            &paths.metadata_path,
            &DownloadMetadata {
                schema_version: 1,
                cache_key: value.cache_key.clone(),
                url: value.url.clone(),
                expected_bytes: bytes.len() as u64,
                expected_sha256: value.expected_sha256.clone(),
                downloaded_bytes: 6,
                etag: Some("\"etag-one\"".to_owned()),
                last_modified: None,
                state: DownloadState::Partial,
                computed_sha256: Some(format!("{:x}", Sha256::digest(&bytes[..6]))),
                product: None,
            },
        )
        .unwrap();
        assert!(
            !fs::read_to_string(&paths.metadata_path)
                .unwrap()
                .contains("product"),
            "the fixture is not schema 1 shaped"
        );

        let mut partial = response(206, &bytes[6..]);
        partial.content_range = Some(format!("bytes 6-{}/{}", bytes.len() - 1, bytes.len()));
        let source = FakeSource::new(vec![partial]);
        let snapshot =
            download_with_source(directory.path(), &value, &AtomicBool::new(false), &source)
                .unwrap();
        assert!(snapshot.resumed, "migration restarted a resumable download");
        // Only the missing tail was fetched; the retained prefix survived.
        assert_eq!(source.requests.lock().unwrap()[0].range_start, Some(6));
        assert_eq!(fs::read(&paths.final_path).unwrap(), bytes);

        let migrated = read_metadata(&paths.metadata_path).unwrap().unwrap();
        assert_eq!(migrated.schema_version, METADATA_SCHEMA_VERSION);
        assert_eq!(migrated.product, Some(product_facts()));
    }

    /// A symlink planted in the cache must never be followed and reported as
    /// cached content: that is how an inventory becomes a way to read files
    /// outside the managed destination.
    #[cfg(unix)]
    #[test]
    fn inventory_refuses_a_cache_containing_a_symbolic_link() {
        use std::os::unix::fs::symlink;
        let root = tempdir().unwrap();
        let cache = root.path().join("cache");
        fs::create_dir(&cache).unwrap();
        let outside = root.path().join("secret");
        fs::write(&outside, b"not cache content").unwrap();
        symlink(&outside, cache.join("deadbeef.geotiff")).unwrap();
        assert!(inventory_downloads(&cache)
            .unwrap_err()
            .contains("unsafe symbolic link"));

        // A symlinked cache root is refused for the same reason.
        let linked = root.path().join("linked-cache");
        symlink(&cache, &linked).unwrap();
        assert!(inventory_downloads(&linked)
            .unwrap_err()
            .contains("not a real directory"));
    }

    fn file_stem(path: &Path) -> String {
        path.file_name()
            .unwrap()
            .to_string_lossy()
            .trim_end_matches(".part")
            .trim_end_matches(".geotiff")
            .to_owned()
    }

    /// A caller that deletes cache entries has to be able to trust the answer.
    /// If the outcome claimed a removal that did not happen, an operator
    /// reclaiming disk would believe the cache shrank while the bytes remained,
    /// and an inventory built on that answer would misreport what is cached.
    #[test]
    fn discard_outcome_names_exactly_the_files_it_removed() {
        let directory = tempdir().unwrap();
        let paths = cache_paths(directory.path(), "usgs:test-tile");
        fs::write(&paths.partial_path, b"partial bytes").unwrap();
        fs::write(&paths.metadata_path, b"{}").unwrap();

        let outcome = discard_download_outcome(directory.path(), "usgs:test-tile").unwrap();
        assert!(outcome.discarded);
        assert!(outcome.removed_partial);
        assert!(outcome.removed_metadata);
        // There was never a promoted file, so claiming one was removed is a lie.
        assert!(!outcome.removed_complete);
        // The only surviving file is the cache lock, which holds no dataset bytes.
        assert_eq!(outcome.cache_used_bytes, 0);

        let repeated = discard_download_outcome(directory.path(), "usgs:test-tile").unwrap();
        assert!(!repeated.discarded);
        assert!(!repeated.removed_partial);
        assert!(!repeated.removed_metadata);
    }

    /// The cache key is attacker-influenced data: it is derived from provider
    /// metadata. Hashing it into a flat file stem is the whole destination
    /// policy — if the key were ever joined as a path, a traversal-shaped key
    /// would let discard unlink files outside the managed cache.
    #[test]
    fn discard_cannot_address_files_outside_the_cache_directory() {
        let root = tempdir().unwrap();
        let cache = root.path().join("cache");
        fs::create_dir(&cache).unwrap();
        let outside = root.path().join("keep-me.geotiff");
        fs::write(&outside, b"not part of the managed cache").unwrap();

        for hostile in [
            "../keep-me",
            "../../keep-me",
            "/etc/passwd",
            "..\\keep-me",
            "usgs:test-tile/../../keep-me",
        ] {
            let outcome = discard_download_outcome(&cache, hostile).unwrap();
            assert!(!outcome.discarded, "{hostile} removed a file");
            // Every path the discard considered stayed directly inside the cache.
            let paths = cache_paths(&cache, hostile);
            for path in [paths.final_path, paths.partial_path, paths.metadata_path] {
                assert_eq!(path.parent(), Some(cache.as_path()), "{hostile} escaped");
            }
        }
        assert!(outside.exists(), "discard deleted a file outside the cache");
    }

    /// Discard reaches the filesystem, so it must refuse an unreviewed product
    /// before unlinking anything. Otherwise the request envelope would become a
    /// way to delete by arbitrary key while bypassing the allowlist that every
    /// other operation enforces.
    #[test]
    fn discard_by_request_refuses_an_unreviewed_product_before_touching_disk() {
        let directory = tempdir().unwrap();
        let policy = directory.path().join("policy.json");
        let paths = cache_paths(directory.path(), "usgs:test-tile");
        fs::write(&paths.partial_path, b"partial bytes").unwrap();

        let mut hostile = request(b"geotiff bytes");
        hostile.url = "https://example.test/StagedProducts/Elevation/13/TIFF/x.tif".to_owned();
        assert!(discard_download_request(directory.path(), &policy, hostile)
            .unwrap_err()
            .contains("allowlist"));
        assert!(paths.partial_path.exists(), "refused discard still deleted");
        assert!(!policy.exists(), "a refused discard created a policy file");

        let outcome =
            discard_download_request(directory.path(), &policy, request(b"geotiff bytes")).unwrap();
        assert!(outcome.discarded && outcome.removed_partial);
    }

    /// Deleting the files under a running download would strand the writer and
    /// silently discard bytes the caller believes are still being fetched.
    #[test]
    fn discard_refuses_while_the_entry_is_actively_downloading() {
        let _serial = serialize_registry_tests();
        let directory = tempdir().unwrap();
        let paths = cache_paths(directory.path(), "usgs:active-tile");
        fs::write(&paths.partial_path, b"in flight").unwrap();
        ACTIVE_DOWNLOADS
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(
                "usgs:active-tile".to_owned(),
                Arc::new(AtomicBool::new(false)),
            );
        let guard = ActiveGuard {
            key: "usgs:active-tile".to_owned(),
        };
        assert!(
            discard_download_outcome(directory.path(), "usgs:active-tile")
                .unwrap_err()
                .contains("an active dataset download")
        );
        assert!(paths.partial_path.exists());
        drop(guard);

        assert!(
            discard_download_outcome(directory.path(), "usgs:active-tile")
                .unwrap()
                .discarded
        );
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn file_identity_distinguishes_same_size_replacement() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("original");
        let replacement = directory.path().join("replacement");
        fs::write(&path, b"same").unwrap();
        fs::write(&replacement, b"size").unwrap();

        #[cfg(unix)]
        let original_identity = fs::symlink_metadata(&path).unwrap();
        #[cfg(windows)]
        let original_identity =
            same_file::Handle::from_file(open_nofollow(&path, false, false).unwrap()).unwrap();

        fs::remove_file(&path).unwrap();
        fs::rename(&replacement, &path).unwrap();
        let replacement_file = open_nofollow(&path, false, false).unwrap();

        #[cfg(unix)]
        assert!(!same_file(
            &original_identity,
            &replacement_file.metadata().unwrap()
        ));
        #[cfg(windows)]
        assert!(!same_file(
            &original_identity,
            &same_file::Handle::from_file(replacement_file).unwrap()
        ));
    }

    #[cfg(unix)]
    #[test]
    fn rejects_a_symlinked_cache_root() {
        use std::os::unix::fs::symlink;

        let directory = tempdir().unwrap();
        let real = directory.path().join("real");
        let linked = directory.path().join("linked");
        fs::create_dir(&real).unwrap();
        symlink(&real, &linked).unwrap();
        assert!(inspect_in_directory(&linked, &request(b"bytes"))
            .unwrap_err()
            .contains("real directory"));
        assert!(discard_download(&linked, "usgs:test-tile")
            .unwrap_err()
            .contains("real directory"));
    }

    #[cfg(unix)]
    #[test]
    fn rejects_partial_file_substitution_before_open_without_touching_target() {
        use std::os::unix::fs::symlink;

        let directory = tempdir().unwrap();
        let partial = directory.path().join("entry.part");
        let target = directory.path().join("unrelated.txt");
        fs::write(&partial, b"expected partial").unwrap();
        fs::write(&target, b"must remain intact").unwrap();
        let expected = fs::symlink_metadata(&partial).unwrap();

        fs::remove_file(&partial).unwrap();
        symlink(&target, &partial).unwrap();
        assert!(open_verified_partial(&partial, Some(&expected)).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"must remain intact");
    }

    #[cfg(unix)]
    #[test]
    fn metadata_reads_and_hashing_reject_symlinks() {
        use std::os::unix::fs::symlink;

        let directory = tempdir().unwrap();
        let target = directory.path().join("target");
        let metadata = directory.path().join("entry.download.json");
        let data = directory.path().join("entry.part");
        fs::write(&target, b"{}").unwrap();
        symlink(&target, &metadata).unwrap();
        symlink(&target, &data).unwrap();
        assert!(read_metadata(&metadata).is_err());
        assert!(hash_file(&data, None).is_err());
    }
}
