// Minimal reader for the uncompressed tarballs that codeload.github.com
// serves: ustar headers, a pax global header carrying the commit id, and
// optionally pax ("x") or GNU ("L") long names.

export interface TarEntry {
  path: string;
  type: "file" | "directory" | "global";
  /** File contents, or the raw pax records for a global header. */
  data: Uint8Array;
}

export class TarError extends Error {
  constructor(message: string, readonly offset: number) {
    super(`${message} at byte ${String(offset)}`);
    this.name = "TarError";
  }
}

const BLOCK = 512;
const decoder = new TextDecoder();

export function* readTar(tar: Uint8Array): Generator<TarEntry> {
  let offset = 0;
  let nextPath: string | undefined;

  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every((b) => b === 0)) return;

    if (checksum(header) !== octal(header, 148, 8)) throw new TarError("bad header checksum", offset);
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] ?? 0);
    const dataStart = offset + BLOCK;
    if (dataStart + size > tar.length) throw new TarError("entry runs past the end of the archive", offset);
    const data = tar.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    if (type === "x") {
      nextPath = paxRecords(data).get("path") ?? nextPath;
      continue;
    }
    if (type === "L") {
      nextPath = text(data, 0, data.length);
      continue;
    }
    if (type === "g") {
      yield { path: "", type: "global", data };
      continue;
    }

    const name = text(header, 0, 100);
    const prefix = isUstar(header) ? text(header, 345, 155) : "";
    const path = nextPath ?? (prefix ? `${prefix}/${name}` : name);
    nextPath = undefined;

    if (type === "0" || type === "\0") yield { path, type: "file", data };
    else if (type === "5") yield { path, type: "directory", data };
    // Links, devices and other types are skipped: codeload doesn't produce them.
  }
}

/** Parses pax records: "<length> <key>=<value>\n", repeated. */
export function paxRecords(data: Uint8Array): Map<string, string> {
  const records = new Map<string, string>();
  for (const line of decoder.decode(data).split("\n")) {
    const m = /^\d+ ([^=]+)=(.*)$/s.exec(line);
    if (m?.[1] !== undefined && m[2] !== undefined) records.set(m[1], m[2]);
  }
  return records;
}

function text(bytes: Uint8Array, start: number, length: number): string {
  const field = bytes.subarray(start, start + length);
  const end = field.indexOf(0);
  return decoder.decode(end === -1 ? field : field.subarray(0, end));
}

function octal(bytes: Uint8Array, start: number, length: number): number {
  const value = text(bytes, start, length).trim();
  return value === "" ? 0 : parseInt(value, 8);
}

function isUstar(header: Uint8Array): boolean {
  return text(header, 257, 6).startsWith("ustar");
}

/** Sum of all header bytes, with the checksum field counted as spaces. */
function checksum(header: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : (header[i] ?? 0);
  return sum;
}
