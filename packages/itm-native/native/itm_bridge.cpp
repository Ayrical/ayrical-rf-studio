#include "itm_bridge.h"

#include "itm.h"

#include <cmath>
#include <cstddef>
#include <exception>

extern "C" int32_t rfstudio_itm_p2p_tls(
    const double tx_height_meters,
    const double rx_height_meters,
    const double *pfl,
    const size_t pfl_length,
    const int32_t climate,
    const double refractivity_n_units,
    const double frequency_mhz,
    const int32_t polarization,
    const double relative_permittivity,
    const double conductivity_s_per_meter,
    const int32_t variability_mode,
    const double time_percent,
    const double location_percent,
    const double situation_percent,
    RfStudioItmResult *result) {
    if (pfl == nullptr || result == nullptr || pfl_length < 4) {
        return -1;
    }

    const double interval_count = pfl[0];
    if (!std::isfinite(interval_count) || interval_count < 1 ||
        std::floor(interval_count) != interval_count ||
        interval_count > static_cast<double>(SIZE_MAX - 3) ||
        static_cast<size_t>(interval_count) + 3 != pfl_length) {
        return -2;
    }

    *result = {};
    IntermediateValues intermediate = {};
    long warnings = 0;
    double loss_db = 0;

    try {
        result->model_error_code = ITM_P2P_TLS_Ex(
            tx_height_meters,
            rx_height_meters,
            pfl,
            climate,
            refractivity_n_units,
            frequency_mhz,
            polarization,
            relative_permittivity,
            conductivity_s_per_meter,
            variability_mode,
            time_percent,
            location_percent,
            situation_percent,
            &loss_db,
            &warnings,
            &intermediate);
    } catch (const std::exception &) {
        return -3;
    } catch (...) {
        return -4;
    }

    result->warning_flags = static_cast<uint64_t>(warnings);
    result->basic_transmission_loss_db = loss_db;
    result->intermediate.horizon_angle_radians[0] = intermediate.theta_hzn[0];
    result->intermediate.horizon_angle_radians[1] = intermediate.theta_hzn[1];
    result->intermediate.horizon_distance_meters[0] = intermediate.d_hzn__meter[0];
    result->intermediate.horizon_distance_meters[1] = intermediate.d_hzn__meter[1];
    result->intermediate.effective_height_meters[0] = intermediate.h_e__meter[0];
    result->intermediate.effective_height_meters[1] = intermediate.h_e__meter[1];
    result->intermediate.surface_refractivity_n_units = intermediate.N_s;
    result->intermediate.terrain_irregularity_meters = intermediate.delta_h__meter;
    result->intermediate.reference_attenuation_db = intermediate.A_ref__db;
    result->intermediate.free_space_loss_db = intermediate.A_fs__db;
    result->intermediate.path_distance_km = intermediate.d__km;
    result->intermediate.propagation_mode = intermediate.mode;
    return 0;
}
