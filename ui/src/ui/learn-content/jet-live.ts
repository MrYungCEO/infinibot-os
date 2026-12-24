/** Jet marks a finished step with [[done:<id>]] in its reply; strip the marks and report the ids. */
const MARK = /\[\[done:([\w.-]+)\]\]/g;
export function parseProgress(text: string): { text: string; done: string[] } {
  const done: string[] = [];
  const clean = text
    .replace(MARK, (_m, id: string) => {
      done.push(id);
      return "";
    })
    .replace(/\[\[[^\]]*$/, "")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
  return { text: clean, done };
}
