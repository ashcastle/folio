/** Only the display name changes. Writing a style must retain both original
 * fields and all style references, including a custom style's numeric ID. */
type StyleName = { id: number; name: string; englishName?: string };

export function styleLabels(styles: readonly StyleName[], locale: string) {
  const aliases = new Map<string, number>();
  const original = new Set(styles.map(style => style.name));
  if (locale === 'en') {
    for (const style of styles) {
      const alias = style.englishName?.trim();
      if (alias) aliases.set(alias, (aliases.get(alias) ?? 0) + 1);
    }
  }
  const labels = new Map<number, string>();
  for (const style of styles) {
    const alias = style.englishName?.trim();
    const unambiguous = alias && aliases.get(alias) === 1 && !original.has(alias);
    labels.set(style.id, (unambiguous && alias) || style.name || alias || String(style.id));
  }
  return labels;
}
