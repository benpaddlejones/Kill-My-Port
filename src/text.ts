/**
 * Makes text from a running program safe to place inside a Markdown code block.
 *
 * Command lines and terminal names are set by other programs, so they can contain backticks that
 * would close the block early and let the rest be read as Markdown. Backticks become apostrophes,
 * line breaks become spaces, and very long text is shortened.
 *
 * @param text The text to clean, such as a command line.
 * @param maxLength The longest result to return, including the ellipsis.
 * @return Text that cannot end a code block or start a new line of Markdown.
 */
export function sanitizeForCodeBlock(text: string, maxLength = 500): string {
  const clean = text.replace(/`/g, "'").replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '');
  return clean.length > maxLength ? `${clean.slice(0, maxLength - 1)}…` : clean;
}
