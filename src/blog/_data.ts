export const layout = "layouts/post.vto";
export const type = "post";
export const openGraphLayout = "og_post.jsx";

// Posts are either flat files (2026-07-06_name.md) or folders with assets
// (name/index.md + images). Either way the URL is /blog/name/ with any
// yyyy-mm-dd date prefix stripped.
export function url(page: Lume.Page) {
  const parts = page.src.path.split("/").filter(Boolean);
  let slug = parts.at(-1)!;
  if (slug === "index") slug = parts.at(-2)!;
  slug = slug.replace(/^\d{4}-\d{2}-\d{2}[_-]/, "");
  return `/blog/${slug}/`;
}
