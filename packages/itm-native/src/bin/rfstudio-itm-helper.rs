use rfstudio_itm::{calculate, ItmPointToPointInput};
use serde_json::json;
use std::io::{self, Read};

fn main() {
    // One request per process. Never accept paths, network sources, or unbounded stdin.
    let mut bytes = Vec::new();
    let read = io::stdin()
        .take(5 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes);
    let outcome = if read.is_err() || bytes.len() > 5 * 1024 * 1024 {
        Err(json!({"code": "invalidInput", "message": "Request must be valid JSON under 5 MiB"}))
    } else {
        serde_json::from_slice::<ItmPointToPointInput>(&bytes)
            .map_err(|error| json!({"code": "invalidInput", "message": error.to_string()}))
            .and_then(|input| {
                calculate(input).map_err(|error| serde_json::to_value(error).unwrap())
            })
    };
    match outcome {
        Ok(result) => println!(
            "{}",
            json!({"schemaVersion": 1, "ok": true, "result": result})
        ),
        Err(error) => {
            println!(
                "{}",
                json!({"schemaVersion": 1, "ok": false, "error": error})
            );
            std::process::exit(3);
        }
    }
}
