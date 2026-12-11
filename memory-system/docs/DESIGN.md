# Memory system design

A long-term memory for one person, kept by AI agents across all their sessions. This is the design alone; how to build it is separate.

## Principles

- **The user's words are never changed.** Every quote is found word for word in a line the block cites, and a quote of an agent names the agent.
- **Every memory cites its source:** the record entries it comes from.
- **Judgment where memory is used often, rule where it isn't.** A memory session judges the upper levels. A program fades the lower ones.
- **The program guards honesty where it can be checked.** It refuses any quote, citation or link that doesn't hold, and logs every change. Whether a paraphrase is fair, or a fact follows from its line, is left to the memory session's judgment.
- **Nothing is deleted.** Forgetting is moving down, and the last level keeps what is forgotten. (Dreams and milestones are not memory: the user can delete them.) Only the user can seal a block, which hides it from every agent and search but keeps it in the log. Only the user can roll the memory back to the end of a day; the changes it undoes stay in the log, and the rollback can be taken back.
- **Memory only moves down.** New blocks enter on levels 1 to 3, and from there a block only sinks. A recalled memory comes in again as the same memory, with the same ID and history, and its old copy goes to the archive.
- **An agent's view of the user is kept only as an event,** with the agent named, never as a fact.
- **The memory is private,** except what the user marks public, which other people may see.

## Parts

- **Session records:** every session's conversation, written by a parser from the agent's transcript. The user's lines and the agent's replies are kept word for word, with one line per tool call. They are never edited by hand.
- **Session summaries:** written when the user says "/summarize": in a session, its own summary; in a session opened for it, the day's sessions', from each session's record, plus copies of the memories each session recalled. A later summary of the same session goes on from where the last one stopped. A summary is the store of written memory: its blocks are already in the form memory uses. The user decides when to summarize; the summarizing session decides what in each record is worth keeping, and may skip a session that holds nothing. What isn't summarized never enters memory, though it stays in the record.
- **The day's session:** a session the user opens to summarize the day's sessions, or to wrap up: import the summaries by running the update as the memory session. The two steps can be separate sessions with different models. No other session summarizes a day's session, and it is on no list. The user sometimes corrects memory there, so it may summarize itself (`mem summary … --self`), keeping only what the user said or decided in it, never the summarizing and wrapping up or what came from other records; an update takes that summary in like any other. Its recalls are never kept. Without its own summary, it stays out of memory.
- **A day** runs until 5:00 AM: the hours after midnight belong to the day before (`textutil.DAY_START_HOUR`). Every date the system gives, to sessions, blocks, updates and dreams, follows it.
- **Memory:** seven levels of blocks, from the one every session reads first down to the archive.
- **The user's tool:** a program the user runs on their own to search every level, read the log, correct blocks, seal them and roll the memory back. Agents don't use it.
- **Fixes:** a session that finds something wrong in a block already in memory never changes it; it suggests a fix (a correction, taking a block out to be placed again, or undoing the last update). The program checks it as if it were made. Only the user approves one, in their tool, and then it is the user's change, checked again against memory as it is then.
- **The doctor:** a check anyone can run, and "wrap up" runs, that names what has gone wrong: a broken log, a refused update, sessions that can't be read, loose ends, an install out of date, failing tests. It only reads.
- **Dreams:** made from memory when the user says "have a good dream", for fun. A dream is never memory and never changes it. DREAMING.md is its design.
- **Waking up:** when the user says "wake me up" (caught in a loop: drifting, anxious, scattered), the agent talks with them openly and brings back what their memory holds, in their own words, to wake the clear part of them. It gives no answers, prescribes no step and never writes to memory; recalls are logged as usual. `wake-up.md` beside the memory, if the user keeps one, holds their rules for it.
- **Milestones:** the turning points on the threads of the user's life, each built from memory blocks; read only when the user asks. "Wrap up" suggests them, and one goes in only when the user agrees. They read memory and never change it. MILESTONES.md is their design.
- **The profile:** the user's portrait in their own account, area by area, for the user to read; made only when they ask. It is not memory and the memory never reads it. A session reads it only when the user asks for a reading. The day's session suggests additions from the day's new blocks; a line goes in only when the user agrees or asks.
- **People:** the user's own files about the people in their life, beside the profile, drawn as a net by closeness and type. Like the profile, they are not memory and the memory never reads them; agents only suggest, and each person's blocks come from the memory's People tags.

