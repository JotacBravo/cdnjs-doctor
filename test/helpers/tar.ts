// Builds tar archives shaped like the ones codeload.github.com serves, so
// tests don't need binary fixtures.

export interface TarInput {
  path: string;
  type?: "file" | "directory" | "global" | "pax" | "gnu-longname";
  content?: string | Uint8Array;
  /** Put the first part of `path` in the ustar prefix field. */
  prefix?: string;
}

const encoder = new TextEncoder();
const BLOCK = 512;

const TYPE_FLAGS = { file: "0", directory: "5", global: "g", pax: "x", "gnu-longname": "L" } as const;

export function paxBody(records: Record<string, string>): string {
  return Object.entries(records)
    .map(([key, value]) => {
      const rest = ` ${key}=${value}\n`;
      let length = rest.length + 1;
      while (String(length).length + rest.length !== length) length++;
      return `${String(length)}${rest}`;
    })
    .join("");
}

export function buildTar(entries: TarInput[]): Uint8Array {
  const blocks: Uint8Array[] = [];
  for (const entry of entries) {
    const data = typeof entry.content === "string" ? encoder.encode(entry.content) : (entry.content ?? new Uint8Array());
    const header = new Uint8Array(BLOCK);
    write(header, 0, entry.path, 100);
    write(header, 100, "0000644\0", 8);
    write(header, 124, data.length.toString(8).padStart(11, "0") + "\0", 12);
    write(header, 136, "00000000000\0", 12);
    write(header, 156, TYPE_FLAGS[entry.type ?? "file"], 1);
    write(header, 257, "ustar\0", 6);
    write(header, 263, "00", 2);
    if (entry.prefix !== undefined) write(header, 345, entry.prefix, 155);
    header.fill(32, 148, 156);
    const sum = header.reduce((a, b) => a + b, 0);
    write(header, 148, sum.toString(8).padStart(6, "0") + "\0 ", 8);

    blocks.push(header);
    const padded = new Uint8Array(Math.ceil(data.length / BLOCK) * BLOCK);
    padded.set(data);
    blocks.push(padded);
  }
  blocks.push(new Uint8Array(BLOCK * 2));

  const out = new Uint8Array(blocks.reduce((n, b) => n + b.length, 0));
  let offset = 0;
  for (const b of blocks) {
    out.set(b, offset);
    offset += b.length;
  }
  return out;
}

export async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function write(target: Uint8Array, offset: number, value: string, length: number): void {
  target.set(encoder.encode(value).subarray(0, length), offset);
}
