import { type ItuClimateLookupInput, lookupItuClimate } from "@ayrical-rf/terrain-core";
import { assertAuthorized } from "./policy.js";
import { McpServiceError } from "./service-errors.js";
import type { ServiceContext } from "./service-runtime.js";

export class ClimateService {
  constructor(private readonly context: ServiceContext) {}
  async lookupClimateGrid(input: ItuClimateLookupInput) {
    assertAuthorized(this.context.scope, "datasets", false);
    try {
      return lookupItuClimate(input);
    } catch (error) {
      if (error instanceof TypeError || error instanceof RangeError)
        throw new McpServiceError("validation_failed", error.message);
      throw error;
    }
  }
}
