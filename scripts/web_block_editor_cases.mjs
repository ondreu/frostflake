// Notes, what a person does to them, and the exact bytes (and the blocks in sight)
// that must come of it. `c(name, note, keys and clicks, bytes, blocks, blocks after reopening)`.
const P = "# T\n\nalpha beta gamma\n\nsecond line here\n";
export const cases = [];
const c = (name, src, run, want, shows, reopened = shows) => cases.push({ name, src, run, want, shows, reopened });
// typing
c("type fast end", P,
  async (r) => { await r.click(1); await r.type(" příliš žluťoučký kůň úpěl"); }, P.replace("gamma", "gamma příliš žluťoučký kůň úpěl"));
c("type mid", P,
  async (r) => { await r.click(1, 5); await r.type("XYZ", 5); }, P.replace("alpha", "alphaXYZ"));
c("type across saves", P,
  async (r) => { await r.click(1); await r.type(" one two three four five six seven eight nine ten eleven twelve thirteen", 45); }, P.replace("gamma", "gamma one two three four five six seven eight nine ten eleven twelve thirteen"));
c("enter end type", P,
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("new"); }, P.replace("gamma\n", "gamma\n\nnew\n"));
c("enter wait type", P,
  async (r) => { await r.click(1); await r.type("!"); await r.press("Enter"); await r.wait(1500); await r.type("new"); }, P.replace("gamma\n", "gamma!\n\nnew\n"));
c("paras fast", P,
  async (r) => { await r.click(2); await r.press("Enter"); await r.type("aa\nbb\ncc"); }, P + "\naa\n\nbb\n\ncc\n", ["h1:T", "paragraph:alpha beta gamma", "paragraph:second line here", "paragraph:aa", "paragraph:bb", "paragraph:cc"]);
c("paras slow", P,
  async (r) => { await r.click(1); await r.press("Enter"); for (const l of ["aa","bb","cc"]) { await r.type(l, 60); await r.wait(700); if (l!=="cc") await r.press("Enter"); await r.wait(700);} }, P.replace("gamma\n", "gamma\n\naa\n\nbb\n\ncc\n"));
c("split mid", P,
  async (r) => { await r.click(1, 5); await r.press("Enter"); await r.type("Q"); }, P.replace("alpha beta", "alpha\n\nQ beta"));
c("split then back", P,
  async (r) => { await r.click(1, 5); await r.press("Enter", "Backspace"); }, P);
// The empty line made above the text is one in the note too (user, December 23).
c("enter start", P,
  async (r) => { await r.click(1, 0); await r.press("Enter"); await r.type("x"); }, P.replace("alpha", "\nxalpha"));
c("backspace joins", P,
  async (r) => { await r.click(2, 0); await r.press("Backspace"); await r.type("+"); }, "# T\n\nalpha beta gamma+second line here\n");
c("delete joins", P,
  async (r) => { await r.click(1); await r.press("Delete"); await r.type("+"); }, "# T\n\nalpha beta gamma+second line here\n");
c("backspace fast many", P,
  async (r) => { await r.click(2, 3); for (let i=0;i<8;i++) await r.press("Backspace"); }, "# T\n\nalpha beta gond line here\n");
// The first # heading is the note's title, not a block of its text (user, December 23): it stays one.
c("title backspace start", P,
  async (r) => { await r.click(0, 0); await r.press("Backspace"); }, P);
c("heading backspace start", P.replace("# T", "## T"),
  async (r) => { await r.click(0, 0); await r.press("Backspace"); }, "T\n\nalpha beta gamma\n\nsecond line here\n");
// marks
c("bold sel", P,
  async (r) => { await r.click(1, 6); await r.press("Shift+End","ControlOrMeta+b"); }, P.replace("beta gamma", "**beta gamma**"));
c("bold+italic", P,
  async (r) => { await r.click(1, 6); for(let i=0;i<4;i++) await r.press("Shift+ArrowRight"); await r.press("ControlOrMeta+b","ControlOrMeta+i"); }, P.replace("beta", "***beta***"));
c("bold italic overlap", P,
  async (r) => { await r.click(1, 0); for(let i=0;i<10;i++) await r.press("Shift+ArrowRight"); await r.press("ControlOrMeta+b"); await r.click(1,6); await r.press("Shift+End"); await r.press("ControlOrMeta+i"); }, P.replace("alpha beta gamma", "**alpha *beta*** *gamma*"), ["h1:T","paragraph:alpha beta gamma","paragraph:second line here"]);
c("bold trailing space", P,
  async (r) => { await r.click(1, 0); for(let i=0;i<6;i++) await r.press("Shift+ArrowRight"); await r.press("ControlOrMeta+b"); }, P.replace("alpha beta", "**alpha** beta"), ["h1:T","paragraph:alpha beta gamma","paragraph:second line here"]);
c("type bold stored", P,
  async (r) => { await r.click(1); await r.type(" "); await r.press("ControlOrMeta+b"); await r.type("bold"); await r.press("ControlOrMeta+b"); await r.type(" plain"); }, P.replace("gamma", "gamma **bold** plain"));
c("type bold in new para", P,
  async (r) => { await r.click(1); await r.press("Enter"); await r.press("ControlOrMeta+b"); await r.type("bold"); await r.press("ControlOrMeta+b"); await r.type(" plain"); }, P.replace("gamma\n", "gamma\n\n**bold** plain\n"));
c("type bold slow", P,
  async (r) => { await r.click(1); await r.type(" "); await r.press("ControlOrMeta+b"); await r.type("bold wide and long words here", 60); await r.press("ControlOrMeta+b"); await r.type(" plain", 60); }, P.replace("gamma", "gamma **bold wide and long words here** plain"));
c("typed md bold", P,
  async (r) => { await r.click(1); await r.type(" **bold** plain"); }, P.replace("gamma", "gamma **bold** plain"), ["h1:T","paragraph:alpha beta gamma bold plain","paragraph:second line here"]);
