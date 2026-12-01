# Per-tab Folders Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task by task.

## Context

Two tabs (or two devices) cannot show different folders. `server.py` keeps one global `ROOT`, `ITEMS` and `SCAN_VERSION`, so opening B in tab 2 replaces A's list under tab 1. Reproduced: tab 1 then gets B's items, 404 `stale` thumbnails and 409 on delete. Worse, Rescan/search/sort/filter in tab 1 silently shows B under the title "A", and delete/move then act on B.

**Goal:** each tab has its own folder, kept in its URL, and can never read or change another tab's folder by accident.

**Architecture:** the server keeps one `Listing` per folder. Each request names its folder and uses one `Listing` from start to finish. The page keeps its folder in `/?folder=<path>`.

**Tech stack:** Python 3 standard library, plain JS. No new dependencies.

**Spec:** the Design section below (no separate spec file). Copy this file to `docs/superpowers/plans/2026-11-30-per-tab-folders.md` in Task 1.

## Design

```mermaid
flowchart LR
    T1["Tab 1: /?folder=A"] -->|folder=A| S["server.py"]
    T2["Tab 2: /?folder=B"] -->|folder=B| S
    S --> LA["Listing A: root, items, ver"]
    S --> LB["Listing B: root, items, ver"]
    S -.->|plain / only| ST["state.json: last folder opened"]
```

| Topic | Decision |
|---|---|
| Versions | One process-wide counter feeds every `Listing.ver`, so a `ver` is never shared or reused between folders. It keeps starting at `time.time_ns() // 1000` |
| Rescan/open, contents unchanged | Keep the same `Listing` and `ver`. Otherwise a second tab on A would still interrupt the first |
| Rescan/open, contents changed | Put a **new** `Listing` in the dict. An old one is detected with `LISTINGS.get(l.root) is not l` |
| "Unchanged" | The non-moved items' `{path: (mtime, size)}` equals the new scan's |
| Eviction | None. Memory is bounded by the number of folders under BASE, and eviction would interrupt idle tabs. (Replaces the "drop idle lists" idea from chat) |
| Missing `folder` | 400 `folder is required`. No fallback to a shared folder, because that would hide the same bug |
| Invalid `folder` | 400 `Invalid folder` (via the existing `resolve_rel`) |
| Exceptions | `/api/info` without `folder` returns the last opened folder. `/api/folders` treats a missing or deleted current folder as BASE, so the picker always works |
| Plain `/` | Opens the last folder chosen in any tab, then rewrites the URL without adding history |
| Reload, Back, Forward | Open the URL's folder through `/api/info?folder=`. They do not rescan and do not change the last folder |
| Folder picker | `/api/folder?path=` (scans, saves the last folder), then `pushState` |
| Deleted folder in the URL | `Folder not found` in the status line, empty grid, picker still usable. No silent redirect |
| Search/sort/filter | May adopt a new `ver` of the **same** folder, since the grid is cleared first. No toast needed. (Replaces the toast proposed in chat) |
| Warm-up | Only the most recently scanned folder is warmed, as today, so several tabs don't multiply ffmpeg work |

## Global Constraints

- `cache_key` input stays exactly `f"{root}|{path}|{mtime}|{size}"`, so existing thumbnails and clips stay valid.
- Keep the toast copy `Folder changed — reload to continue`, the 409 behaviour, the CSRF guards, the `k` stale check, symlink refusal and `resolve_rel` containment.
- POST bodies take `folder` (string) and `ver`. Both must match the same current `Listing`.
- Tests never touch MEGA or the real cache. Delete is permanent.
- Work in a separate worktree on branch `feature/per-tab-folders`. The live service serves JS straight from `/home/rafavcc/dev/app-civitai`, so don't edit or merge there before approval.

## Review Focus

1. Delete/move/rename from tab 1 after tab 2 opened B: acts on A only, even though ids overlap (Task 1).
2. Two tabs on the same folder: opening or rescanning it unchanged must not interrupt either (Task 1).
3. Back pressed while a delete, move or page load is in flight: late answers must not alter the new folder's grid or counts (Task 2).
4. Folder names with spaces, `&`, `#`, `%`, `+` or accents, and BASE (`folder=`) (Tasks 1 and 2).
5. After a server restart, many thumbnail requests for an unlisted folder: exactly one scan (Task 1).

