# cdnjs-doctor

Finds cdnjs libraries that stopped auto-updating and tries to explain why.

cdnjs updates about 4,600 libraries automatically, using the configs in
[cdnjs/packages](https://github.com/cdnjs/packages). When a library stops
updating, it usually goes unnoticed until someone opens an "Update Request"
issue. cdnjs-doctor is a Cloudflare Worker that checks once a day which
libraries are behind their npm or git upstream, and classifies the likely cause
(stuck on a prerelease, non-semver versions, a mis-tagged version, etc.) along
with the evidence for it.

It only reports. It never opens issues or PRs on cdnjs.

## Status

Work in progress. So far: the Worker skeleton, tests and CI. The design is in
[SPEC.md](SPEC.md) and the reasoning behind choices in
[docs/decisions.md](docs/decisions.md).

## Running locally

Requires Node 22.

```sh
npm install
npm test
npx wrangler dev
```

## License

[MIT](LICENSE)
