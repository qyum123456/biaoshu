export async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  onSettled?: (item: T, index: number, result: R | undefined) => Promise<void>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  const limit = Math.max(1, Math.min(items.length || 1, Math.floor(concurrency) || 1));
  let nextIndex = 0;
  let failure: unknown;

  const runWorker = async () => {
    while (!failure) {
      const index = nextIndex++;
      if (index >= items.length) return;
      let result: R | undefined;
      try {
        result = await worker(items[index], index);
        results[index] = result;
      } catch (error) {
        failure ||= error;
      } finally {
        try {
          await onSettled?.(items[index], index, result);
        } catch (error) {
          failure ||= error;
        }
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  if (failure) throw failure;
  return results;
}
