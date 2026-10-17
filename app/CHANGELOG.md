# Changelog

The release PR (`dev` → `main`) adds a section for its version, built from each merged PR's
`Release notes:` line. The app shows the sections newer than the user's previous version in the
What's New sheet after an update (pwa-offline.md §7.4, PV-11). Write for scouters, not developers.

## 2.0.0-alpha.5

- Updating VScout now shows a progress window instead of the screen just flashing.
- Match reminders: add up to two more reminders before a match (for example 5 and 2 minutes), each
  with its own time. Settings → Notifications.
- Match timing: if reminders come too early or late, adjust them by a few minutes. You can see the
  team's average adjustment and use it with one tap.

## 2.0.0-alpha.4

- Tap a robot photo to see it full screen. Swipe or use the arrows to see the team's other photos,
  and double-tap to zoom in.

## 2.0.0-alpha.3

- Fixed the Pit Map getting cut off part way down on iPhone and iPad.

## 2.0.0-alpha.2

- Scouting data now sends first, a few entries at a time. Robot photos upload in the background,
  smallest first, and never hold up your scouting.
- When an update is required, VScout tells you right away instead of waiting until you reopen it.

## 2.0.0-alpha.1

- New Pit Map (Teams → map button): search by team, name or pit, then pinch or use the buttons to zoom.
- Each pit shows whether it's been pit-scouted and photographed: green is done, orange is half done.
  Use To Do to see which pits still need a visit.
- A team's page shows where its pit is. Tap the map to open it.

## 2.0.0-alpha.0

- First build of VScout 2: the app installs, works offline and updates itself.
