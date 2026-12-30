# Where melodies.npz comes from

- Melodies transcribed by the contributors to Hooktheory's TheoryTab: https://www.hooktheory.com
- Collected and time-aligned in the Hooktheory dataset of Sheet Sage by Chris Donahue, John Thickstun and Percy Liang
  ("Melody transcription via generative pre-training", ISMIR 2022): https://github.com/chrisdonahue/sheetsage
- Licence: Creative Commons Attribution-NonCommercial-ShareAlike 3.0, https://creativecommons.org/licenses/by-nc-sa/3.0/

Changes: only the melodies, artist names and song names were kept, and each melody was reduced to one pitch every eighth of a
second by `app/build_melodies.py`. `melodies.npz` is shared under the same licence, so it can't be used commercially.
