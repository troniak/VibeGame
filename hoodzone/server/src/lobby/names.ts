/** Original callsign-style bot names (3–16 chars, CALLSIGN_RE-safe). Not real people or existing game characters. */
export const BOT_NAMES: readonly string[] = [
  'Ashfall', 'Bramble', 'Cinder', 'Driftwood', 'Ember Fox', 'Flint', 'Gale', 'Harrow',
  'Ironbark', 'Jetsam', 'Kelpie', 'Lantern', 'Marlin', 'Nettle', 'Onyx Gull', 'Pebble',
  'Quarry', 'Rook', 'Saltmarsh', 'Thistle', 'Umber', 'Vesper', 'Wicklow', 'Yarrow',
  'Zephyr Nine', 'Basalt', 'Copperhead', 'Dune Runner', 'Fennel', 'Glimmer', 'Hollow Pine', 'Inkcap',
  'Juniper', 'Kettle', 'Lichen', 'Mossback', 'North Tide', 'Otterline', 'Pike', 'Quill',
  'Red Heron', 'Sable', 'Tamarack', 'Undertow', 'Velvet Moth', 'Wren', 'Brackish', 'Coldfront',
  'Dusk Owl', 'Foghorn', 'Granite', 'Hazel', 'Ivory Crab', 'Kestrel Two', 'Lowtide', 'Mire',
  'Pinecone', 'Riptide', 'Scrapper', 'Tinder',
];

/** Picks `count` distinct bot names, avoiding `avoid`, in an order shuffled by `rng`. */
export function pickBotNames(count: number, avoid: Set<string>, rng: () => number): string[] {
  const pool = BOT_NAMES.filter((n) => !avoid.has(n));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    if (i < pool.length) out.push(pool[i]);
    else {
      // More bots than names: reuse with a numeric suffix.
      const base = pool.length > 0 ? pool[i % pool.length] : 'Bot';
      out.push(`${base.slice(0, 12)} ${Math.floor(i / Math.max(1, pool.length)) + 1}`);
    }
  }
  return out;
}
