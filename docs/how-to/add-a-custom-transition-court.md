# How to Add a Custom Transition Court

Transition courts enforce pre-transition write scope (`validateWriteScope`) and post-transition verification (`verifyPostTransition`) without modifying the core POWL orchestrator.

## 1. Implement `TransitionCourtAdapter`

Create a module under `src/adapters/`:

```ts
import type { CourtVerdict, ExitCode, TransitionCourtAdapter } from "./types.ts";

export class MyCustomCourt implements TransitionCourtAdapter {
  readonly name = "my-custom-court";

  async validateWriteScope(files: string[]): Promise<ExitCode> {
    return files.every((f) => !f.startsWith("vendor/")) ? 0 : 1;
  }

  async verifyPostTransition(workspaceDir: string): Promise<CourtVerdict> {
    // Run a real check; never return ALIVE without witnessed execution.
    return {
      exitCode: 0,
      standing: "ALIVE",
      diagnostics: [],
      artifactDigests: {}
    };
  }
}
```

## 2. Register and Compose into `runFoundryLoop`

Pass your court in the `courts` array of `runFoundryLoop({ source, courts: [new MyCustomCourt()], ... })` or wire it into `buildAdapterRegistry` in `src/adapters/index.ts`.

## 3. Add a Chicago-Style Anti-Vacuity Test

Verify both arms in `test/`:
1. A broken workspace causes `verifyPostTransition` to return `{ exitCode: 1, standing: "REFUSED" }`.
2. A fixed workspace returns `{ exitCode: 0, standing: "ALIVE" }`.
