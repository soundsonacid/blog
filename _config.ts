import lume from "lume/mod.ts";
import { Page } from "lume/core/file.ts";
import codeHighlight from "lume/plugins/code_highlight.ts";
import feed from "lume/plugins/feed.ts";
import metas from "lume/plugins/metas.ts";
import ogImages from "lume/plugins/og_images.ts";
import readingInfo from "lume/plugins/reading_info.ts";

import anchor from "npm:markdown-it-anchor@9";
import footnote from "npm:markdown-it-footnote@4";

const site = lume(
  {
    src: "./src",
    location: new URL("https://soundsonac.id"),
    // batch rapid file changes (e.g. editor auto-save) into one rebuild
    watcher: { debounce: 500 },
  },
  {
    markdown: {
      plugins: [
        footnote,
        [anchor, {
          level: 2,
          permalink: anchor.permalink.headerLink({ safariReaderFix: true }),
          // plain ascii slugs — the default percent-encodes ?, &, :: etc,
          // which makes ugly urls and ids that break naive lookups
          slugify: (s: string) =>
            s.toLowerCase().trim()
              .replace(/[^a-z0-9_]+/g, "-")
              .replace(/^-+|-+$/g, ""),
        }],
      ],
    },
  },
);

site.use(codeHighlight());
// per-post social cards rendered from og_post.jsx; must run before metas()
// so the generated image lands in each post's metas.image. satori can't
// read woff2, so _includes/fonts holds woff copies of the site fonts.
site.use(ogImages({
  options: {
    width: 1200,
    height: 630,
    fonts: [
      {
        name: "Young Serif",
        weight: 400,
        style: "normal",
        data: (await Deno.readFile(site.src("_includes/fonts/young-serif-400.woff"))).buffer as ArrayBuffer,
      },
      {
        name: "JetBrains Mono",
        weight: 400,
        style: "normal",
        data: (await Deno.readFile(site.src("_includes/fonts/jetbrains-mono-400.woff"))).buffer as ArrayBuffer,
      },
    ],
  },
}));
site.use(metas());

// format dates in UTC so a frontmatter `date: 2026-07-06` doesn't render
// as the previous day in timezones behind UTC
site.filter("isodate", (d: Date) => d.toISOString().slice(0, 10));
site.filter(
  "humandate",
  (d: Date, style: "long" | "short" = "long") =>
    new Intl.DateTimeFormat(
      "en-US",
      style === "long"
        ? { timeZone: "UTC", year: "numeric", month: "long", day: "numeric" }
        : { timeZone: "UTC", month: "short", day: "numeric" },
    ).format(d),
);
site.use(readingInfo());
site.use(feed({
  output: ["/atom.xml"],
  query: "type=post",
  sort: "date=desc",
  info: {
    title: "=site.title",
    description: "=site.description",
  },
  items: {
    title: "=title",
    description: "=description",
  },
}));

