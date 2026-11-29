# Third-party notices

## TikZ Editor

Typr embeds the visual [TikZ Editor](https://github.com/DominikPeters/tikz-editor)
through the [TeXlyre embed mirror](https://github.com/TeXlyre/tikz-editor-embed-mirror).
Both projects are distributed under the MIT License. The exact license texts are
installed beside the generated browser assets by `npm run tikz-editor:assets`.

- TikZ Editor v0.5.2, copyright (c) 2026 Dominik Peters
- TeXlyre embed mirror v0.5.2, copyright (c) 2026 TeXlyre contributors

## Tylax

Typr uses the browser build of [Tylax](https://github.com/scipenai/tylax) for
experimental TikZ-to-CeTZ conversion. Tylax is distributed under the Apache
License 2.0. The exact license text and checksum-pinned browser assets are
kept in [vendor/tylax](vendor/tylax) and installed by `npm run tylax:assets`. The
vendored files match the original hashes from the upstream browser distribution.

- Tylax v0.3.7, copyright its contributors

## Texyon

Typr bundles [Texyon 0.2.1](https://github.com/texyon-org/texyon/tree/48055be65a259b99d4ca9e33aa2afc220984a4ab)
for experimental browser-based XeLaTeX. The TypeScript host is MIT licensed.
The WASM build links MuPDF and dvipdfmx and is distributed under
AGPL-3.0-or-later. The TeX Live pack's files retain their own licenses. The
[license and corresponding source index](public/licenses/texyon/README.md)
ships at `licenses/texyon/README.md` with the upstream notices and licenses.
