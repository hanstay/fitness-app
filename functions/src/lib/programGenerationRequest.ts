// The inputs of a queued program generation: read off the callable's
// request.data by queueProgramGeneration.ts, stored on the "generating"
// placeholder as `request`, and read back off it by
// onProgramGenerationRequested.ts. Normalized at both ends, so a placeholder
// queued without inputs (onboarding, the dashboard) runs with the defaults.
import { validTimeZone } from "./timeZone";

export interface ProgramGenerationRequest {
  // The check-in "Start my next phase now" checkbox (see decideRegen in
  // programDecisions.ts).
  force: boolean;
  timeZone?: string;
}

export function toProgramGenerationRequest(raw: unknown): ProgramGenerationRequest {
  const data = raw as { force?: unknown; timeZone?: unknown } | null | undefined;
  const timeZone = validTimeZone(data?.timeZone);
  return { force: data?.force === true, ...(timeZone ? { timeZone } : {}) };
}
