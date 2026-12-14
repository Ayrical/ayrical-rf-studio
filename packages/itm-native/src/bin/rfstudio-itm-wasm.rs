//! Bounded JSON ABI for Emscripten. Uses the native engine's serde and validation.
use rfstudio_itm::{calculate, ItmPointToPointInput};
use serde_json::json;
use std::ffi::{c_char, CString};

fn main() {}

/// # Safety
/// `input` must point to `length` readable bytes in this module's memory.
#[no_mangle]
pub unsafe extern "C" fn rfstudio_itm_calculate(input: *const u8, length: usize) -> *mut c_char {
    let outcome = if input.is_null() || length > 5 * 1024 * 1024 {
        Err(json!({"code": "invalidInput", "message": "Request must be valid JSON under 5 MiB"}))
    } else {
        let bytes = unsafe { std::slice::from_raw_parts(input, length) };
        serde_json::from_slice::<ItmPointToPointInput>(bytes)
            .map_err(|error| json!({"code": "invalidInput", "message": error.to_string()}))
            .and_then(|input| {
                calculate(input).map_err(|error| serde_json::to_value(error).unwrap())
            })
    };
    let response = match outcome {
        Ok(result) => json!({"schemaVersion": 1, "ok": true, "result": result}),
        Err(error) => json!({"schemaVersion": 1, "ok": false, "error": error}),
    };
    CString::new(response.to_string()).unwrap().into_raw()
}

/// # Safety
/// `response` must be an unfreed pointer returned by `rfstudio_itm_calculate`.
#[no_mangle]
pub unsafe extern "C" fn rfstudio_itm_free_response(response: *mut c_char) {
    if !response.is_null() {
        drop(unsafe { CString::from_raw(response) });
    }
}