c("typed md bold slow", P,
  async (r) => { await r.click(1); await r.type(" **bold words** plain *it* `code` ~~no~~ ==hi== end", 70); }, P.replace("gamma", "gamma **bold words** plain *it* `code` ~~no~~ ==hi== end"), ["h1:T","paragraph:alpha beta gamma bold words plain it code no hi end","paragraph:second line here"]);
c("unbold", "x **bold** y\n",
  async (r) => { await r.click(0, 2); for(let i=0;i<4;i++) await r.press("Shift+ArrowRight"); await r.press("ControlOrMeta+b"); }, "x bold y\n");
c("toggle bold thrice", P,
  async (r) => { await r.click(1, 6); for(let i=0;i<4;i++) await r.press("Shift+ArrowRight"); await r.press("ControlOrMeta+b","ControlOrMeta+b","ControlOrMeta+b"); }, P.replace("beta", "**beta**"));
c("type inside bold end", "x **bold** y\n",
  async (r) => { await r.click(0, 6); await r.type("er"); }, "x **bolder** y\n");
c("delete bold text", "x **bold** y\n",
  async (r) => { await r.click(0, 6); for(let i=0;i<4;i++) await r.press("Backspace"); }, "x  y\n");
c("split in bold", "x **bold** y\n",
  async (r) => { await r.click(0, 4); await r.press("Enter"); await r.type("Z"); }, "x **bo**\n\n**Zld** y\n");
// block md
c("typed heading", P,
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("## Head"); }, P.replace("gamma\n", "gamma\n\n## Head\n"), ["h1:T","paragraph:alpha beta gamma","h2:Head","paragraph:second line here"]);
c("typed heading slow", P,
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("## Head of it all", 120); await r.press("Enter"); await r.type("body", 80); }, P.replace("gamma\n", "gamma\n\n## Head of it all\n\nbody\n"));
c("typed bullets fast", P,
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("- one\ntwo\nthree"); }, P.replace("gamma\n", "gamma\n\n- one\n- two\n- three\n"));
c("typed bullets slow", P,
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("- one", 120); await r.press("Enter"); await r.type("two", 200);await r.press("Enter"); await r.type("three", 200); }, P.replace("gamma\n", "gamma\n\n- one\n- two\n- three\n"));
c("typed numbers", P,
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("1. one\ntwo\nthree", 30); }, P.replace("gamma\n", "gamma\n\n1. one\n2. two\n3. three\n"));
c("typed tasks", P,
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("- [ ] one\ntwo\n\nafter", 30); }, P.replace("gamma\n", "gamma\n\n- [ ] one\n- [ ] two\n\nafter\n"));
c("typed quote", P,
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("> quoted", 60); }, P.replace("gamma\n", "gamma\n\n> quoted\n"));
c("md at start of para", P,
  async (r) => { await r.click(1, 0); await r.type("# ", 50); }, P.replace("alpha", "# alpha"));
c("bullet at start of para", P,
  async (r) => { await r.click(1, 0); await r.type("- ", 50); await r.type("Z"); }, P.replace("alpha", "- Zalpha"));
// lists
const L = "- one\n- two\n- three\n\nend\n";
c("list enter end", L,
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("new"); }, L.replace("two\n", "two\n- new\n"));
c("list enter mid", L,
  async (r) => { await r.click(1, 1); await r.press("Enter"); await r.type("X"); }, L.replace("two\n", "t\n- Xwo\n"));
c("list enter start", L,
  async (r) => { await r.click(1, 0); await r.press("Enter"); }, L.replace("- two", "- \n- two"));
c("list 5 fast", L,
  async (r) => { await r.click(1); await r.type("\na\nb\nc\nd\ne"); }, L.replace("two\n", "two\n- a\n- b\n- c\n- d\n- e\n"), ["bullet:one","bullet:two","bullet:a","bullet:b","bullet:c","bullet:d","bullet:e","bullet:three","paragraph:end"]);
c("list exit", L,
  async (r) => { await r.click(2); await r.press("Enter","Enter"); await r.type("out"); }, L.replace("three\n", "three\n\nout\n"));
c("list backspace start", L,
  async (r) => { await r.click(1, 0); await r.press("Backspace"); await r.wait(300); }, "- one\n\ntwo\n\n- three\n\nend\n");
c("list tab", L,
  async (r) => { await r.click(1); await r.press("Tab"); await r.type("Z"); }, L.replace("- two", "  - twoZ"));
c("list tab tab type fast", L,
  async (r) => { await r.click(1); await r.press("Enter","Tab"); await r.type("child"); await r.press("Enter"); await r.type("sib"); await r.press("Enter","Shift+Tab"); await r.type("up"); }, L.replace("two\n", "two\n  - child\n  - sib\n- up\n"));
c("nested enter", "- one\n  - kid\n- two\n",
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("kid2"); }, "- one\n  - kid\n  - kid2\n- two\n");
c("nested exit", "- one\n  - kid\n- two\n",
  async (r) => { await r.click(1); await r.press("Enter","Enter"); await r.type("up"); }, "- one\n  - kid\n- up\n- two\n");
c("task enter", "- [x] a\n- [ ] b\n",
  async (r) => { await r.click(0); await r.press("Enter"); await r.type("n"); }, "- [x] a\n- [ ] n\n- [ ] b\n");
c("ordered insert", "1. a\n2. b\n",
  async (r) => { await r.click(0); await r.press("Enter"); await r.type("n"); }, "1. a\n2. n\n2. b\n", ["number:a","number:n","number:b"]);
// quote
c("quote enter", "> q one\n\nend\n",
  async (r) => { await r.click(0); await r.press("Enter"); await r.type("two"); }, "> q one\n\ntwo\n\nend\n");
