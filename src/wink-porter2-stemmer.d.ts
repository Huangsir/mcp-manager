/**
 * Types for `wink-porter2-stemmer`, which publishes none.
 *
 * The package is CommonJS and exports one function: a word goes in, its
 * Porter2 stem comes out. `mcp-search.ts` is its only reader.
 */
declare module 'wink-porter2-stemmer' {
  /**
   * Reduce one English word to its Porter2 stem: the part its inflected forms
   * share (`issues` and `issue` both give `issu`).
   * @param word - a lower-case word; one the algorithm does not recognise,
   *   such as `v2` or `base64`, comes back unchanged.
   * @returns the stem.
   */
  const stemmer: (word: string) => string
  export default stemmer
}