Records and summaries are outside every size limit and never fade.

## Blocks

A block is one dated piece of memory: a heading with its date and a short title, its ID, the tag lines, the text, and a source line citing the record entries. It moves as a whole.

```
### 2026-11-17 — Learning the guzheng
ID: <session>.1
Kind: plan · Status: open
Topics: guzheng, music · Area: hobbies
She said 「我想学习古筝，周末练习」.
Source: <record> [e003]
```

Quotes are always marked 「…」, in every language, and the mark is used for nothing else, so the program knows what to check.

A block that is wrong can be corrected: by the memory session on levels 1 to 3, when the user says so in a summarized session, or by the user in their tool on any level. A correction still keeps every quote word for word, and the earlier version stays in the log. Status, Replaced by, Settled by and Public can also change. Each change is logged with its reason. Status and links change only on levels 1 to 3, by the memory session, or when the program pauses a block moving to level 4. Public changes only when the user says so.

### Kinds

Exactly one per block. Every kind fades the same way; what differs is how each one changes.

- **Event:** what happened, was said or was decided. The user's words never change; the agent's lines around them may be joined.
- **Fact:** something lasting about the user or their life. It cites one of the user's own lines. When the user corrects it or says something newer, the new fact replaces the old, and the two are linked both ways.
- **Person:** one person in the user's life: their canonical name, the other spellings and languages of it, and how they relate to the user. It cites the user's own lines and changes like a fact: something newer replaces the old, and the two are linked both ways.
- **Plan:** something the user means to do or promised, with a due date if they gave one. Open until done or dropped.
- **Question:** an open point the user hasn't decided. Open until settled, then linked to the decision both ways.
- **Idea:** a term or idea the user coined, or picked from an agent. Its coined words go into the word log (formula 5), so they are kept whole when text is split into words.

An agent's view of the user (a pattern, a cause, a reading of their mood) is written only as an event, with the agent named, together with the user's reply. A fact can come from the reply, never from the agent's view.

Rules and preferences (how the user wants things done) are kept outside the memory.

### Status

- **Fact** and **Person:** current, replaced or paused.
- **Plan:** open, done, dropped or paused.
- **Question:** open, settled or paused.
- Events and ideas have no status.

Only blocks on levels 1 to 3 are open or current. When a block moves to level 4, an open plan or question, or a current fact or person, becomes paused: nothing new is linked to it, and it may be out of date. A replaced fact or person, a done or dropped plan and a settled question are closed.

### Tags

- **ID**: given when the block is written: the session's ID and the block's number in its summary, counted across all its summaries. A recalled copy keeps its original's ID.
- **Kind** and **Status**: as above.
- **Due**: on a plan, the date the user gave.
- **Topics**: one or more.
- **Area**: one area of the user's life, from the list below.
- **People**: canonical names, each with a person block.
- **Public**: set only when the user says so, and means other people may see the block. Without it, a block is private. Agents working for the user read every block either way.
- **Replaces / Replaced by**: links between an old fact or person and a newer one, always in pairs.
- **Settles / Settled by**: links between a question and the decision that settled it, always in pairs.
- **Links**: other memories this one builds on, by ID.
- **Recalled**: marks a copy brought back by recall, with the recall's date.

The areas:

- **health:** body, sleep, illness, exercise.
- **mind:** moods, worries, how the user sees themselves.
- **family:** parents, relatives, family events.
- **relationships:** friends, partners, other people close to the user.
- **work:** jobs, colleagues, career.
- **study:** courses, exams, learning for its own sake.
- **money:** income, spending, savings, paperwork.
- **home:** where and how the user lives, moves, daily routines.
- **hobbies:** music, games, sports and other things done for fun.
- **projects:** things the user is building or making.

