import assert from "node:assert/strict";
import { test } from "node:test";
import {
  embedForUrl,
  iframeEmbed,
  markdownImageEmbed,
  safeWebUrl,
  xEmbed,
  youtubeEmbed,
  youtubeSeconds,
} from "../src/web-embed-url.ts";

const APP = "http://127.0.0.1:4173";

function embedOf(html: string, appOrigin?: string) {
  const result = iframeEmbed(html, appOrigin);
  assert.ok(result && "embed" in result, `expected an embed for ${html}`);
  return result.embed;
}

test("an iframe keeps only src, width, height and title", () => {
  const html =
    '<iframe src="https://example.com/page" width="600" height="400" title="T" onload="x()" ' +
    'srcdoc="<b>" sandbox="" style="a" allow="camera"></iframe>';
  const result = iframeEmbed(html);
  assert.deepEqual(result, {
    embed: {
      src: "https://example.com/page",
      open: "https://example.com/page",
      host: "example.com",
      provider: "page",
      width: "600",
      height: "400",
      title: "T",
    },
  });
  const json = JSON.stringify(result);
  for (const dropped of ["onload", "srcdoc", "sandbox", "camera", "style", "allow"]) {
    assert.ok(!json.includes(dropped), `${dropped} must not survive`);
  }
});

test("an iframe refuses URLs that are not plain http or https pages", () => {
  const refused = [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    " javascript:alert(1)",
    "\tjavascript:alert(1)",
    "data:text/html,<b>",
    "file:///etc/passwd",
    "blob:https://a/b",
    "about:blank",
    "tauri://localhost",
    "http://ipc.localhost/x",
    "http://IPC.localhost./x",
    "http://127.0.0.1.:4173/app",
    "https://asset.localhost/x",
    "https://user:pw@example.com/",
    "http://127.0.0.1:4173/app",
  ];
  for (const src of refused) {
    const result = iframeEmbed(`<iframe src="${src}"></iframe>`, APP);
    assert.ok(result && "refused" in result, `expected a refusal for ${src}`);
    assert.equal(typeof result.refused, "string");
    assert.equal(safeWebUrl(src, APP), null, `safeWebUrl must refuse ${src}`);
  }
});

test("an iframe without src is refused", () => {
  const result = iframeEmbed('<iframe width="100"></iframe>');
  assert.ok(result && "refused" in result);
});

test("the app's own origin is refused only when it is given", () => {
  assert.equal(safeWebUrl("http://127.0.0.1:4173/x", APP), null);
  // Without an app origin there is nothing to compare against, so the URL is allowed.
  assert.equal(safeWebUrl("http://127.0.0.1:4173/x")?.href, "http://127.0.0.1:4173/x");
  assert.equal(safeWebUrl("http://127.0.0.1:4174/x", APP)?.href, "http://127.0.0.1:4174/x");
});

test("only one iframe element is accepted; anything else is null", () => {
  assert.equal(iframeEmbed("<div>x</div>"), null);
  assert.equal(iframeEmbed('<iframe src="https://a.com"></iframe><iframe src="https://b.com"></iframe>'), null);
  assert.equal(iframeEmbed('<iframe src="https://a.com">text</iframe>'), null);
  assert.equal(iframeEmbed('<!-- c --><iframe src="https://a.com"></iframe>'), null);
  assert.equal(iframeEmbed('<iframes src="https://a.com"></iframes>'), null);
});

test("iframe tags are read case-insensitively, with entities and any quoting", () => {
  assert.equal(embedOf("<IFRAME SRC='https://a.com/x?a=1&amp;b=2'></IFRAME>").src, "https://a.com/x?a=1&b=2");
  assert.equal(embedOf("  <iframe src=https://a.com/x></iframe>  ").src, "https://a.com/x");
  assert.equal(embedOf('<iframe src="https://a.com/x">   </iframe>').src, "https://a.com/x");
  assert.equal(embedOf('<iframe src="https://a.com/x">').src, "https://a.com/x");
  assert.equal(embedOf('<iframe src="https://a.com/x"><\/iframe>').src, "https://a.com/x");
  // A start tag that never closes is not an iframe at all.
  assert.equal(iframeEmbed('<iframe src="https://a.com/x"'), null);
  assert.equal(embedOf('<iframe title="&#x41;&#66;&lt;" src="https://a.com/"></iframe>').title, "AB<");
});

test("a quoted value may contain a > and a repeated attribute keeps the first", () => {
  const embed = embedOf('<iframe title="a>b" src="https://a.com/" src="https://b.com/"></iframe>');
  assert.equal(embed.title, "a>b");
  assert.equal(embed.src, "https://a.com/");
});