c("quote mid enter", "> q one\n\nend\n",
  async (r) => { await r.click(0, 1); await r.press("Enter"); await r.type("X"); }, "> q\n\n> X one\n\nend\n");
// code
const F = "```js\nlet a = 1;\nb\n```\n\nend\n";
c("code type", F,
  async (r) => { await r.click(0); await r.press("Enter"); await r.type("c = 2; // **x**"); }, F.replace("b\n", "b\nc = 2; // **x**\n"));
c("code bsp start", F,
  async (r) => { await r.click(0, 0); await r.press("Backspace"); }, F);
c("para bsp after code", F,
  async (r) => { await r.click(1, 0); await r.press("Backspace"); await r.type("Z"); }, F.replace("b\n", "bZ\n"));
// rule
c("bsp after rule", "a\n\n---\n\nb\n",
  async (r) => { await r.click(2, 0); await r.press("Backspace"); await r.wait(300); }, "a\n\n---\n\nb\n");
// undo
c("undo type", P,
  async (r) => { await r.click(1); await r.type(" word"); await r.press("ControlOrMeta+z"); }, P);
c("undo split", P,
  async (r) => { await r.click(1,5); await r.press("Enter"); await r.wait(300); await r.press("ControlOrMeta+z"); }, P);
c("undo redo", P,
  async (r) => { await r.click(1); await r.type(" word"); await r.press("ControlOrMeta+z"); await r.wait(200); await r.press("ControlOrMeta+Shift+z"); }, P.replace("gamma","gamma word"));
c("undo caret", P,
  async (r) => { await r.click(1,5); await r.type("QQ"); await r.wait(1300); await r.press("ControlOrMeta+z"); await r.wait(300); await r.type("!"); }, P.replace("alpha","alpha!"));
// paste
c("paste plain", P,
  async (r) => { await r.click(1,5); await r.paste("PP"); }, P.replace("alpha","alphaPP"));
c("paste lines", P,
  async (r) => { await r.click(1,5); await r.paste("l1\nl2\nl3"); }, P.replace("alpha beta","alphal1\n\nl2\n\nl3 beta"));
c("paste md", P,
  async (r) => { await r.click(1); await r.press("Enter"); await r.paste("## H\n\n- a\n- b\n\ntext **b**\n"); }, P.replace("gamma\n","gamma\n\n## H\n\n- a\n- b\n\ntext **b**\n"));
c("paste list in list", L,
  async (r) => { await r.click(1); await r.press("Enter"); await r.paste("x\ny"); }, L.replace("two\n","two\n- x\n- y\n"));
c("paste html", P,
  async (r) => { await r.click(1); await r.paste(" bold it", "<p> <b>bold</b> <i>it</i></p>"); }, P.replace("gamma", "gamma bold it"));
c("paste over sel", P,
  async (r) => { await r.click(1,0); for(let i=0;i<5;i++) await r.press("Shift+ArrowRight"); await r.paste("X"); }, P.replace("alpha","X"));
c("paste in code", F,
  async (r) => { await r.click(0); await r.paste("\nx\n\ny"); }, F.replace("b\n","b\nx\n\ny\n"));
// ime / dead keys
c("ime", P,
  async (r) => { await r.click(1); await r.compose(["ｎ","に","にほ","にほん"], "日本"); await r.type("x"); }, P.replace("gamma","gamma日本x"));
c("ime new para", P,
  async (r) => { await r.click(1); await r.press("Enter"); await r.compose(["ˇ"], "č"); await r.type("aj"); }, P.replace("gamma\n","gamma\n\nčaj\n"));
c("ime wait", P,
  async (r) => { await r.click(1); await r.type("x"); await r.compose(["に"], "に"); await r.compose(["に","にほ"], "二本"); await r.wait(1200); await r.type("y"); }, P.replace("gamma","gammaxに二本y"));
c("ime over bold", "x **bold** y\n",
  async (r) => { await r.click(0,6); await r.compose(["ˇ"], "č"); }, "x **boldč** y\n");
// crlf bom
c("crlf enter", "\uFEFFa\r\n\r\nb\r\n",
  async (r) => { await r.click(0); await r.press("Enter"); await r.type("n"); }, "\uFEFFa\r\n\r\nn\r\n\r\nb\r\n");
c("crlf list", "- a\r\n- b\r\n",
  async (r) => { await r.click(0); await r.press("Enter"); await r.type("n"); }, "- a\r\n- n\r\n- b\r\n");
// cross-unit
c("empty note", "",
  async (r) => { await r.type("hello\nworld"); }, "hello\n\nworld\n");
c("empty note slow", "",
  async (r) => { await r.type("# hello", 150); await r.press("Enter"); await r.wait(1300); await r.type("world", 100); }, "# hello\n\nworld\n");
c("soft break", P,
  async (r) => { await r.click(1); await r.press("Shift+Enter"); await r.type("soft"); }, P.replace("gamma", "gamma  \nsoft"));
c("links", "see [[Other|label]] and #tag ok\n",
  async (r) => { await r.click(0); await r.type("!"); }, "see [[Other|label]] and #tag ok!\n");
c("type wikilink", P,
  async (r) => { await r.click(1); await r.type(" [[c001]] x", 20); }, P.replace("gamma","gamma [[c001]] x"));
c("escapes", "a \\* b \\* c\n",
  async (r) => { await r.click(0, 5); await r.press("Enter"); }, "a \\* b\n\n\\* c\n");
c("type literal star", P,
  async (r) => { await r.click(1); await r.type(" 5 * 3 * 2", 30); }, P.replace("gamma","gamma 5 * 3 * 2"));
