# Status

What is waiting on someone, as of 2026-12-20. The build status, decisions and
phone results are in the product spec (a Claude doc, linked from the project
instructions); this file is the short list a new conversation starts from.

## Waiting

- **Imported vault notes, on both phones.** Each phone has said how many notes
  imported from the vault it removed (recorded in the spec). Still to do: check
  that a vault title that had a note no longer shows it, and say if one does.
  Then delete what still holds the notes: older backup files (the app strips the
  notes from one it restores or combines, but the file itself does not change)
  and the converted `vault-import.json` and CSV files, on the phones and the
  computer.
- **Status drop-down, on both phones,** once its change has merged and the app
  has updated: on a title that is on Want to watch, choose Watched in your
  drop-down. The watch form should open with you ticked, Cancel should put the
  drop-down back, and Save should log the viewing. On a title that is already
  Watched, Log another viewing adds a rewatch. Say what looks wrong.
- **Continue row, on both phones,** once it has merged and the app has updated:
  on For you, a series you have checked episodes off for appears in a Continue
  row above the picks, with the next episode and how far you are. Together lists
  the series you watch together, and each person lists those they watch alone.
  A series you are caught up on is left out until a new episode airs. Tapping
  one opens its page. Say what looks wrong, or what the row should do instead.
- **Combine both phones, both ways, now.** Both November check-ins are in the
  spec, and they show the phones have drifted apart: each has ratings and
  reactions the other lacks, and each check-in card shows only its own
  person's pulse answer. After combining, each phone shows both answers.
- **Look and feel, on both phones,** once its change has merged and the app
  has updated: the three tabs have icons above their names; buttons, chips,
  cards and tabs dim or shade while a finger is on them; text fields have a
  darker outline; the Library's cards read "2004 · 8.5" with a space before the
  dot; the file buttons in Settings → Restore and Combine look like the app's
  other buttons. In each colour mode the phone's status bar should match the
  app's background (it was always dark before). Check both light and dark
  mode, and say what looks wrong.
- **Both phones:** combine every few days, both ways, until the phones sync on
  their own.
- **Picks compared:** the iPhone's reading on 20 December 2026 had 34 of the
  40 counted reactions it needs, so its verdict was early. Combine first, so
  each phone counts both phones' reactions, then paste it again once it shows
  40 or more. The spec says how to read the result.
- **iPhone, time to picks.** On 20 December the iPhone took 1,964 ms from
  opening the app to showing picks, over the 1.5 s limit; the S24 took 281 ms.
  One reading cannot tell a slow launch from a pattern. Close the app fully,
  reopen it from the home-screen icon, wait for the picks, then open Settings →
  Recommendation check and paste its Timing line. Do it two or three times.
- **Episodes, with the network off:** if this has not been done on both phones,
  check an episode off for both of you and for each of you with the network
  off, then back on, and say what looks wrong.
- **Posters offline, on both phones,** once the poster cache change has merged
  and the app has updated. The posters cached so far are deleted on the first
  launch with it (they were kept under a name another app on the site could
  share) and are fetched again under the app's own name as screens show them
  and at the daily refresh. After a day of normal use, turn the network off and
  check that posters still show in the Library and on For you. Say if any are
  missing.
- **New colours, on both phones:** light mode is cream with plum buttons, dark
  mode a dark plum with cream text and orange buttons, and the status bar
  matches the background in each. Look round both modes (For you, a title page,
  the Library, Settings, a check-in) and say what looks wrong or hard to read.
  The iPhone keeps the home-screen icon it was added with. Do not remove the app
  from the iPhone's home screen to get the new one: that erases the app's data
  on that phone.

## Next

Phase 3, per the spec: the quality loop. The monthly metrics job, the check-in
card on For you with the pulse question and the satisfaction score, and the
backup reminder are built and waiting on the phones. Still to come, each as its
own change: triggers 1, 5 and 6 (weights, diversity, exploration); triggers 8,
10 and 11 (staleness, data health, unlogged history); score calibration and
trigger 9. Episode tracking and the Continue row are done.

**On hold, by the owner's decision of 30 November 2026:** triggers 1, 5 and 6
are not started until the first real monthly reviews have been pasted into the
conversation, one from each phone, so that they are built on real numbers. By
the spec's baseline rule nothing could act before the fourth review, made on 1
March 2027. The condition was met on 20 December 2026, when the iPhone's
November results were pasted; when they start is the owner's call.

**Pinned for a later UI change** by the owner on 20 December 2026, not yet
scheduled (the spec lists them under What is deferred):

- For you shows only the phone's own person and Together; the other person's
  tab is hidden.
- Streaming services in Settings take less room, and choosing them opens on a
  page or tab of its own.
