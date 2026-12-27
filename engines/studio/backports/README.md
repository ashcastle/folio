# Studio source patches

`scripts/rebuild-studio.mjs` applies each diff once to the clean revision in
`engines/studio/sources.json` before applying the Folio frame changes.
Some fixes now ship in the pinned version. The `.patch` files contain only
the remaining changes and their bytes enter the pack input digest. Keep the source
licenses and attribution from the pinned repositories with the adapted code.

## storytold/gridcraft at `75bd528a468f`

- [#5172](https://github.com/storytold/gridcraft/pull/5172) ([`b2b6d4daa924`](https://github.com/storytold/gridcraft/commit/b2b6d4daa9242e24af937a290d1c53e99e1395ac)) Use saved pivot order to break value-sort ties.
- [#3419](https://github.com/storytold/gridcraft/pull/3419) ([`b9ab58cdbdd0`](https://github.com/storytold/gridcraft/commit/b9ab58cdbdd0cf23ce3384e2c0956cade61d8382)) Clip overflowing text at the first occupied cell across frozen panes.
- [#2507](https://github.com/storytold/gridcraft/pull/2507) ([`c6496a2c1662`](https://github.com/storytold/gridcraft/commit/c6496a2c166213a7c582bd2884e05cc3deef7f58)) Keep table-to-query relationships and map the surviving fields on save.
- [#3901](https://github.com/storytold/gridcraft/pull/3901) ([`97ee797e859b`](https://github.com/storytold/gridcraft/commit/97ee797e859b969cea4fad548058af9aa6a822e3)) Track the source sheet through tab movement for cut, paste link and insert.
- [#1131](https://github.com/storytold/gridcraft/pull/1131) ([`28460a58f727`](https://github.com/storytold/gridcraft/commit/28460a58f72728f1634b9600d97da3a3f6bdea7f)) Cancel a move after the source picture or cell changes and clip the copy outline.
- [#5862](https://github.com/storytold/gridcraft/pull/5862) ([`878eacbed54d`](https://github.com/storytold/gridcraft/commit/878eacbed54d09a98725367991c7d344ad3e14d8)) Check locked notes before moving anything.

## storytold/pdfcraft at `63e484838dbf`

- [#9564](https://github.com/storytold/pdfcraft/pull/9564) ([`69d5c7df4411`](https://github.com/storytold/pdfcraft/commit/69d5c7df4411a792c1a6fef98eae9c6367158e81)) Keep the right edge of rewritten right-aligned text.
- [#9692](https://github.com/storytold/pdfcraft/pull/9692) ([`b1587e0602b8`](https://github.com/storytold/pdfcraft/commit/b1587e0602b88ad70df991a577918db2161e6ce8)) Keep separate paragraphs out of the active edit.
- [#10751](https://github.com/storytold/pdfcraft/pull/10751) ([`f1add93a60c9`](https://github.com/storytold/pdfcraft/commit/f1add93a60c952ef05de1892c427add1a70ebe32)) Keep text boxes upright on rotated XFDF pages.
- [#9778](https://github.com/storytold/pdfcraft/pull/9778) ([`00f2b993ac8a`](https://github.com/storytold/pdfcraft/commit/00f2b993ac8a415ee0ca29d08e44f45e0f9bd492)) Scroll the measurement controls as a group.
- [#10673](https://github.com/storytold/pdfcraft/pull/10673) ([`0357960db9df`](https://github.com/storytold/pdfcraft/commit/0357960db9df53b0b8dc6e319d733d38544099b5)) Size the saved measurements list to its rows so export remains reachable.

These are selected fixes and regression cases, with local adaptations. The
grid query reader uses the pinned XML API and validates the package paths.
The clipboard checks also cover the Folio keyboard and drag paths. Tests that
exercise only the native crates do not establish coverage in the WebAssembly UI.

## Source references for the editor patches and frame adapters

The changes below include selected upstream changes, regression cases and local
solutions for the same reports. The linked commits identify the PR snapshots
consulted, including unmerged branches. Only the behavior described here is in
scope. For the exact changes see the diffs in this directory and the work in
`../frame/` and `../*.rs`.

### storytold/anicraft at `b7c4984d8405`

- [#624](https://github.com/storytold/anicraft/pull/624) ([`073390743f85`](https://github.com/storytold/anicraft/commit/073390743f853372647525dfaf2a674da5493e4c)) Reuse the bounded input and loop checks for the fill command.
- [#936](https://github.com/storytold/anicraft/pull/936) ([`b0e9a875fde2`](https://github.com/storytold/anicraft/commit/b0e9a875fde2a19dff2a6deb9a53659426c10987)) Connect the engine command for freehand and polygon fills to the same region, merge and undo logic as brush strokes.
- [#965](https://github.com/storytold/anicraft/pull/965) ([`7f566df6d114`](https://github.com/storytold/anicraft/commit/7f566df6d114b06e8cd4e848fb00616bd0ec060e)) Move the branches of a T junction together.
- [#963](https://github.com/storytold/anicraft/pull/963) ([`7eecf366055a`](https://github.com/storytold/anicraft/commit/7eecf366055a5e915d0853b72d96d3f541f7d828)) Preserve fills of snapped faces.
- [#634](https://github.com/storytold/anicraft/pull/634) ([`d03f39974cdb`](https://github.com/storytold/anicraft/commit/d03f39974cdb119d7da514aed84e88038345574d)) Keep radial fills radial when adding a color stop.
- [#663](https://github.com/storytold/anicraft/pull/663) ([`5de7ebd46efd`](https://github.com/storytold/anicraft/commit/5de7ebd46efd17198c67c132ca4a836c64674195)) Import easing for Animate tweens.
- [#860](https://github.com/storytold/anicraft/pull/860) ([`1082627c2aba`](https://github.com/storytold/anicraft/commit/1082627c2abaffe242ada5b3349ab7ddcc19ef41)) Move the current frame on pointer down in the ruler.
- [#871](https://github.com/storytold/anicraft/pull/871) ([`1c238d347645`](https://github.com/storytold/anicraft/commit/1c238d34764574995820d0b3e7140ce7fbde2a94)) End undocking when a window loses focus.
- [#938](https://github.com/storytold/anicraft/pull/938) ([`5acc5e2e5863`](https://github.com/storytold/anicraft/commit/5acc5e2e58639ea79d42511769777830beb709fd)) Apply easing to all selected tweens.

### storytold/cadcraft at `6b727a48f340`

- [#4852](https://github.com/storytold/cadcraft/pull/4852) ([`b8436204ce8b`](https://github.com/storytold/cadcraft/commit/b8436204ce8baa1bb12745df9389f6c985645ffc)) Discard geometry added during a reference edit.
- [#4567](https://github.com/storytold/cadcraft/pull/4567) ([`c2f0f09f0281`](https://github.com/storytold/cadcraft/commit/c2f0f09f028107dd29691030af5648e7d035c792)) Use the copy's own viewport boundary on duplicated layouts.
- [#4366](https://github.com/storytold/cadcraft/pull/4366) ([`2388e6664ed3`](https://github.com/storytold/cadcraft/commit/2388e6664ed30b80aa70414dedc0f44b83447c67)) Refine Korean top-view and scale labels.
- [#1147](https://github.com/storytold/cadcraft/pull/1147) ([`cce2e29f05d5`](https://github.com/storytold/cadcraft/commit/cce2e29f05d5acbbcda889a65de313347ad387e1)) Import Korean CAD labels. Folio provides its own font fallback.
- [#4723](https://github.com/storytold/cadcraft/pull/4723) ([`62bd07388c67`](https://github.com/storytold/cadcraft/commit/62bd07388c670c6a8ff4781c0251b509ecff54e8)) Apply Shift only once to translated smooth scroll events.

### storytold/deckcraft at `d188f9f87582`

- [#1018](https://github.com/storytold/deckcraft/pull/1018) ([`f65e481c9558`](https://github.com/storytold/deckcraft/commit/f65e481c95586f25273227cb51e56bea81df8dbe)) Inherit width and cell text formatting when inserting table columns.
- [#1911](https://github.com/storytold/deckcraft/pull/1911) ([`6b766e8d3754`](https://github.com/storytold/deckcraft/commit/6b766e8d37542f58882b2313ddd4cdfad65ada75)) Retain empty-shape formatting for incoming text.
- [#1524](https://github.com/storytold/deckcraft/pull/1524) ([`40f0c4458866`](https://github.com/storytold/deckcraft/commit/40f0c445886639b510f0c90ce18d3c42770fd542)) Reserve chart space for wrapped titles.
- [#2195](https://github.com/storytold/deckcraft/pull/2195) ([`20012e35ca4e`](https://github.com/storytold/deckcraft/commit/20012e35ca4e336eeaace7aa9402229bfd4abaac)) Undo the correction without removing the typed word.
- [#2411](https://github.com/storytold/deckcraft/pull/2411) ([`e00af8eea235`](https://github.com/storytold/deckcraft/commit/e00af8eea235eb2dfa69c1bddc0f409f48c74386)) Restore rotation for singly flipped legacy PPT shapes.
- [#2406](https://github.com/storytold/deckcraft/pull/2406) ([`e1ce3b95ebe7`](https://github.com/storytold/deckcraft/commit/e1ce3b95ebe714c5aa1d783e685fabf6029a0332)) Handle text outline encodings and byte-order marks.
- [#2404](https://github.com/storytold/deckcraft/pull/2404) ([`ca1cc70a30d6`](https://github.com/storytold/deckcraft/commit/ca1cc70a30d6cfd1f72e855181121eb8bcae9855)) Respect the declared code page of RTF outlines.
- [#1936](https://github.com/storytold/deckcraft/pull/1936) ([`77d0ad61c222`](https://github.com/storytold/deckcraft/commit/77d0ad61c222b9b3f94081a8c427dff97b6684df)) Map symbol fonts in inherited bullets.
- [#3144](https://github.com/storytold/deckcraft/pull/3144) ([`6c6e19035b8a`](https://github.com/storytold/deckcraft/commit/6c6e19035b8abe15b309875d08b6695f1f2d43c1)) Allow wrapping between Korean syllables.
- [#3088](https://github.com/storytold/deckcraft/pull/3088) ([`3e7e02525396`](https://github.com/storytold/deckcraft/commit/3e7e02525396749dfd5205f8904c8e0e57921555)) Revert the working transform when Escape cancels a drag.
- [#3075](https://github.com/storytold/deckcraft/pull/3075) ([`6fe0b4e5322d`](https://github.com/storytold/deckcraft/commit/6fe0b4e5322dbf5da8f4d4f6c9a81c1ff6342c81)) Mark slide and shape copies that have no plain text.
- [#2368](https://github.com/storytold/deckcraft/pull/2368) ([`237718c81aea`](https://github.com/storytold/deckcraft/commit/237718c81aeae6f5894976e18393bb8c5ceee8ac)) Preserve an empty imported default text style.

### storytold/designcraft at `ccbf05b31021`

- [#2546](https://github.com/storytold/designcraft/pull/2546) ([`40e7b86ce957`](https://github.com/storytold/designcraft/commit/40e7b86ce957a95a69d28a1c8a390d7efa29ec0a)) Connect text threads to the correct frame handles.
- [#3374](https://github.com/storytold/designcraft/pull/3374) ([`c82cf3684d3d`](https://github.com/storytold/designcraft/commit/c82cf3684d3d39de3cbb29bff85919a911dfdfd3)) Justify CJK text starting on the first line.
- [#3001](https://github.com/storytold/designcraft/pull/3001) ([`f62707461be5`](https://github.com/storytold/designcraft/commit/f62707461be5b06edcee347df983a75de3882acf)) Use ink bounds to size CJK initials.
- [#3363](https://github.com/storytold/designcraft/pull/3363) ([`ec1c733df74a`](https://github.com/storytold/designcraft/commit/ec1c733df74a977ef7c8b5f2625ad142cd7a2d5a)) Parse full-width measurements and CJK units.

### storytold/effectcraft at `dfa38e9280a9`

- [#5494](https://github.com/storytold/effectcraft/pull/5494) ([`920fd3bca3a1`](https://github.com/storytold/effectcraft/commit/920fd3bca3a1d5bbdb0519ae8fef96cfa812a065)) Distinguish temporarily hidden feather points from removed ones when opening a closed path. Folio adds a Korean message.
- [#1982](https://github.com/storytold/effectcraft/pull/1982) ([`0bc64c83772c`](https://github.com/storytold/effectcraft/commit/0bc64c83772c07a9fe15b4964f2bcc22dec2f1a0)) Clamp the point count of a star shape.
- [#5215](https://github.com/storytold/effectcraft/pull/5215) ([`e42e8f48b853`](https://github.com/storytold/effectcraft/commit/e42e8f48b8534f1ae71730fa33b7e5562992ee96)) Stay within the sequence on large frame steps.
- [#3151](https://github.com/storytold/effectcraft/pull/3151) ([`0790b7d8efed`](https://github.com/storytold/effectcraft/commit/0790b7d8efed7dd68f7d7c5fad78e7803dbed4f2)) Handle an incomplete RGBA pixel.

### storytold/figcraft at `ee4ddeba452d`

- [#3937](https://github.com/storytold/figcraft/pull/3937) ([`f7a57387298c`](https://github.com/storytold/figcraft/commit/f7a57387298c73080ae0cbb5a0ceda917d46aad9)) Adapt only REST text-run formatting, including Unicode spans.

### storytold/filmcraft at `5a1dcee991cd`

- [#7103](https://github.com/storytold/filmcraft/pull/7103) ([`0083e52d742e`](https://github.com/storytold/filmcraft/commit/0083e52d742e2c6abc52254d4ad6723bee972c36)) Limit work for a long blank nested sequence when zooming in.
- [#4714](https://github.com/storytold/filmcraft/pull/4714) ([`39991f1cf34c`](https://github.com/storytold/filmcraft/commit/39991f1cf34c6cebdc8bdbfde055bb316ecad17f)) Keep linked video and sound rates consistent across a split.
- [#6845](https://github.com/storytold/filmcraft/pull/6845) ([`3c7b1a5207a8`](https://github.com/storytold/filmcraft/commit/3c7b1a5207a8bb9040ae05955b73feab3964b2bf)) Allow in and out points to meet, clearing a conflicting endpoint on crossing.

### storytold/gridcraft at `75bd528a468f`

- [#3019](https://github.com/storytold/gridcraft/pull/3019) ([`e41aeda1e9f6`](https://github.com/storytold/gridcraft/commit/e41aeda1e9f6d3a4730e38e7613b1fc3e77b0c4d)) Use a Korean CID font for Hangul in the native PDF writer.
- [#5757](https://github.com/storytold/gridcraft/pull/5757) ([`eacb64811f77`](https://github.com/storytold/gridcraft/commit/eacb64811f771d7cdfe74e72b2b7f04c05a851d7)) Check source array formulas before a cut.
- [#5853](https://github.com/storytold/gridcraft/pull/5853) ([`9c610d9577b6`](https://github.com/storytold/gridcraft/commit/9c610d9577b62d5ec273728fcfeb5d13bffc2fe5)) Check destination array formulas before pasting a move.
- [#5933](https://github.com/storytold/gridcraft/pull/5933) ([`54f051cc2093`](https://github.com/storytold/gridcraft/commit/54f051cc20932a39c6b26160d9c631892856eea3)) Invalidate a move when its source workbook closes.
- [#4122](https://github.com/storytold/gridcraft/pull/4122) ([`1a3e915b1665`](https://github.com/storytold/gridcraft/commit/1a3e915b166533ad3be69eee1141d3abdfe904fa)) Retain object and scenario permissions on protected sheets.
- [#4982](https://github.com/storytold/gridcraft/pull/4982) ([`b7308080e1f5`](https://github.com/storytold/gridcraft/commit/b7308080e1f56e4e5f1742307b9004c9b4db349b)) Preserve the two split coordinates of an unfrozen pane.
- [#5356](https://github.com/storytold/gridcraft/pull/5356) ([`64201b5b4cf8`](https://github.com/storytold/gridcraft/commit/64201b5b4cf8ef95f219623b36337bea3c5b8b2f)) Preserve blank fields at the edge of a table.
- [#5942](https://github.com/storytold/gridcraft/pull/5942) ([`1c3dda6d136c`](https://github.com/storytold/gridcraft/commit/1c3dda6d136c081b41e20aa02b031d2b3e2eb8ef)) Keep redo when replace changes nothing.
- [#5624](https://github.com/storytold/gridcraft/pull/5624) ([`9bfc9d0435cf`](https://github.com/storytold/gridcraft/commit/9bfc9d0435cf276713a3cbb89b46b6f0fc3f9984)) Retain chart styles outside the preview palette.
- [#5610](https://github.com/storytold/gridcraft/pull/5610) ([`6b5b2cec49d0`](https://github.com/storytold/gridcraft/commit/6b5b2cec49d0eb4d00e612914f0e01ad9f0b3b9a)) Leave row heights unchanged after vertical alignment edits.
- [#4652](https://github.com/storytold/gridcraft/pull/4652) ([`bbd87d5021dc`](https://github.com/storytold/gridcraft/commit/bbd87d5021dc7a5a262b71277519458dff4e028d)) Keep existing drawing names and allocate new names without collisions.
- [#5608](https://github.com/storytold/gridcraft/pull/5608) ([`e450dedddd98`](https://github.com/storytold/gridcraft/commit/e450dedddd98aee95f5b09d428b1bafa680170c6)) Retain a vector source and its fallback when a spreadsheet is saved.
- [#5594](https://github.com/storytold/gridcraft/pull/5594) ([`41cffbe85ceb`](https://github.com/storytold/gridcraft/commit/41cffbe85ceb9eba100cc0ee3ef0750fd5a3f483)) Reserve table and defined names across worksheets. Folio uses a single pass with Unicode case folding and a per-name suffix cursor.
- [#5913](https://github.com/storytold/gridcraft/pull/5913) ([`5c507ff296b7`](https://github.com/storytold/gridcraft/commit/5c507ff296b7784dd776ea54f162b1a453fc1149)) Distinguish built-in bracket formats from custom codes, including rule and pivot settings.
- [#5936](https://github.com/storytold/gridcraft/pull/5936) ([`9c17d7756b83`](https://github.com/storytold/gridcraft/commit/9c17d7756b83a497498743e3e8b2bd9eab7e12fc)) Keep functions passed by name distinct from user-defined names and preserve their file prefixes.

### storytold/lightcraft at `4598831402be`

- [#5746](https://github.com/storytold/lightcraft/pull/5746) ([`fe0a4bc1c031`](https://github.com/storytold/lightcraft/commit/fe0a4bc1c03157586e5f8043fe7f8b9b4ae4febb)) Read older brush settings when importing catalogs.

### storytold/materialcraft at `0fdb194ed159`

- [#500](https://github.com/storytold/materialcraft/pull/500) ([`7a4f5ba11813`](https://github.com/storytold/materialcraft/commit/7a4f5ba11813068ea5c47252a37933a7e6984314)) Carry export format and mipmap properties through SBS output nodes.

### storytold/pdfcraft at `63e484838dbf`

- [#6101](https://github.com/storytold/pdfcraft/pull/6101) ([`a2f2ea5753aa`](https://github.com/storytold/pdfcraft/commit/a2f2ea5753aa7e9c5cad8205aaf99e667c21de0d)) Adapt the text rewrite path to Folio's shared Noto Sans KR face.

### storytold/photocraft at `f1707fe6d3c0`

- [#24390](https://github.com/storytold/photocraft/pull/24390) Separate trailing white space from the body of a right-to-left run with fallback fonts.
- [#24363](https://github.com/storytold/photocraft/pull/24363) Let the focused text editor own keypad Enter without also firing path shortcuts.
- [#20477](https://github.com/storytold/photocraft/pull/20477) ([`e58ac4d4ed2c`](https://github.com/storytold/photocraft/commit/e58ac4d4ed2c45be5f6ad34d6af55be968df86e7)) Avoid recording an unchanged text layer when switching layers.
- [#6874](https://github.com/storytold/photocraft/pull/6874) ([`733c01f2da49`](https://github.com/storytold/photocraft/commit/733c01f2da49fb43119138fc57775da9cd79f88d)) Remember saved photo history positions across undo, selection and history changes.

### storytold/soundcraft at `9961a48c61cd`

- [#3447](https://github.com/storytold/soundcraft/pull/3447) ([`e0535909131c`](https://github.com/storytold/soundcraft/commit/e0535909131c7bdf46253d5056a64afb19e3b83c)) Require replacement intent before opening over a modified session.

### storytold/texturecraft at `a05b554834ba`

- [#1179](https://github.com/storytold/texturecraft/pull/1179) ([`fa47531310ae`](https://github.com/storytold/texturecraft/commit/fa47531310ae82ec847ec63991d8537d992c52eb)) Group shader changes in history and retain independent display settings.

### storytold/vectorcraft at `a12ab85c05c8`

- [#14086](https://github.com/storytold/vectorcraft/pull/14086) ([`a2d68699001a`](https://github.com/storytold/vectorcraft/commit/a2d68699001a0dbeee999a9233436fc2325d0597)) Preserve outside edits while previewing a color.
- [#14193](https://github.com/storytold/vectorcraft/pull/14193) ([`013dfdf9bd5f`](https://github.com/storytold/vectorcraft/commit/013dfdf9bd5f773b4cae636b164102e1ea8c7aab)) Retain source resolution after recoloring an image.
- [#14417](https://github.com/storytold/vectorcraft/pull/14417) ([`1c80248bd073`](https://github.com/storytold/vectorcraft/commit/1c80248bd0731d6994b21045fc66d63564781a28)) Include Korean preset, print, swatch, PDF and dialog labels.
- [#13089](https://github.com/storytold/vectorcraft/pull/13089) ([`c067f9fa5dbd`](https://github.com/storytold/vectorcraft/commit/c067f9fa5dbd722ea808d419d03a61fd6488f4f8)) Avoid creating another document during text composition.

### storytold/wordcraft at `25b8a8e2b402`

- [#11845](https://github.com/storytold/wordcraft/pull/11845) ([`c6785e348908`](https://github.com/storytold/wordcraft/commit/c6785e3489087f14978eef59e9841fd98fca5b66)) Preserve fonts after opening bookmarks or comment boundaries in a table cell.
- [#11835](https://github.com/storytold/wordcraft/pull/11835) ([`19ae6b7f672a`](https://github.com/storytold/wordcraft/commit/19ae6b7f672aa0a58e5864973da766e52edbee99)) Keep paragraph settings when clearing a partial selection.
- [#11640](https://github.com/storytold/wordcraft/pull/11640) ([`7befae07d347`](https://github.com/storytold/wordcraft/commit/7befae07d3473e16c4c53d60d9d88023fcaa1547)) Account for skipped cells in table column edits.
- [#11638](https://github.com/storytold/wordcraft/pull/11638) ([`7bd9672636af`](https://github.com/storytold/wordcraft/commit/7bd9672636afbe4c342bbb5fb521d07089448051)) End pasted links at paragraph boundaries.
- [#11598](https://github.com/storytold/wordcraft/pull/11598) ([`94d50a1e90f8`](https://github.com/storytold/wordcraft/commit/94d50a1e90f8531b7c061f97e9f4d2d6c1dc96dc)) Run word-boundary correction when IME text is committed.
- [#8306](https://github.com/storytold/wordcraft/pull/8306) ([`f260b5811c15`](https://github.com/storytold/wordcraft/commit/f260b5811c15c9ec37b86e1dd3ef987dc53267f5)) Ignore the middle mouse button in the styles panel.
- [#11873](https://github.com/storytold/wordcraft/pull/11873) ([`ed387388fbcf`](https://github.com/storytold/wordcraft/commit/ed387388fbcf5e08935d7b0573fa8c699ec2a1de)) Copy pictures inside nested groups.
- [#11627](https://github.com/storytold/wordcraft/pull/11627) ([`e03930723252`](https://github.com/storytold/wordcraft/commit/e039307232523d7defec4a969fbea1f6f01844fc)) Restrict run styles to character styles.
- [#11784](https://github.com/storytold/wordcraft/pull/11784) ([`eb2e07a89c14`](https://github.com/storytold/wordcraft/commit/eb2e07a89c1410502471cb107574d366cc41d91e)) Keep pending IME text in a small window.
- [#10680](https://github.com/storytold/wordcraft/pull/10680) ([`4fa9f155eaff`](https://github.com/storytold/wordcraft/commit/4fa9f155eaff8773e8c998cd3d0a44383a44861a)) Track saved state through document history and Folio's blank document setup.
- [#10481](https://github.com/storytold/wordcraft/pull/10481) ([`a3e0070bdf6d`](https://github.com/storytold/wordcraft/commit/a3e0070bdf6d2c0766f04803fd6b890e9598e95b)) Accept text from the WebKit paste event once.
- [#10537](https://github.com/storytold/wordcraft/pull/10537) ([`30f74399e8ce`](https://github.com/storytold/wordcraft/commit/30f74399e8ceb6f0a06a71f3d15ce19268df6e3b)) Reject overlong comments before changing the existing text.
- [#11879](https://github.com/storytold/wordcraft/pull/11879) ([`cce9f6a8aa87`](https://github.com/storytold/wordcraft/commit/cce9f6a8aa871693fc2e13a264e70c6bbc490afd)) Normalize hard line breaks in comments, titles, labels and alternative text before writing XML.
- [#5767](https://github.com/storytold/wordcraft/pull/5767) ([`a05d4ddb52ea`](https://github.com/storytold/wordcraft/commit/a05d4ddb52ea7c10a141289760d0c330c7457f64)) Retain inherited table indents, including an explicit zero.
- [#11662](https://github.com/storytold/wordcraft/pull/11662) ([`1ea1a22c846b`](https://github.com/storytold/wordcraft/commit/1ea1a22c846ba520af76122b80eab74aae21ffd5)) Export list numbering, restarts and custom bullets as text.

### tangency-labs/solidcraft at `b294063f26b7`

- [#31427](https://github.com/tangency-labs/solidcraft/pull/31427) ([`8ad1111c5351`](https://github.com/tangency-labs/solidcraft/commit/8ad1111c53519dfff33a0ae51e544474edc8f00a)) Keep existing rib dimensions on boss edits.
- [#31054](https://github.com/tangency-labs/solidcraft/pull/31054) ([`7932ced1b955`](https://github.com/tangency-labs/solidcraft/commit/7932ced1b95554e5fbd3c2164531f1b7bc441ca1)) Keep the input method active in numeric fields during moves.
- [#25527](https://github.com/tangency-labs/solidcraft/pull/25527) ([`050ab8943ca5`](https://github.com/tangency-labs/solidcraft/commit/050ab8943ca5c2d9d08b5093458de878e4b094ed)) Normalize full-width characters in expressions.


## Folio integration

The grid fill adapter treats explicit destination ranges as anchored at the
first cell. The keyboard's implicit selection still uses its active cell.
PDF image paste is scoped to the active document, page and edit generation.
The slide editor uses a small, renamed subset of Inter for shortcut labels.
See `../dependencies/FolioKeys-OFL.txt` and `scripts/subset-shortcut-font.py`
for the license and reproduction command. Solid icon sources and their
revisions are listed in `../dependencies/solid-icons.json`.
