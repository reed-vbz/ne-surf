# Snow + radar screen: the five-person check

Section 4 of the research page ("A five-person check before it ships", 2026-10-14). The screen under test is the one bar
built that night: the radar's last two hours and the snow forecast on one timeline with a Now mark
(`components/map/WeatherBar.tsx`, `docs/STATUS.md` → "Snow + radar: one timeline, quiet palette, motion-matched loop").

Twenty minutes each, on their own phone, outdoors if possible. Two surfers, two skiers, one who does both. No explanation first;
the screen has to explain itself.

## 1. Before the sessions

- Restart the radar watcher first (Reed's go): until then the frames are the old palette and the old extent, and the loop has no
  storm vectors. Snow colours cannot be judged on the old frames.
- Pick a day with weather. Tasks 1 to 3 need rain on the coast and, for task 3, snow or a snow level somewhere in the mountains.
  If the sky is clear, run tasks 4 and 5 only and reschedule the rest.
- Open `/?snow=1` on the participant's own phone, snow on, radar on. Do not say what the bar is or which side is which.
- Record the screen (iOS: Control Centre → Screen Recording; Android: the Quick Settings tile). Start the timer on each task
  when you finish reading it aloud; stop it at the first answer the participant commits to.
- One facilitator, one note-taker. The facilitator reads the task card and the probes; the note-taker fills the sheet.

## 2. Script

Opening, read as is: "This is a surf and snow map. I will ask five questions. Please think out loud while you look for the
answer, and tell me when you have it. There are no wrong answers for you; if something is confusing, that is the screen's
fault, and that is what we are here to find."

Task cards, one at a time, read aloud and then handed over:

| # | Task (read aloud) | Correct answer comes from | Probe after the answer |
|---|---|---|---|
| 1 | "Is it raining at Long Sands right now?" | The newest radar frame, the echo over the Long Sands pin (York, Maine), the bar saying "live" | "How sure are you, one to five?" |
| 2 | "Where is that rain going in the next half hour?" | Play, the direction the echoes travel across the loop | "What told you the direction?" |
| 3 | "Is it snowing at Sugarloaf at this moment, or raining?" | The echo colour over Sugarloaf (white with pale dots = snow, greens = rain) and the snow-level line | "Which colour means snow? What does 'estimated' mean to you?" |
| 4 | "How much new snow does Loon get by Saturday?" | Scrub past Now to Saturday, read the inch chip beside Loon Mountain | "Is that inches or something else?" |
| 5 | "Go from now to Saturday and back." | The thumb on Saturday, then the Now mark, then "live" in the bar | "Which part of the bar is 'now'?" |

Closing: "Two last things. What did the moving picture look like to you: flowing, stepping, or something else? And what was
the most confusing thing on the screen?" Thank them.

## 3. Scoring sheet

One row per participant and task. Confidence is the participant's own 1 to 5 after the answer.

| P | Task | Seconds to answer | Correct? | If wrong, the element that misled | Confidence | First control reached for | Notes |
|---|---|---|---|---|---|---|---|
| 1 | 1 | | | | | | |
| 1 | 2 | | | | | | |
| 1 | 3 | | | | | | |
| 1 | 4 | | | | | | |
| 1 | 5 | | | | | | |
| 2 | … | | | | | | |

Watch for, and tick on the sheet when it happens:

- Did they notice the Now mark without being told?
- Could they name snow vs. rain from the colours alone?
- Did the motion read as flow, or as a glitch? (Their word, verbatim.)
- Did the inch chips get read as radar values?

Pass line, from the research page:

- Five of five answer tasks 1, 3 and 4 correctly.
- Four of five answer task 2 within 15 seconds.
- Nobody describes the motion as wobbling or smeared.

## 4. My own walkthrough (2026-10-14, night) — the facilitator's dry run, not a participant

Run in the desktop pane at 1280 × 720 and once at phone size (375 × 812), on the OLD frames (the watcher had not been
restarted: old palette, old extent, no storm vectors, so the loop was a plain cross-fade). It was raining across New England
and dry in the forecast, which decided what could be exercised.

| Task | What happened | Result |
|---|---|---|
| 1 | Radar on. The bar read "11:40 PM · live · 3 min ago · radar". A green-yellow band sat over the coast from Portsmouth to Portland, so Long Sands was in moderate rain. The pin is not labelled at the overview zoom, so a stranger must know where Long Sands is or open Breaks first. | Answerable. Finding A. |
| 2 | Play. The clock ran 9:58 → 10:38 → 11:08 PM across three looks; the band moved east-north-east; the hold on the newest frame then the restart from −2 h read as a loop, not a glitch. The 30-minute nowcast was not built, so "where is it going" is read off the direction only. | Answerable from the loop. Finding B. |
| 3 | No snow anywhere tonight; Sugarloaf showed faint green (light rain) and the label was off the top of the overview. Could not be exercised for real. On the new palette the test is white-with-dots vs. green; the key now says "snow (estimated)". | Not testable tonight. |
| 4 | A tap on the Saturday tick landed on "Fri 10 PM" (two hours short, the midnight tick itself is the day boundary). Loon Mountain showed a name and no number, which in the poi style means no new snow; the nearest chips read 0.1 to 0.6 in. A first-time user may read "no number" as "no data" rather than zero. | Answerable ("none"). Finding C. |
| 5 | Forecast → Now: a tap aimed at the Now mark landed on "Wed 6 PM". FIXED on the spot: a tap within 12 px of the mark now snaps to Now (the newest frame, "live"). Keyboard: End → "Sat 2 AM" (the run's end), Home → "9:44 PM · 116 min earlier", five ArrowRights → "9:54 PM" (2-minute steps). After the fix a tap on the mark reads "live". | Fixed and re-verified. |

Findings to carry into the sessions:

- A. Spot pins have no names at the overview zoom in snow mode; tasks 1 and 3 need the participant to find a place. Watch whether
  they zoom, open Breaks / Mountains, or guess. If three of five guess, name the pins the way the mountains are named.
- B. Direction is read from the loop alone. Watch whether anyone asks for arrows or says "I cannot tell where it is heading";
  the research page's arrow and nowcast toggles are the next step if so.
- C. A dry mountain shows a name without a number. Watch whether anyone says "no data" for Loon on task 4. If so, the dry
  tooltip wording ("No new snow through …") needs to be on the chip, not only in the peek.
- D. The Saturday tick marks midnight, so a tap on it is Friday night. Watch whether anyone reads it as "Saturday morning".

What the dry run did not check and the sessions must: colours on the new palette outdoors in daylight, the motion-matched loop
on frames with storm vectors, and all of it on a hand-held phone with a thumb.
