# Third-party components

Kanade's own code is under the GPLv3 with additional terms (see `LICENSE` and `ADDITIONAL-TERMS.md`). The installer also ships:

| Component | Where | License |
| --- | --- | --- |
| [sfizz](https://sfz.tools/sfizz/) 1.2.3, the sampler | `sfizz.dll`, source in `third_party/sfizz` | BSD 2-Clause; the libraries inside it keep their own |
| Accurate-Salamander Grand Piano, by the Accurate-Salamander Project (Chisato Yamauchi), from Salamander Grand Piano by Alexander Holm | `instruments/accurate-salamander` | CC BY 3.0 |
| Salamander Grand Piano V3, by Alexander Holm, SFZ mapping by kinwie | `instruments/salamander` | CC BY 3.0 |
| Cormorant Garamond, Manrope and JetBrains Mono | built into the app and the setup | SIL OFL 1.1 |
| Rust and JavaScript libraries | built into the app and the setup | Each one's own |
| Prelude in C major, BWV 846, by J. S. Bach | `songs` | Public domain |

Every licence text is in `licenses/libraries.txt` (`licences/libraries.txt` where Kanade is installed). Run
`python tools/notices.py` after changing dependencies.
