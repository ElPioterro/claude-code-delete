import type { Register } from 'claude-code'

// Deletes every local file of session $1 (transcript, file history, todos,
// debug log, scratchpad, prompt-history lines). Runs after /clear, so the
// old session is no longer being written.
const WIPE = `
set -u
C="$HOME/.claude"; ID="$1"
[[ "$ID" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || { echo "bad session id"; exit 1; }
n=0
while IFS= read -r f; do [ -n "$f" ] && rm -rf -- "$f" && n=$((n+1)); done < <(
  find "$C/projects" -maxdepth 2 \\( -name "$ID.jsonl" -o -name "$ID" \\) 2>/dev/null
  for d in file-history session-env todos debug; do ls -d "$C/$d/$ID"* 2>/dev/null; done
  for t in /private/tmp /tmp; do ls -d "$t/claude-$(id -u)"/*/"$ID" "$t/claude-$(id -u)/cache-break-state-$ID.json" 2>/dev/null; done
)
if [ -f "$C/history.jsonl" ]; then
  grep -v "\\"sessionId\\":\\"$ID\\"" "$C/history.jsonl" > "$C/history.jsonl.tmp"; mv "$C/history.jsonl.tmp" "$C/history.jsonl"
fi
echo "$n"
`

// /delete has to run /clear, and /clear saves the new session as a chat titled
// "/clear" even if nothing is ever typed in it. This removes such leftovers:
// transcripts whose /clear was run by this plugin and that hold no prompt or
// reply since. With $1, that session alone, once it has been left (in the
// background, after the engine's last writes); without, every one untouched for
// a minute. A session open in a running Claude Code is never removed.
const SWEEP = `
set -u
C="$HOME/.claude"; ID="\${1:-}"
sweep() {
  if [ -n "$ID" ]; then sleep 2; set -- -name "$ID.jsonl"; else set -- -name '*.jsonl' -mmin +1; fi
  find "$C/projects" -mindepth 2 -maxdepth 2 "$@" -size -33k 2>/dev/null | while IFS= read -r f; do
    id="$(basename "$f" .jsonl)"
    grep -qE "^[{]\\"pid\\":[0-9]+,\\"sessionId\\":\\"$id\\"" "$C"/sessions/*.json 2>/dev/null && continue
    grep -F '<command-name>/clear</command-name>' "$f" | grep -qF '"origin":{"kind":"plugin","name":"delete-session"}' || continue
    [ "$(grep -c '"type":"user","message"' "$f")" -eq 2 ] || continue
    grep -q '"type":"assistant"' "$f" && continue
    rm -f -- "$f"
  done
}
sweep </dev/null >/dev/null 2>&1 &
`

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'delete',
      description: "Delete this chat's local files and start a fresh chat",
    })
    await $.process.run(['bash', '-c', SWEEP, 'sweep'])
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    // `clear` is /delete's own wipe or the person's /clear; `unload` ends nothing.
    if (e.reason !== 'clear' && e.reason !== 'unload') {
      await $.process.run(['bash', '-c', SWEEP, 'sweep', e.sessionId])
    }
    return next(e)
  })

  on('command.run', { command: 'delete' }, async $ => {
    const oldId = await $.session.id()
    // /clear can't run from inside this command's own hook (it would wait on
    // itself), so run it right after this hook has returned.
    $.clock.after(50, async () => {
      await $.command.run({ command: 'clear' })
      const r = await $.process.run(['bash', '-c', WIPE, 'wipe', oldId])
      await $.ui.toast(
        r.exitCode === 0
          ? `Previous chat deleted from disk (${r.stdout.trim()} items).`
          : `Deleting the previous chat failed: ${(r.stderr || r.stdout).trim()}`,
      )
    })
    return { text: 'Deleting this chat and starting a fresh one…', isTextDisplayOnly: true }
  })
}
