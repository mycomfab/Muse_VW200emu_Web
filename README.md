# VW-200 Pseudo Emulator (Web)

A "pseudo" (もどき) emulator for the IBM ChipCard VW-200 (1990s PDA)
that runs in the browser. It loads user programs in `.psa` format
(Motorola S-record) from your own files and runs them on a
from-scratch S1C88 CPU core with a high-level reimplementation of
the VW-200 system API. It is not a complete emulator: some system
APIs are stubbed, the font is a substitute, and sound is an
approximation.

No IBM ROM/BIOS code and no program images are included.

日本語の説明は [README_VW200EMU_WEB.md](README_VW200EMU_WEB.md) を参照してください。

## Features

- Open a `.psa` file (file picker or drag & drop) and run it
- Per-program SRAM persistence in `localStorage`, restored on launch
  and written back periodically and on exit
- Keypad following the original layout: 10-key block on the left,
  4-direction cross with centre OK on the right; keyboard input too
- Square-wave sound approximation, SOUND on/off key
- EXIT key returns to the file selector

## Usage

Open `index.html` in a browser, or serve this folder with any static
host (e.g. GitHub Pages). Then choose a `.psa` file you have the
right to use.

## Verified programs

- ChipRouge alpha5 (`VWROUGE.PSA`)
https://www.asahi-net.or.jp/~qx5k-iskw/chipcard/index.html
- EAT MAN Ver 2.20 (`VWEAT220.PSA`)
https://www.asahi-net.or.jp/~qx5k-iskw/chipcard/index.html

Program files are not distributed with this project; use your own
copies. Only run programs you have the right to use.

## Limitations

- Substitute font ROM generated from Noto Sans CJK; glyph shapes
  differ slightly from real hardware (see NOTICE)
- Sound is an approximation from register writes
- Not verified on a real VW-200; some system APIs are stubbed
- Timing is calibrated to feel like the hardware (effective ~1 MHz),
  not cycle-exact

## License

MIT (see LICENSE). The bundled substitute font data is derived from
Noto Sans CJK under the SIL Open Font License 1.1 (see NOTICE).

"IBM", "ChipCard" and "VW-200" are trademarks of their respective
owners; this project is not affiliated with or endorsed by IBM.

The screen design is an original interpretation and does not copy
any product's trade dress, logos, or artwork.
