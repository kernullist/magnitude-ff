/** The most models offered to start with. */
const MAXIMUM_CHOICES = 3

/** What choosing a model to start with reads of a recommendation, in the order the service recommends them. */
export interface StartingCandidate {
  /** Whether the quant chosen for this computer reaches the target speed. */
  readonly meetsTarget: boolean
  /** The chosen quant's estimated decode speed; null where this computer can't measure one. */
  readonly speed: number | null
}

/**
 * The models to start with, best first: those that reach the target speed, as the service ranks them; where none does,
 * the fastest; where no speed can be measured, those that fit. `candidates` are the recommendations whose chosen quant
 * fits, has room to download and is measured.
 */
export const startingChoices = <A>(
  candidates: readonly A[],
  read: (candidate: A) => StartingCandidate,
): { readonly choices: readonly A[]; readonly speedUnknown: boolean } => {
  const fast = candidates.filter((candidate) => read(candidate).meetsTarget)
  if (fast.length > 0) return { choices: fast.slice(0, MAXIMUM_CHOICES), speedUnknown: false }
  const measured = candidates
    .filter((candidate) => read(candidate).speed !== null)
    .sort((left, right) => (read(right).speed ?? 0) - (read(left).speed ?? 0))
  if (measured.length > 0) return { choices: measured.slice(0, MAXIMUM_CHOICES), speedUnknown: false }
  return { choices: candidates.slice(0, MAXIMUM_CHOICES), speedUnknown: candidates.length > 0 }
}
