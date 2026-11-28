# Two heavy slots side by side (rule 32, amended by the owner 11-27)

At most TWO heavy / Chrome slots run at once, and the advisor assigns both. You don't export anything: isolation is built in.

## Once, before both slots start (serialized)
```
cd <any worktree>/xpizza-functions && node tools/emu-cache.js prepare
```
- It downloads, or replaces, any emulator jar (database, firestore, storage) whose size or md5 does not match the installed CLI's own expected values.
- It runs one at a time behind a lock in the cache, and does nothing when the cache is already good.
- `heavy.sh` REFUSES to start while `node tools/emu-cache.js check` fails. The Firebase CLI copies jars into the SHARED `~/.cache/firebase/emulators` with no atomic publish, so two cold slots must never download at once.

## What is already isolated (you do nothing)
- **Emulators:** every `node tools/emulator-run.js …` run takes its own slot from `tools/emu-alloc.js`: 40 slots, each owned by a kernel-held sentinel socket.
  - All 11 listeners (ui, hub, logging, functions, eventarc, tasks, firestore + websocket, database, auth, storage) come from that slot's bands.
  - The data and discovery dirs are per run.
  - Two concurrent runs never share a slot (emu-alloc.test cell 7).
- **Chrome:** every launch, checked one by one from the syntax tree by emulator-ports.guard cell 2b (the launch count is pinned), uses `--remote-debugging-port=0` (the kernel picks the port) and exactly one per-run `mkdtemp` profile.

## What each slot must do
1. **Use its own worktree.** The emulator locks (`firebase.emulator.*.json`) and heavy.sh's orphan reap are per worktree, so two slots in ONE worktree would collide.
2. **Never set `XPIZZA_EMU_PORT_OFFSET`.** It is a manual pin that refuses rather than shares; let the allocator pick.
3. **Give each slot its own `LOGROOT`** (e.g. `LOGROOT=$SCRATCH/<lane>-<slot>`).
4. **Keep the load gate:** < 25 before each step, and a 1-min load > 45 is UNTRUSTED. The gate sees both slots, so while the load stays ≥ 25, the later slot waits.
5. **Out-of-slot lanes:** while two slots are held, run only single-file checks under 30 s, and only when the 1-min load is < 10.

## A new Chrome launch
Give it `'--remote-debugging-port=0'` (if it needs a debug port at all) and `` `--user-data-dir=${dir}` ``, where `dir` only ever holds a `mkdtemp(Sync)` result (or `path.join(<that>, '<name>')`). Remove the dir when Chrome closes. Then bump `LAUNCHES` in emulator-ports.guard cell 2b.
