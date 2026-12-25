# Working on Context Router

- Keep the Pi extension at `index.ts` and the OpenCode V2 server and footer at `opencode/index.ts` and `opencode/tui.tsx`. Both hosts load from the repository root. Preserve the Pi manifest, OpenCode exports and package file list together.
- Shared routing lives in `policy.ts` and `portable.ts`. Fresh installs use built-in rules. HTTP, Pi registry and Laya MLX classifiers are optional. Keep tool permissions with the host. Side tasks share files but their messages and tool results must stay out of later main requests. Fresh requests get only the user's text and no tools.
- Run `npm ci` at the root and `npm ci --prefix opencode` for OpenCode. Run `npm run check && npm test`, then `npm --prefix opencode run check && npm --prefix opencode test`. For the terminal clients run `npm run check:clients && npm run test:clients`.
- Run `npm run smoke` for Pi. For OpenCode on macOS run `npm --prefix opencode run build` then `npm --prefix opencode run smoke`. Append `-- --laya` to each smoke test for an existing compatible Laya installation. Use disposable profiles and a loopback provider. Never use real account prompts for a smoke test.
