/// One device check's result, as the screen shows it and the local test setup's
/// log carries it (ov-2053). `text` is what the walks compare
/// (scripts/signin-verdict.mjs), so a refusal's is the bare word, such as
/// `no_provider`; the platform's own words are apart, in `detail`.
///
/// No React Native imports: the Node tests run it.

export type Result = { ok: boolean; text: string; detail?: string }

const words = (error: unknown): string => String((error as Error)?.message ?? error)

export async function resultOf(check: () => Promise<string>): Promise<Result> {
  try {
    return { ok: true, text: await check() }
  } catch (error) {
    const cause = (error as Error)?.cause
    return { ok: false, text: words(error), ...(cause ? { detail: words(cause) } : {}) }
  }
}

export const shown = ({ text, detail }: Result): string => detail ? `${text} (${detail})` : text
