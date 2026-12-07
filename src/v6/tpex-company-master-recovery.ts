/**
 * Read-only, bounded recovery of the same official company master.
 * No alternate universe, stale substitution, or relaxed coverage gate.
 */
export async function loadTpexCompanyMasterWithRetry<T>(
  load: () => Promise<T[]>,
  minimum: number,
  pause: () => Promise<void> = () => new Promise(resolve => setTimeout(resolve, 250)),
): Promise<T[]> {
  const errors: string[] = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const rows = await load();
      if (rows.length < minimum) throw new Error(`ordinary-stock universe only ${rows.length}/${minimum}`);
      return rows;
    } catch (error) {
      errors.push(`attempt ${attempt}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (attempt === 1) await pause();
  }
  throw new Error(`MOPSFIN TPEx company master unavailable: ${errors.join("; ")}`);
}
