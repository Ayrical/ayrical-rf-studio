export interface ZipEntry {
  readonly path: string;
  readonly compressedBytes: number;
  readonly uncompressedBytes: number;
  readonly unixMode: number;
  readonly encrypted: boolean;
}

export function safeArchivePath(path: string): boolean {
  const pathWithoutDirectoryMarker = path.endsWith("/") ? path.slice(0, -1) : path;
  return (
    path.length > 0 &&
    path.length <= 512 &&
    !path.includes("\\") &&
    !path.includes("\0") &&
    !path.startsWith("/") &&
    !/^[A-Z]:/iu.test(path) &&
    pathWithoutDirectoryMarker.length > 0 &&
    pathWithoutDirectoryMarker
      .split("/")
      .every((segment) => segment && segment !== "." && segment !== "..")
  );
}

export function normalizedArchivePath(path: string): string {
  const normalized = path.normalize("NFC").toLocaleLowerCase("en-US");
  return normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

export interface CentralDirectoryLocation {
  readonly offset: number;
  readonly count: number;
}

export function locateCentralDirectory(
  view: DataView,
  byteLength: number,
  label = "KMZ",
): CentralDirectoryLocation {
  const minEocd = 22;
  if (byteLength < minEocd)
    throw new Error(`${label} is too small to contain a ZIP central directory`);
  const earliest = Math.max(0, byteLength - minEocd - 0xffff);
  for (let offset = byteLength - minEocd; offset >= earliest; offset -= 1) {
    if (view.getUint32(offset, true) !== 0x06054b50) continue;
    const commentLength = view.getUint16(offset + 20, true);
    if (offset + minEocd + commentLength !== byteLength) continue;
    const diskNumber = view.getUint16(offset + 4, true);
    const directoryDisk = view.getUint16(offset + 6, true);
    const diskEntries = view.getUint16(offset + 8, true);
    const totalEntries = view.getUint16(offset + 10, true);
    if (diskNumber !== 0 || directoryDisk !== 0 || diskEntries !== totalEntries)
      throw new Error(`${label} spans multiple archives, which is not accepted`);
    const directorySize = view.getUint32(offset + 12, true);
    const directoryOffset = view.getUint32(offset + 16, true);
    if (directoryOffset === 0xffffffff || directorySize === 0xffffffff || totalEntries === 0xffff)
      throw new Error(`${label} uses ZIP64 extensions, which are not accepted`);
    if (directoryOffset + directorySize > offset)
      throw new Error(`${label} central directory extends past its declared bounds`);
    return { offset: directoryOffset, count: totalEntries };
  }
  throw new Error(`${label} contains no readable ZIP central directory`);
}

export function centralDirectory(bytes: Uint8Array, label = "KMZ"): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const location = locateCentralDirectory(view, bytes.byteLength, label);
  const entries: ZipEntry[] = [];
  let offset = location.offset;
  for (let index = 0; index < location.count; index += 1) {
    if (offset + 46 > bytes.byteLength) throw new Error(`${label} central directory is truncated`);
    if (view.getUint32(offset, true) !== 0x02014b50)
      throw new Error(`${label} central directory record is malformed`);
    const flags = view.getUint16(offset + 8, true);
    const compressedBytes = view.getUint32(offset + 20, true);
    const uncompressedBytes = view.getUint32(offset + 24, true);
    if (compressedBytes === 0xffffffff || uncompressedBytes === 0xffffffff)
      throw new Error(`${label} uses ZIP64 extensions, which are not accepted`);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const externalAttributes = view.getUint32(offset + 38, true);
    const startingDisk = view.getUint16(offset + 34, true);
    if (startingDisk !== 0)
      throw new Error(`${label} spans multiple archives, which is not accepted`);
    const end = offset + 46 + nameLength + extraLength + commentLength;
    if (end > bytes.byteLength) throw new Error(`${label} central directory is truncated`);
    const path = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    entries.push({
      path,
      compressedBytes,
      uncompressedBytes,
      unixMode: externalAttributes >>> 16,
      encrypted: (flags & 1) !== 0,
    });
    offset = end;
  }
  if (entries.length === 0) throw new Error(`${label} contains no readable ZIP central directory`);
  return entries;
}