## Files

- `server.py`: Listing registry; every handler takes its folder from the request
- `static/app.js`: folder state, URL/history, listing requests
- `static/select.js`: folder in POSTs and report, late-answer guards
- `tests/test_server.py`: adapted helpers, new `MultiFolder` class
- `README.md`, `SESSION.md`: docs

---

### Task 1: Server keeps one listing per folder

**Produces (`server.py`):**
- `class Listing`: `root: Path`, `items: list[dict]`, `ver: int`
- `LISTINGS: dict[Path, Listing]` (under `LOCK`), `SCAN_LOCK`, `LAST: Path` (default for plain `/`), and `SCAN_VERSION` as the counter only. Remove `ROOT` and `ITEMS`
- `scan(root) -> Listing`; `get_listing(root) -> Listing` (scans under `SCAN_LOCK` with a second check if absent); `is_current(listing) -> bool`
- `get_item(listing, idx)`, `cache_key(root, item)`, `thumb_path(root, item)`, `preview_path(root, item)`, `drop_thumb(root, item)`, `make_thumb(root, item)`, `make_preview(root, item, wait=True)`, `warm(listing)`, `fetch(path, listing)`
- `folder` query parameter on `/api/items`, `/api/rescan`, `/api/report`, `/api/folders`, `/api/info`, `/media`, `/thumb`, `/preview`; `folder` field on `/api/move`, `/api/delete`, `/api/rename`

- [ ] **Step 1:** Create the worktree and branch, copy this plan into docs, and run `python3 -m unittest discover -s tests` for a green baseline.
- [ ] **Step 2:** Adapt the test helpers. `get` adds `folder=main` to the query and `post_json` adds it to a dict body, unless already present; add `raw=True`-style bypasses for tests of a missing folder. Replace uses of `server.ROOT/ITEMS/SCAN_VERSION` with `self.listing()`, i.e. `server.LISTINGS[self.root]`. `setUp` clears `LISTINGS`; `tearDown` clears it to stop warm threads.
- [ ] **Step 3:** Tests that rescan an unchanged folder only to make a `ver` stale (such as `test_stale_ver_is_409_and_touches_nothing`) must add a file first. Keep every other assertion.
- [ ] **Step 4:** Write `class MultiFolder(GalleryTestCase)` with `main/a.png` and a differing `other/a.png`:
  - `test_open_b_keeps_a_items_and_ver`: A's `/api/items` response is identical before and after opening B
  - `test_media_thumb_preview_follow_folder`: same id, different bytes per folder; A's still 200 after B opens
  - `test_delete_move_rename_touch_only_named_folder`: each returns 200 for A after B opens; B's directory is byte-identical
  - `test_ver_of_a_with_folder_b_is_409`: for all three POSTs, nothing touched
  - `test_rescan_a_leaves_b_ver`
  - `test_reopen_unchanged_keeps_ver_and_ids`, also after a rename and after a delete
  - `test_reopen_changed_bumps_ver`: for an added file, a removed file and a changed mtime
  - `test_missing_folder_400`, `test_invalid_folder_400` (`..`, `.hidden`, nonexistent, symlink leading outside) on every endpoint; non-string POST `folder` is 400
  - `test_names_needing_encoding`: folder `a & b #1 100% + ção`, and BASE as `folder=`
  - `test_concurrent_first_use_scans_once`: 20 threads, patched `os.scandir` counted, 1 scan
  - `test_info_default_is_last_opened`; `/api/info?folder=` and `/api/rescan` do not change it or `state.json`
  - `test_folders_with_deleted_current_lists_base`
  - `test_fetch_after_switch_still_makes_thumb_for_a`, and no thumbnail if A itself was replaced
  - `test_warm_stops_when_other_folder_scanned`
  - `test_cache_key_unchanged`: equals the sha1 of the exact string above
- [ ] **Step 5:** Run them; they must fail because of the missing behaviour.
- [ ] **Step 6:** Implement. Each handler resolves its folder once and passes that `Listing` down; nothing reads a global current folder. Batch and rename check `LISTINGS.get(root)` and `ver` while holding `LOCK`, and never scan while holding it. An unchanged scan returns the existing listing and starts warm-up only if that listing is not already being warmed. `main()` sets `LAST` from `state.json` and scans it.
- [ ] **Step 7:** Full suite green, and `grep -nE '\b(ROOT|ITEMS)\b' server.py` prints nothing.
- [ ] **Step 8:** Commit `feat(server): keep one listing per folder`.