When a block fits two, it takes the area the user would look under first. Only the memory session adds an area, and only when a block fits none of them and the new one is as wide as the rest: a part of life likely to hold blocks for years, not a single topic. Anything narrower is a topic. Each new area is logged with the block that called for it.

Links of every kind are made only to blocks on levels 1 to 3. To build on a deeper memory, a session recalls it first.

Tags are always in English, whatever language the block is in, so a block in Chinese or Japanese can be found from an English search.

## Session summary

A summary has a header (the date, the session, who wrote it, and how far into the record it reads), followed by blocks.

- **Written once,** at the end of the day by the day's session, or earlier by the session itself. The day's session is summarized only by itself. The day's session wasn't in the conversation, so it writes only what the record shows was meant.
- **One block per thing worth keeping,** with its kind and tags, the user's words in quotes, and an agent's words only with the agent named.
- **Extended by a later summary** of the same session, from where the last one stopped.
- **Recalled memories:** when a session uses a memory from levels 2 to 7, it copies the block by its ID into its summary, marked `Recalled`. Like everything else, a recall is kept only if the session is summarized.

## Levels

A level is how hard a memory is to reach. Each level is four times the size of the one above.

Sizes are counted in tokens, whatever the language, with one fixed tokenizer, so a change of model doesn't resize the levels. Each size is the original byte size read as English tokens, at about 4 bytes per token (4.1 measured on two common tokenizers): 4 KB became 1K tokens. A typical block is about 70 tokens, so level 1 holds roughly 15.

- **Level 1, 1K tokens:** the first place every session goes, like what a person thinks of on a new day. It holds the current state, the user's core self, and what is most alive now. It is chosen anew at every update, from new blocks and what it already holds, and what it drops goes to level 2. It is kept small on purpose, because every session pays to read it.
- **Level 2, 4K tokens:** recalled with a little looking.
- **Level 3, 16K tokens:** the deepest level judged at each update. The interactive preview shows titles and opens the relevant blocks.
- **Levels 4, 5 and 6, 64K, 256K and 1M tokens:** rarely used, faded by the program. Nothing here is open.
- **Level 7, no limit:** the archive, which keeps what is forgotten. Searched only when the user asks.

New blocks enter on level 1, 2 or 3, wherever the memory session places them. All kinds live on the same levels. A block moves one level down at a time, never up; a block below level 1 reaches it again only by being recalled. The one move that skips levels is a recalled original going straight to level 7.

## Wrapping up

Nothing is scheduled. When the user says "wrap up" (or "wrap up the day"), the session becomes the memory session and runs "update memory"; it writes no summaries, "/summarize" did that before. The update takes every summary block not yet placed, whenever it was written, so a day the user doesn't wrap up only waits for the next. It can run more than once a day.

**The memory session judges levels 1 to 3.** It reads the new summary blocks and levels 1 and 2 in full, then inspects level 3 through its preview or full view, then decides:
- where each new block goes, level 1, 2 or 3, taken from the summaries unchanged (recalled copies come in this way too);
- what level 1 holds now, with anything it drops going to level 2;
- what moves from level 2 to 3, and from 3 to 4, when a level is over its size: what is least alive goes first, and closed blocks go before open ones;
- what has closed on levels 1 to 3: a fact or person replaced, a plan done or dropped, a question settled.

