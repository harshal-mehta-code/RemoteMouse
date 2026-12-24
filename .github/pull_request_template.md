## What and why

<!-- What does this change, and what problem does it solve? -->

## Testing

<!-- How did you verify this? For input changes, say which apps you tested in. -->

- [ ] `npm run typecheck` passes
- [ ] `npm test` passes

## Cross-platform

Input works differently on each OS, so a change tried on one platform can
silently do nothing on another.

- [ ] Works on macOS, or is not platform-specific
- [ ] Works on Windows, or is not platform-specific
- [ ] If parity isn't possible, the fallback is meaningful and documented

## Protocol changes

- [ ] Not applicable
- [ ] `web/shared/protocol.ts` and `crates/core/src/protocol.rs` agree, and the
      server validates anything new
