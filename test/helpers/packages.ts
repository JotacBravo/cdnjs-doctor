import fixture from "../fixtures/packages/configs.json";
import { buildTar, paxBody, type TarInput } from "./tar";

export const FIXTURE_COMMIT = fixture.commit;

/** Real configs from test/fixtures/packages/configs.json, laid out as codeload serves them. */
export function realPackagesTar(extra: TarInput[] = []): Uint8Array {
  return buildTar([
    { path: "pax_global_header", type: "global", content: paxBody({ comment: fixture.commit }) },
    { path: "packages-master/", type: "directory" },
    { path: "packages-master/README.md", content: "# cdnjs packages" },
    { path: "packages-master/.github/workflows/main.yml", content: "on: push" },
    ...Object.entries(fixture.files).map(([path, json]) => ({
      path: `packages-master/${path}`,
      content: JSON.stringify(json, null, 2),
    })),
    ...extra,
  ]);
}
