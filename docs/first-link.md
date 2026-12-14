# Calculate a 5.8 GHz point-to-point link budget

Build the [CLI](../README.md#start-with-the-cli). In Bash or Zsh at the repository root,
define this shortcut if you haven't installed the executable on your PATH.

```sh
rf-studio() { node apps/cli/dist/cli.js "$@"; }
```

Use a fresh path for `ridge.rfstudio`. These two synthetic endpoints sit a tenth of a
degree apart on the equator. This example runs locally without an elevation download.

```sh
rf-studio project create ridge.rfstudio --id ridge --name Ridge --actor-id planner --json
rf-studio site create -p ridge.rfstudio --actor-id planner --yes --reason "West endpoint" \
  --input-json '{"site":{"id":"west","scenarioId":"baseline","name":"West","location":{"latitude":0,"longitude":0},"structureHeightM":30}}' --json
rf-studio site create -p ridge.rfstudio --actor-id planner --yes --reason "East endpoint" \
  --input-json '{"site":{"id":"east","scenarioId":"baseline","name":"East","location":{"latitude":0,"longitude":0.1},"structureHeightM":30}}' --json
rf-studio rf calculate link -p ridge.rfstudio --json \
  --input-json '{"from_site_id":"west","to_site_id":"east","frequency_mhz":5800,"transmit_power_dbm":20,"transmitter_antenna_gain_dbi":23,"receiver_antenna_gain_dbi":23,"receiver_sensitivity_dbm":-75}'
```

## Read the result

The last command returns JSON. At about 11.12 km, the free-space loss is **128.64 dB**.
With 20 dBm transmit power, two 23 dBi antennas and zero cable loss, the receiver sees
**−62.64 dBm**. That leaves **12.36 dB** above the assumed −75 dBm sensitivity.
The calculation reports missing provenance because the request supplies no source metadata.

To test a different antenna, change `receiver_antenna_gain_dbi` to 20 and rerun only
the last command. The margin falls to **9.36 dB** without changing the project.
Inspect the input contract with `rf-studio rf calculate link --help --json`.

## Check a real path

A positive margin here tells you nothing about an intervening ridge. This command ignores
structure heights, obstacles, interference and weather. For an actual path, use surveyed
coordinates, radio specifications and feed losses. Inspect the [terrain profile and Fresnel zone](user-guide.md)
and compare the point-to-point ITM result. Record the elevation source, antenna heights,
frequency, assumptions and model warnings alongside the estimate.

## Ask an agent to check the work

Set up a local [MCP connection](agent-guide.md) with the absolute path to the saved file.
The command below starts a stdio server for an MCP client. The ad hoc calculation above
isn't stored, so include its inputs in your prompt.

```sh
rf-studio mcp --project "$PWD/ridge.rfstudio" --actor-id reviewer --read-only --features projects,topology,rf
```

> Compare the west-to-east link at 5800 MHz using 20 dBm transmit power, 23 dBi
> transmit gain, −75 dBm sensitivity, no cable losses and 23 versus 20 dBi receive
> gain. Show both margins and list the assumptions I need to verify on site.
> Leave the project unchanged.
