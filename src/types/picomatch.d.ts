// Minimal types for the part of picomatch this project uses, instead of
// adding @types/picomatch.
declare module "picomatch/posix" {
  interface PicomatchOptions {
    dot?: boolean;
    nocase?: boolean;
  }
  type Matcher = (input: string) => boolean;
  function picomatch(glob: string | string[], options?: PicomatchOptions): Matcher;
  export = picomatch;
}
