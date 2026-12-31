/**
 * The contract as a client's browser gets it: without its complete hidden comments (<!-- ... -->), and otherwise letter
 * for letter as given (tracker line 308, Q14 row 1). For the copy on the screen only. The stored text is what was signed:
 * its hash, the signing and the signed PDF never go through here.
 *
 * It reads the text as a browser does, so comment marks in an attribute, a style, a title or plain text stay. In doubt it
 * leaves more, never less: a comment that is not closed takes nothing away, so no words of a contract can be lost here.
 * (withoutComments, for client updates, does the opposite.)
 */
const RAW = /^(?:script|style|title|textarea|xmp|iframe|noembed|noframes)$/;
const TAG_NAME = /<(\/?)([a-z][^\t\n\f\r />]*)/iy;
/** One attribute, with what stands before it. A quote that is not closed runs to the end. */
const ATTRIBUTE = /[\t\n\f\r /]*=?[^\t\n\f\r />=]*(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\t\n\f\r >"'][^\t\n\f\r >]*)?)?/y;
/** From the opening mark: <!--> and <!---> are complete too, and --!> closes like -->. */
const COMMENT = /<!--(?:-?>|[\s\S]*?--!?>)/y;

/** Where `pattern` ends when it stands at `at`, or -1. */
function endOf(pattern: RegExp, html: string, at: number): number {
  pattern.lastIndex = at;
  return pattern.test(html) ? pattern.lastIndex : -1;
}

/** Would the text on both sides of a comment become a tag, a comment or a character (&amp;) once they touch? */
const wouldJoin = (before: string, after: string) =>
  (before.endsWith("<") && /^[a-z!/?]/i.test(after)) || (/&[#\w]*$/.test(before.slice(-40)) && /^[#\w;]/.test(after));

export function withoutCompleteComments(html: string): string {
  let shown = "";
  /** Everything before this has been kept or left out. */
  let from = 0;
  let at = html.indexOf("<");
  const unended = new Set<string>();

  while (at >= 0) {
    let next = at + 1;
    if (html.startsWith("<!--", at)) {
      next = endOf(COMMENT, html, at);
      if (next < 0) break;
      shown += html.slice(from, at);
      if (wouldJoin(shown, html.slice(next, next + 1))) shown += "<!---->";
      from = next;
    } else if (/^<(?:[!?]|\/[^a-z])/i.test(html.slice(at, at + 3))) {
      // A doctype, a CDATA part, or another mark that ends at the first ">".
      const close = html.startsWith("<![CDATA[", at) ? "]]>" : ">";
      const end = html.indexOf(close, at + 2);
      if (end < 0) break;
      next = end + close.length;
    } else {
      TAG_NAME.lastIndex = at;
      const tag = TAG_NAME.exec(html);
      if (tag) {
        next = TAG_NAME.lastIndex;
        while (next < html.length && html[next] !== ">") next = endOf(ATTRIBUTE, html, next);
        if (next >= html.length) break;
        next++;
        const name = tag[2].toLowerCase();
        if (!tag[1] && name === "plaintext") break;
        if (!tag[1] && RAW.test(name) && !unended.has(name)) {
          // Up to its closing tag this is no markup. Without one, nothing after it is shown anyway.
          const close = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, "gi");
          close.lastIndex = next;
          const end = close.exec(html);
          if (!end) unended.add(name);
          // A script in a comment in a script: where that ends is in doubt, so the rest stays as it is.
          else if (name === "script" && /<!--[\s\S]*<script/i.test(html.slice(next, end.index))) break;
          else next = end.index;
        }
      }
    }
    at = html.indexOf("<", next);
  }
  return shown + html.slice(from);
}
