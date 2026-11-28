// A screen's theme, UI.Theme as UI.Screens theme answers it, as CSS for its view's shadow root.
// Its palette and code's colors are variables, each light-dark(), with its fonts and size. Each style is a
// class, style-<name>, e.g. style-faint, which a part with style=faint carries. Its selected
// goes over it on .selected and its hovered on :hover. A palette name with no color is the browser's own, e.g. muted
// CanvasText dimmed, so a screen with no theme of its own looks native.

// each palette name's color where the theme gives none
const platform = {
  text: "CanvasText",
  muted: "color-mix(in srgb, CanvasText 60%, transparent)",
  accent: "LinkText",
  selected: "color-mix(in srgb, Highlight 30%, transparent)",
  background: "Canvas",
  surface: "Canvas",
  well: "color-mix(in srgb, CanvasText 5%, Canvas)",
  line: "color-mix(in srgb, CanvasText 14%, transparent)",
  bar: "transparent",
  ref: "#e8833a",
  slot: "#4a9fdc",
  value: "#4caf50",
  event: "#f0883e",
  code: "#e0b31a",
  view: "#a371f7",
}

// e.g. var(--color-muted, …) for muted, or #2f7fc1 as it is
const color = (name) =>
  String(name).startsWith("#")
    ? name
    : `var(--color-${name}, ${platform[name] ?? "CanvasText"})`

const pair = ({ light, dark } = {}) =>
  light && dark ? `light-dark(${light}, ${dark})` : (light ?? dark)

// a style's declarations, e.g. color: …; padding: 3px
const declarations = (style = {}) =>
  [
    style.color && `color: ${color(style.color)}`,
    style.background && `background: ${color(style.background)}`,
    style.line && `border: ${style.width ?? 1}px solid ${color(style.line)}`,
    style.weight &&
      `font-weight: ${{ regular: 400, medium: 500, semibold: 600, bold: 700 }[style.weight] ?? 400}`,
    style.italic && "font-style: italic",
    style.size && `font-size: ${style.size}px`,
    style.font === "monospace" && "font-family: var(--monospace)",
    style.font && style.font !== "monospace" && `font-family: "${style.font}"`,
    style.radius !== undefined && `border-radius: ${style.radius}px`,
    style.padding !== undefined && `padding: ${style.padding}px; --pad: ${style.padding}px`,
    // its background reaching past its sides into what holds it's padding, its content where it was
    style.bleed &&
      `margin-inline: -${style.bleed}px; padding-inline: ${Number(style.padding ?? 0) + Number(style.bleed)}px; --bleed: ${style.bleed}px`,
    style.gap !== undefined && `gap: ${style.gap}px`,
    style.height !== undefined && `min-height: ${style.height}px`,
    style.iconSize !== undefined && `--icon-size: ${style.iconSize}px`,
    style.shadow === true &&
      "box-shadow: 0 1px 2px rgb(0 0 0 / 0.11), 0 2px 6px rgb(0 0 0 / 0.08)",
  ]
    .filter(Boolean)
    .join("; ")

// the screen style's padding, as the web draws it
const screenPadding = (theme) => {
  const screen = theme.styles?.screen ?? {}
  return screen.web?.padding ?? screen.padding
}

/** The theme's CSS: its variables, then a rule per style, a button's on its button. */
export const themeCss = (theme = {}) => {
  const variables = [
    ...Object.entries(theme.palette ?? {}).map(
      ([name, value]) => `--color-${name}: ${pair(value)};`,
    ),
    ...Object.entries(theme.code ?? {}).flatMap(([kind, value]) => [
      `--code-${kind}: ${pair(value)};`,
      `--code-${kind}-style: ${value.italic ? "italic" : "normal"};`,
    ]),
    theme.font && `--font: "${theme.font}", system-ui, sans-serif;`,
    theme.monospace &&
      `--monospace: "${theme.monospace}", ui-monospace, Menlo, monospace;`,
    theme.size && `--size: ${theme.size}px;`,
    theme.radius !== undefined && `--radius: ${theme.radius}px;`,
    // its screen style's padding, its web's over it, e.g. 0 for panes flush to the edges
    screenPadding(theme) !== undefined && `--screen-padding: ${screenPadding(theme)}px;`,
  ].filter(Boolean)

  // each style with its web style over it, as UI.Renderer.web draws it; an empty value is none
  const rules = Object.entries(theme.styles ?? {}).flatMap(([name, style]) => {
    const { selected, hovered, macos, web, ...rest } = style
    // its other styles are its flags', e.g. large for toolbar large=#true
    const flags = Object.entries(rest).filter(
      ([, value]) => value && typeof value === "object",
    )
    const base = Object.fromEntries(
      Object.entries(rest).filter(([, value]) => !value || typeof value !== "object"),
    )
    const own = Object.fromEntries(
      Object.entries({ ...base, ...web }).filter(([, value]) => value !== ""),
    )
    const at = (state) =>
      `.style-${name}${state}:not(bs-button), bs-button.style-${name}${state} > button`
    return [
      `${at("")} { ${declarations(own)} }`,
      ...flags.map(([flag, over]) => `${at(`.is-${flag}`)} { ${declarations(over)} }`),
      hovered && `${at(":hover")} { ${declarations(hovered)} }`,
      selected && `${at(".selected")} { ${declarations(selected)} }`,
    ].filter(Boolean)
  })

  return [`:host { ${variables.join(" ")} }`, ...rules].join("\n")
}

/**
 * An icon of a theme, by name, e.g. code: its SVG as a mask over its fill, a gradient from
 * and to, as v2's, or one color, or none.
 */
export const icon = (name, theme = {}) => {
  const found = theme.icons?.[name]
  if (!found?.glyph) return undefined
  const span = document.createElement("span")
  // e.g. ph-fill ph-cube, a glyph of Phosphor, filled for weight=fill, as an SF Symbol's .fill
  span.className = `icon ${found.weight === "fill" ? "ph-fill" : "ph"} ph-${found.glyph}`
  span.style.color = color(found.color ?? "muted")
  return span
}

/** Sets a view's theme, in its own style element, unless it's the one it has. */
export const applyTheme = (style, theme) => {
  const css = themeCss(theme)
  if (style.textContent !== css) style.textContent = css
}