// blocks
const two = "one\n\ntwo\n\nthree\n";
c("backspace revert shortcut", P,
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("- "); await r.press("Backspace"); await r.type("x"); }, P.replace("gamma\n", "gamma\n\n\\- x\n"), ["h1:T","paragraph:alpha beta gamma","paragraph:- x","paragraph:second line here"]);
c("code fence typed", two,
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("```js\nlet a = 1;\nlet b;"); }, two.replace("two\n", "two\n\n```js\nlet a = 1;\nlet b;\n```\n"));
c("rule typed", two,
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("---\nafter"); }, two.replace("two\n", "two\n\n---\n\nafter\n"));
c("math typed", two,
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("$$\nx^2\n$$\nafter",20); }, two.replace("two\n", () => "two\n\n$$\nx^2\n$$\n\nafter\n"));
c("table typed", two,
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("| a | b |\n| --- | --- |\nafter",20); }, two.replace("two\n", "two\n\n| a | b |\n| --- | --- |\n\nafter\n"));
c("selall block then type", two,
  async (r) => { await r.click(1); await r.press("ControlOrMeta+a"); await r.type("X"); }, two.replace("two", "X"));
c("selall twice delete", two,
  async (r) => { await r.click(1); await r.press("ControlOrMeta+a","ControlOrMeta+a","Backspace"); await r.type("new"); }, "new\n");
c("selall twice undo", two,
  async (r) => { await r.click(1); await r.press("ControlOrMeta+a","ControlOrMeta+a","Backspace"); await r.wait(200); await r.press("ControlOrMeta+z"); }, two);
c("drag delete", two,
  async (r) => { await r.drag([0,1],[1,2]); await r.press("Delete"); }, "three\n");
c("drag type", two,
  async (r) => { await r.drag([0,1],[1,2]); await r.type("QQ"); }, "QQ\n\nthree\n");
c("drag up copy paste", two,
  async (r) => { await r.drag([2,1],[1,1]); await r.press("ControlOrMeta+c"); await r.click(0); await r.press("Enter"); await r.press("ControlOrMeta+v"); }, "one\n\ntwo\n\nthree\n\ntwo\n\nthree\n");
c("drag cut", "# H\n\n- a **b**\n- c\n\nend\n",
  async (r) => { await r.drag([1,0],[2,1]); await r.press("ControlOrMeta+x"); await r.wait(600); await r.click(1); await r.press("Enter","ControlOrMeta+v"); }, "# H\n\nend\n\n- a **b**\n- c\n");
c("drag move", two,
  async (r) => { await r.drag([0,1],[1,2]); await r.press("Alt+Shift+ArrowDown"); await r.wait(300); }, "three\n\none\n\ntwo\n");
c("drag move twice fast", "a\n\nb\n\nc\n\nd\n",
  async (r) => { await r.drag([2,0],[3,1]); await r.press("Alt+Shift+ArrowUp","Alt+Shift+ArrowUp"); }, "c\n\nd\n\na\n\nb\n");
c("drag indent", "- a\n- b\n- c\n- d\n",
  async (r) => { await r.drag([1,0],[2,1]); await r.press("Tab"); }, "- a\n  - b\n  - c\n- d\n");
c("drag bold", two,
  async (r) => { await r.drag([0,1],[1,2]); await r.press("ControlOrMeta+b"); }, "**one**\n\n**two**\n\nthree\n");
c("shift arrows", two,
  async (r) => { await r.click(0); await r.press("Shift+ArrowDown","Shift+ArrowDown","Delete"); await r.wait(100); }, "\n");
c("undo then type fast", two,
  async (r) => { await r.click(1); await r.type(" xx"); await r.press("ControlOrMeta+z"); await r.type("!!"); }, two.replace("two","two!!"));
c("soft break again", two,
  async (r) => { await r.click(1); await r.press("Shift+Enter"); await r.type("next"); }, two.replace("two","two  \nnext"));
c("soft break quote", "> q\n",
  async (r) => { await r.click(0); await r.press("Shift+Enter"); await r.type("next"); }, "> q  \n> next\n");
c("soft break list", "- q\n",
  async (r) => { await r.click(0); await r.press("Shift+Enter"); await r.type("next"); }, "- q  \n  next\n");
c("slash h2", two,
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("/heading 2".slice(0,8)); await r.wait(200); await r.press("ArrowDown","Enter"); await r.type("Head"); }, two.replace("two\n","two\n\n## Head\n"));
c("slash table", two,
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("/table"); await r.wait(200); await r.press("Enter"); await r.type("after"); }, two.replace("two\n", "two\n\n|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n\nafter\n"));
/** Asks for a task from the slash menu and names it in the window. */
const slashTask = async (r) => {
  await r.type("/task");
  await r.wait(200);
  await r.press("Enter");
  const dialog = r.page.locator("dialog.task-dialog[open]");
  await dialog.getByLabel("Task name").fill("milk");
  await dialog.locator('button[type="submit"]').click();
  await dialog.waitFor({ state: "detached" });
};
c("slash task", two,
  async (r) => { await r.click(1); await r.press("Enter"); await slashTask(r); }, two.replace("two\n","two\n\n- [ ] milk #task\n"));
c("slash task in a list", "- a\n- b\n",
  async (r) => { await r.click(0); await r.press("Enter"); await slashTask(r); }, "- a\n- [ ] milk #task\n- b\n");
c("slash task after words", two,
  async (r) => { await r.click(1); await r.type(" "); await slashTask(r); }, two.replace("two\n","two \n\n- [ ] milk #task\n"));
c("typed link", two,
  async (r) => { await r.click(1); await r.type(" [w](https://a.cz) x",15); }, two.replace("two","two [w](https://a.cz) x"), ["paragraph:one","paragraph:two w x","paragraph:three"]);
c("heading enter", "## Head\n\nb\n",
  async (r) => { await r.click(0,2); await r.press("Enter"); }, "## He\n\nad\n\nb\n");
c("join heading", "## Head\n\nb **c**\n",
  async (r) => { await r.click(1,0); await r.press("Backspace"); }, "## Headb **c**\n");
c("join into list", "- a\n\nb\n",
  async (r) => { await r.click(1,0); await r.press("Backspace"); }, "- ab\n");
