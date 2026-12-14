#ifndef RF_STUDIO_ITM_BRIDGE_H
#define RF_STUDIO_ITM_BRIDGE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct RfStudioItmIntermediate {
    double horizon_angle_radians[2];
    double horizon_distance_meters[2];
    double effective_height_meters[2];
    double surface_refractivity_n_units;
    double terrain_irregularity_meters;
    double reference_attenuation_db;
    double free_space_loss_db;
    double path_distance_km;
    int32_t propagation_mode;
} RfStudioItmIntermediate;

typedef struct RfStudioItmResult {
    int32_t model_error_code;
    uint64_t warning_flags;
    double basic_transmission_loss_db;
    RfStudioItmIntermediate intermediate;
} RfStudioItmResult;

// Returns 0 when the bridge call itself succeeds. The official ITM return code
// is placed in result->model_error_code. Negative return values are bridge
// contract failures and indicate that ITM was not called.
int32_t rfstudio_itm_p2p_tls(
    double tx_height_meters,
    double rx_height_meters,
    const double *pfl,
    size_t pfl_length,
    int32_t climate,
    double refractivity_n_units,
    double frequency_mhz,
    int32_t polarization,
    double relative_permittivity,
    double conductivity_s_per_meter,
    int32_t variability_mode,
    double time_percent,
    double location_percent,
    double situation_percent,
    RfStudioItmResult *result);

#ifdef __cplusplus
}
#endif

#endif
