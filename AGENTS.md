# Working on Context Router

- Keep the Pi extension at `index.ts` and the OpenCode V2 server and footer at `opencode/index.ts` and `opencode/tui.tsx`. Both hosts load from the repository root. Preserve the Pi manifest, OpenCode exports and package file list together.
- Shared routing lives in `policy.ts`, `classifier.ts` and `worker.py`. Keep tool permissions with the host. Side tasks share files but their messages and tool results must stay out of later main requests. Fresh requests get only the user's text and no tools.
- Run `npm ci` at the root and `npm ci --prefix opencode` for OpenCode. Run `npm run check && npm test`, then `npm --prefix opencode run check && npm --prefix opencode test`. For the terminal clients run `npm run check:clients && npm run test:clients`.
- For host tests on an Apple Silicon Mac, use `npm run smoke` after Pi setup. For OpenCode run `npm --prefix opencode run build`, `sh opencode/dist/setup.sh` and `npm --prefix opencode run smoke`. Use disposable profiles and a loopback provider. Never use real account prompts for a smoke test.