c("list item to para", "- a\n  - k\n- b\n",
  async (r) => { await r.click(0,0); await r.press("Backspace"); }, "a\n\n- k\n- b\n");
c("delete at table", "a\n\n| x |\n| - |\n| 1 |\n\nb\n",
  async (r) => { await r.click(0); await r.press("Delete"); await r.wait(100); await r.press("Delete"); }, "a\n\nb\n");
c("undo many", two,
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("- a\nb\nc"); await r.wait(1200); for(let i=0;i<9;i++) await r.press("ControlOrMeta+z"); await r.wait(600); }, two);
c("czech", two,
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("Žluťoučký kůň\npříšerně **úpěl** ďábelské ódy", 0); }, two.replace("two\n","two\n\nŽluťoučký kůň\n\npříšerně **úpěl** ďábelské ódy\n"));
c("emoji", two,
  async (r) => { await r.click(1); await r.type(" 👩‍👩‍👧x"); await r.press("Enter","Backspace","Backspace"); await r.type("👍"); }, two.replace("two", "two 👩‍👩‍👧👍"));
c("tag", two,
  async (r) => { await r.click(1); await r.type(" #tag a", 10); await r.wait(1300); await r.type("b"); }, two.replace("two","two #tag ab"), ["paragraph:one","paragraph:two #tag ab","paragraph:three"]);
c("enter storm", two,
  async (r) => { await r.click(1,1); for (let i=0;i<4;i++) await r.press("Enter"); await r.type("Z"); for (let i=0;i<5;i++) await r.press("Backspace"); }, two);
c("enter storm wait", two,
  async (r) => { await r.click(1,1); for (let i=0;i<4;i++) {await r.press("Enter"); await r.wait(120);} await r.type("Z"); for (let i=0;i<5;i++) {await r.press("Backspace"); await r.wait(90);} }, two);
// Every write takes a while: the next key comes while the one before is still being saved.
const slowly = async (r, ms, job) => {
  const slow = (ms) => r.page.evaluate((ms) => {
    const { store } = window.pkmSpike;
    window.quickEdit ??= store.edit;
    store.edit = ms ? async (...all) => { await new Promise((done) => setTimeout(done, ms)); return window.quickEdit.apply(store, all); } : window.quickEdit;
  }, ms);
  await slow(ms);
  try { await job(); } finally { await slow(0); }
};
c("join while saving", "one\n\nt\n\n\nwo\n\nthree\n",
  async (r) => { await slowly(r, 300, async () => { await r.click(3,0); await r.press("Backspace"); await r.wait(80); await r.press("Backspace"); await r.wait(900); await r.type("X"); }); }, "one\n\ntXwo\n\nthree\n", ["paragraph:one","paragraph:tXwo","paragraph:three"]);
// The joined "e" is deleted again: the block reads as before, but must not keep pointing at the "e" that went.
c("undone join while saving", "one\n\nthre\n\ne\n\nfour\n",
  async (r) => { await slowly(r, 300, async () => { await r.click(0); await r.press("Enter"); await r.click(3,0); await r.press("Backspace","Backspace"); await r.wait(380); await r.type("k"); await r.press("Enter"); await r.wait(1500); await r.type("X"); }); }, "one\n\n\nthrk\n\nXe\n\nfour\n", ["paragraph:one","paragraph:","paragraph:thrk","paragraph:Xe","paragraph:four"]);
// The empty item made meanwhile takes in the text below it, and gives it away again.
c("new item joined while saving", "- one\n- item two\n\nlast\n",
  async (r) => { await slowly(r, 400, async () => { await r.click(1,4); await r.press("Enter"); await r.wait(60); await r.press("Enter","Backspace","Backspace","Backspace","Backspace","Enter"); await r.wait(2500); await r.type("X"); }); }, "- one\n- item\n- X two\n\nlast\n", ["bullet:one","bullet:item","bullet:X two","paragraph:last"]);
c("bold across pause", two,
  async (r) => { await r.click(1); await r.type(" "); await r.press("ControlOrMeta+b"); await r.wait(1300); await r.type("bold "); await r.wait(1300); await r.type("more"); await r.press("ControlOrMeta+b"); await r.wait(1300); await r.type(" x"); }, two.replace("two","two **bold more** x"));
c("trailing space pause", two,
  async (r) => { await r.click(1); await r.type(" a "); await r.wait(1300); await r.type("b"); }, two.replace("two","two a b"));
c("replace sel formatted", "x **bold** y\n",
  async (r) => { await r.click(0,1); for(let i=0;i<4;i++) await r.press("Shift+ArrowRight"); await r.type("Q"); }, "xQ**d** y\n");
// table cells
const tbl = "a\n\n| Name | Note |\n| --- | --- |\n| **bold** x | see [[Other\\|this]] |\n| `c` | |\n\nb\n";
const cell = (r, id) => r.page.locator(`.preview [data-cell="${id}"]`);
const boxes = (r) => r.page.evaluate(() => JSON.stringify([...document.querySelectorAll(".preview [data-unit], .preview td, .preview th, .preview tr")].map((n) => { const b = n.getBoundingClientRect(); return [n.tagName, b.x, b.y, b.width, b.height]; })));
c("cell click moves nothing", tbl,
  async (r) => { const was = await boxes(r); for (const id of ["1:0","1:1","2:0","2:1","0:0"]) { await cell(r,id).click({position:{x:14,y:12}}); await r.wait(60); const now = await boxes(r); if (now !== was) throw new Error(id+" moved\n"+was+"\n"+now); } await r.click(0); await r.wait(100); if (await boxes(r) !== was) throw new Error("left moved"); }, tbl);
c("cell type bold end", tbl,
  async (r) => { await cell(r,"1:0").click(); await r.press("End"); await r.type("y **z** w"); await r.press("Tab"); await r.click(0); }, tbl.replace("**bold** x","**bold** xy **z** w"));
