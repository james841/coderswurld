/**
 * Remembers where the product list was (page, search, filters) so editing a
 * product brings you back to the same spot, not page 1.
 *
 * The list keeps its address bar in step with what is on screen
 * (/products?page=3&q=milk), saves that address here, and the edit form returns
 * to it after Save or Cancel. It also notes which product was edited, so the
 * list can scroll to it. sessionStorage: per browser tab, gone when it closes.
 */
const LIST_KEY = "cw:products:list";
const FOCUS_KEY = "cw:products:focus";

export function rememberListUrl(url: string) {
  try {
    sessionStorage.setItem(LIST_KEY, url);
  } catch {
    /* private mode or storage full: fall back to /products */
  }
}

/** The list address to go back to. Only ever a /products list address. */
export function productListUrl(): string {
  try {
    const url = sessionStorage.getItem(LIST_KEY);
    if (url && /^\/products(\?[^#]*)?$/.test(url)) return url;
  } catch {
    /* ignore */
  }
  return "/products";
}

export function rememberEditedProduct(id: string) {
  try {
    sessionStorage.setItem(FOCUS_KEY, id);
  } catch {
    /* ignore */
  }
}

/** The product just edited, once: reading it clears it. */
export function takeEditedProduct(): string | null {
  try {
    const id = sessionStorage.getItem(FOCUS_KEY);
    sessionStorage.removeItem(FOCUS_KEY);
    return id;
  } catch {
    return null;
  }
}