test("width and height accept pixels and percentages only within range", () => {
  const size = (attrs: string) => {
    const embed = embedOf(`<iframe src="https://a.com/" ${attrs}></iframe>`);
    return { width: embed.width, height: embed.height };
  };
  assert.deepEqual(size('width="100%"'), { width: "100%", height: undefined });
  assert.deepEqual(size('width="abc"'), { width: undefined, height: undefined });
  assert.deepEqual(size('width="99999"'), { width: undefined, height: undefined });
  assert.deepEqual(size('width="0"'), { width: undefined, height: undefined });
  assert.deepEqual(size('height="4000"'), { width: undefined, height: "4000" });
  assert.deepEqual(size('height="4001"'), { width: undefined, height: undefined });
  assert.deepEqual(size('width="0%"'), { width: undefined, height: undefined });
  assert.deepEqual(size('width="101%"'), { width: undefined, height: undefined });
});

test("title is trimmed and at most 200 characters; an empty title is dropped", () => {
  const long = "x".repeat(300);
  assert.equal(embedOf(`<iframe src="https://a.com/" title="  ${long}  "></iframe>`).title?.length, 200);
  assert.equal(embedOf('<iframe src="https://a.com/" title="   "></iframe>').title, undefined);
});

test("markdown image sources that are YouTube links become a privacy embed", () => {
  const spec = markdownImageEmbed("https://youtu.be/dQw4w9WgXcQ?t=42");
  assert.deepEqual(spec, {
    src: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=42",
    open: "https://youtu.be/dQw4w9WgXcQ?t=42",
    host: "youtu.be",
    provider: "youtube",
  });
});

test("YouTube URL shapes are recognised", () => {
  assert.equal(
    youtubeEmbed(new URL("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s")),
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90",
  );
  assert.equal(
    youtubeEmbed(new URL("https://youtube.com/shorts/dQw4w9WgXcQ")),
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
  );
  assert.equal(
    youtubeEmbed(new URL("https://m.youtube.com/watch?v=dQw4w9WgXcQ&start=10")),
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=10",
  );
  assert.equal(
    youtubeEmbed(new URL("https://www.youtube.com/embed/dQw4w9WgXcQ")),
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
  );
  assert.equal(
    youtubeEmbed(new URL("https://youtube-nocookie.com/embed/dQw4w9WgXcQ")),
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
  );
  assert.equal(
    youtubeEmbed(new URL("https://www.youtube.com/watch?v=dQw4w9WgXcQ")),
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
  );
});

test("an invalid YouTube video ID is not embedded", () => {
  assert.equal(youtubeEmbed(new URL("https://www.youtube.com/watch?v=short")), null);
  assert.equal(youtubeEmbed(new URL("https://youtu.be/dQw4w9WgXc!")), null);
  assert.equal(youtubeEmbed(new URL("https://www.youtube.com/watch")), null);
  assert.equal(markdownImageEmbed("https://www.youtube.com/watch?v=short"), null);
});

test("YouTube start values in seconds", () => {
  assert.equal(youtubeSeconds("42"), 42);
  assert.equal(youtubeSeconds("42s"), 42);
  assert.equal(youtubeSeconds("1m30s"), 90);
  assert.equal(youtubeSeconds("1h2m3s"), 3723);
  assert.equal(youtubeSeconds("0"), null);
  assert.equal(youtubeSeconds(""), null);
  assert.equal(youtubeSeconds("soon"), null);
});

test("X and Twitter status URLs become the tweet embed", () => {
  const expected = "https://platform.twitter.com/embed/Tweet.html?id=1234567890&dnt=true";
  assert.equal(xEmbed(new URL("https://x.com/someone/status/1234567890")), expected);
  assert.equal(xEmbed(new URL("https://twitter.com/someone/status/1234567890?s=20")), expected);
  assert.equal(markdownImageEmbed("https://x.com/someone/status/1234567890")?.src, expected);
  assert.equal(markdownImageEmbed("https://x.com/someone/status/1234567890")?.provider, "x");
  assert.equal(xEmbed(new URL("https://x.com/someone")), null);
  assert.equal(markdownImageEmbed("https://x.com/someone"), null);
});

test("a Markdown image that is not YouTube or X stays an image", () => {
  assert.equal(markdownImageEmbed("https://example.com/cat.png"), null);
  assert.equal(markdownImageEmbed("https://example.com/page"), null);
  assert.equal(markdownImageEmbed("javascript:alert(1)"), null);
});

test("embedForUrl embeds any safe URL as a page, unchanged", () => {
  assert.deepEqual(embedForUrl("https://example.com/page"), {
    src: "https://example.com/page",
    open: "https://example.com/page",
    host: "example.com",
    provider: "page",
  });
  const protocolRelative = embedForUrl("//example.com/a");
  assert.equal(protocolRelative?.src, "https://example.com/a");
  assert.equal(protocolRelative?.open, "https://example.com/a");
  assert.equal(embedForUrl("data:text/html,<b>"), null);
  assert.equal(embedForUrl("https://example.com/", APP)?.provider, "page");
  assert.equal(embedForUrl("http://127.0.0.1:4173/", APP), null);
});

test("embedForUrl rewrites YouTube and X the same way", () => {
  assert.equal(embedForUrl("https://youtu.be/dQw4w9WgXcQ")?.provider, "youtube");
  assert.equal(embedForUrl("https://x.com/a/status/1")?.src, "https://platform.twitter.com/embed/Tweet.html?id=1&dnt=true");
});
