# Dreaming system

Part of the memory system: its dreams are kept in `.dreaming/dreams/`, its code is `memsys/dream.py`. Memory keeps what happened; dreaming makes something new out of it, for fun. It never changes memory. It is built the same way as memory, much simpler: a program draws what goes in and checks what comes out, and a session writes.

## Principles

- **A dream is only a dream.** Its file holds the dream and nothing else: no IDs, no sources, no 「…」 quotes. It reads like a dream.
- **What it was made from is kept beside it,** in a sources file the program writes. The dream never has to explain itself.
- **A dream is not memory, and doesn't change it.** It doesn't enter the levels, nothing in it counts as the user's words, and being drawn into a dream is not a use of a block. (In humans too, it's sleep that changes memory, not the dream; see `research/dreams-and-memory.md`.)
- **Recalling a dream is an event, not the dream.** If a session that recalled one is summarized, what memory may keep is that the dream came up, as an event with the agent named, never what the dream said as if it happened.
- **Dreams fade fast,** faster than memories, and a recalled dream holds a little longer.
- **Dreaming costs tokens, so it has a switch.** Off, only memory is used.

## Having a dream

The user says "have a good dream", usually in the day's session after the day is wrapped up.

1. The program draws the sample (below): the day's blocks, sometimes one from a week ago, and a few remote ones.
2. The session reads them and writes the dream to the file the program names.
3. The program checks it and files it: `dreams/<date>.md`, and `dreams/<date>.sources.md` beside it. A second dream the same day is `<date>-2`.

The session is told: write it as a dream, in the present tense, in images. Things join that never met; people change into one another; the day's matters come back strange. Don't explain, don't conclude, don't quote.

The check refuses a dream that holds 「…」, a block ID, a Source line, or runs past its size (about 600 tokens).

## The sample

What goes into a dream follows what dream studies find (see `research/dreams-and-memory.md`): dreams are made of fragments, rarely of whole episodes (about 1–2% of dreams replay one); a dream draws on about two sources on average; most of it is from the last day or two; some is remote; and personally significant events sometimes come back about a week later.

The sample has three parts, each drawn by the program:

1. **The day:** the summary blocks of the day and the day before, since the last dream. Always in. (Day residue: yesterday is the most common source of a dream.)
2. **The lag:** with chance 1/3, one block from 5 to 7 days ago, the one with the highest surprisal ŝ: personally significant, not routine. (The dream-lag effect, which is real but fragile, so it comes only sometimes.)
3. **The remote:** 3 blocks from levels 2 to 6, by pull and width (below). Level 1 is what's alive now, and the day already brings the present; level 7 is the archive and stays out of dreams. Sealed blocks are never drawn.

**Pull.** Each remote candidate first gets a pull

q(b) = (1 − R)^α · ŝ

- **R**, the chance of need (formula 1): 1 − R is how far the block has faded, so a dream reaches for what is slipping away. α sets how much.
- **ŝ, surprisal:** the mean weight of the block's user words (formula 5), as a rank from 1/N to 1 (never 0, so every block keeps some chance), so vivid, rare things come up more than routine ones.

**Width.** The chance of each block being drawn is the pull, sharpened or flattened:

π(b) ∝ q(b)^(1/τ)

and τ is set so the draw has the width the dream asks for. Width is the entropy of the draw (Width, chapter 3):

W = Σ π(b) · log₂(1/π(b))

the average surprisal of what could come up. A narrow dream (low W) is nearly fixed: the strongest pulls almost always win, like a past already lived. A wide dream (high W) keeps many possibilities open, like a future. The dream's width is set as a share ω of the widest a draw from N blocks can be: W = ω · log₂ N. The program finds τ by halving (W grows with τ), so ω = 0 always takes the strongest pulls and ω = 1 draws evenly.

Blocks are drawn without replacement (Gumbel top-k), with a seed kept in the sources file, so a dream's sample can be drawn again exactly.

**How the session uses it.** It takes fragments, an image, a person, a place, a feeling, never a block retold whole, and joins about two at a time. The dream moves the way a night does: it starts among the day's fragments and drifts toward the remote ones (recent sources are commoner early in the night, remote ones later).

Starting values: α = 1, ω = 0.6, 3 remote blocks, lag chance 1/3. Guesses, to be tuned by reading dreams.

## The sources file

Written by the program, never by the session: the date, the seed, ω and the W reached, the day's blocks, the lag block if any, and for each remote block its ID, level, R, ŝ, q and π. Only the user and the tools read it; a session recalling a dream gets the dream alone.

## Dreams later

When dreaming is on, a later session may come up with a dream.

**Fading.** A dream's chance of still being in mind t days after it was had or last recalled is

R_d = (1 + t / (9·S_d))⁻¹

the same curve as memory, with a short stability: S_d starts at half a day (`S0`, 0.5; it was 2 until 0.6.14, and dreams lasted too long). Each recall raises it the way formula 2 raises a block's. Below `forget_below` (0.1) a dream is forgotten: R_d counts as 0, so it no longer comes up by itself, about six weeks after it was had if it never came up again. It can still be searched for or opened in Dreaming, and deleting it is still hers.

**Coming up at random.** At session start, the hook draws once: with chance p, one dream comes into the session's context, with a note that it is a dream and may be mentioned only where it fits. Which dream: drawn in proportion to R_d. The chance is set by the budget:

p = min(p_max, R_d,max · B / L)

where L is the dream's size in tokens, B the tokens a session may spend on dreams on average, and R_d,max the freshest dream's R_d. So the expected cost per session stays at or under B, and as dreams fade they come up less. p_max = 0.3 keeps it a surprise, not a habit. Starting value B = 60.

The two searches answer different questions. Use `mem dream search` to find an image or scene remembered from a dream. Use `mem reach` when a cue points to a waking memory block. Reach considers live blocks on levels 2 through 6 and leaves dream text and the dream log outside its search.

**Asked for.** A session can search dreams (`mem dream search`) when the user asks about one, or when something in the work calls one up. That is a recall.

**Recalling one.** A dream that comes up, or is searched, is noted in the dream log (`mem dream recall`), which raises its S_d. That is all it does: its sources get nothing. In the session's record it is like anything else said, so a summary may keep "Claude recalled a dream about the guzheng" as an event.

**The switch.** `memtool dream on|off`, and `memtool dream budget <B>`. Off, or B = 0, no dream comes up and none is drawn at session start; dreams on disk stay. Having a dream when asked still works when it's off.

## Storage

- `dreams/<date>.md`: the dream.
- `dreams/<date>.sources.md`: what it was made from.
- `dreams/log.jsonl`: append-only: each draw, each dream filed, each time one came up or was recalled. R_d is computed from it. Not hash-chained; dreams are not the truth of anything.
- Deleting one: the user can delete a dream, in the app (Dreams, click it, then Delete in its window) or with `memtool dream delete <key>`. Its dream, sources and any sample are removed for good, and the dream log notes the delete, so it never comes up or is found again. Its key is not used again.
