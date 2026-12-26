# Setup server-context correction

## Symptom and cause

`/server setup` could reply **Use setup inside a server** even when invoked in a
server. Discord.js exposes `interaction.guild` and `interaction.channel` through
its caches. A valid server interaction can contain a guild ID while one or both
cached objects are absent. The previous setup guard rejected this state before
attempting to fetch the server.

The fix resolves missing server and channel objects using the current interaction
IDs. It verifies their identities, fetches the invoking member's current
Administrator permission, and performs the existing Message Content Intent check
before creating or changing a setup draft. An inaccessible server or channel now
produces a distinct recovery message. Direct messages remain unsupported.

The interaction error boundary now logs a fixed processing stage, a known error
reason/code when available, and whether guild/channel context exists. It does not
log tokens, raw error messages, stacks, member identifiers, or command inputs.

Setup acknowledgements and the runtime's error, busy, ping, and stale-panel
responses use Discord's Ephemeral message flag. Deferred response edits retain
their existing visibility. Other feature handlers are outside this targeted
deprecation cleanup.

## Local verification

Regression coverage uses real Discord.js interaction objects with simulated REST
boundaries to exercise missing caches, genuine direct messages, inaccessible or
mismatched server/channel results, Administrator revocation, and channel fallback.
Error-boundary tests cover initial, deferred, and follow-up responses, along with
redacted diagnostics and response failures. All 309 tests passed, including 27
new regressions. The TypeScript build, lint/type check, whitespace check, and
changed-file credential/generated-output scan passed. Live Discord behavior still
requires verification after the operator installs and restarts this update.

## Install after merging

Stop the running bot with Ctrl+C in its terminal, then use the existing checkout:

```powershell
Set-Location 'C:\Users\elija\OneDrive\Desktop\SekkaSWCodex'
git switch main
git pull --ff-only origin main
npm.cmd run build
node --env-file=.env dist/src/runtime/main.js
```

Run `/server setup` in the intended server and continue the saved draft or start
setup normally. This correction changes no migrations, dependencies, or slash
command definitions, so a build and bot restart are sufficient after pulling it.