**The task list** (in the memory folder's `tasks/`, beside the store) is not memory, and the update never changes it. It reads it for two things. A plan whose item on the list was closed, done or dropped, since the last update is shown to the memory session, which closes the plan the same way, citing the list's entry (`tasks [n12]`) instead of a record; if it isn't sure the user wants the plan closed, it leaves it open with a loose end. That close is the only thing in memory that may cite the list. After the update, the new open plans on levels 1 to 3 that no item links to are given back, and "wrap up" suggests an item for each on the list, which the user accepts or declines there.

A problem the plan can't fix, such as a current fact that new events contradict with no new fact to replace it, is written as a **loose end**. It stays open, shown to every later update, until a plan resolves it with a reason. Loose ends are kept in the log with the updates, not in memory.

The session writes its decisions as one plan, which the program checks whole and applies all or none. The session's judgment understands meaning across languages and can tell what matters from what was only said often. No score replaces it on these levels.

**The program fades levels 4 to 6.** After the plan is applied, the program pauses every open or current block that has moved to level 4, and moves each recalled original to level 7. Then, wherever one of levels 4 to 6 is over its size, it moves down the blocks used longest ago, one level at a time, and logs each move. Once the stability model is in (see Fading and learning), it moves the lowest need scores first and logs each score. Level 6 moves to level 7.

## Rolling back

The user can put the memory back as it was at the end of a day. A rollback is one entry in the log, naming the last entry it keeps; replaying the log leaves out the memory's changes after it (summaries, placements, moves, versions, uses, areas, updates, skips). They stay in the log, so nothing is deleted, and a later entry can take the rollback back while the memory hasn't changed since. The user's settings, seals and the marks of the day's sessions are kept, and a rollback that would leave a kept seal naming a missing block is refused. It is checked like an update: whole, before it is written. Dreams, milestones and the profile are not memory and are left as they are.

Two narrower rollbacks name the entries they undo. **Undoing the last update** undoes the entries one update wrote (each update records how many), as long as nothing but summaries came after it; its summaries wait for the next update. **Taking a block out** undoes one block's placement and everything since on it, for a block on levels 1 to 3 that has never been recalled and that nothing links to, in either direction; it waits, unchanged, and the next update places it again. Neither moves anything up a level: what was undone is placed again by judgment.

## Recall

- A recalled memory stays one memory, with one ID and one history.
- When a summary carries a recalled copy, the recall's date is added to the history, and stability carries on and grows. At the next update the memory session places the copy on level 1, 2 or 3, and the original goes straight to level 7, so one memory never takes two places above the archive.
- A recalled copy inherits the latest status. A new user citation can justify reactivating a paused item.
- Recall never resets learning: a memory recalled many times becomes hard to forget.

## Fading and learning

Fading on levels 4 to 6 starts with plain "used longest ago first": the block whose last use is oldest moves down first. The stability model below comes in only once the evaluation shows the simple rule losing things. Uses are logged from the start, so the model has the history it needs when it comes.

S and t are kept for every block on every level, since a block carries its history down with it; the need score is used only on levels 4 to 6. Here t is the number of nights since a block was last used, and S is its stability: the number of nights until its chance of being needed falls to 90%.

**A use** is a block entering memory, being recalled, or being linked from a new block. Every use is logged by date. The update is not a use, so being kept on level 1 doesn't count; a level-1 block stays fresh by being linked from new blocks.

**1. Chance of need**

R = (1 + t / (9·S_used))⁻¹

How likely the block is to be needed t nights after its last use. S_used is S worn by time without use (formula 4); until wear begins, it equals S. Nothing here is ever lost, so what fades is the chance a block is wanted, not the block; Anderson and Schooler (1991) found that need follows the same power-law shape as human forgetting. It falls fast at first, then slowly. The curve is the one FSRS v4 uses; from FSRS-4.5 on, FSRS uses (1 + 19/81 · t/S)^−0.5, and FSRS-6 fits the exponent.

**2. Learning from a recall**

S ← S_used · (1 + a · (S_used / 30)^(−d) · (1 − R))

A recall raises stability, most when the block seemed least likely to be needed and barely when it was just used. The gain shrinks as stability grows past its starting 30 nights, as in FSRS, so it can't run away; and it starts from the worn stability, so wear leaves a trace. Something recalled across many separate days becomes very hard to forget, while a burst on one day does little. This is the spacing effect.

**3. Learning from links**

The same, for being linked from a new block, with a smaller factor c in place of a.

**4. Wear without use**

S_used = S, while t ≤ k·S
S_used = S · (k·S / t)^w, once t > k·S

Stability holds for k times its own length, then wears down slowly, so a well-learnt memory stays for years and then begins to sink. The shape loosely follows Bahrick's study of school Spanish over 50 years: retention fell for 3 to 6 years, held for up to 30, then declined. His plateau depended on how well the Spanish was first learnt, which here is S. The late decline may owe partly to aging rather than disuse, so the support is loose. No published formula for this has been found; this one is the design's own.

**5. Weight of a word**

v = s_ordinary · s_user
s_ordinary = log₂(1 / the word's frequency in ordinary language)
s_user = log₂((D + 1) / (n + 0.5))

Here n is the number of the user's D active days (days with at least one line from the user) on which the word appears. A word common in general, or routine for the user, weighs almost nothing; names and coined terms weigh the most. There is no cutoff: every word counts by its weight.

Ordinary frequency comes from a list for the word's own language. A word missing from that list, such as a name or a coined term, counts as if it appeared once in the list's whole corpus, so it weighs the most without weighing infinitely. The program keeps these words, and the coined words of ideas, in the **word log**, each with the date and line where it first appeared; like the search index, the log is not itself memory. Chinese and Japanese text is split into words by a segmenter that keeps every word in the log whole.

**6. The user's words still pointing at a block**

C = (weight of the block's user words seen in the user's last 30 active days) ÷ (weight of all its user words)

A block's user words are its quotes, or the user's lines it cites when it has none. Tags and paraphrase don't count, since they may be in another language from the user's. C shows how much of the block's distinctive weight the user still uses. It runs from 0 to 1.

**7. Need score**

Need = ln R + β·C − γ·closed

The block with the lowest need moves down first. β sets how much the user's recent words count; γ lowers closed blocks (closed is 1 for a replaced fact or person, a done or dropped plan, or a settled question; 0 otherwise, paused blocks included). With β = 1, a block whose words the user still uses in full ranks as if it were about e ≈ 2.7 times as likely to be needed; with γ = 1, a closed block ranks as if it were that much less likely.

**Starting values:** S starts at 30 nights; a = 2, c = 0.2, d = 0.15, k = 3, w = 0.5, β = 1, γ = 1. All are reasoned guesses, not published values, and are fitted with the rest.

**The settings learn.** They stay fixed until the log holds a few hundred recalls, because the system is meant for years and a fit on too little data follows noise. After that, at each evaluation, they are fitted to the log (each recall shows how long a block went before it was needed again) and checked on the evaluation before they are used. Recalls count only when wrapped up, so the fit learns from what the user chose to keep. Two cautions: blocks not yet needed again are part of the data, as gaps still open, and must be in the fit; and deeper blocks are harder to reach, so they are recalled less for that reason alone, which is why the fit compares blocks on the same level.

## Reaching memory

- A session reads level 1 first and nothing more until the task needs it.
- Then it goes deeper one level at a time and stops when it finds what it needs, like recall: the deeper the level, the bigger it is and the longer the search takes.
- Each search covers one level, and a deeper level is searched only when the session asks for it. Because a deeper level is bigger, a search there returns more: the best-ranked blocks up to 1K tokens on level 2, doubling with each level to 16K on level 6, and 16K on level 7. A session that wants more asks the same level again for the next results.
- **Levels 2 and 3** are read directly, or searched as text.
- **Levels 4 to 7** have a hybrid search, with filters on kind, people, topics, area and date. Level 7 is searched only when the user asks.
- A paused block may be out of date. A session prefers newer blocks over it, and records recall separately from any change of status.
- The search index is rebuilt from the blocks and is not itself memory. Sealed blocks are left out of it.
- Older copies of a recalled memory sit on level 7 under the same ID; the search shows the live copy first and names the older ones.

**8. Keyword ranking (BM25)**

score = Σ over query words of IDF · f · (k₁ + 1) / (f + k₁ · (1 − b + b · L / L_avg))

Here f is how often the query word appears in the block, L is the block's length and L_avg the average length. Repeats count with diminishing returns, and long blocks are evened out. The usual values are k₁ ≈ 1.2 and b ≈ 0.75.

**9. Meaning search:** a multilingual embedding search, so a memory written in one language can be found from another.

**10. Merging the two (reciprocal rank fusion)**

score = Σ over the searches of 1 / (60 + rank)

A block ranked high by either search comes out near the top. No tuning is needed.

### Search score and “remembering a little” (experimental)

Two questions are different: **Where is it worth looking?** and **How much can I remember from this cue?** `mem reach "amber tapestry"` might point to level 3. Asking for that level might give only the title *Amber loom*. That's a lead, not evidence that the tapestry was amber. A more specific cue might bring back the cited block; an unrelated one should bring back nothing.

Use the user's words for the part of the task that needs remembering. For “what did I decide about it?”, include the earlier phrase that names “it”, not the whole session. The command takes a snapshot under the store lock. Only the latest unsealed copy of each ID on levels 2–6 contributes. It compares the cue to stored titles, topics, people and body text, which may include an agent's wording. It does not consult records, the global word log, the archive, or embeddings. The word counts exist only for this call. Nothing changes placement, use history, or the usual level-by-level route.

**11. Evidence for one block, against no lead.** Assume there is one primary block to find, or none. For a distinct cue word, let `d` be the number of eligible blocks containing it and `N` the number of eligible blocks. Under a chance match, estimate its occurrence rate as `u = (d + ½)/(N + 1)` (half a count for presence and absence). Under a target match, assume half the cue words survive in the target; the others match at the background rate. Then `v = ½ + ½u`. Each word contributes a likelihood ratio:

    present: v/u = (1 + u)/(2u)       absent: (1 − v)/(1 − u) = ½
    Bᵢ = product of those ratios for block i

A rare shared word counts more than a common one. Repeating a word adds nothing. This uses the agreement-versus-chance idea of [Fellegi and Sunter (1969)](https://doi.org/10.1080/01621459.1969.10501049), not parameters measured in their study. The independence assumption is approximate: “bass” and “guitar” are not two independent clues. Use short cues (at most 32 distinct words). A paraphrase or translation can miss.

Start with half the prior mass on **none** and divide the other half equally among nonempty levels. Within each level divide its mass in proportion to `1 + Rᵢ` (formula 1; use 0 for missing history). This gives a frequently used block at most twice the prior weight of an old one on the same level. R is not the probability of answering *this* question. With block priors πᵢ and null prior π₀:

    Z = π₀ + Σⱼ πⱼ Bⱼ       pᵢ = πᵢ Bᵢ / Z       p₀ = π₀ / Z

Compute in log space. Empty memory gives p₀ = 1. Adding blocks does not buy a level extra prior mass; competitors split support. These are probabilities **under the model**, not calibrated odds that a remembered fact is true.

**12. What to read next.** Choose one useful next read, not an entire level. For each candidate compare saying nothing (value 0), showing the stored gist, and showing the full cited block. For an action with benefit G if it points to the target, loss W if it does not, and actual output length T in the store's tokens:

    value = pᵢ G − (1 − pᵢ) W − T

All three quantities are in token equivalents. Start with (G, W) = (160, 24) for a gist and (384, 256) for a block. Reading the wrong full memory costs more than following a wrong title. The implied threshold against silence is `pᵢ > (T + W)/(G + W)`: a long passage needs better evidence than a short one. For a 20-token gist and 80-token block at p = 0.4, the gist is worth +29.6 and the block −80. At p = 0.9 the block wins (+240 versus +121.6). These payoffs, the half-survival assumption, equal level priors and the 2:1 minimum evidence ratio below are starting choices, not fitted constants.

Discard candidates with Bᵢ < 2 even if their prior alone makes a cheap read attractive. Exclude actions larger than the level's token budget. A level's **search score** is its best remaining next-read value, or zero for abstention. Recommend only a positive score; ties favour the shallower level, then the ID. Give only the level and score until the agent asks for `--level N`; `--page 2` gives the next lead on that level. A gist contains the ID, date, title, kind, status if present, topics and people, not the passage. A gist and full block tied in value yield the gist.

**From a little to the day behind it.** Open a promising gist with `mem show ID`. If wording or context matters, follow the block's source to its cited record entries and the session summary for that day. The personal diary stays separate. A hint or opened block isn't a use: log `mem recall ID --session S` only if the block was used. This distinction follows [Koriat's feeling-of-knowing experiments](https://pubmed.ncbi.nlm.nih.gov/8255951/): partial information can be accessible without being right.

**Luna's six-block comparison (2026-12-01).** Luna tried four cues against the same disposable memory, using literal grep on the shallow levels and keyword search on the deeper levels. Meaning search was off.

| Cue | Reach | Ordinary search |
| --- | --- | --- |
| `Amber loom violet quartz` | No lead, despite four prior uses of the target | Level 3 grep found the exact phrase. |
| `amber tapestry` | Level 3, score 5.7. Opening the lead showed the target's gist. | Level 3 grep found the target. Level 5 search also matched "amber". |
| `violet quartz shuttle` | No lead | Level 2 grep found the phrase. Level 4 search returned both duplicate candidates. |
| `unrelated zephyr` | No lead | Neither route found a match. |

Word order contributes no extra evidence to formula 11. Blocks sharing cue words can divide the probability enough for every read to have a nonpositive value, even when one block contains the whole phrase. These four cases illustrate the decision rule. Its accuracy on everyday questions still needs measurement.

**Before making it the default:** compare both routes on the same held-out questions and disposable snapshot. Measure correct blocks opened (not just hinted), correct answers, false leads on unanswerable questions, and total tokens through the final source read. Check latency as levels grow: this first version scans eligible blocks locally. Include paraphrases, other languages and replaced or paused facts. Compare predicted target/null probabilities to held-out frequencies; tune only on a separate set containing misses as well as uses. Keep reach opt-in unless it saves reading without sacrificing answers.

## What the program checks

- level sizes; nothing deleted; moves only one level down, except a recalled original going to level 7;
- every quote, marked 「…」, word for word in a line the block cites, and a quote from an agent's line only with the agent named;
- every citation exists; a fact or person cites one of the user's lines; the task list's log is cited only to close a plan as done or dropped, by the entry that closed the plan's own item, the same way, and still standing; every name under People has a person block; a summary cites only its own record, apart from recalled copies;
- every block has one ID, one kind and a source line; no two blocks share an ID, except a recalled copy and its older copies;
- kinds, statuses and tags are valid; Replaces and Settles links come in pairs; links of every kind are made only to blocks on levels 1 to 3; nothing on levels 4 to 7 is open or current;
- a block taken from a summary is unchanged; afterwards its text changes only by a correction that cites the user's request or comes from the user's tool, and otherwise only Status, Replaced by, Settled by and Public change; Public changes only with a line where the user asks;
- only the user's tool seals a block, and a sealed block is never shown or searched;
- only the user's tool undoes a skip, with a reason, and only a skip that is still in force;
- a recalled copy matches its original's text, quotes and citations, and the original is on level 7;
- whatever leaves level 1 goes to level 2;
- every change and every use is logged.

## Evaluation

- **The questions:** 30 to 50, most drawn at random from old summaries, each with the block that answers it. Random, so they aren't only what the user already remembers. Some are drawn from real recalls in the log, so the test also covers what is actually needed. A question avoids its block's distinctive words, or is asked in another language, so keyword search isn't flattered.
- **Finding:** is the right block reached, and from which level?
- **Using:** is the answer right? When a fact was replaced, is the newer one used? Would the user have had to repeat themselves?
- **Churn:** blocks moved per update.
- **When:** whenever the user runs it: after a change to the system, or when memory seems to lose things. Nothing is scheduled. Each run is added to the evaluation log, with the user's note on why it ran, so runs can be compared over time.