### Task 2: Page keeps its own folder

**Consumes:** the Task 1 API. **Produces (`app.js`):** `let folder` (relative path, `''` = BASE, `null` = not loaded) and `async openFolder(path, {history: 'push'|'replace'|'none', scan: bool})`.

- [ ] **Step 1:** `app.js` requests: `folder` goes in `url()`, `/api/items`, `/api/rescan`, `/api/folders`, always through `encodeURIComponent` or `URLSearchParams`. `loadMore` does nothing while `folder === null`, and treats a non-OK response as an error to show instead of reading `r.items`.
- [ ] **Step 2:** `openFolder` gets the canonical `path` from the server, and only then sets `folder`, title, URL and calls `reset()`. A navigation counter lets the latest call win. On load: use the URL's `folder` with `replace`, else `/api/info`'s default. The picker uses `push` with `scan: true`; `popstate` uses `none`.
- [ ] **Step 3:** Folder changes close every overlay: lightbox, picker (`closeMv`), `closeConfirm?.(false)`, `closeRename?.()`, `closeReport?.()`, selection. A late `/api/folders` answer must not reopen a closed picker.
- [ ] **Step 4:** Late answers. In `loadMore`, check `gen` first on both success and failure, and return without touching `loading` if it differs (today it clears the new load's flag). Rescan captures the folder and resets only if still on it.
- [ ] **Step 5:** `select.js`: `batch` and rename capture `folder`, `ver` and `gen` at call time and send `folder`. If `gen` changed, `batch` still reports the result but skips `dropItem`. The report request sends `folder`.
- [ ] **Step 6:** Browser test, headless Chromium (already in `~/.cache/ms-playwright`; driver script stays in the scratchpad), on a temp media folder. Each line must pass:
  1. Tab 1 on A, tab 2 opens B: tab 1 scrolls to the end, opens the lightbox, searches, sorts and rescans, always showing A, with no toast
  2. Tab 1 deletes, moves and renames: only A's files change on disk
  3. Reload and Duplicate keep each tab's folder; plain `/` opens the last one chosen
  4. Back/Forward between A and B, including with each overlay and a selection open
  5. Back during a delayed delete and a delayed page load: B's grid and count are correct
  6. Both tabs on A: open/rescan unchanged does not interrupt; adding a file then rescanning in tab 1 gives tab 2 the toast
  7. The special-character folder works for grid, lightbox, reload and delete
  8. Deleted folder in the URL: `Folder not found`, picker works
- [ ] **Step 7:** Commit `feat(ui): give each tab its own folder`.

### Task 3: Docs and release

- [ ] **Step 1:** Update `README.md` (per-tab folders, Remembered folder, a diagram) and `SESSION.md` (API, model, limitations). Note that an iPhone Home Screen icon added from `/?folder=A` may always open A; add it from plain `/` to resume the last folder.
- [ ] **Step 2:** Full test suite, then one code review of the branch diff. Fix confirmed findings. Commit `docs: per-tab folders`.
- [ ] **Step 3:** Manual trial: run the worktree on port 8811 against `/mnt/c/Users/rafavcc/iCloudDrive/MEGA`, with `XDG_CACHE_HOME` in the scratchpad. User tries two tabs and iPhone + PC. Deletes there are real.
- [ ] **Step 4:** After the user approves: merge to `main` and immediately `systemctl --user restart app-civitai`, since JS goes live on merge but Python only on restart. Tabs already open need one reload. Push only if asked.
- [ ] **Step 5:** Check `systemctl --user is-active app-civitai`, the journal for tracebacks, and two folders over `/api/items`. Rollback: revert the merge and restart; no data or cache migration is involved.

## Verification summary

- `python3 -m unittest discover -s tests`: all pass, including `MultiFolder`
- The eight browser checks of Task 2
- Original report: tab 1 on A, tab 2 opens B, tab 1 keeps working on A with no toast

**Recommended execution:** native, in this session. Task 2 depends closely on Task 1 and there are only three tasks; the review in Task 3 covers the whole branch.