c("cell type fast tab", tbl,
  async (r) => { await cell(r,"1:0").click(); await r.press("Home"); await r.type("Q"); await r.press("Tab","End"); await r.type("!"); await r.press("Tab"); await r.type("1"); await r.press("Tab"); await r.type("2"); await r.press("Tab"); await r.type("new"); await r.click(0); }, "a\n\n| Name | Note |\n| --- | --- |\n| **Qbold** x | see [[Other\\|this]]! |\n| `c`1 | 2|\n| new| |\n\nb\n");
c("cell pipe", tbl,
  async (r) => { await cell(r,"2:1").click(); await r.type("a | b"); await r.click(0); }, tbl.replace("| `c` | |","| `c` | a \\| b|"));
c("cell esc", tbl,
  async (r) => { await cell(r,"2:1").click(); await r.type("a b"); await r.press("Escape"); await r.wait(100); }, tbl);
c("cell ctrl b", tbl,
  async (r) => { await cell(r,"1:0").click(); await r.press("ControlOrMeta+a","ControlOrMeta+b","Tab"); }, tbl.replace("**bold** x","**bold x**"));
c("cell undo", tbl,
  async (r) => { await cell(r,"2:1").click(); await r.type("zz"); await r.click(0); await r.wait(400); await r.press("ControlOrMeta+z"); }, tbl);
c("cell ime", tbl,
  async (r) => { await cell(r,"2:1").click(); await r.compose(["k","ka","か"], "か"); await r.press("Tab"); }, tbl.replace("| `c` | |", "| `c` | か|\n| | |"));

c("toolbar turn into", two,
  async (r) => { await r.drag([0,1],[1,2]); await r.page.getByRole("button",{name:/^Text/}).first().click(); await r.page.getByRole("menuitemradio",{name:"Bulleted list"}).click(); await r.wait(300); }, "- one\n- two\n\nthree\n");
c("toolbar numbered", two,
  async (r) => { await r.drag([0,1],[2,2]); await r.page.locator(".format-trigger").click(); await r.page.getByRole("menuitemradio",{name:"Numbered list"}).click(); await r.press("ControlOrMeta+z"); }, two);
c("grip delete all", two,
  async (r) => { await r.drag([0,1],[1,2]); await r.block(0).hover(); await r.block(0).locator(".block-grip").click(); await r.page.getByRole("menuitem",{name:"Delete block"}).click(); }, "three\n");
c("grip move down", two,
  async (r) => { await r.drag([0,1],[1,2]); await r.block(1).hover(); await r.block(1).locator(".block-grip").click(); await r.page.getByRole("menuitem",{name:"Move down"}).click(); }, "three\n\none\n\ntwo\n");
c("grip duplicate", two,
  async (r) => { await r.drag([0,1],[1,2]); await r.block(1).hover(); await r.block(1).locator(".block-grip").click(); await r.page.getByRole("menuitem",{name:"Duplicate"}).click(); }, "one\n\ntwo\n\none\n\ntwo\n\nthree\n");
c("grip turn code", two,
  async (r) => { await r.block(1).hover(); await r.block(1).locator(".block-grip").click(); await r.page.getByRole("menuitem",{name:"Turn into"}).click(); await r.page.getByRole("menuitem",{name:"Code block"}).click(); }, "one\n\n```\ntwo\n```\n\nthree\n");
c("grip drag two", two,
  async (r) => { await r.drag([0,1],[1,2]); await r.block(0).hover(); await r.block(0).locator(".block-grip").dragTo(r.block(2), {targetPosition:{x:60,y:18}}); }, "three\n\none\n\ntwo\n");
c("toolbar in cell", tbl,
  async (r) => { await cell(r,"1:0").click(); await r.press("ControlOrMeta+a"); await r.page.getByRole("button",{name:"Italic"}).click(); await r.press("Tab"); }, tbl.replace("**bold** x","***bold** x*"));
c("toolbar table", two,
  async (r) => { await r.click(1); await r.page.getByRole("button",{name:"Insert",exact:true}).click(); await r.page.getByRole("menuitem",{name:"Insert table"}).click(); await r.type("after"); }, two.replace("two\n", "two\n\n|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n\nafter\n"));

// whole blocks
c("select all takes the block, then the note", two,
  async (r) => {
    await r.click(1);
    await r.press("ControlOrMeta+a");
    if (await r.page.evaluate(() => getSelection().toString()) !== "two") throw new Error("the first press selects the block");
    if (await r.page.locator(".block-selected").count()) throw new Error("the first press selects text");
    await r.press("ControlOrMeta+a");
    if (await r.page.locator(".block-selected").count() < 3) throw new Error("the second press selects the note");
  }, two);
c("dragging in one block selects text", two,
  async (r) => {
    await r.drag([1, 0], [1, 2]);
    if (await r.page.locator(".block-selected").count()) throw new Error("text in one block is a text selection");
    await r.type("X");
  }, two.replace("two", "Xo"));
c("formula closes on its last dollar", two,
  async (r) => { await r.click(1); await r.press("Enter"); await r.type("$$\nx^2\n$$", 60); }, two.replace("two\n", () => "two\n\n$$\nx^2\n$$\n"),
  ["paragraph:one", "paragraph:two", "math_block:x2", "paragraph:", "paragraph:three"], ["paragraph:one", "paragraph:two", "math_block:x2", "paragraph:three"]);
c("dollars in a sentence stay", two,
  async (r) => { await r.click(1); await r.type(" costs 5$ or $6"); }, two.replace("two", "two costs 5$ or $6"));
