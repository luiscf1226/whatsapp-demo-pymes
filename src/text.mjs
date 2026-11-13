const NUMBER_WORDS = {
  un: 1,
  una: 1,
  uno: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
  once: 11,
  doce: 12,
  trece: 13,
  catorce: 14,
  quince: 15,
  veinte: 20,
  docena: 12,
};

function stemToken(token) {
  return token.length > 3 && token.endsWith('s') ? token.slice(0, -1) : token;
}

const STEMMED_NUMBER_WORDS = new Map(
  Object.entries(NUMBER_WORDS).map(([word, value]) => [stemToken(word), value]),
);

/**
 * Lowercases, removes accents and punctuation, and drops a plural "s" from each word,
 * so "¿Tienen DELIVERY?" and "Baleadas sencillas" compare cleanly against config keywords.
 */
export function normalize(text) {
  return (
    String(text ?? '')
      .toLowerCase()
      // "1/2 docena" would otherwise become "1 2 docena", read as two dozen.
      .replace(/(^|[^\d])1\s*\/\s*2(?!\d)/g, '$1 media ')
      // "horchata x3" -> "horchata x 3".
      .replace(/(^|\s)x(\d)/g, '$1x $2')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9+#]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map(stemToken)
      .join(' ')
  );
}

export function hasKeyword(normalizedText, keyword) {
  const needle = normalize(keyword);
  if (!needle) return false;
  return ` ${normalizedText} `.includes(` ${needle} `);
}

export function hasAnyKeyword(normalizedText, keywords) {
  return keywords.some((keyword) => hasKeyword(normalizedText, keyword));
}

/** Returns the integer when the whole message is a menu choice such as "2" or "#2". */
export function parseChoice(normalizedText) {
  const match = /^#?(\d{1,2})$/.exec(normalizedText);
  return match ? Number(match[1]) : null;
}

export function parseQuantityToken(token) {
  if (token === undefined) return null;
  if (/^\d+$/.test(token)) return Number(token);
  return STEMMED_NUMBER_WORDS.get(token) ?? null;
}

// Words people put between the quantity and the product: "2 órdenes de pastelitos".
const FILLER_TOKENS = new Set(['de', 'del', 'la', 'el', 'orden', 'ordene', 'porcion', 'vaso', 'x']);

/** Reads the quantity written before position `start`, skipping filler words. */
function quantityBefore(tokens, start) {
  for (let index = start - 1; index >= 0 && index >= start - 4; index -= 1) {
    const quantity = parseQuantityToken(tokens[index]);
    if (quantity !== null) {
      if (tokens[index] !== 'docena') return quantity;
      if (tokens[index - 1] === 'media') return 6;
      return quantity * (parseQuantityToken(tokens[index - 1]) ?? 1);
    }
    if (!FILLER_TOKENS.has(tokens[index])) return null;
  }
  return null;
}

/** Reads "x 3" written right after a product: "horchata x 3". */
function quantityAfter(tokens, end) {
  if (tokens[end] !== 'x') return null;
  return parseQuantityToken(tokens[end + 1]);
}

/**
 * Finds catalog items mentioned in a message, with the quantity written before each one:
 * "2 baleadas sencillas y una horchata" -> [{item: sencilla, quantity: 2}, {item: horchata, quantity: 1}].
 * `explicitQuantity` tells "2 horchatas" (an order) apart from "¿tienen horchata?" (a question).
 */
export function findCatalogMentions(normalizedText, catalog) {
  const tokens = normalizedText.split(' ').filter(Boolean);
  const candidates = catalog
    .flatMap((item) =>
      [item.name, ...(item.aliases ?? [])].map((alias) => ({
        item,
        aliasTokens: normalize(alias).split(' ').filter(Boolean),
      })),
    )
    .filter((candidate) => candidate.aliasTokens.length > 0)
    .sort((a, b) => b.aliasTokens.length - a.aliasTokens.length);

  const used = new Array(tokens.length).fill(false);
  const found = [];

  for (const { item, aliasTokens } of candidates) {
    for (let start = 0; start + aliasTokens.length <= tokens.length; start += 1) {
      const span = aliasTokens.map((_, offset) => start + offset);
      const matches =
        span.every((index) => !used[index]) &&
        aliasTokens.every((aliasToken, offset) => tokens[start + offset] === aliasToken);
      if (!matches) continue;

      span.forEach((index) => (used[index] = true));
      const written =
        quantityBefore(tokens, start) ?? quantityAfter(tokens, start + aliasTokens.length);
      found.push({
        item,
        quantity: written ?? 1,
        explicitQuantity: written !== null,
        position: start,
      });
    }
  }

  const merged = new Map();
  for (const mention of found.sort((a, b) => a.position - b.position)) {
    const existing = merged.get(mention.item.id);
    if (existing) {
      existing.quantity += mention.quantity;
      existing.explicitQuantity ||= mention.explicitQuantity;
    } else {
      const { item, quantity, explicitQuantity } = mention;
      merged.set(item.id, { item, quantity, explicitQuantity });
    }
  }
  return [...merged.values()];
}

export function formatMoney(amount, currency) {
  return `${currency} ${amount.toLocaleString('es-HN')}`;
}
