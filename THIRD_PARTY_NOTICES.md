# Third-party notices

Folio's own code is licensed under AGPL-3.0-only. This does not replace the licenses or copyrights of third-party components. Preserve all applicable upstream notices when redistributing source or binaries.

- The [Rust desktop](docs/native.md) uses [GPUI](https://www.gpui.rs/) 0.3.0 and its macOS, Windows and Linux platform crates under Apache-2.0. See the [native lockfile](native/Cargo.lock) and the bundled `native-notices` and `folio-solid-notices` inventories.
- Desktop packages include the font notices in `fonts/` for Folio Sans, Noto Sans, Gothic A1, Inter, JetBrains Mono, Source Sans 3 and Source Serif 4.
- `vendor/rhwp/`: pinned upstream MIT code, original notices, local patches and rebuild instructions. `core/` includes a patched prebuilt WASM module; the matching build sources, patch, provenance manifest and rebuild tool are included under `vendor/rhwp/source/` and `scripts/`. Keep these together when distributing the module.
- `public/rhwp/licenses/` and `public/rhwp/fonts/`: HWP runtime, dependency notices and SIL OFL fonts.
- The [HWP WASM runtime notices](vendor/rhwp/RUNTIME-NOTICES.txt) cover 201 registry versions selected from the patched lockfile. They include package checksums and 181 distinct texts. The optional macOS CLI includes these and the Studio notices in `folio --licenses`.
- `public/spreadsheet/licenses/`: spreadsheet runtime licenses.
- `public/pdfjs/licenses/`, `cmaps/`, `standard_fonts/`, `wasm/`, `fonts/`: PDF runtime, CMaps, fonts and image decoder licenses.
- `public/pptx/NOTICE`: PPTX engines and host adapter notices.
- `public/native/`: native document import and printing notices.
- `public/fonts/OFL.md`: Galmuri font license.
- `public/licenses/`: individual runtime notices and Folio's AGPL text.
- `public/third-party/`: generated installed-dependency inventory, license copies and unresolved gaps. Rebuild this inventory for each release target; it is evidence for review, not legal certification.
- `public/third-party/embedded/`: notices extracted from pinned prebundled font/decoder sources, including Apache-2.0 and MIT notices that package metadata alone does not cover.
- `vendor/compliance/mpl/` and `public/compliance/mpl/`: exact, unmodified source archives for five MPL dependencies, their notices and an in-app source reader. Keep the corresponding sources available with each distribution. MPL-covered files retain their original license.
- `docs/distribution-license-review.md` and `public/compliance/distribution-review.json`: dispositions for the 25 distinct packages covered by 19 notice and 7 MPL flags on macOS arm64. Target-specific reviews use the current frontend build and selected native dependency graph. Older installed binaries are outside that scope.
- [Studio](engines/studio/README.md) uses 17 pinned ArtCraft engines. Retain [engine and translation credits](public/studio/NOTICE.txt), [additional notices](engines/studio/dependency-notices.txt), the build scripts and [source references](engines/studio/provenance.json) including the Git dependencies in the lockfiles. The [acadrust DWG source](https://github.com/storytold/acadrust/tree/468b9d8e317755209020d5d3f2f1c8a76210c47f) has its own MPL terms.
- The optional Studio pack includes [Rust runtime notices](public/studio/runtime-notices.txt). The [WASM inventory](engines/studio/runtime-dependencies.json) covers 762 locked registry package versions, 17 embedded records and 379 distinct notice texts. Keep the [36 MPL source archives](engines/studio/dependencies/mpl/), including the selected acadrust library sources, and the [local patches](engines/studio/dependencies/) available with the matching source. See the [additional notice sources](engines/studio/dependencies/additional-notices.json) for texts obtained separately.
- The Android Gradle 9.5.0 wrapper includes the Apache 2.0 license. Compare the pinned wrapper and distribution against the [Gradle checksums](https://gradle.org/release-checksums/).
- [Upstream notice provenance](public/third-party/upstream/provenance.json) records the supplemental license texts for the selected native dependencies.

The objc2 family notices include the recovered historical and current copyright notices. Two shared upstream rights questions remain: completeness of contributor notices and rights in SDK-derived bindings. The original qualifications are preserved; adding these notices does not settle those questions.

Dual-license selections must be allowed by the original expression. For example JSZip may be used under MIT, and DOMPurify under Apache-2.0. An `AND` expression requires all its terms. Copyleft dependencies and missing upstream license texts need explicit release review; a top-level AGPL file does not resolve them.

Microsoft, Apple and Hancom product names identify compatibility targets only. They are not covered by Folio's code license or granted as trademarks.

본 제품은 한컴의 HWP 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.

## GPUI toolbar artwork

The native toolbar includes SolidCraft icons and outlines from the regular Phosphor Icons font shipped with TextureCraft. Both use the MIT License.

MIT License

Copyright (c) 2026 SolidCraft contributors

Copyright (c) 2023 Phosphor Icons

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