c("every mark is one press on the bar", two,
  async (r) => {
    await r.click(1);
    await r.press("Shift+Home");
    const tool = (name) => r.page.getByRole("toolbar", { name: "Formatting" }).getByRole("button", { name, exact: true });
    for (const name of ["Bold", "Italic", "Strikethrough", "Highlight", "Inline code"]) {
      await tool(name).click();
      if (await tool(name).getAttribute("aria-pressed") !== "true") throw new Error(`${name} shows as on`);
      await tool("Clear formatting").click();
    }
    await tool("Highlight").click();
  }, two.replace("two", "==two=="));
c("the bar is one row at any width, the rest is in More", two,
  async (r) => {
    const { page } = r;
    const bar = page.getByRole("toolbar", { name: "Formatting" });
    try {
      for (const width of [700, 490, 480, 440, 380, 320, 260]) {
        await page.locator(".format-stack").evaluate((node, px) => { node.style.width = `${px}px`; }, width);
        await r.wait(150);
        const look = await bar.evaluate((node) => {
          const tools = [...node.querySelectorAll("button:not([role])")].map((each) => each.getBoundingClientRect());
          const box = node.getBoundingClientRect();
          return { rows: new Set(tools.map((each) => Math.round(each.top + each.height / 2))).size,
            inside: tools.every((each) => each.left >= box.left - 1 && each.right <= box.right + 1),
            names: [...node.querySelectorAll("button:not([role])")].map((each) => each.getAttribute("aria-label")) };
        });
        if (look.rows !== 1 || !look.inside) throw new Error(`at ${width}: ${JSON.stringify(look)}`);
        const more = bar.getByRole("button", { name: "More", exact: true });
        let names = look.names.filter((name) => name && name !== "More" && name !== "Insert");
        if (await more.count()) {
          await more.click();
          names = names.concat(await bar.locator('[role="menu"] button').allInnerTexts());
          await page.keyboard.press("Escape");
        }
        if (names.length !== 11) throw new Error(`at ${width} a tool is missing: ${names}`);
      }
    } finally { await page.locator(".format-stack").evaluate((node) => { node.style.width = ""; }); }
  }, two);

// ---- Tasks: their panels are lines of the note like any other ----
const chores = "intro\n\n- [ ] Pay the rent [priority:: high] #task\n- [ ] Buy a gift #task\n\noutro\n";
const panels = (r, count) => r.page.waitForFunction((n) => document.querySelectorAll(".preview .task-panel").length === n, count, { timeout: 5000 });
c("a typed task is a line until the caret leaves it", "intro\n",
  async (r) => {
    await r.type("- [ ] Pay the rent #task");
    await r.wait(1200);
    if (await r.page.locator(".preview .task-panel").count()) throw new Error("the line became a panel under the caret");
    await r.press("Enter");
    await r.type("Buy a gift #task");
    await r.press("Enter");
    await r.press("Enter");
    await r.type("done");
    await panels(r, 2);
  }, "intro\n\n- [ ] Pay the rent #task\n- [ ] Buy a gift #task\n\ndone\n");
c("tasks selected with their neighbours turn into text", chores,
  async (r) => {
    await panels(r, 2);
    await r.click(0);
    await r.press("ControlOrMeta+a", "ControlOrMeta+a");
    await r.page.locator(".format-trigger").click();
    await r.page.getByRole("menuitemradio", { name: "Quote" }).click();
    await panels(r, 0);
  }, "> intro\n\n> Pay the rent [priority:: high] #task\n\n> Buy a gift #task\n\n> outro\n");
c("a task turned into text while saving keeps its hidden signs", "intro\n\n- [ ] a \\* b <u>c</u> #task\n\nouter\n",
  async (r) => {
    await panels(r, 1);
    await slowly(r, 1500, async () => {
      await r.click(0);
      await r.type("X");
      await r.wait(1000);
      await r.press("ControlOrMeta+a", "ControlOrMeta+a");
      await r.page.locator(".format-trigger").click();
      await r.page.getByRole("menuitemradio", { name: "Quote" }).click();
      await r.wait(3500);
    });
  }, "> introX\n\n> a \\* b <u>c</u> #task\n\n> outer\n");
c("selected tasks indent, stay selected and are panels again", chores,
  async (r) => {
    await panels(r, 2);
    await r.click(3);
    await r.press("Home", "Shift+ArrowUp", "Shift+ArrowUp", "Tab");
    await r.wait(1200);
    await panels(r, 2);
  }, chores.replace("- [ ] Buy", "  - [ ] Buy"));
c("tasks selected with their neighbours are deleted, and undo brings them back", chores,
  async (r) => {
    await panels(r, 2);
    await r.click(3);
    await r.press("Home", "Shift+ArrowUp", "Shift+ArrowUp", "Delete");
    await r.wait(1000);
    await panels(r, 0);
    await r.press("ControlOrMeta+z");
    await panels(r, 2);
  }, chores);
c("Backspace after a task selects it before it removes it", chores,
  async (r) => { await panels(r, 2); await r.click(3); await r.press("Home", "Backspace"); await r.wait(900); await panels(r, 2); await r.press("Backspace"); await panels(r, 1); },
  "intro\n\n- [ ] Pay the rent [priority:: high] #task\n\noutro\n");
c("a pasted task is a panel", two,
  async (r) => { await r.click(1); await r.press("Enter"); await r.paste("- [ ] Call Ada [due:: 2030-01-02] #task"); await r.press("ArrowDown"); await r.press("ArrowDown"); await panels(r, 1); },
  "one\n\ntwo\n\n- [ ] Call Ada [due:: 2030-01-02] #task\n\nthree\n");
