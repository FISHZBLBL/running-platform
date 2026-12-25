/** One recognition generation per editor instance. Late async work can never write into a newer draft. */
export function createRecognitionSession() {
  let generation = 0;
  return {
    begin() {
      const token = ++generation;
      return () => token === generation;
    },
    invalidate() { generation += 1; }
  };
}