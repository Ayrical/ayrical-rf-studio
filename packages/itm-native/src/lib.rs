use serde::{Deserialize, Serialize};

const MAX_TERRAIN_ELEVATIONS: usize = 100_001;
const MIN_PATH_DISTANCE_METERS: f64 = 1_000.0;
const MAX_PATH_DISTANCE_METERS: f64 = 2_000_000.0;
const ITM_COMMIT: &str = "183ad95bd813a8be11009df396e1c631356864b2";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ItmPointToPointInput {
    pub tx_height_meters: f64,
    pub rx_height_meters: f64,
    pub terrain_profile: TerrainProfileInput,
    pub radio_climate: RadioClimate,
    pub refractivity_n_units: f64,
    pub frequency_mhz: f64,
    pub polarization: Polarization,
    pub relative_permittivity: f64,
    pub conductivity_s_per_meter: f64,
    pub variability: VariabilityInput,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TerrainProfileInput {
    pub spacing_meters: f64,
    pub elevations_meters: Vec<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VariabilityInput {
    pub mode: VariabilityMode,
    // These defaults intentionally preserve compatibility with clients from before the exclusion
    // controls were added. deny_unknown_fields still makes misspelled controls fail closed.
    #[serde(default)]
    pub exclude_location_variability: bool,
    #[serde(default)]
    pub exclude_situation_variability: bool,
    pub time_percent: f64,
    pub location_percent: f64,
    pub situation_percent: f64,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RadioClimate {
    Equatorial,
    ContinentalSubtropical,
    MaritimeSubtropical,
    Desert,
    ContinentalTemperate,
    MaritimeTemperateOverLand,
    MaritimeTemperateOverSea,
}

impl RadioClimate {
    fn code(self) -> i32 {
        match self {
            Self::Equatorial => 1,
            Self::ContinentalSubtropical => 2,
            Self::MaritimeSubtropical => 3,
            Self::Desert => 4,
            Self::ContinentalTemperate => 5,
            Self::MaritimeTemperateOverLand => 6,
            Self::MaritimeTemperateOverSea => 7,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Polarization {
    Horizontal,
    Vertical,
}

impl Polarization {
    fn code(self) -> i32 {
        match self {
            Self::Horizontal => 0,
            Self::Vertical => 1,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VariabilityMode {
    SingleMessage,
    Accidental,
    Mobile,
    Broadcast,
}

impl VariabilityMode {
    fn code(self) -> i32 {
        match self {
            Self::SingleMessage => 0,
            Self::Accidental => 1,
            Self::Mobile => 2,
            Self::Broadcast => 3,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItmCommandError {
    pub code: &'static str,
    pub message: String,
}

impl ItmCommandError {
    fn invalid(field: &str, message: impl Into<String>) -> Self {
        Self {
            code: "invalidInput",
            message: format!("{field}: {}", message.into()),
        }
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self {
            code: "nativeEngineFailure",
            message: message.into(),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItmPointToPointResponse {
    pub status: &'static str,
    pub model_return_code: i32,
    pub model_error: Option<ModelMessage>,
    pub basic_transmission_loss_db: Option<f64>,
    pub warning_flags: u64,
    pub warnings: Vec<ModelMessage>,
    pub intermediate: Option<ItmIntermediateValues>,
    pub provenance: ItmProvenance,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelMessage {
    pub code: &'static str,
    pub message: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItmIntermediateValues {
    pub horizon_angle_radians: [f64; 2],
    pub horizon_distance_meters: [f64; 2],
    pub effective_height_meters: [f64; 2],
    pub surface_refractivity_n_units: f64,
    pub terrain_irregularity_meters: f64,
    pub reference_attenuation_db: f64,
    pub free_space_loss_db: f64,
    pub path_distance_km: f64,
    pub propagation_mode_code: i32,
    pub propagation_mode: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItmProvenance {
    pub model: &'static str,
    pub source_repository: &'static str,
    pub source_commit: &'static str,
    pub source_license: &'static str,
    pub integration: &'static str,
}

#[repr(C)]
#[derive(Default)]
struct NativeIntermediateValues {
    horizon_angle_radians: [f64; 2],
    horizon_distance_meters: [f64; 2],
    effective_height_meters: [f64; 2],
    surface_refractivity_n_units: f64,
    terrain_irregularity_meters: f64,
    reference_attenuation_db: f64,
    free_space_loss_db: f64,
    path_distance_km: f64,
    propagation_mode: i32,
}

#[repr(C)]
#[derive(Default)]
struct NativeResult {
    model_error_code: i32,
    warning_flags: u64,
    basic_transmission_loss_db: f64,
    intermediate: NativeIntermediateValues,
}

unsafe extern "C" {
    fn rfstudio_itm_p2p_tls(
        tx_height_meters: f64,
        rx_height_meters: f64,
        pfl: *const f64,
        pfl_length: usize,
        climate: i32,
        refractivity_n_units: f64,
        frequency_mhz: f64,
        polarization: i32,
        relative_permittivity: f64,
        conductivity_s_per_meter: f64,
        variability_mode: i32,
        time_percent: f64,
        location_percent: f64,
        situation_percent: f64,
        result: *mut NativeResult,
    ) -> i32;
}

pub fn calculate(input: ItmPointToPointInput) -> Result<ItmPointToPointResponse, ItmCommandError> {
    validate_input(&input)?;

    let interval_count = input.terrain_profile.elevations_meters.len() - 1;
    let mut pfl = Vec::with_capacity(input.terrain_profile.elevations_meters.len() + 2);
    pfl.push(interval_count as f64);
    pfl.push(input.terrain_profile.spacing_meters);
    pfl.extend_from_slice(&input.terrain_profile.elevations_meters);

    let mut variability_mode = input.variability.mode.code();
    if input.variability.exclude_location_variability {
        variability_mode += 10;
    }
    if input.variability.exclude_situation_variability {
        variability_mode += 20;
    }

    let mut native = NativeResult::default();
    // SAFETY: The PFL vector remains alive and immutable for the duration of the
    // call, its shape is checked both here and by the C bridge, and `native` is a
    // valid writable result matching the fixed-width C representation.
    let bridge_code = unsafe {
        rfstudio_itm_p2p_tls(
            input.tx_height_meters,
            input.rx_height_meters,
            pfl.as_ptr(),
            pfl.len(),
            input.radio_climate.code(),
            input.refractivity_n_units,
            input.frequency_mhz,
            input.polarization.code(),
            input.relative_permittivity,
            input.conductivity_s_per_meter,
            variability_mode,
            input.variability.time_percent,
            input.variability.location_percent,
            input.variability.situation_percent,
            &mut native,
        )
    };
    if bridge_code != 0 {
        return Err(ItmCommandError::internal(format!(
            "NTIA ITM bridge rejected the call with code {bridge_code}"
        )));
    }

    let model_succeeded = native.model_error_code == 0 || native.model_error_code == 1;
    if model_succeeded && !result_is_finite(&native) {
        return Err(ItmCommandError::internal(
            "NTIA ITM returned a non-finite result",
        ));
    }

    let warnings = warning_messages(native.warning_flags);
    let status = if !model_succeeded {
        "modelError"
    } else if native.warning_flags != 0 || native.model_error_code == 1 {
        "successWithWarnings"
    } else {
        "success"
    };

    Ok(ItmPointToPointResponse {
        status,
        model_return_code: native.model_error_code,
        model_error: (!model_succeeded).then(|| model_error(native.model_error_code)),
        basic_transmission_loss_db: model_succeeded.then_some(native.basic_transmission_loss_db),
        warning_flags: native.warning_flags,
        warnings,
        intermediate: model_succeeded.then(|| intermediate_values(native.intermediate)),
        provenance: ItmProvenance {
            model: "NTIA ITS Irregular Terrain Model, point-to-point TLS",
            source_repository: "https://github.com/NTIA/itm",
            source_commit: ITM_COMMIT,
            source_license: "U.S. public domain; NTIA worldwide grant and disclaimer",
            integration: if cfg!(target_os = "emscripten") {
                "WebAssembly (Emscripten 4.0.23; Rust 1.97.0); shared Rust validation and vendored C++ through Ayrical RF Studio fixed-width C ABI"
            } else {
                "vendored C++ source through Ayrical RF Studio fixed-width C ABI"
            },
        },
    })
}

fn validate_input(input: &ItmPointToPointInput) -> Result<(), ItmCommandError> {
    validate_range("txHeightMeters", input.tx_height_meters, 0.5, 3_000.0)?;
    validate_range("rxHeightMeters", input.rx_height_meters, 0.5, 3_000.0)?;
    validate_range(
        "refractivityNUnits",
        input.refractivity_n_units,
        250.0,
        400.0,
    )?;
    validate_range("frequencyMhz", input.frequency_mhz, 20.0, 20_000.0)?;
    validate_finite("relativePermittivity", input.relative_permittivity)?;
    if input.relative_permittivity <= 1.0 {
        return Err(ItmCommandError::invalid(
            "relativePermittivity",
            "must be greater than 1",
        ));
    }
    validate_finite("conductivitySPerMeter", input.conductivity_s_per_meter)?;
    if input.conductivity_s_per_meter <= 0.0 {
        return Err(ItmCommandError::invalid(
            "conductivitySPerMeter",
            "must be greater than 0",
        ));
    }
    validate_percentage("variability.timePercent", input.variability.time_percent)?;
    validate_percentage(
        "variability.locationPercent",
        input.variability.location_percent,
    )?;
    validate_percentage(
        "variability.situationPercent",
        input.variability.situation_percent,
    )?;

    let profile = &input.terrain_profile;
    validate_finite("terrainProfile.spacingMeters", profile.spacing_meters)?;
    if profile.spacing_meters <= 0.0 {
        return Err(ItmCommandError::invalid(
            "terrainProfile.spacingMeters",
            "must be greater than 0",
        ));
    }
    if profile.elevations_meters.len() < 3 {
        return Err(ItmCommandError::invalid(
            "terrainProfile.elevationsMeters",
            "must contain at least three uniformly spaced elevations",
        ));
    }
    if profile.elevations_meters.len() > MAX_TERRAIN_ELEVATIONS {
        return Err(ItmCommandError::invalid(
            "terrainProfile.elevationsMeters",
            format!("cannot contain more than {MAX_TERRAIN_ELEVATIONS} elevations"),
        ));
    }
    for (index, elevation) in profile.elevations_meters.iter().enumerate() {
        if !elevation.is_finite() {
            return Err(ItmCommandError::invalid(
                "terrainProfile.elevationsMeters",
                format!("elevation at index {index} must be finite"),
            ));
        }
    }

    let path_distance = profile.spacing_meters * (profile.elevations_meters.len() - 1) as f64;
    if !path_distance.is_finite()
        || path_distance <= MIN_PATH_DISTANCE_METERS
        || path_distance > MAX_PATH_DISTANCE_METERS
    {
        return Err(ItmCommandError::invalid(
            "terrainProfile",
            format!(
                "path distance must be greater than {} km and no more than {} km",
                MIN_PATH_DISTANCE_METERS / 1_000.0,
                MAX_PATH_DISTANCE_METERS / 1_000.0
            ),
        ));
    }

    Ok(())
}

fn validate_percentage(field: &str, value: f64) -> Result<(), ItmCommandError> {
    validate_finite(field, value)?;
    if value <= 0.0 || value >= 100.0 {
        return Err(ItmCommandError::invalid(
            field,
            "must be greater than 0 and less than 100",
        ));
    }
    Ok(())
}

fn validate_range(
    field: &str,
    value: f64,
    minimum: f64,
    maximum: f64,
) -> Result<(), ItmCommandError> {
    validate_finite(field, value)?;
    if value < minimum || value > maximum {
        return Err(ItmCommandError::invalid(
            field,
            format!("must be between {minimum} and {maximum}, inclusive"),
        ));
    }
    Ok(())
}

fn validate_finite(field: &str, value: f64) -> Result<(), ItmCommandError> {
    if !value.is_finite() {
        return Err(ItmCommandError::invalid(field, "must be finite"));
    }
    Ok(())
}

fn result_is_finite(result: &NativeResult) -> bool {
    let intermediate = &result.intermediate;
    result.basic_transmission_loss_db.is_finite()
        && intermediate
            .horizon_angle_radians
            .iter()
            .chain(intermediate.horizon_distance_meters.iter())
            .chain(intermediate.effective_height_meters.iter())
            .all(|value| value.is_finite())
        && [
            intermediate.surface_refractivity_n_units,
            intermediate.terrain_irregularity_meters,
            intermediate.reference_attenuation_db,
            intermediate.free_space_loss_db,
            intermediate.path_distance_km,
        ]
        .iter()
        .all(|value| value.is_finite())
}

fn intermediate_values(value: NativeIntermediateValues) -> ItmIntermediateValues {
    ItmIntermediateValues {
        horizon_angle_radians: value.horizon_angle_radians,
        horizon_distance_meters: value.horizon_distance_meters,
        effective_height_meters: value.effective_height_meters,
        surface_refractivity_n_units: value.surface_refractivity_n_units,
        terrain_irregularity_meters: value.terrain_irregularity_meters,
        reference_attenuation_db: value.reference_attenuation_db,
        free_space_loss_db: value.free_space_loss_db,
        path_distance_km: value.path_distance_km,
        propagation_mode_code: value.propagation_mode,
        propagation_mode: match value.propagation_mode {
            1 => "lineOfSight",
            2 => "diffraction",
            3 => "troposcatter",
            _ => "notSet",
        },
    }
}

fn model_error(code: i32) -> ModelMessage {
    let (name, message) = match code {
        1000 => ("txTerminalHeight", "TX terminal height is out of range"),
        1001 => ("rxTerminalHeight", "RX terminal height is out of range"),
        1002 => ("invalidRadioClimate", "Radio climate is invalid"),
        1003 => ("invalidTime", "Time percentage is out of range"),
        1004 => ("invalidLocation", "Location percentage is out of range"),
        1005 => ("invalidSituation", "Situation percentage is out of range"),
        1008 => ("refractivity", "Refractivity is out of range"),
        1009 => ("frequency", "Frequency is out of range"),
        1010 => ("polarization", "Polarization is invalid"),
        1011 => (
            "relativePermittivity",
            "Relative permittivity is out of range",
        ),
        1012 => ("conductivity", "Conductivity is out of range"),
        1013 => ("groundImpedance", "Computed ground impedance is invalid"),
        1014 => ("variabilityMode", "Variability mode is invalid"),
        1016 => (
            "effectiveEarth",
            "Computed effective Earth radius is invalid",
        ),
        1017 => ("pathDistance", "Path distance is out of range"),
        1021 => (
            "surfaceRefractivitySmall",
            "Computed surface refractivity is too small",
        ),
        1022 => (
            "surfaceRefractivityLarge",
            "Computed surface refractivity is too large",
        ),
        _ => (
            "unknownModelError",
            "NTIA ITM returned an unrecognized error code",
        ),
    };
    ModelMessage {
        code: name,
        message,
    }
}

fn warning_messages(flags: u64) -> Vec<ModelMessage> {
    const WARNINGS: &[(u64, &str, &str)] = &[
        (
            0x0001,
            "txTerminalHeight",
            "TX terminal height is near its limits",
        ),
        (
            0x0002,
            "rxTerminalHeight",
            "RX terminal height is near its limits",
        ),
        (0x0004, "frequency", "Frequency is near its limits"),
        (
            0x0008,
            "pathDistanceNearUpperLimit",
            "Path distance is near its upper limit",
        ),
        (
            0x0010,
            "pathDistanceLarge",
            "Path distance is large; use the result with care",
        ),
        (
            0x0020,
            "pathDistanceNearLowerLimit",
            "Path distance is near its lower limit",
        ),
        (
            0x0040,
            "pathDistanceSmall",
            "Path distance is small; use the result with care",
        ),
        (0x0080, "txHorizonAngle", "TX horizon angle is large"),
        (0x0100, "rxHorizonAngle", "RX horizon angle is large"),
        (
            0x0200,
            "txHorizonDistanceShort",
            "TX horizon distance is unusually short",
        ),
        (
            0x0400,
            "rxHorizonDistanceShort",
            "RX horizon distance is unusually short",
        ),
        (
            0x0800,
            "txHorizonDistanceLong",
            "TX horizon distance is unusually long",
        ),
        (
            0x1000,
            "rxHorizonDistanceLong",
            "RX horizon distance is unusually long",
        ),
        (
            0x2000,
            "extremeVariabilities",
            "A variability input is far in its distribution tail",
        ),
        (
            0x4000,
            "surfaceRefractivity",
            "Computed surface refractivity is small; use the result with care",
        ),
    ];

    WARNINGS
        .iter()
        .filter(|(flag, _, _)| flags & flag != 0)
        .map(|(_, code, message)| ModelMessage { code, message })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command_payload() -> serde_json::Value {
        serde_json::json!({
            "txHeightMeters": 15,
            "rxHeightMeters": 3,
            "terrainProfile": {
                "spacingMeters": 600,
                "elevationsMeters": [100, 101, 100]
            },
            "radioClimate": "continentalTemperate",
            "refractivityNUnits": 301,
            "frequencyMhz": 3500,
            "polarization": "vertical",
            "relativePermittivity": 15,
            "conductivitySPerMeter": 0.005,
            "variability": {
                "mode": "accidental",
                "timePercent": 50,
                "locationPercent": 50,
                "situationPercent": 50
            }
        })
    }

    fn input_with_profile(
        elevations_meters: Vec<f64>,
        spacing_meters: f64,
    ) -> ItmPointToPointInput {
        ItmPointToPointInput {
            tx_height_meters: 15.0,
            rx_height_meters: 3.0,
            terrain_profile: TerrainProfileInput {
                spacing_meters,
                elevations_meters,
            },
            radio_climate: RadioClimate::ContinentalTemperate,
            refractivity_n_units: 301.0,
            frequency_mhz: 3_500.0,
            polarization: Polarization::Vertical,
            relative_permittivity: 15.0,
            conductivity_s_per_meter: 0.005,
            variability: VariabilityInput {
                mode: VariabilityMode::Accidental,
                exclude_location_variability: false,
                exclude_situation_variability: false,
                time_percent: 50.0,
                location_percent: 50.0,
                situation_percent: 50.0,
            },
        }
    }

    #[test]
    fn matches_all_official_point_to_point_reference_fixtures() {
        let cases: Vec<Vec<f64>> = include_str!("../third_party/ntia-itm/fixtures/p2p.csv")
            .lines()
            .skip(1)
            .map(parse_csv_numbers)
            .collect();
        let profiles: Vec<Vec<f64>> = include_str!("../third_party/ntia-itm/fixtures/pfls.csv")
            .lines()
            .map(parse_csv_numbers)
            .collect();
        assert_eq!(cases.len(), profiles.len());

        for (index, (case, profile)) in cases.iter().zip(profiles.iter()).enumerate() {
            let interval_count = profile[0] as usize;
            assert_eq!(profile.len(), interval_count + 3);
            let mut input = input_with_profile(profile[2..].to_vec(), profile[1]);
            input.tx_height_meters = case[0];
            input.rx_height_meters = case[1];
            input.relative_permittivity = case[2];
            input.conductivity_s_per_meter = case[3];
            input.refractivity_n_units = case[4];
            input.frequency_mhz = case[5];
            input.polarization = if case[6] == 0.0 {
                Polarization::Horizontal
            } else {
                Polarization::Vertical
            };
            input.radio_climate = climate_from_fixture(case[7] as i32);
            input.variability.time_percent = case[8];
            input.variability.location_percent = case[9];
            input.variability.situation_percent = case[10];
            let mdvar = case[11] as i32;
            input.variability.mode = variability_mode_from_fixture(mdvar % 10);
            let modifiers = mdvar - (mdvar % 10);
            input.variability.exclude_location_variability = modifiers == 10 || modifiers == 30;
            input.variability.exclude_situation_variability = mdvar >= 20;

            let expected_loss = case[12];
            let response = calculate(input).expect("official fixture should calculate");
            let actual_loss = response
                .basic_transmission_loss_db
                .expect("official fixture should succeed");
            assert!(
                (actual_loss - expected_loss).abs() <= 0.011,
                "fixture {} expected {expected_loss:.2} dB, got {actual_loss:.6} dB",
                index + 1
            );
            assert_eq!(response.provenance.source_commit, ITM_COMMIT);
        }
    }

    #[test]
    fn returns_intermediate_values_for_the_official_command_example() {
        let profile = parse_csv_numbers(
            include_str!("../third_party/ntia-itm/fixtures/pfls.csv")
                .lines()
                .nth(2)
                .expect("third official profile"),
        );
        let response =
            calculate(input_with_profile(profile[2..].to_vec(), profile[1])).expect("calculation");
        let intermediate = response.intermediate.expect("intermediate values");
        assert!(intermediate.path_distance_km > 1.0);
        assert!(intermediate.free_space_loss_db > 0.0);
        assert!(matches!(intermediate.propagation_mode_code, 1..=3));
    }

    #[test]
    fn rejects_unsafe_or_out_of_domain_inputs_before_ffi() {
        let mut input = input_with_profile(vec![100.0, 100.0, 100.0], 600.0);
        input.frequency_mhz = f64::NAN;
        assert_eq!(calculate(input).unwrap_err().code, "invalidInput");

        let too_many = vec![100.0; MAX_TERRAIN_ELEVATIONS + 1];
        let input = input_with_profile(too_many, 30.0);
        assert!(calculate(input).unwrap_err().message.contains("more than"));

        let short = input_with_profile(vec![100.0, 100.0, 100.0], 500.0);
        assert!(calculate(short)
            .unwrap_err()
            .message
            .contains("path distance"));
    }

    #[test]
    fn maps_every_official_warning_bit() {
        let messages = warning_messages(0x7fff);
        assert_eq!(messages.len(), 15);
    }

    #[test]
    fn accepts_the_camel_case_tauri_command_contract() {
        let input: ItmPointToPointInput =
            serde_json::from_value(command_payload()).expect("valid Tauri payload");

        let response = calculate(input).expect("calculation");
        let json = serde_json::to_value(response).expect("serializable Tauri response");
        assert_eq!(json["provenance"]["sourceCommit"], ITM_COMMIT);
        assert!(json["basicTransmissionLossDb"].is_number());
    }

    #[test]
    fn rejects_unknown_fields_at_every_itm_input_level() {
        let mut top_level = command_payload();
        top_level["frequencyMHz"] = serde_json::json!(3500);
        assert!(serde_json::from_value::<ItmPointToPointInput>(top_level)
            .unwrap_err()
            .to_string()
            .contains("unknown field"));

        let mut profile = command_payload();
        profile["terrainProfile"]["spacingMeter"] = serde_json::json!(600);
        assert!(serde_json::from_value::<ItmPointToPointInput>(profile)
            .unwrap_err()
            .to_string()
            .contains("unknown field"));

        let mut variability = command_payload();
        variability["variability"]["excludeLocationVariabilty"] = serde_json::json!(true);
        assert!(serde_json::from_value::<ItmPointToPointInput>(variability)
            .unwrap_err()
            .to_string()
            .contains("unknown field"));
    }

    fn parse_csv_numbers(line: &str) -> Vec<f64> {
        line.split(',')
            .map(|value| value.parse::<f64>().expect("numeric official fixture"))
            .collect()
    }

    fn climate_from_fixture(code: i32) -> RadioClimate {
        match code {
            1 => RadioClimate::Equatorial,
            2 => RadioClimate::ContinentalSubtropical,
            3 => RadioClimate::MaritimeSubtropical,
            4 => RadioClimate::Desert,
            5 => RadioClimate::ContinentalTemperate,
            6 => RadioClimate::MaritimeTemperateOverLand,
            7 => RadioClimate::MaritimeTemperateOverSea,
            _ => panic!("invalid climate fixture"),
        }
    }

    fn variability_mode_from_fixture(code: i32) -> VariabilityMode {
        match code {
            0 => VariabilityMode::SingleMessage,
            1 => VariabilityMode::Accidental,
            2 => VariabilityMode::Mobile,
            3 => VariabilityMode::Broadcast,
            _ => panic!("invalid variability fixture"),
        }
    }
}