// hidden bytes, quotes with layout, and typed Markdown signs: the bytes, and the same words after reopening
const typeAt = (text, block = 0, at) => async (r) => { await r.click(block, at); await r.type(text); };
c("typed after a word before a block id", "words ^my-id\n", typeAt("X"), "wordsX ^my-id\n", ["paragraph:wordsX"]);
c("typed after an item before its id", "- it ^id\n", typeAt("X"), "- itX ^id\n", ["bullet:itX"]);
c("typed after underlined words", "words <u>x</u>\n", typeAt("X"), "words <u>x</u>X\n", ["paragraph:words xX"]);
c("typed after a low number", "H<sub>2</sub>\n", typeAt("X"), "H<sub>2</sub>X\n", ["paragraph:H2X"]);
c("typed at the end of a quote's inner list", "> - x\n>   - y\n", typeAt("Z"), "> - x\n>   - yZ\n", ["quote:• x\u00a0\u00a0• yZ"]);
const fenced = "> a\n> ```js\n> b\n> ```\n";
c("typed above a quote's code", fenced, typeAt("Z", 0, 1), "> aZ\n> ```js\n> b\n> ```\n", ["quote:aZb"]);
c("typed in a quote's code", fenced, typeAt("Z"), "> a\n> ```js\n> bZ\n> ```\n", ["quote:abZ"]);
for (const [name, open, eol] of [["```", "```", "\n"], ["~~~", "~~~", "\n"], ["a longer fence", "`````", "\n"], ["CRLF", "```", "\r\n"]]) {
  const lines = (...all) => all.map((line) => `${line}${eol}`).join("");
  c(`typed in a quote's code that nothing closes: ${name}`, lines("> a", `> ${open}`, "> b"), typeAt("Z"), lines("> a", `> ${open}`, "> bZ"), ["quote:abZ"]);
  c(`typed in a quote's empty code: ${name}`, lines(`> ${open}`, `> ${open}`), typeAt("Q"), lines(`> ${open}`, "> Q", `> ${open}`), ["quote:Q"]);
}
c("typed in a quote's code with an empty line", "> ```\n> \n> ```\n", typeAt("Q"), "> ```\n> Q\n> ```\n", ["quote:Q"]);
c("typed in a quote that is only an opening fence", "> ```\n", typeAt("Q"), "> ```\n> Q\n", ["quote:Q"]);
c("typed in a nested quote's first item", "> > - a\n> >   - b\n", typeAt("Z", 0, 3), "> > - aZ\n> >   - b\n", ["quote:• aZ\u00a0\u00a0• b"]);
c("typed in a nested quote's inner item", "> > - a\n> >   - b\n", typeAt("Z"), "> > - a\n> >   - bZ\n", ["quote:• a\u00a0\u00a0• bZ"]);
c("typed in a nested quote's last item", "> > - a\n> > - b\n", typeAt("Z"), "> > - a\n> > - bZ\n", ["quote:• a• bZ"]);
c("typed in a list three quotes deep, without spaces", ">>> - a\n>>> - b\n", typeAt("Z"), ">>> - a\n>>> - bZ\n", ["quote:• a• bZ"]);
c("typed in a nested quote's task", "> > - [ ] a\n> > - [x] b\n", typeAt("Z", 0, 3), "> > - [ ] aZ\n> > - [x] b\n", ["quote:☐ aZ☑ b"]);
c("typed in a nested quote's heading", "> > # a\n> > b\n", typeAt("Z", 0, 1), "> > # aZ\n> > b\n", ["quote:aZb"]);
c("typed in a nested quote's code", "> > ```js\n> > a\n> > ```\n> > b\n", typeAt("Z", 0, 1), "> > ```js\n> > aZ\n> > ```\n> > b\n", ["quote:aZb"]);
c("typed in a nested quote's code that nothing closes", "> > a\n> > ```\n> > b\n", typeAt("Z"), "> > a\n> > ```\n> > bZ\n", ["quote:abZ"]);
c("typed in a nested quote's empty code", "> > ```\n> > ```\n", typeAt("Q"), "> > ```\n> > Q\n> > ```\n", ["quote:Q"]);
c("typed in a quote inside a quote's list", "> - x\n>   > - r\n", typeAt("Z"), "> - x\n>   > - rZ\n", ["quote:• x• rZ"]);
c("a line break in a nested quote's code stays in it", "> > ```\n> > ab\n> > ```\n", async (r) => { await r.click(0, 1); await r.press("Shift+Enter"); },
  "> > ```\n> > a  \n> > b\n> > ```\n");
c("Enter in a nested quote leaves two of its depth", "> > ab\n", async (r) => { await r.click(0, 1); await r.press("Enter"); }, "> > a\n\n> > b\n", ["quote:a", "quote:b"]);
c("typed backslash and star", "abc\n", typeAt("\\*"), "abc\\\\\\*\n", ["paragraph:abc\\*"]);
c("typed backslash at the end of bold", "x **abc** d\n", typeAt("\\", 0, 5), "x **abc\\\\** d\n", ["paragraph:x abc\\ d"]);
c("typed closing bracket in a link", "[text](u) z\n", typeAt("]", 0, 2), "[te\\]xt](u) z\n", ["paragraph:te]xt z"]);
c("typed opening bracket in a link", "[text](u) z\n", typeAt("[", 0, 2), "[te\\[xt](u) z\n", ["paragraph:te[xt z"]);
c("typed after what looks like a fence", "~~~\ncode\n```\n", typeAt("X"), "~~~\ncode\n```X\n", ["fence:code\n```X"]);
const water = "a\n\n| h |\n| --- |\n| H<sub>2</sub> |\n\nb\n";
c("typed after a low number in a cell", water, async (r) => { await cell(r,"1:0").click(); await r.press("End"); await r.type("X"); await r.click(0); }, water.replace("</sub>", "</sub>X"));
c("typed backslash and bar in a cell", tbl, async (r) => { await cell(r,"2:1").click(); await r.type("a\\|b"); await r.click(0); await r.wait(400); await r.page.reload(); await cell(r,"2:1").waitFor(); const shown = (await cell(r,"2:1").innerText()).trim(); if (shown !== "a\\|b") throw new Error("the cell shows " + shown); }, tbl.replace("| `c` | |", "| `c` | a\\\\\\|b|"));
