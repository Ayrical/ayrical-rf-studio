import { BaseDecoder, type DecoderWorker, Pool } from "geotiff";
import { Inflate } from "pako";

type DecoderParameters = ConstructorParameters<typeof BaseDecoder>[0];

/** Per-read override: fixed output capacity before any predictor or raster allocation. */
export class BoundedCogPool extends Pool {
  constructor(
    private readonly expectedBytes: number,
    private readonly signal?: AbortSignal,
  ) {
    super(0);
    if (
      !Number.isSafeInteger(expectedBytes) ||
      expectedBytes < 1 ||
      expectedBytes > 16 * 1024 * 1024
    )
      throw new RangeError("COG decoded tile size exceeds limit");
  }

  override bindParameters(compression: number, parameters: DecoderParameters): DecoderWorker {
    const expectedBytes = this.expectedBytes;
    const signal = this.signal;
    if (![1, 8, 32946].includes(compression))
      throw new RangeError("COG compression has no bounded decoder");
    return new (class extends BaseDecoder {
      override decodeBlock(buffer: ArrayBufferLike): ArrayBuffer {
        signal?.throwIfAborted();
        if (compression === 1) {
          if (buffer.byteLength !== expectedBytes)
            throw new RangeError("COG raw tile length differs from declared dimensions");
          return new Uint8Array(buffer).slice().buffer;
        }
        const output = new Uint8Array(expectedBytes);
        let written = 0;
        let complete = false;
        const inflater = new Inflate({ chunkSize: Math.min(16_384, expectedBytes + 1) });
        inflater.onEnd = (status: number) => {
          if (status !== 0) throw new Error(`Invalid COG Deflate stream: ${status}`);
          complete = true;
        };
        inflater.onData = (chunk: Uint8Array) => {
          signal?.throwIfAborted();
          if (written + chunk.length > output.length)
            throw new RangeError("COG Deflate output exceeds declared tile size");
          output.set(chunk, written);
          written += chunk.length;
        };
        // Avoid pako's default chunk accumulation; only the fixed output above is retained.
        const input = new Uint8Array(buffer);
        for (let offset = 0; offset < input.length; offset += 16_384) {
          signal?.throwIfAborted();
          inflater.push(input.subarray(offset, offset + 16_384), offset + 16_384 >= input.length);
          if (inflater.err) throw new Error(`Invalid COG Deflate stream: ${inflater.msg}`);
        }
        if (!complete || written !== expectedBytes)
          throw new RangeError("COG Deflate tile is truncated or has an invalid length");
        return output.buffer;
      }
    })(parameters);
  }
}
