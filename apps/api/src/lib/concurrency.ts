/**
 * Run async work over a list with a hard concurrency bound. Aggregation routes
 * use this to keep upstream fan-out predictable (spec 5.11: bounded
 * concurrency, no unbounded N+1).
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  const effectiveLimit = Math.max(1, Math.min(limit, items.length))
  let cursor = 0

  async function run(): Promise<void> {
    for (;;) {
      const index = cursor
      cursor += 1
      if (index >= items.length) return
      const item = items[index]
      if (item === undefined) continue
      results[index] = await worker(item, index)
    }
  }

  await Promise.all(
    Array.from({ length: effectiveLimit }, () => run()),
  )
  return results
}