// build-time table of contents, internal link preview cards, image handling
site.process([".html"], async (pages, allPages) => {
  // metadata for every post, used by the preview cards
  const postMeta = new Map<string, { title?: string; description?: string }>();
  for (const p of site.pages) {
    if (p.data.type === "post") {
      postMeta.set(p.data.url as string, {
        title: p.data.title,
        description: p.data.description,
      });
    }
  }

  for (const page of pages) {
    if (page.data.type !== "post" || !page.document) continue;
    const doc = page.document;
    const body = doc.querySelector(".post-body");
    if (!body) continue;

    // wrap internal post links with a hover preview card
    for (const a of body.querySelectorAll('a[href^="/blog/"]')) {
      const meta = postMeta.get(a.getAttribute("href") ?? "");
      if (!meta) continue;
      a.classList.add("has-preview");
      const card = doc.createElement("span");
      card.className = "link-preview";
      card.setAttribute("aria-hidden", "true");
      const title = doc.createElement("span");
      title.className = "link-preview-title";
      title.textContent = meta.title ?? "";
      card.append(title);
      if (meta.description) {
        const desc = doc.createElement("span");
        desc.className = "link-preview-desc";
        desc.textContent = meta.description;
        card.append(desc);
      }
      a.append(card);
    }

    // images: resolve post-relative paths, inline local SVGs so they are
    // part of the document (page CSS applies, hover/scripts work),
    // lazy-load everything else, and wrap standalone images in a
    // <figure> with the quoted title as the caption
    const srcDir = page.src.path.replace(/\/[^/]+$/, "");
    for (const img of [...body.querySelectorAll("img")]) {
      const src = img.getAttribute("src") ?? "";
      if (/^(https?:)?\/\//.test(src)) continue;
      const resolved = src.startsWith("/")
        ? src
        : `${srcDir}/${src.replace(/^\.\//, "")}`;

      const title = img.getAttribute("title");
      img.removeAttribute("title");
      // decide figure-wrapping now, while the paragraph holds only the <img>
      // (an inlined svg's internal text would fail the emptiness check)
      const parent = img.parentElement;
      const standalone = parent?.tagName === "P" &&
        parent.children.length === 1 &&
        !parent.textContent?.trim();
      let node: Element = img;

      if (resolved.endsWith(".svg")) {
        try {
          const svgText = await Deno.readTextFile(site.src(resolved.slice(1)));
          const alt = img.getAttribute("alt");

          if (/<script[\s>]/.test(svgText)) {
            // scripted svg (e.g. a flamegraph): inlining several of these
            // into one page collides — duplicate element ids and shared
            // script globals make every copy talk to the first one. embed
            // each as its own document via <object> instead, using a copy
            // whose root width/height are patched to scale with the column.
            const embedUrl = resolved.replace(/\.svg$/, ".embed.svg");
            const root = svgText.match(/<svg[^>]*>/)?.[0] ?? "";
            // flamegraphs are fluid-width / fixed-height documents: frame x
            // coords are percentages, y coords are absolute pixels. so the
            // embed keeps the native pixel height and only the width flexes.
            const nativeHeight = root.match(/\sheight="([\d.]+)"/)?.[1] ??
              root.match(
                /viewBox="\s*[\d.-]+[\s,]+[\d.-]+[\s,]+[\d.]+[\s,]+([\d.]+)\s*"/,
              )?.[1];
            const patchedRoot = root
              .replace(/\swidth="[^"]*"/, ' width="100%"')
              .replace(/\sheight="[^"]*"/, ' height="100%"')
              .replace(/\sviewBox="[^"]*"/, "");
            allPages.push(Page.create({
              url: embedUrl,
              content: svgText.replace(root, patchedRoot),
            }));

            const obj = doc.createElement("object");
            obj.setAttribute("type", "image/svg+xml");
            obj.setAttribute("data", embedUrl);
            obj.setAttribute(
              "style",
              `width:100%;${nativeHeight ? `height:${nativeHeight}px` : ""}`,
            );
            if (alt) {
              obj.setAttribute("role", "img");
              obj.setAttribute("aria-label", alt);
            }
            node = obj;
          } else {
            const wrap = doc.createElement("div");
            wrap.innerHTML = svgText.replace(/<\?xml[^>]*\?>\s*/, "");
            const svg = wrap.querySelector("svg");
            if (svg) {
              if (alt) {
                svg.setAttribute("role", "img");
                svg.setAttribute("aria-label", alt);
              }
              node = svg;
            }
          }
        } catch {
          // file unreadable: keep the plain <img>
        }
      }

      if (node === img) {
        img.setAttribute("src", resolved);
        img.setAttribute("loading", "lazy");
        img.setAttribute("decoding", "async");
      } else {
        img.replaceWith(node);
      }

      if (standalone && parent) {
        const figure = doc.createElement("figure");
        parent.replaceWith(figure);
        figure.append(node);
        if (title) {
          const caption = doc.createElement("figcaption");
          caption.textContent = title;
          figure.append(caption);
        }
      }
    }

    // sidenotes: clone each footnote's content next to its reference so it
    // can float into the right margin on wide screens; the bottom footnote
    // list stays as the narrow-screen fallback
    const fnSection = body.querySelector(".footnotes");
    if (fnSection) {
      for (const ref of [...body.querySelectorAll("sup.footnote-ref")]) {
        const href = ref.querySelector("a")?.getAttribute("href") ?? "";
        const li = fnSection.querySelector(`li[id="${href.slice(1)}"]`);
        if (!li) continue;

        const clone = li.cloneNode(true) as Element;
        for (const back of [...clone.querySelectorAll(".footnote-backref")]) {
          back.remove();
        }
        const num = doc.createElement("span");
        num.className = "sidenote-num";
        num.textContent = `(${href.match(/\d+/)?.[0] ?? ""})`;

        const blocky = [...clone.children].some((el) => el.tagName !== "P");
        if (blocky) {
          // notes with block content (code, lists…) can't live in an inline
          // span: emit an <aside> after the block containing the reference
          const note = doc.createElement("aside");
          note.className = "sidenote";
          const first = clone.firstElementChild;
          if (first?.tagName === "P") first.prepend(num, " ");
          else note.append(num);
          note.append(...clone.childNodes);
          let host: Element | null = ref;
          while (host && host.parentElement !== body) {
            host = host.parentElement;
          }
          (host ?? ref).after(note);
        } else {
          const note = doc.createElement("span");
          note.className = "sidenote";
          note.append(num, " ");
          // flatten the note's paragraphs into the inline span
          for (const p of [...clone.children]) {
            note.append(...p.childNodes, " ");
          }
          ref.after(note);
        }
      }
    }

    // table of contents from h2/h3 (skip with `toc: false` in frontmatter)
    if (page.data.toc === false) continue;
    const headings = [...body.querySelectorAll("h2[id], h3[id]")];
    if (headings.length < 2) continue;

    const makeList = () => {
      const ol = doc.createElement("ol");
      let sub: Element | null = null;
      for (const h of headings) {
        const li = doc.createElement("li");
        const a = doc.createElement("a");
        a.setAttribute("href", `#${h.id}`);
        a.textContent = h.textContent?.trim() ?? "";
        li.append(a);
        if (h.tagName === "H3" && ol.lastElementChild) {
          if (!sub || sub.parentElement !== ol.lastElementChild) {
            sub = doc.createElement("ol");
            ol.lastElementChild.append(sub);
          }
          sub.append(li);
        } else {
          ol.append(li);
          sub = null;
        }
      }
      return ol;
    };

    // collapsible toc at the top of the post (all screens)
    const details = doc.createElement("details");
    details.className = "toc toc-inline";
    const summary = doc.createElement("summary");
    summary.textContent = "contents";
    details.append(summary, makeList());
    body.prepend(details);

    // fixed side-rail toc (very wide screens only)
    const side = doc.createElement("nav");
    side.className = "toc toc-side";
    side.setAttribute("aria-label", "Table of contents");
    const label = doc.createElement("span");
    label.className = "toc-label";
    label.textContent = "contents";
    side.append(label, makeList());
    body.append(side);
  }
});

// the HTML parser lowercases attribute names, which breaks camelCase SVG
// attributes on inlined svgs — restore them in the serialized output
const SVG_CAMEL_ATTRS = [
  "viewBox",
  "preserveAspectRatio",
  "gradientUnits",
  "gradientTransform",
  "patternUnits",
  "patternTransform",
  "markerWidth",
  "markerHeight",
  "refX",
  "refY",
  "textLength",
  "lengthAdjust",
  "spreadMethod",
  "startOffset",
  "clipPathUnits",
  "maskUnits",
];
site.process([".html"], (pages) => {
  for (const page of pages) {
    if (typeof page.content !== "string") continue;
    for (const attr of SVG_CAMEL_ATTRS) {
      page.content = page.content.replaceAll(
        `${attr.toLowerCase()}="`,
        `${attr}="`,
      );
    }
  }
});

site.add("styles.css");
site.add("fonts");
site.add("CNAME"); // custom-domain marker for github pages
site.add([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]);

export default site;
