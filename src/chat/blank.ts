/**
 * Whether the composer holds nothing he typed, so it can be emptied for the CSS placeholder.
 * `text` is the box's text, `breaks` its `<br>` elements, `chips` whether any inline chip stands in it.
 * One line break alone is the browser's placeholder (left after deleting everything); two or more are
 * blank lines he typed (Shift+Enter in an empty box writes the line and its placeholder), which stay.
 */
export function isBlank(text: string, breaks: number, chips: boolean) {
  if (chips || text.trim()) return false;
  return (text.match(/\n/g)?.length ?? 0) + breaks <= 1;
}
