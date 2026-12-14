import type { ItmPointToPointInput } from "@ayrical-rf/rf-core";
import { createItmWorkerClient } from "../../src/index";
import type { ItmReply } from "../../src/protocol";
import { compare } from "../compare";

declare const __ITM_CASES__: {
  input: ItmPointToPointInput;
  expected: ItmReply;
  referenceLoss?: number;
}[];

const coldStart = performance.now();
const firstCase = __ITM_CASES__[0];
const output = document.querySelector("#result");
if (!firstCase || !output) throw new Error("Missing smoke fixtures or result element");
const exampleInput = firstCase.input;
const client = createItmWorkerClient();
let ticks = 0;
const heartbeat = setInterval(() => ticks++, 1);
async function run() {
  const start = performance.now();
  let coldStartMs = 0;
  let maxNumericDifference = 0;
  let maxLossDifferenceDb = 0;
  const warmTimes: number[] = [];
  for (const [index, sample] of __ITM_CASES__.entries()) {
    const before = performance.now();
    const result = await client.calculate(sample.input);
    const elapsed = performance.now() - before;
    if (index === 0) coldStartMs = performance.now() - coldStart;
    else warmTimes.push(elapsed);
    const reply: ItmReply = { schemaVersion: 1, ok: true, result };
    maxNumericDifference = Math.max(maxNumericDifference, compare(reply, sample.expected));
    if (
      sample.expected.ok &&
      result.basicTransmissionLossDb !== null &&
      sample.expected.result.basicTransmissionLossDb !== null
    )
      maxLossDifferenceDb = Math.max(
        maxLossDifferenceDb,
        Math.abs(result.basicTransmissionLossDb - sample.expected.result.basicTransmissionLossDb),
      );
    if (
      sample.referenceLoss !== undefined &&
      (result.basicTransmissionLossDb === null ||
        Math.abs(result.basicTransmissionLossDb - sample.referenceLoss) > 0.011)
    )
      throw new Error(`NTIA fixture ${index + 1} failed`);
    if (!result.provenance.integration.includes("WebAssembly"))
      throw new Error("Missing WASM provenance");
  }
  // Shared worker errors stay structured and must not poison the next valid calculation.
  let rejected = false;
  try {
    await client.calculate({ ...exampleInput, frequencyMhz: 0 });
  } catch (error) {
    rejected = (error as { code: string }).code === "invalidInput";
  }
  if (!rejected) throw new Error("Invalid input accepted");
  await client.calculate(exampleInput);
  if (ticks === 0) throw new Error("UI did not remain responsive");
  warmTimes.sort((a, b) => a - b);
  return {
    ok: true,
    referenceCases: 5,
    corpusCases: 256,
    coldStartMs,
    warmMedianMs: warmTimes[Math.floor(warmTimes.length / 2)],
    warmP95Ms: warmTimes[Math.floor(warmTimes.length * 0.95)],
    maxNumericDifference,
    maxLossDifferenceDb,
    elapsedMs: performance.now() - start,
    uiHeartbeats: ticks,
    userAgent: navigator.userAgent,
  };
}
run()
  .then((result) => {
    output.textContent = JSON.stringify(result);
  })
  .catch((error) => {
    output.textContent = JSON.stringify({
      ok: false,
      error: String(error),
    });
  })
  .finally(() => {
    clearInterval(heartbeat);
    client.dispose();
  });
