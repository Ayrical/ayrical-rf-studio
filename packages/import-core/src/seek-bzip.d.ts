declare module "seek-bzip" {
  interface OutputStream {
    writeByte(byte: number): void;
  }

  interface SeekBzip {
    decode(input: Uint8Array, output?: OutputStream): Uint8Array | undefined;
  }

  const seekBzip: SeekBzip;
  export default seekBzip;
}
