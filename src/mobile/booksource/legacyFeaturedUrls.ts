import urls from "./legacy-featured-urls.json";

/** 上一版内置 500 条的 bookSourceUrl。只用来认出该删的旧条目，不含规则正文。 */
export function legacyFeaturedUrls(): readonly string[] {
  return urls;
}
