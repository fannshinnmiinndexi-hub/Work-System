How to write the draft

Write one block per thing worth keeping from the new entries, in the form below, one after another in the draft file, nothing else in it. Write each block so it stands on its own: the memory session places blocks without their records, and later sessions read them with nothing else. Write only what the record shows was meant.

```
### 2026-11-17 — Learning the guzheng
ID: 20261117-3f2a.1
Kind: plan · Status: open
Topics: guzheng, music · Area: hobbies
She said 「我想学习古筝，周末练习」.
Source: 20261117-3f2a [e003]

### 2026-11-17 — Found a teacher
ID: 20261117-3f2a.2
Kind: event
Topics: guzheng, teachers · Area: hobbies
She chose the Saturday class at the music school near her flat: 「周六上课比较方便」.
Source: 20261117-3f2a [e009]
```

- Preserve the speaker, uncertainty, conditions and later qualifications in the title and the body. “I might start Tuesday” is a possibility. Record a commitment only when the user makes one. Read the reply below quoted context to see whether the user agrees or corrects it. Keep the reason for a decision when the record supplies it.
- Heading: the date it happened, an em dash, a short title. A day runs until 5:00 AM: anything before 5:00 belongs to the day before.
- ID: this session's ID and the next number, counting on from the number given above, one per block in order.
- Kind, exactly one:
  - event: what happened, was said or was decided.
  - fact: something lasting about the user or their life. Must cite one of the user's own lines. When the user changes something lasting (a choice made, something dropped, a correction), write the new state as a fact too, beside any event about the change, even if you know of no older fact. The memory session links it to the one it replaces.
  - person: one person in the user's life. People holds their canonical name in English letters; the text gives other spellings and languages of it and how they relate to the user. Cites the user's own lines.
  - plan: something the user means to do or promised. Status: open, done or dropped. Due: YYYY-MM-DD only if the user gave a date.
  - question: an open point the user hasn't decided. Status: open or settled.
  - idea: a term or idea the user coined or picked from an agent. Put the coined words in Terms: 「…」, 「…」, exactly as written.
- Status: current for a fact or person; as above for plans and questions. Events and ideas have no Status tag at all: their line is just `Kind: event` or `Kind: idea`, as in the second example (never `Status: none`).
- Topics: one or more, in English. Area: one of the areas listed by `mem areas`, the one the user would look under first. Almost every block fits one: music, games and other things done for fun are hobbies; building tools or writing is projects; research for a project is projects; feelings and self-image are mind. Only if truly none fits, write the new area you would add (a part of life likely to hold blocks for years, not a single topic); the day's memory session decides.
- People: canonical names, each with a person block (on a level or in this draft). Whenever a block is about someone in the user's life (family, a friend, a partner, a classmate, a teacher, someone online), name them here; the user's People view draws its lines from these names. The first time someone comes up, also write their person block: their canonical name in English letters (pinyin for a Chinese name; a short English label such as Documentary Friend when the user gives no name), other names and how they relate to the user in the text, citing the user's own line. Check `mem grep 1-3` and `mem search 4 <name>` for a person block before writing a new one, and reuse its canonical name.
- Links: other blocks this one builds on, by ID. Replaces: the older fact or person this newer one replaces. Settles: the question this decision settles. Link only to blocks on levels 1 to 3, blocks in this draft, or blocks you recalled. Don't write Replaced by, Settled by or Recalled: those are set for you.
- Public: yes, only when the user said others may see it.
- Tags are always in English, whatever language the text is in.
- Text: the user's words in 「…」 quotes, word for word from a line you cite. The mark is used for nothing else. Copy the characters exactly: the same punctuation, quote marks (“ ” stay “ ”), spelling and typos. Your own commas and full stops go outside the mark: 「I finished it」, she said; never 「I finished it,」 when the line has no comma there. A quote is one unbroken stretch of one entry: to leave words out, close the quote and open a new one (「…」 and 「…」), never drop words inside it. Source cites every entry you quote. You may quote an agent's line only with the agent named, for example: Claude (Opus 5.5) suggested 「…」. Paraphrase is fine outside quotes, but never put words in the user's mouth.
- An agent's view of the user (a pattern, a cause, a reading of their mood) is written only as an event, with the agent named, together with the user's reply. A fact may come from the reply, never from the agent's view.
- Source: this session's ID and the entries the block comes from, such as `20261117-3f2a [e003, e005-e007]`.
- Keep everything worth keeping, the private and intimate too: identity and gender, body, sex, health, family, money. Never leave something out because it is personal. The memory is private to the user, and the user can seal any block.
- Leave out rules and preferences (how the user wants things done); they are kept outside the memory.
- Leave out what isn't worth keeping. The user decided to summarize; you decide what in it is a memory. If nothing is, write an empty draft and say so to the user instead of committing.
