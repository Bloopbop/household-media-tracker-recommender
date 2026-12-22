# Status

What is waiting on someone, as of 2026-12-22. The build status, decisions and
phone results are in the product spec (a Claude doc, linked from the project
instructions); this file is the short list a new conversation starts from.

## Waiting on the phones

In order, the most useful first.

1. **Combine both phones, both ways, now.** On 20 December the phones had
   drifted apart: the S24 had 188 and 150 rated titles, the iPhone 171 and 172,
   and each check-in card showed only its own person's pulse answer. After
   combining, each phone shows both answers. Then combine every few days, both
   ways, until the phones sync on their own.
2. **Picks compared, again.** The iPhone's reading on 20 December had 34 of the
   40 counted reactions it needs, so its verdict was early. After combining,
   paste it again once it shows 40 or more. The spec says how to read it.
3. **iPhone, time to picks.** On 20 December the iPhone took 1,964 ms from
   opening the app to showing picks, over the 1.5 s limit; the S24 took 281 ms.
   Close the app fully, reopen it from the home-screen icon, wait for the
   picks, then paste the Timing line from Settings → Recommendation check. Do it
   two or three times.
4. **Trigger 5's Changes made panel, on both phones.** Open Settings → Monthly
   check-in and tap Run this check-in again. The Changes made panel should say
   what the variety numbers call for (November is baseline month 1 of 3, so no
   change) and that the relevance weight is 0.70 on this phone, and the copied
   results should end with a Changes made line. Say what reads oddly.
5. **Imported vault notes.** The S24 no longer shows a vault title's note (20
   December). Still to do: check the same on the iPhone, then delete what still
   holds the notes: older backup files (the app strips the notes from one it
   restores or combines, but the file itself does not change) and the converted
   `vault-import.json` and CSV files, on both phones and the computer.
6. **Earlier changes not yet reported from the phones.** Say what looks wrong
   in any of them:
   - **Status drop-down:** on a title on Want to watch, choose Watched in your
     drop-down. The watch form opens with you ticked, Cancel puts the drop-down
     back, Save logs the viewing. On a title already Watched, Log another
     viewing adds a rewatch.
   - **Continue (now a shelf, item 8):** on For you, a series you have checked
     episodes off for shows above the picks with its next episode and how far
     you are; Together lists the series you watch together, each person those
     they watch alone; a series you are caught up on is left out until a new
     episode airs.
   - **Look and feel:** icons above the three tabs' names; buttons, chips,
     cards and tabs dim or shade while pressed; darker text-field outlines; the
     Library's cards read "2004 · 8.5"; the file buttons in Settings → Restore
     and Combine look like the app's other buttons.
   - **Episodes offline:** check an episode off for both of you and for each of
     you with the network off, then back on.
   - **Posters offline:** after a day of normal use, turn the network off and
     check that posters still show in the Library and on For you.
   - **New colours:** look round both colour modes (For you, a title page, the
     Library, Settings, a check-in), and check that the status bar matches the
     background in each. Dark mode was confirmed light enough on 18 December.
     The iPhone keeps the home-screen icon it was added with: do not remove the
     app from its home screen to get the new one, which erases its data.

7. **The changes merged on 21 December, on each phone.**
   - Settings → People → Whose phone this is → tap that phone's person. For you
     should then show two tabs: that person and Together.
   - Settings → Recommendations should show only the services chosen, and
     Choose services should open the full list on a page of its own.
   - Open Settings → Monthly check-in. With the relevance weight it should now
     show the balance of the parts, the exploratory picks (4 of the 20), the
     rest after 5 days, and, where there is enough to go on, the score
     calibration. Say what reads oddly.

8. **For you as shelves, on each phone.** For you is laid out like the
   Library app's shelves. Say what looks wrong or reads oddly, in both colour
   modes:
   - Continue, Tonight (picks 1 to 5), Up next (6 to 12) and More picks (13 to
     20) as rows of posters with rounded corners on tinted ledges, the headings
     in a serif face, also with the network off. Each row scrolls sideways.
   - Tonight's first pick is open below its shelf. Tapping a poster raises it
     and opens that pick in its place, with Details, the reason and the
     reactions; tapping it again closes it. After a reaction on Tonight its
     next pick opens; on the other shelves the pick closes.
   - A strip along the top of an exploratory pick's poster, and Free, Rent,
     Elsewhere, Unavailable or Unknown on a poster not on your services.
   - Seen it without a rating puts the title on To rate, at the bottom: tap its
     spine, rate it, Save. Undo puts it back. The picks above stay where they
     were.
   - The rating numbers (1 to 10) are now readable wherever you rate.

**Coming up:** on the first launch after 1 January 2027, each phone reviews
December, baseline month 2 of 3. That check-in also fits the score
calibration, and may offer a refresh (trigger 10) or a sweep of titles you
have seen (trigger 11); the triggers that change the picks wait for the fourth
review. Paste both phones' check-ins when they are in.

## Decisions

- **21 December 2026:** trigger 5 changes the relevance weight only when two
  months in a row call for the same change (the Metrics section's rule), not
  on one month's numbers. Build all the triggers that are available now and
  both pinned UI changes, each as its own pull request.
- **20 December 2026:** triggers 1, 5 and 6 were on hold until real monthly
  reviews came in from both phones; that condition was met.

## Next

Phase 3, per the spec: the quality loop. Built and waiting on the phones: the
monthly metrics job, the check-in card with the pulse and the satisfaction
score, the backup reminder, the score calibration, and triggers 1 (the weight
update), 5 (diversity), 6 (the exploration budget), 8 (staleness), 9
(calibration drift), 10 (data health) and 11 (the sweep of titles you have
seen). Triggers 1, 5, 6 and 8 change the picks, so they can first act at the
fourth review, on 1 March 2027; 9, 10 and 11 act in any month. Episode
tracking and the Continue row are done.

The changes of 21 December, #37 to #46, are all merged.

Triggers 2, 3, 4 and 7 wait on work the spec defers: MovieLens item factors,
the ridge content model, and each person having 30 ratings of their own.
